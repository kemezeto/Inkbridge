import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { EventLog } from '@inkbridge/core'
import {
  type AccessClientInfo,
  type AccessError,
  type AccessRequest,
  type AccessResponse,
  type AccessServerMessage,
  type EventEnvelope,
  PROTOCOL_VERSION,
} from '@inkbridge/protocol'
import { AccessMethodError, toAccessError } from './errors.js'
import { LineDecoder } from './line-decoder.js'

export interface AccessRequestContext {
  connectionId: string
  clientInfo?: AccessClientInfo
}

export type AccessMethodHandler = (
  params: unknown,
  context: AccessRequestContext,
) => unknown | Promise<unknown>

export interface TerminalStreamSource {
  exists(terminalId: string): boolean
  cursor(terminalId: string): number
  readAfter(
    terminalId: string,
    afterSeq: number,
  ): { chunks: Array<{ seq: number; data: string }>; truncated: boolean }
}

export interface AccessServerOptions {
  /** Unix domain socket path (or Windows named pipe path). */
  socketPath: string
  /** When set, clients must present this exact token in the hello frame. */
  authToken?: string
  serverInfo?: AccessClientInfo
  /** Event source used for subscription replay and live catch-up (store is the source of truth). */
  events: Pick<EventLog, 'readAfter' | 'lastSeq'>
  /** Optional session existence check for subscribe requests. */
  hasSession?: (sessionId: string) => boolean | Promise<boolean>
  /** Optional terminal output source for terminal_subscribe requests. */
  terminals?: TerminalStreamSource
  maxLineBytes?: number
  idempotencyCacheSize?: number
}

interface Subscription {
  subscriptionId: string
  sessionId: string
  lastSentSeq: number
  acked: boolean
  pumping: boolean
  pumpRequested: boolean
}

interface TerminalSubscription {
  subscriptionId: string
  terminalId: string
  lastSentSeq: number
  acked: boolean
  pumping: boolean
  pumpRequested: boolean
}

interface Connection {
  id: string
  socket: net.Socket
  decoder: LineDecoder
  authenticated: boolean
  clientInfo?: AccessClientInfo
  subscriptions: Map<string, Subscription>
  terminalSubscriptions: Map<string, TerminalSubscription>
  idempotency: Map<string, Promise<unknown>>
  closed: boolean
}

function tokensEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/**
 * Local IPC access server (Inc 4): Unix domain socket (or Windows named pipe) with a hello/token
 * handshake, request/response dispatch with per-connection idempotency keys, and session event
 * subscriptions backed by the append-only event log (replay from cursor + live catch-up).
 */
export class AccessServer {
  private readonly options: AccessServerOptions
  private readonly handlers = new Map<string, AccessMethodHandler>()
  private readonly connections = new Set<Connection>()
  private server: net.Server | null = null
  private connectionCounter = 0
  private readonly maxLineBytes: number
  private readonly idempotencyCacheSize: number

  constructor(options: AccessServerOptions) {
    this.options = options
    this.maxLineBytes = options.maxLineBytes ?? 8 * 1024 * 1024
    this.idempotencyCacheSize = options.idempotencyCacheSize ?? 256
  }

  registerMethod(method: string, handler: AccessMethodHandler): this {
    this.handlers.set(method, handler)
    return this
  }

  get socketPath(): string {
    return this.options.socketPath
  }

  async listen(): Promise<void> {
    if (this.server) return
    const socketPath = this.options.socketPath
    const isPipe = process.platform === 'win32'
    if (!isPipe) {
      const dir = path.dirname(socketPath)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      if (fs.existsSync(socketPath)) fs.rmSync(socketPath, { force: true })
    }
    const server = net.createServer((socket) => this.handleConnection(socket))
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    if (!isPipe) {
      try {
        fs.chmodSync(socketPath, 0o600)
      } catch {
        // best effort on platforms without chmod semantics
      }
    }
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    for (const conn of [...this.connections]) {
      conn.closed = true
      conn.socket.destroy()
    }
    this.connections.clear()
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
    if (process.platform !== 'win32') {
      try {
        fs.rmSync(this.options.socketPath, { force: true })
      } catch {
        // ignore cleanup errors
      }
    }
  }

  /** Signals subscribers that new events were durably appended for a session. */
  notifyEvents(sessionId: string, _events?: EventEnvelope[]): void {
    for (const conn of this.connections) {
      if (!conn.authenticated || conn.closed) continue
      for (const sub of conn.subscriptions.values()) {
        if (sub.sessionId !== sessionId) continue
        this.schedulePump(conn, sub)
      }
    }
  }

