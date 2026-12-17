import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { PROTOCOL_VERSION } from '@inkbridge/protocol'
import { type WebSocket, WebSocketServer } from 'ws'

export interface WebGatewayOptions {
  /** Unix socket / named pipe path of the AccessServer to bridge to. */
  accessSocketPath: string
  /** Local launch token served to same-origin loopback pages via /client-config.json. */
  authToken: string
  /** Directory containing the built Web client (apps/web/dist). Optional in tests. */
  staticDir?: string
  /** Bind address; defaults to 127.0.0.1 (loopback only). */
  host?: string
  /** TCP port; 0 picks an ephemeral port. */
  port?: number
}

export interface WebGatewayInfo {
  host: string
  port: number
  /** HTTP URL for the Web client. */
  url: string
  /** WebSocket URL for the access transport. */
  wsUrl: string
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://127.0.0.1:* ws://localhost:*"

/**
 * Inc 5 local Web gateway (M1 trusted loopback only): serves the built Web client over HTTP on
 * 127.0.0.1 and bridges browser WebSocket connections at /access to the local AccessServer
 * Unix socket (NDJSON frames unchanged; token handshake is still enforced by AccessServer).
 * Remote E2EE access will be built on the M3 transport (ADR-0009), replacing this loopback path.
 */
export class WebGateway {
  private readonly options: WebGatewayOptions
  private readonly server: http.Server
  private readonly wss: WebSocketServer
  private readonly sockets = new Set<net.Socket>()
  private readonly webSockets = new Set<WebSocket>()
  private boundPort = 0

  private constructor(options: WebGatewayOptions) {
    this.options = options
    this.wss = new WebSocketServer({ noServer: true, perMessageDeflate: false })
    this.server = http.createServer((req, res) => this.handleRequest(req, res))
    this.server.on('upgrade', (req, socket, head) =>
      this.handleUpgrade(req, socket as net.Socket, head),
    )
  }

  static async start(options: WebGatewayOptions): Promise<WebGateway> {
    const gateway = new WebGateway(options)
    const host = options.host ?? '127.0.0.1'
    const port = options.port ?? 0
    await new Promise<void>((resolve, reject) => {
      gateway.server.once('error', reject)
      gateway.server.listen(port, host, () => {
        gateway.server.off('error', reject)
        const address = gateway.server.address()
        if (address && typeof address === 'object') gateway.boundPort = address.port
        resolve()
      })
    })
    return gateway
  }

  info(): WebGatewayInfo {
    const host = this.options.host ?? '127.0.0.1'
    return {
      host,
      port: this.boundPort,
      url: `http://${host}:${this.boundPort}/`,
      wsUrl: `ws://${host}:${this.boundPort}/access`,
    }
  }

  async close(): Promise<void> {
    for (const ws of this.webSockets) {
      try {
        ws.terminate()
      } catch {
        // ignore
      }
    }
    this.webSockets.clear()
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    this.wss.close()
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections?.()
    })
  }

  private isAllowedHost(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false
    const host = this.options.host ?? '127.0.0.1'
    const port = this.boundPort
    const allowed = new Set([`${host}:${port}`, `localhost:${port}`, `[::1]:${port}`])
    return allowed.has(hostHeader)
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    // Reject unexpected Host headers (DNS rebinding protection for the loopback gateway).
    if (!this.isAllowedHost(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden host')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' })
      res.end()
      return
    }
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    if (pathname === '/client-config.json') {
      const body = JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        authToken: this.options.authToken,
        wsPath: '/access',
      })
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(req.method === 'HEAD' ? undefined : body)
      return
    }
    const staticDir = this.options.staticDir
    if (!staticDir) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Inkbridge web client assets are not configured (staticDir missing).')
      return
    }
    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    const safeRelative = path.posix.normalize(relativePath)
    if (safeRelative.startsWith('..') || path.isAbsolute(safeRelative)) {
      res.writeHead(403)
      res.end()
      return
    }
    const root = path.resolve(staticDir)
    const filePath = path.resolve(root, safeRelative)
    if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
      res.writeHead(403)
      res.end()
      return
    }
    let data: Buffer
    try {
      data = fs.readFileSync(filePath)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not found')
      return
    }
    const ext = path.extname(filePath).toLowerCase()
    const headers: Record<string, string> = {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }
    if (ext === '.html') headers['Content-Security-Policy'] = CSP
    if (safeRelative.startsWith('assets/')) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable'
    } else {
      headers['Cache-Control'] = 'no-cache'
    }
    res.writeHead(200, headers)
    res.end(req.method === 'HEAD' ? undefined : data)
  }

  private handleUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer): void {
    let pathname = ''
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      socket.destroy()
      return
    }
    if (pathname !== '/access' || !this.isAllowedHost(req.headers.host)) {
      socket.destroy()
      return
    }
    const origin = req.headers.origin
    if (origin) {
      try {
        const originHost = new URL(origin).host
        if (!this.isAllowedHost(originHost)) {
          socket.destroy()
          return
        }
      } catch {
        socket.destroy()
        return
      }
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.bridgeWebSocket(ws)
    })
  }

  private bridgeWebSocket(ws: WebSocket): void {
    this.webSockets.add(ws)
    const upstream = net.createConnection(this.options.accessSocketPath)
    this.sockets.add(upstream)
    upstream.setEncoding('utf8')
    let closed = false
    const closeBoth = (): void => {
      if (closed) return
      closed = true
      this.webSockets.delete(ws)
      this.sockets.delete(upstream)
      try {
        ws.close()
      } catch {
        // ignore
      }
      upstream.destroy()
    }
    upstream.on('connect', () => {
      // upstream ready
    })
    upstream.on('data', (chunk: string) => {
      if (ws.readyState === 1) ws.send(chunk)
    })
    upstream.on('close', () => closeBoth())
    upstream.on('error', () => closeBoth())
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data))
      if (!upstream.destroyed) upstream.write(buf)
    })
    ws.on('close', () => closeBoth())
    ws.on('error', () => closeBoth())
  }
}
