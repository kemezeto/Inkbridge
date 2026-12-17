import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { AccessClient, WebSocketTransport } from '@inkbridge/client-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, waitFor } from '../contract/acp/helpers'

let env: ContractEnv | undefined
const dirs: string[] = []

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('loopback Web gateway (Inc 5)', () => {
  it('serves the web client with config/CSP, blocks traversal, and bridges WebSocket access', async () => {
    env = await createContractHost()
    const staticDir = makeTempDir('inkbridge-web-dist-')
    fs.writeFileSync(
      path.join(staticDir, 'index.html'),
      '<!doctype html><html><body>Inkbridge</body></html>',
    )
    fs.mkdirSync(path.join(staticDir, 'assets'))
    fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log("ok")')

    const socketPath = path.join(makeTempDir('inkbridge-gw-'), 'host.sock')
    await env.host.startAccessServer({ socketPath, authToken: 'gw-secret' })
    const info = await env.host.startWebGateway({ port: 0, host: '127.0.0.1', staticDir })
    expect(info.host).toBe('127.0.0.1')
    expect(info.port).toBeGreaterThan(0)
    expect(info.url).toBe(`http://127.0.0.1:${info.port}/`)
    expect(info.wsUrl).toBe(`ws://127.0.0.1:${info.port}/access`)

    const configResponse = await fetch(`${info.url}client-config.json`)
    expect(configResponse.status).toBe(200)
    expect(await configResponse.json()).toEqual({
      protocolVersion: 1,
      authToken: 'gw-secret',
      wsPath: '/access',
    })

    const page = await fetch(info.url)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(page.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await page.text()).toContain('Inkbridge')

    const asset = await fetch(`${info.url}assets/app.js`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-type')).toContain('javascript')
    expect(await asset.text()).toContain('console.log')

    const traversal = await fetch(`${info.url}%2e%2e/%2e%2e/etc/passwd`)
    expect([403, 404]).toContain(traversal.status)
    const missing = await fetch(`${info.url}missing.txt`)
    expect(missing.status).toBe(404)
    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: info.port,
          path: '/client-config.json',
          method: 'GET',
          headers: { Host: 'evil.example' },
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        },
      )
      req.on('error', reject)
      req.end()
    })
    expect(badHostStatus).toBe(403)

    // Browser-style transport: WebSocket bridge to the AccessServer + token handshake
    const client = new AccessClient({
      transport: new WebSocketTransport(info.wsUrl),
      authToken: 'gw-secret',
      clientInfo: { name: 'web-gateway-test', version: '0.0.0' },
      autoReconnect: false,
    })
    try {
      await client.connect()
      const hostInfo = await client.request<{ name: string; protocolVersion: number }>('host.info')
      expect(hostInfo).toMatchObject({ name: 'inkbridge-host', protocolVersion: 1 })

      const started = await env.host.startSession()
      const sessionId = started.record.id
      const received: number[] = []
      await client.subscribe(sessionId, {
        fromSeq: 0,
        onEvent: (event) => received.push(event.seq),
      })
      expect(received).toEqual([1, 2, 3])
      await env.host.engine.appendEvents(sessionId, [
        { type: 'message.delta', payload: { text: 'over-websocket' } },
      ])
      await waitFor(async () => received.length === 4, 'event over websocket gateway')
      expect(received).toEqual([1, 2, 3, 4])
    } finally {
      await client.close()
    }

    // wrong token over websocket is rejected by the AccessServer handshake
    const badClient = new AccessClient({
      transport: new WebSocketTransport(info.wsUrl),
      authToken: 'wrong',
      autoReconnect: false,
    })
    await expect(badClient.connect()).rejects.toMatchObject({ code: 'unauthorized' })
    await badClient.close()
  })
})
