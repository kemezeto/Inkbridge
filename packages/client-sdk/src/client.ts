import {
  type AccessClientInfo,
  type AccessClientMessage,
  type AccessRequest,
  type AccessResponse,
  type AccessServerMessage,
  type AccessTransport,
  type AccessTransportConnection,
  type AccessWelcome,
  type EventEnvelope,
  PROTOCOL_VERSION,
} from '@inkbridge/protocol'
import { IncrementalSessionCache } from './cache.js'

export type AccessClientState =
  'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'closed'

export class AccessClientError extends Error {
  readonly code: string
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = 'AccessClientError'
    this.code = code
    this.details = details
  }
}

export interface AccessClientOptions {
  transport: AccessTransport
  authToken?: string
  clientInfo?: AccessClientInfo
  autoReconnect?: boolean
  reconnectDelayMs?: number
  maxReconnectDelayMs?: number
  requestTimeoutMs?: number
  handshakeTimeoutMs?: number
}

export interface RequestOptions {
  idempotencyKey?: string
  timeoutMs?: number
}

export interface SubscribeOptions {
  fromSeq?: number
  subscriptionId?: string
  onEvent?: (event: EventEnvelope) => void
  onSubscribed?: (info: { subscriptionId: string; sessionId: string; lastSeq: number }) => void
}

export interface AccessSubscription {
  readonly subscriptionId: string
  readonly sessionId: string
  readonly lastSeq: number
  readonly active: boolean
  unsubscribe(): void
}

export interface TerminalSubscribeOptions {
  fromSeq?: number
  subscriptionId?: string
  onOutput?: (chunk: { seq: number; data: string }) => void
  onSubscribed?: (info: { subscriptionId: string; terminalId: string; lastSeq: number }) => void
}

export interface AccessTerminalSubscription {
  readonly subscriptionId: string
  readonly terminalId: string
  readonly lastSeq: number
  readonly active: boolean
  unsubscribe(): void
}

