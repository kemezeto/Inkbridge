import path from 'node:path'
import { LocalSocketTransport } from '@inkbridge/access'
import { AccessClient } from '@inkbridge/client-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, waitFor } from '../contract/acp/helpers'

let env: ContractEnv | undefined
let client: AccessClient | undefined

afterEach(async () => {
  if (client) {
    await client.close().catch(() => {})
    client = undefined
  }
  if (env) {
    await env.cleanup()
    env = undefined
  }
})

describe('terminal access methods and streaming subscriptions', () => {
  it('creates a PTY terminal, streams output, accepts input/resize and closes', async () => {
    env = await createContractHost()
    const socketPath = path.join(env.dir, 'terminal-access.sock')
    const { authToken } = await env.host.startAccessServer({ socketPath, authToken: 'term-token' })
    client = new AccessClient({
      transport: new LocalSocketTransport(socketPath),
      authToken,
      autoReconnect: false,
    })
    await client.connect()
    const activeClient = client

    expect(await activeClient.request('terminal.list')).toEqual([])
    const created = await activeClient.request<{
      terminal: { id: string; command: string; running: boolean }
      lastSeq: number
    }>('terminal.create', { cols: 80, rows: 24 })
    const terminalId = created.terminal.id
    expect(created.terminal.running).toBe(true)
    expect(created.lastSeq).toBe(0)

    const chunks: Array<{ seq: number; data: string }> = []
    const subscription = await activeClient.subscribeTerminal(terminalId, {
      fromSeq: 0,
      onOutput: (chunk) => chunks.push(chunk),
    })
    expect(subscription.lastSeq).toBe(0)

    await activeClient.request('terminal.write', {
      terminalId,
      data: 'echo terminal-access-$((1+41))\n',
    })
    await waitFor(
      async () =>
        chunks
          .map((c) => c.data)
          .join('')
          .includes('terminal-access-42'),
      'terminal output chunk',
    )
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.map((c) => c.seq)).toEqual(chunks.map((_, i) => i + 1))
    expect(subscription.lastSeq).toBe(chunks.at(-1)?.seq)

    await activeClient.request('terminal.resize', { terminalId, cols: 100, rows: 30 })
    const list =
      await activeClient.request<Array<{ id: string; cols: number; rows: number }>>('terminal.list')
    expect(list.find((t) => t.id === terminalId)).toMatchObject({ cols: 100, rows: 30 })

    const output = await activeClient.request<{
      chunks: Array<{ seq: number; data: string }>
      cursor: number
      running: boolean
    }>('terminal.output', { terminalId, afterSeq: 0 })
    expect(output.chunks.map((c) => c.data).join('')).toContain('terminal-access-42')
    expect(output.running).toBe(true)

    subscription.unsubscribe()
    const countAfterUnsub = chunks.length
    await activeClient.request('terminal.write', { terminalId, data: 'echo after-unsub\n' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(chunks.length).toBe(countAfterUnsub)

    const closed = await activeClient.request<{ closed: boolean }>('terminal.close', { terminalId })
    expect(closed.closed).toBe(true)
    const remaining = await activeClient.request<Array<{ id: string }>>('terminal.list')
    expect(remaining.map((t) => t.id)).not.toContain(terminalId)

    await expect(activeClient.subscribeTerminal(terminalId, { fromSeq: 0 })).rejects.toMatchObject({
      code: 'terminal_not_found',
    })
  }, 15_000)
})