  /** Signals terminal subscribers that new output chunks are available for a terminal. */
  notifyTerminalOutput(terminalId: string, _data?: string): void {
    for (const conn of this.connections) {
      if (!conn.authenticated || conn.closed) continue
      for (const sub of conn.terminalSubscriptions.values()) {
        if (sub.terminalId !== terminalId) continue
        this.scheduleTerminalPump(conn, sub)
      }
    }
  }

  /** Returns the number of authenticated active connections (diagnostics/tests). */
  connectionCount(): number {
    let count = 0
    for (const conn of this.connections) if (conn.authenticated && !conn.closed) count += 1
    return count
  }

  private handleConnection(socket: net.Socket): void {
    socket.setNoDelay(true)
    this.connectionCounter += 1
    const conn: Connection = {
      id: `conn-${this.connectionCounter}`,
      socket,
      decoder: new LineDecoder(
        this.maxLineBytes,
        (line) => {
          this.handleLine(conn, line)
        },
        (error) => {
          this.sendProtocolError(conn, 'line_too_long', error.message, true)
        },
      ),
      authenticated: false,
      subscriptions: new Map(),
      terminalSubscriptions: new Map(),
      idempotency: new Map(),
      closed: false,
    }
    this.connections.add(conn)
    socket.on('data', (chunk) => {
      if (!conn.closed) conn.decoder.push(chunk)
    })
    socket.on('error', () => {
      this.cleanupConnection(conn)
    })
    socket.on('close', () => {
      this.cleanupConnection(conn)
    })
  }

  private cleanupConnection(conn: Connection): void {
    if (conn.closed && !this.connections.has(conn)) return
    conn.closed = true
    conn.subscriptions.clear()
    conn.terminalSubscriptions.clear()
    this.connections.delete(conn)
  }

  private send(conn: Connection, message: AccessServerMessage): void {
    if (conn.closed || conn.socket.destroyed) return
    try {
      conn.socket.write(`${JSON.stringify(message)}\n`)
    } catch {
      conn.socket.destroy()
    }
  }

  private sendProtocolError(
    conn: Connection,
    code: string,
    message: string,
    close = false,
    details?: unknown,
  ): void {
    const frame: AccessServerMessage = {
      kind: 'protocol_error',
      error: { code, message, ...(details !== undefined ? { details } : {}) },
    }
    if (close) {
      conn.closed = true
      if (!conn.socket.destroyed) {
        try {
          conn.socket.end(`${JSON.stringify(frame)}\n`)
        } catch {
          conn.socket.destroy()
          return
        }
        const timer = setTimeout(() => {
          if (!conn.socket.destroyed) conn.socket.destroy()
        }, 500)
        timer.unref?.()
      }
      return
    }
    this.send(conn, frame)
  }