interface SubscribeWaiter {
  resolve: () => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface InternalSubscription {
  kind: 'session' | 'terminal'
  subscriptionId: string
  sessionId: string
  terminalId: string
  lastSeq: number
  active: boolean
  everAcked: boolean
  onEvent?: (event: EventEnvelope) => void
  onOutput?: (chunk: { seq: number; data: string }) => void
  onSubscribed?: (info: {
    subscriptionId: string
    sessionId: string
    terminalId: string
    lastSeq: number
  }) => void
  waiters: SubscribeWaiter[]
  handle: AccessSubscription | AccessTerminalSubscription
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const MAX_BUFFER_CHARS = 32 * 1024 * 1024

/**
 * Access protocol client SDK (portable: no Node builtins; transport is injected).
 * Supports hello/token handshake, request/response with idempotency keys, ordered event
 * subscriptions with cursor replay, automatic reconnect with resubscription from the last
 * received seq, and incremental per-session event caches.
 */
export class AccessClient {
  private readonly options: Required<
    Pick<
      AccessClientOptions,
      | 'autoReconnect'
      | 'reconnectDelayMs'
      | 'maxReconnectDelayMs'
      | 'requestTimeoutMs'
      | 'handshakeTimeoutMs'
    >
  > &
    AccessClientOptions
  private connection: AccessTransportConnection | null = null
  private pendingConnection: AccessTransportConnection | null = null
  private buffer = ''
  private _state: AccessClientState = 'disconnected'
  private closedByUser = false
  private hasConnectedOnce = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private connectPromise: Promise<void> | null = null
  private welcomeWaiter: {
    resolve: (message: AccessWelcome) => void
    reject: (error: Error) => void
  } | null = null
  private readonly pendingRequests = new Map<string, PendingRequest>()
  private readonly pongWaiters = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void }
  >()
  private readonly subscriptions = new Map<string, InternalSubscription>()
  private readonly caches = new Map<string, IncrementalSessionCache>()
  private readonly stateListeners = new Set<
    (state: AccessClientState, error?: AccessClientError) => void
  >()
  private readonly errorListeners = new Set<(error: AccessClientError) => void>()
  private requestCounter = 0
  private subscriptionCounter = 0
  private pingCounter = 0

  constructor(options: AccessClientOptions) {
    this.options = {
      ...options,
      autoReconnect: options.autoReconnect ?? true,
      reconnectDelayMs: options.reconnectDelayMs ?? 200,
      maxReconnectDelayMs: options.maxReconnectDelayMs ?? 5000,
      requestTimeoutMs: options.requestTimeoutMs ?? 60_000,
      handshakeTimeoutMs: options.handshakeTimeoutMs ?? 10_000,
    }
  }

  get state(): AccessClientState {
    return this._state
  }

  get connected(): boolean {
    return this._state === 'connected'
  }

  onStateChange(
    listener: (state: AccessClientState, error?: AccessClientError) => void,
  ): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onError(listener: (error: AccessClientError) => void): () => void {
    this.errorListeners.add(listener)
    return () => this.errorListeners.delete(listener)
  }

  async connect(): Promise<void> {
    if (this._state === 'connected') return
    if (this.closedByUser) throw new AccessClientError('closed', 'Access client is closed')
    this.clearReconnectTimer()
    this.setState('connecting')
    try {
      await this.establish()
      this.hasConnectedOnce = true
      this.reconnectAttempt = 0
      this.setState('connected')
    } catch (error) {
      if (!this.hasConnectedOnce) this.setState('disconnected')
      throw error instanceof AccessClientError
        ? error
        : new AccessClientError(
            'connect_failed',
            error instanceof Error ? error.message : String(error),
          )
    }
  }

  async close(): Promise<void> {
    if (this.closedByUser) return
    this.closedByUser = true
    this.clearReconnectTimer()
    const closedError = new AccessClientError('closed', 'Access client closed')
    this.rejectPending(closedError)
    if (this.welcomeWaiter) {
      const waiter = this.welcomeWaiter
      this.welcomeWaiter = null
      waiter.reject(closedError)
    }
    for (const sub of this.subscriptions.values()) {
      sub.active = false
      for (const waiter of sub.waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(closedError)
      }
    }
    this.subscriptions.clear()
    const conn = this.connection
    const pending = this.pendingConnection
    this.connection = null
    this.pendingConnection = null
    try {
      conn?.close()
    } catch {
      // ignore
    }
    try {
      pending?.close()
    } catch {
      // ignore
    }
    this.setState('closed')
  }

  request<TResult = unknown>(
    method: string,
    params: unknown = {},
    options: RequestOptions = {},
  ): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      if (this._state !== 'connected' || !this.connection) {
        reject(new AccessClientError('not_connected', 'Access client is not connected'))
        return
      }
      const id = `req-${++this.requestCounter}`
      const request: AccessRequest = {
        id,
        method,
        params,
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
      }
      const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs
      const timer = setTimeout(() => {
        if (this.pendingRequests.delete(id)) {
          reject(new AccessClientError('timeout', `Request timed out: ${method}`))
        }
      }, timeoutMs)
      this.pendingRequests.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })
      try {
        this.sendMessage(request)
      } catch (error) {
        clearTimeout(timer)
        this.pendingRequests.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async ping(timeoutMs = 5000): Promise<void> {
    if (this._state !== 'connected' || !this.connection) {
      throw new AccessClientError('not_connected', 'Access client is not connected')
    }
    const id = `ping-${++this.pingCounter}`
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pongWaiters.delete(id)
        reject(new AccessClientError('timeout', 'Ping timed out'))
      }, timeoutMs)
      this.pongWaiters.set(id, {
        resolve: () => {
          clearTimeout(timer)
          resolve()
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      try {
        this.sendMessage({ kind: 'ping', id })
      } catch (error) {
        clearTimeout(timer)
        this.pongWaiters.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async subscribe(sessionId: string, options: SubscribeOptions = {}): Promise<AccessSubscription> {
    if (this._state !== 'connected' || !this.connection) {
      throw new AccessClientError('not_connected', 'Access client is not connected')
    }
    const subscriptionId = options.subscriptionId ?? `sub-${++this.subscriptionCounter}`
    const existing = this.subscriptions.get(subscriptionId)
    if (existing) {
      existing.active = false
      this.subscriptions.delete(subscriptionId)
    }
    const sub = {
      kind: 'session',
      subscriptionId,
      sessionId,
      terminalId: '',
      lastSeq: options.fromSeq ?? 0,
      active: true,
      everAcked: false,
      waiters: [] as SubscribeWaiter[],
      ...(options.onEvent ? { onEvent: options.onEvent } : {}),
      ...(options.onSubscribed ? { onSubscribed: options.onSubscribed } : {}),
    } as unknown as InternalSubscription
    const handle: AccessSubscription = {
      subscriptionId,
      sessionId,
      get lastSeq() {
        return sub.lastSeq
      },
      get active() {
        return sub.active
      },
      unsubscribe: () => {
        this.unsubscribe(subscriptionId)
      },
    }
    sub.handle = handle
    this.subscriptions.set(subscriptionId, sub)

    return new Promise<AccessSubscription>((resolve, reject) => {
      const timer = setTimeout(() => {
        const active = this.subscriptions.get(subscriptionId)
        if (active === sub) {
          sub.waiters = sub.waiters.filter((w) => w.timer !== timer)
          sub.active = false
          this.subscriptions.delete(subscriptionId)
        }
        reject(new AccessClientError('timeout', `Subscription timed out: ${sessionId}`))
      }, this.options.requestTimeoutMs)
      sub.waiters.push({ resolve: () => resolve(handle), reject, timer })
      try {
        this.sendMessage({
          kind: 'subscribe',
          subscriptionId,
          sessionId,
          ...(options.fromSeq !== undefined ? { fromSeq: options.fromSeq } : {}),
        })
      } catch (error) {
        clearTimeout(timer)
        sub.waiters = sub.waiters.filter((w) => w.timer !== timer)
        sub.active = false
        this.subscriptions.delete(subscriptionId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  async subscribeTerminal(
    terminalId: string,
    options: TerminalSubscribeOptions = {},
  ): Promise<AccessTerminalSubscription> {
    if (this._state !== 'connected' || !this.connection) {
      throw new AccessClientError('not_connected', 'Access client is not connected')
    }
    const subscriptionId = options.subscriptionId ?? `sub-${++this.subscriptionCounter}`
    const existing = this.subscriptions.get(subscriptionId)
    if (existing) {
      existing.active = false
      this.subscriptions.delete(subscriptionId)
    }
    const sub = {
      kind: 'terminal',
      subscriptionId,
      sessionId: '',
      terminalId,
      lastSeq: options.fromSeq ?? 0,
      active: true,
      everAcked: false,
      waiters: [] as SubscribeWaiter[],
      ...(options.onOutput ? { onOutput: options.onOutput } : {}),
      ...(options.onSubscribed ? { onSubscribed: options.onSubscribed } : {}),
    } as unknown as InternalSubscription
    const handle: AccessTerminalSubscription = {
      subscriptionId,
      terminalId,
      get lastSeq() {
        return sub.lastSeq
      },
      get active() {
        return sub.active
      },
      unsubscribe: () => {
        this.unsubscribe(subscriptionId)
      },
    }
    sub.handle = handle
    this.subscriptions.set(subscriptionId, sub)

    return new Promise<AccessTerminalSubscription>((resolve, reject) => {
      const timer = setTimeout(() => {
        const active = this.subscriptions.get(subscriptionId)
        if (active === sub) {
          sub.waiters = sub.waiters.filter((w) => w.timer !== timer)
          sub.active = false
          this.subscriptions.delete(subscriptionId)
        }
        reject(new AccessClientError('timeout', `Terminal subscription timed out: ${terminalId}`))
      }, this.options.requestTimeoutMs)
      sub.waiters.push({ resolve: () => resolve(handle), reject, timer })
      try {
        this.sendMessage({
          kind: 'terminal_subscribe',
          subscriptionId,
          terminalId,
          ...(options.fromSeq !== undefined ? { fromSeq: options.fromSeq } : {}),
        })
      } catch (error) {
        clearTimeout(timer)
        sub.waiters = sub.waiters.filter((w) => w.timer !== timer)
        sub.active = false
        this.subscriptions.delete(subscriptionId)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  unsubscribe(subscriptionId: string): void {
    const sub = this.subscriptions.get(subscriptionId)
    if (!sub) return
    sub.active = false
    this.subscriptions.delete(subscriptionId)
    for (const waiter of sub.waiters.splice(0)) {
      clearTimeout(waiter.timer)
      waiter.reject(new AccessClientError('cancelled', 'Subscription cancelled'))
    }
    if (this._state === 'connected' && this.connection) {
      try {
        this.sendMessage({ kind: 'unsubscribe', subscriptionId })
      } catch {
        // connection closed; ignore
      }
    }
  }

  getSessionCache(sessionId: string): IncrementalSessionCache {
    let cache = this.caches.get(sessionId)
    if (!cache) {
      cache = new IncrementalSessionCache(sessionId)
      this.caches.set(sessionId, cache)
    }
    return cache
  }

  /** Simulates a transport-level disconnect to exercise reconnect/catch-up behavior. */
  dropConnection(): void {
    const conn = this.connection
    if (!conn) return
    try {
      conn.close()
    } catch {
      // ignore
    }
    this.handleConnectionLost(conn)
  }

  private async establish(): Promise<void> {
    if (this.connectPromise) return this.connectPromise
    const promise = (async () => {
      const conn = await this.options.transport.connect()
      this.pendingConnection = conn
      this.buffer = ''
      conn.onData((chunk) => {
        if (this.connection === conn || this.pendingConnection === conn) this.handleData(chunk)
      })
      conn.onClose(() => this.handleConnectionLost(conn))
      conn.onError((error) => {
        this.emitError(new AccessClientError('transport_error', error.message))
      })

      const welcomePromise = new Promise<AccessWelcome>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.welcomeWaiter = null
          reject(new AccessClientError('handshake_timeout', 'Timed out waiting for welcome'))
        }, this.options.handshakeTimeoutMs)
        this.welcomeWaiter = {
          resolve: (message) => {
            clearTimeout(timer)
            resolve(message)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        }
      })
      const hello: AccessClientMessage = {
        kind: 'hello',
        protocolVersion: PROTOCOL_VERSION,
        ...(this.options.authToken !== undefined ? { token: this.options.authToken } : {}),
        ...(this.options.clientInfo ? { clientInfo: this.options.clientInfo } : {}),
      }
      conn.send(`${JSON.stringify(hello)}\n`)
      try {
        await welcomePromise
      } catch (error) {
        try {
          conn.close()
        } catch {
          // ignore
        }
        if (this.pendingConnection === conn) this.pendingConnection = null
        throw error
      }
      if (this.pendingConnection !== conn) {
        throw new AccessClientError('connection_closed', 'Connection closed during handshake')
      }
      this.pendingConnection = null
      this.connection = conn
      this.welcomeWaiter = null
    })()
    this.connectPromise = promise
    try {
      await promise
    } finally {
      if (this.connectPromise === promise) this.connectPromise = null
    }
  }

  private sendMessage(message: AccessClientMessage): void {
    if (!this.connection || this._state !== 'connected') {
      throw new AccessClientError('not_connected', 'Access client is not connected')
    }
    this.connection.send(`${JSON.stringify(message)}\n`)
  }

  private handleData(chunk: string): void {
    this.buffer += chunk
    let index = this.buffer.indexOf('\n')
    while (index >= 0) {
      const line = this.buffer.slice(0, index).replace(/\r$/, '')
      this.buffer = this.buffer.slice(index + 1)
      if (line.length > 0) this.handleLine(line)
      index = this.buffer.indexOf('\n')
    }
    if (this.buffer.length > MAX_BUFFER_CHARS) {
      this.emitError(new AccessClientError('message_too_large', 'Incoming message too large'))
      this.dropConnection()
    }
  }

  private handleLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      this.emitError(new AccessClientError('invalid_json', 'Server sent invalid JSON'))
      this.dropConnection()
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.emitError(new AccessClientError('invalid_message', 'Server sent a non-object message'))
      return
    }
    this.handleMessage(parsed as AccessServerMessage)
  }

  private handleMessage(message: AccessServerMessage): void {
    switch (message.kind) {
      case 'welcome': {
        const waiter = this.welcomeWaiter
        if (waiter) {
          this.welcomeWaiter = null
          waiter.resolve(message)
        }
        return
      }
      case 'pong': {
        const waiter = this.pongWaiters.get(message.id)
        if (waiter) {
          this.pongWaiters.delete(message.id)
          waiter.resolve()
        }
        return
      }
      case 'protocol_error': {
        const error = new AccessClientError(
          message.error.code,
          message.error.message,
          message.error.details,
        )
        if (this.welcomeWaiter) {
          const waiter = this.welcomeWaiter
          this.welcomeWaiter = null
          waiter.reject(error)
          return
        }
        const details = message.error.details
        if (details && typeof details === 'object' && 'subscriptionId' in details) {
          const subscriptionId = (details as { subscriptionId?: unknown }).subscriptionId
          if (typeof subscriptionId === 'string') {
            const sub = this.subscriptions.get(subscriptionId)
            if (sub) {
              sub.active = false
              this.subscriptions.delete(subscriptionId)
              for (const waiter of sub.waiters.splice(0)) {
                clearTimeout(waiter.timer)
                waiter.reject(error)
              }
            }
          }
        }
        this.emitError(error)
        return
      }
      case 'event': {
        const sub = this.subscriptions.get(message.subscriptionId)
        if (!sub?.active) return
        const event = message.event
        if (event.seq <= sub.lastSeq) return
        sub.lastSeq = event.seq
        this.getSessionCache(event.sessionId).apply(event)
        sub.onEvent?.(event)
        return
      }
      case 'subscribed': {
        const sub = this.subscriptions.get(message.subscriptionId)
        if (!sub) return
        if (message.lastSeq > sub.lastSeq) sub.lastSeq = message.lastSeq
        sub.everAcked = true
        for (const waiter of sub.waiters.splice(0)) {
          clearTimeout(waiter.timer)
          waiter.resolve()
        }
        sub.onSubscribed?.({
          subscriptionId: sub.subscriptionId,
          sessionId: sub.sessionId,
          terminalId: sub.terminalId,
          lastSeq: sub.lastSeq,
        })
        return
      }
      case 'terminal_output': {
        const sub = this.subscriptions.get(message.subscriptionId)
        if (!sub?.active || sub.kind !== 'terminal') return
        if (message.seq <= sub.lastSeq) return
        sub.lastSeq = message.seq
        sub.onOutput?.({ seq: message.seq, data: message.data })
        return
      }
      case 'terminal_subscribed': {
        const sub = this.subscriptions.get(message.subscriptionId)
        if (!sub) return
        if (message.lastSeq > sub.lastSeq) sub.lastSeq = message.lastSeq
        sub.everAcked = true
        for (const waiter of sub.waiters.splice(0)) {
          clearTimeout(waiter.timer)
          waiter.resolve()
        }
        sub.onSubscribed?.({
          subscriptionId: sub.subscriptionId,
          sessionId: sub.sessionId,
          terminalId: sub.terminalId,
          lastSeq: sub.lastSeq,
        })
        return
      }
      default: {
        if ('id' in message && typeof message.id === 'string' && 'ok' in message) {
          const response = message as AccessResponse
          const pending = this.pendingRequests.get(response.id)
          if (!pending) return
          this.pendingRequests.delete(response.id)
          clearTimeout(pending.timer)
          if (response.ok) pending.resolve(response.result)
          else {
            pending.reject(
              new AccessClientError(
                response.error.code,
                response.error.message,
                response.error.details,
              ),
            )
          }
        }
        return
      }
    }
  }

  private handleConnectionLost(conn: AccessTransportConnection): void {
    if (this.connection !== conn && this.pendingConnection !== conn) return
    const wasActive = this.connection === conn
    if (this.connection === conn) this.connection = null
    if (this.pendingConnection === conn) this.pendingConnection = null
    if (this.welcomeWaiter) {
      const waiter = this.welcomeWaiter
      this.welcomeWaiter = null
      waiter.reject(
        new AccessClientError('connection_closed', 'Connection closed during handshake'),
      )
    }
    if (!wasActive) return
    const closedError = new AccessClientError(
      'connection_closed',
      'Connection closed before response',
    )
    this.rejectPending(closedError)
    for (const sub of [...this.subscriptions.values()]) {
      if (sub.waiters.length === 0) continue
      for (const waiter of sub.waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(closedError)
      }
      if (!sub.everAcked) {
        sub.active = false
        this.subscriptions.delete(sub.subscriptionId)
      }
    }
    if (this.closedByUser) {
      this.setState('closed')
      return
    }
    if (this.options.autoReconnect && this.hasConnectedOnce) {
      this.setState('reconnecting')
      this.scheduleReconnect()
    } else {
      this.setState('disconnected')
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer) return
    const attempt = this.reconnectAttempt
    this.reconnectAttempt += 1
    const base = this.options.reconnectDelayMs
    const max = this.options.maxReconnectDelayMs
    const delay = Math.min(max, base * 2 ** Math.min(attempt, 6))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.closedByUser || this._state === 'connected') return
      void (async () => {
        try {
          await this.establish()
          if (this.closedByUser) return
          this.reconnectAttempt = 0
          this.setState('connected')
          this.resubscribeAll()
        } catch {
          if (this.closedByUser) return
          if (this._state !== 'reconnecting') this.setState('reconnecting')
          this.scheduleReconnect()
        }
      })()
    }, delay)
  }

  private resubscribeAll(): void {
    if (!this.connection || this._state !== 'connected') return
    for (const sub of this.subscriptions.values()) {
      if (!sub.active) continue
      try {
        if (sub.kind === 'terminal') {
          this.sendMessage({
            kind: 'terminal_subscribe',
            subscriptionId: sub.subscriptionId,
            terminalId: sub.terminalId,
            fromSeq: sub.lastSeq,
          })
        } else {
          this.sendMessage({
            kind: 'subscribe',
            subscriptionId: sub.subscriptionId,
            sessionId: sub.sessionId,
            fromSeq: sub.lastSeq,
          })
        }
      } catch {
        // connection dropped again; reconnect loop will resubscribe later
      }
    }
  }

  private rejectPending(error: AccessClientError): void {
    for (const [id, pending] of this.pendingRequests) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pendingRequests.delete(id)
    }
    for (const [id, waiter] of this.pongWaiters) {
      waiter.reject(error)
      this.pongWaiters.delete(id)
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private setState(state: AccessClientState, error?: AccessClientError): void {
    if (this._state === state) return
    this._state = state
    for (const listener of this.stateListeners) {
      try {
        listener(state, error)
      } catch {
        // listener errors must not break the client state machine
      }
    }
  }

  private emitError(error: AccessClientError): void {
    for (const listener of this.errorListeners) {
      try {
        listener(error)
      } catch {
        // ignore listener failures
      }
    }
  }
}
