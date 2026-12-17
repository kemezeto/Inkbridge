import type { AccessTransport, AccessTransportConnection } from '@inkbridge/protocol'

export interface WebSocketLike {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: string, listener: (event: unknown) => void): void
  removeEventListener(type: string, listener: (event: unknown) => void): void
}

export type WebSocketFactory = (url: string) => WebSocketLike

const WS_OPEN = 1

function defaultWebSocketFactory(url: string): WebSocketLike {
  const Impl = (globalThis as { WebSocket?: new (url: string) => WebSocketLike }).WebSocket
  if (!Impl) throw new Error('WebSocket is not available in this environment')
  return new Impl(url)
}

/**
 * Browser-compatible WebSocket transport implementing the access transport interface.
 * Uses the global WebSocket (browsers, jsdom, Node >= 22) or an injected factory.
 */
export class WebSocketTransport implements AccessTransport {
  private readonly url: string
  private readonly factory: WebSocketFactory

  constructor(url: string, factory?: WebSocketFactory) {
    this.url = url
    this.factory = factory ?? defaultWebSocketFactory
  }

  connect(): Promise<AccessTransportConnection> {
    return new Promise((resolve, reject) => {
      let ws: WebSocketLike
      try {
        ws = this.factory(this.url)
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      let settled = false
      const onOpen = (): void => {
        if (settled) return
        settled = true
        ws.removeEventListener('error', onInitialError)
        resolve({
          send: (data: string) => {
            if (ws.readyState === WS_OPEN) ws.send(data)
          },
          close: () => {
            try {
              ws.close()
            } catch {
              // ignore
            }
          },
          onData: (listener) => {
            ws.addEventListener('message', (event) => {
              const data = (event as { data?: unknown }).data
              if (typeof data === 'string') listener(data)
              else if (data instanceof ArrayBuffer) listener(new TextDecoder().decode(data))
            })
          },
          onClose: (listener) => {
            ws.addEventListener('close', () => listener())
          },
          onError: (listener) => {
            ws.addEventListener('error', () => listener(new Error('WebSocket transport error')))
          },
        })
      }
      const onInitialError = (): void => {
        if (settled) return
        settled = true
        ws.removeEventListener('open', onOpen)
        reject(new Error(`WebSocket connection failed: ${this.url}`))
      }
      ws.addEventListener('open', onOpen)
      ws.addEventListener('error', onInitialError)
    })
  }
}