  private handleLine(conn: Connection, line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      this.sendProtocolError(conn, 'invalid_json', 'Message is not valid JSON', true)
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.sendProtocolError(conn, 'invalid_message', 'Message must be a JSON object', true)
      return
    }
    const message = parsed as Record<string, unknown>
    if (!conn.authenticated) {
      this.handleHandshake(conn, message)
      return
    }
    if (message.kind === undefined && typeof message.method === 'string') {
      void this.handleRequest(conn, message as unknown as AccessRequest)
      return
    }
    switch (message.kind) {
      case 'request':
        void this.handleRequest(conn, message as unknown as AccessRequest)
        break
      case 'subscribe':
        void this.handleSubscribe(conn, message)
        break
      case 'terminal_subscribe':
        void this.handleTerminalSubscribe(conn, message)
        break
      case 'unsubscribe':
        if (typeof message.subscriptionId === 'string') {
          conn.subscriptions.delete(message.subscriptionId)
          conn.terminalSubscriptions.delete(message.subscriptionId)
        }
        break
      case 'ping':
        if (typeof message.id === 'string') this.send(conn, { kind: 'pong', id: message.id })
        break
      default:
        this.sendProtocolError(conn, 'unknown_message', 'Unknown or unsupported message kind')
        break
    }
  }

  private handleHandshake(conn: Connection, message: Record<string, unknown>): void {
    if (message.kind !== 'hello') {
      this.sendProtocolError(conn, 'handshake_required', 'First message must be hello', true)
      return
    }
    if (message.protocolVersion !== PROTOCOL_VERSION) {
      this.sendProtocolError(
        conn,
        'unsupported_protocol_version',
        `Unsupported protocol version: ${String(message.protocolVersion)} (server supports ${PROTOCOL_VERSION})`,
        true,
      )
      return
    }
    if (this.options.authToken !== undefined) {
      const provided = typeof message.token === 'string' ? message.token : ''
      if (!tokensEqual(this.options.authToken, provided)) {
        this.sendProtocolError(conn, 'unauthorized', 'Invalid or missing local access token', true)
        return
      }
    }
    conn.authenticated = true
    if (
      message.clientInfo &&
      typeof message.clientInfo === 'object' &&
      typeof (message.clientInfo as AccessClientInfo).name === 'string' &&
      typeof (message.clientInfo as AccessClientInfo).version === 'string'
    ) {
      conn.clientInfo = message.clientInfo as AccessClientInfo
    }
    this.send(conn, {
      kind: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      ...(this.options.serverInfo ? { serverInfo: this.options.serverInfo } : {}),
    })
  }

  private async handleRequest(conn: Connection, request: AccessRequest): Promise<void> {
    const id = typeof request.id === 'string' ? request.id : String(request.id ?? '')
    if (id.length === 0 || typeof request.method !== 'string' || request.method.length === 0) {
      this.sendResponseError(conn, id, {
        code: 'invalid_request',
        message: 'Request requires a non-empty id and method',
      })
      return
    }
    const method = request.method
    const params = request.params
    const key =
      typeof request.idempotencyKey === 'string' && request.idempotencyKey.length > 0
        ? `${method}:${request.idempotencyKey}`
        : undefined

    let execution: Promise<unknown>
    if (key !== undefined && conn.idempotency.has(key)) {
      execution = conn.idempotency.get(key) as Promise<unknown>
    } else {
      execution = this.executeMethod(conn, method, params)
      if (key !== undefined) {
        conn.idempotency.set(key, execution)
        while (conn.idempotency.size > this.idempotencyCacheSize) {
          const oldest = conn.idempotency.keys().next().value
          if (oldest === undefined) break
          conn.idempotency.delete(oldest)
        }
      }
    }

    try {
      const result = await execution
      if (!conn.closed) {
        const response: AccessResponse = { id, ok: true, result }
        this.send(conn, response)
      }
    } catch (error) {
      if (key !== undefined && conn.idempotency.get(key) === execution) {
        conn.idempotency.delete(key)
      }
      if (!conn.closed) this.sendResponseError(conn, id, toAccessError(error))
    }
  }

  private async executeMethod(conn: Connection, method: string, params: unknown): Promise<unknown> {
    const handler = this.handlers.get(method)
    if (!handler) throw new AccessMethodError('method_not_found', `Unknown method: ${method}`)
    const context: AccessRequestContext = {
      connectionId: conn.id,
      ...(conn.clientInfo ? { clientInfo: conn.clientInfo } : {}),
    }
    return handler(params, context)
  }

  private sendResponseError(conn: Connection, id: string, error: AccessError): void {
    const response: AccessResponse = { id, ok: false, error }
    this.send(conn, response)
  }

  private async handleSubscribe(conn: Connection, message: Record<string, unknown>): Promise<void> {
    const subscriptionId = message.subscriptionId
    const sessionId = message.sessionId
    if (
      typeof subscriptionId !== 'string' ||
      subscriptionId.length === 0 ||
      typeof sessionId !== 'string' ||
      sessionId.length === 0
    ) {
      this.sendProtocolError(
        conn,
        'invalid_subscribe',
        'subscribe requires subscriptionId and sessionId',
        false,
        { subscriptionId },
      )
      return
    }
    const fromSeq = message.fromSeq
    if (
      fromSeq !== undefined &&
      (typeof fromSeq !== 'number' || !Number.isInteger(fromSeq) || fromSeq < 0)
    ) {
      this.sendProtocolError(
        conn,
        'invalid_subscribe',
        'fromSeq must be a non-negative integer',
        false,
        { subscriptionId },
      )
      return
    }
    if (this.options.hasSession) {
      let exists = false
      try {
        exists = await this.options.hasSession(sessionId)
      } catch {
        exists = false
      }
      if (!exists) {
        this.sendProtocolError(
          conn,
          'session_not_found',
          `Session not found: ${sessionId}`,
          false,
          {
            subscriptionId,
          },
        )
        return
      }
    }
    if (conn.closed) return
    conn.subscriptions.delete(subscriptionId)
    const initialSeq =
      fromSeq !== undefined ? fromSeq : await this.options.events.lastSeq(sessionId)
    if (conn.closed) return
    const subscription: Subscription = {
      subscriptionId,
      sessionId,
      lastSentSeq: initialSeq,
      acked: false,
      pumping: false,
      pumpRequested: true,
    }
    conn.subscriptions.set(subscriptionId, subscription)
    this.schedulePump(conn, subscription)
  }

  private schedulePump(conn: Connection, sub: Subscription): void {
    sub.pumpRequested = true
    if (sub.pumping) return
    void this.pump(conn, sub)
  }

  private async handleTerminalSubscribe(
    conn: Connection,
    message: Record<string, unknown>,
  ): Promise<void> {
    const subscriptionId = message.subscriptionId
    const terminalId = message.terminalId
    if (
      typeof subscriptionId !== 'string' ||
      subscriptionId.length === 0 ||
      typeof terminalId !== 'string' ||
      terminalId.length === 0
    ) {
      this.sendProtocolError(
        conn,
        'invalid_subscribe',
        'terminal_subscribe requires subscriptionId and terminalId',
        false,
        { subscriptionId },
      )
      return
    }
    const fromSeq = message.fromSeq
    if (
      fromSeq !== undefined &&
      (typeof fromSeq !== 'number' || !Number.isInteger(fromSeq) || fromSeq < 0)
    ) {
      this.sendProtocolError(
        conn,
        'invalid_subscribe',
        'fromSeq must be a non-negative integer',
        false,
        { subscriptionId },
      )
      return
    }
    const source = this.options.terminals
    if (!source) {
      this.sendProtocolError(
        conn,
        'terminals_unavailable',
        'Terminal streaming is not available on this host',
        false,
        { subscriptionId },
      )
      return
    }
    if (!source.exists(terminalId)) {
      this.sendProtocolError(
        conn,
        'terminal_not_found',
        `Terminal not found: ${terminalId}`,
        false,
        {
          subscriptionId,
        },
      )
      return
    }
    if (conn.closed) return
    conn.terminalSubscriptions.delete(subscriptionId)
    const initialSeq = fromSeq !== undefined ? fromSeq : source.cursor(terminalId)
    const subscription: TerminalSubscription = {
      subscriptionId,
      terminalId,
      lastSentSeq: initialSeq,
      acked: false,
      pumping: false,
      pumpRequested: true,
    }
    conn.terminalSubscriptions.set(subscriptionId, subscription)
    this.scheduleTerminalPump(conn, subscription)
  }

  private scheduleTerminalPump(conn: Connection, sub: TerminalSubscription): void {
    sub.pumpRequested = true
    if (sub.pumping) return
    void this.pumpTerminal(conn, sub)
  }

  private async pumpTerminal(conn: Connection, sub: TerminalSubscription): Promise<void> {
    if (sub.pumping) return
    sub.pumping = true
    try {
      while (sub.pumpRequested && !conn.closed) {
        sub.pumpRequested = false
        const source = this.options.terminals
        if (!source || !source.exists(sub.terminalId)) break
        for (;;) {
          if (conn.closed) return
          if (conn.terminalSubscriptions.get(sub.subscriptionId) !== sub) return
          const result = source.readAfter(sub.terminalId, sub.lastSentSeq)
          if (result.chunks.length === 0) break
          for (const chunk of result.chunks) {
            if (chunk.seq <= sub.lastSentSeq) continue
            if (conn.closed) return
            this.send(conn, {
              kind: 'terminal_output',
              subscriptionId: sub.subscriptionId,
              terminalId: sub.terminalId,
              seq: chunk.seq,
              data: chunk.data,
            })
            sub.lastSentSeq = chunk.seq
          }
        }
        if (!sub.acked && !conn.closed) {
          sub.acked = true
          this.send(conn, {
            kind: 'terminal_subscribed',
            subscriptionId: sub.subscriptionId,
            terminalId: sub.terminalId,
            lastSeq: sub.lastSentSeq,
          })
        }
      }
    } catch (error) {
      if (!conn.closed) {
        this.sendProtocolError(conn, 'subscription_failed', toAccessError(error).message)
      }
    } finally {
      sub.pumping = false
      if (sub.pumpRequested && !conn.closed) this.scheduleTerminalPump(conn, sub)
    }
  }

  private async pump(conn: Connection, sub: Subscription): Promise<void> {
    if (sub.pumping) return
    sub.pumping = true
    try {
      while (sub.pumpRequested && !conn.closed) {
        sub.pumpRequested = false
        for (;;) {
          if (conn.closed) return
          const batch = await this.options.events.readAfter(sub.sessionId, sub.lastSentSeq, 500)
          if (batch.length === 0) break
          if (conn.subscriptions.get(sub.subscriptionId) !== sub) return
          for (const event of batch) {
            if (event.seq <= sub.lastSentSeq) continue
            if (conn.closed) return
            this.send(conn, {
              kind: 'event',
              subscriptionId: sub.subscriptionId,
              event,
            })
            sub.lastSentSeq = event.seq
          }
        }
        if (!sub.acked && !conn.closed) {
          sub.acked = true
          this.send(conn, {
            kind: 'subscribed',
            subscriptionId: sub.subscriptionId,
            sessionId: sub.sessionId,
            lastSeq: sub.lastSentSeq,
          })
        }
      }
    } catch (error) {
      if (!conn.closed) {
        this.sendProtocolError(conn, 'subscription_failed', toAccessError(error).message)
      }
    } finally {
      sub.pumping = false
      if (sub.pumpRequested && !conn.closed) this.schedulePump(conn, sub)
    }
  }
}
