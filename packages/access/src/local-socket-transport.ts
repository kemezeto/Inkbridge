import net from 'node:net'
import type { AccessTransport, AccessTransportConnection } from '@inkbridge/protocol'

/**
 * Node local-socket transport for the access protocol (Unix domain socket or Windows named pipe).
 * Delivers UTF-8 decoded string chunks; framing (NDJSON) is handled by the client SDK.
 */
export class LocalSocketTransport implements AccessTransport {
  private readonly socketPath: string

  constructor(socketPath: string) {
    this.socketPath = socketPath
  }

  connect(): Promise<AccessTransportConnection> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath)
      socket.setNoDelay(true)
      socket.setEncoding('utf8')
      let settled = false
      const onConnect = (): void => {
        if (settled) return
        settled = true
        socket.off('error', onConnectError)
        // Ensure later errors are observed via listeners rather than crashing the process.
        socket.on('error', () => {})
        resolve({
          send: (data) => {
            if (!socket.destroyed) socket.write(data)
          },
          close: () => {
            socket.destroy()
          },
          onData: (listener) => {
            socket.on('data', (chunk: string) => listener(chunk))
          },
          onClose: (listener) => {
            socket.on('close', listener)
          },
          onError: (listener) => {
            socket.on('error', listener)
          },
        })
      }
      const onConnectError = (error: Error): void => {
        if (settled) return
        settled = true
        reject(error)
      }
      socket.once('connect', onConnect)
      socket.once('error', onConnectError)
    })
  }
}
