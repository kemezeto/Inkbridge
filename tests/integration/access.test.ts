import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { LocalSocketTransport } from '@inkbridge/access'
import { AccessClient, AccessClientError } from '@inkbridge/client-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, sleep, waitFor } from '../contract/acp/helpers'

let env: ContractEnv | undefined
const clients: AccessClient[] = []
const extraDirs: string[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => {})
  }
  if (env) {
    await env.cleanup()
    env = undefined
  }
  for (const dir of extraDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeSocketPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-access-'))
  extraDirs.push(dir)
  return path.join(dir, 'run', 'host.sock')
}

async function connectClient(
  socketPath: string,
  authToken: string,
  options: {
    autoReconnect?: boolean
    reconnectDelayMs?: number
    maxReconnectDelayMs?: number
  } = {},
): Promise<AccessClient> {
  const client = new AccessClient({
    transport: new LocalSocketTransport(socketPath),
    authToken,
    clientInfo: { name: 'integration-test', version: '0.0.0' },
    autoReconnect: options.autoReconnect ?? false,
    ...(options.reconnectDelayMs !== undefined
      ? { reconnectDelayMs: options.reconnectDelayMs }
      : {}),
    ...(options.maxReconnectDelayMs !== undefined
      ? { maxReconnectDelayMs: options.maxReconnectDelayMs }
      : {}),
  })
  clients.push(client)
  await client.connect()
  return client
}

describe('local access layer and client SDK', () => {
  it('uses a permission-restricted local socket, requires handshake token, and dispatches requests', async () => {
    env = await createContractHost()
    const socketPath = makeSocketPath()
    const access = await env.host.startAccessServer({ socketPath, authToken: 'local-secret' })
    expect(access).toEqual({ socketPath, authToken: 'local-secret' })
    const stat = fs.statSync(socketPath)
    expect(stat.isSocket()).toBe(true)
    expect(stat.mode & 0o077).toBe(0)

    // wrong token is rejected during handshake
    const badClient = new AccessClient({
      transport: new LocalSocketTransport(socketPath),
      authToken: 'wrong-token',
      autoReconnect: false,
    })
    clients.push(badClient)
    await expect(badClient.connect()).rejects.toMatchObject({ code: 'unauthorized' })

    // a non-hello first frame gets a protocol error and disconnect
    const rawMessage = await new Promise<string>((resolve, reject) => {
      const socket = net.createConnection(socketPath)
      let data = ''
      socket.setEncoding('utf8')
      socket.on('connect', () => socket.write('{"kind":"ping","id":"x"}\n'))
      socket.on('data', (chunk: string) => {
        data += chunk
      })
      socket.on('close', () => resolve(data))
      socket.on('error', reject)
    })
    expect(rawMessage).toContain('"code":"handshake_required"')

    const client = await connectClient(socketPath, 'local-secret')
    expect(client.state).toBe('connected')
    await expect(client.ping()).resolves.toBeUndefined()
    const info = await client.request<{
      name: string
      protocolVersion: number
      workspaceRoot: string
    }>('host.info')
    expect(info).toMatchObject({
      name: 'inkbridge-host',
      protocolVersion: 1,
      workspaceRoot: env.workspaceRoot,
    })
    await expect(client.request('no.such.method')).rejects.toMatchObject({
      code: 'method_not_found',
    })
    await expect(client.request('session.get', {})).rejects.toBeInstanceOf(AccessClientError)
    await expect(client.request('session.get', {})).rejects.toMatchObject({
      code: 'invalid_params',
    })
  })

  it('serves requests with idempotency keys and multiplexes permission approval while prompting', async () => {
    env = await createContractHost()
    const { socketPath, authToken } = await env.host.startAccessServer({
      socketPath: makeSocketPath(),
      authToken: 'token-2',
    })
    const client = await connectClient(socketPath, authToken)

    const started = await client.request<{ session: { id: string; state: string } }>(
      'session.start',
      { title: 'via-ipc' },
      { idempotencyKey: 'start-1' },
    )
    expect(started.session.state).toBe('idle')
    const duplicate = await client.request<{ session: { id: string } }>(
      'session.start',
      { title: 'via-ipc' },
      { idempotencyKey: 'start-1' },
    )
    expect(duplicate.session.id).toBe(started.session.id)
    expect(await env.host.store.listSessions()).toHaveLength(1)
    const sessionId = started.session.id

    const events = await client.request<Array<{ seq: number }>>('session.events', { sessionId })
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3])

    // prompt requiring permission: while prompt request is pending, list and resolve via IPC
    const promptPromise = client.request<{ stopReason: string }>('session.prompt', {
      sessionId,
      text: '[permission:write]',
    })
    const pending = await waitFor(async () => {
      const list = await client.request<Array<{ requestId: string; policyRequest: unknown }>>(
        'permission.list',
        { sessionId },
      )
      return list[0]
    }, 'pending permission via IPC')
    expect(pending.policyRequest).toMatchObject({ kind: 'file.write', path: 'src/new.txt' })
    const resolution = await client.request<{ decision: string }>('permission.resolve', {
      requestId: pending.requestId,
      decision: 'allow_once',
    })
    expect(resolution.decision).toBe('allow_once')
    const result = await promptPromise
    expect(result.stopReason).toBe('end_turn')

    const got = await client.request<{
      session: { state: string }
      projection: { messages: Array<{ role: string; text: string }> }
    }>('session.get', { sessionId })
    expect(got.session.state).toBe('idle')
    expect(got.projection.messages.at(-1)?.text).toBe('write-allowed')
    const pendingAfter = await client.request('permission.list', {})
    expect(pendingAfter).toEqual([])
  })

  it('replays subscriptions to multiple clients consistently and honours unsubscribe', async () => {
    env = await createContractHost()
    const { socketPath, authToken } = await env.host.startAccessServer({
      socketPath: makeSocketPath(),
      authToken: 'token-3',
    })
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const clientA = await connectClient(socketPath, authToken)
    const clientB = await connectClient(socketPath, authToken)
    const gotA: number[] = []
    const gotB: number[] = []
    const subA = await clientA.subscribe(sessionId, {
      fromSeq: 0,
      onEvent: (event) => gotA.push(event.seq),
    })
    const subB = await clientB.subscribe(sessionId, {
      fromSeq: 0,
      onEvent: (event) => gotB.push(event.seq),
    })
    expect(subB.lastSeq).toBe(3)
    expect(gotA).toEqual([1, 2, 3])
    expect(gotB).toEqual([1, 2, 3])
    expect(subA.lastSeq).toBe(3)

    await env.host.engine.appendEvents(
      sessionId,
      Array.from({ length: 5 }, (_, i) => ({
        type: 'message.delta',
        payload: { text: `live-${i}` },
      })),
    )
    await waitFor(async () => gotA.length === 8 && gotB.length === 8, 'live events on both clients')
    expect(gotA).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(gotB).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(subA.lastSeq).toBe(8)
    expect(
      clientA
        .getSessionCache(sessionId)
        .getEvents()
        .map((e) => e.seq),
    ).toEqual(gotA)
    expect(clientA.getSessionCache(sessionId).hasGap()).toBe(false)

    // unsubscribe A; only B keeps receiving
    subA.unsubscribe()
    expect(subA.active).toBe(false)
    await env.host.engine.appendEvents(sessionId, [
      { type: 'message.delta', payload: { text: 'after-unsub' } },
    ])
    await waitFor(async () => gotB.length === 9, 'event on remaining subscriber')
    await sleep(50)
    expect(gotA).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(gotB).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])

    // subscribe without fromSeq receives only future events
    const future: number[] = []
    const subC = await clientB.subscribe(sessionId, { onEvent: (event) => future.push(event.seq) })
    expect(subC.lastSeq).toBe(9)
    await env.host.engine.appendEvents(sessionId, [
      { type: 'message.delta', payload: { text: 'future-only' } },
    ])
    await waitFor(async () => future.length === 1, 'future-only event')
    expect(future).toEqual([10])
    // subscribing to a missing session is rejected
    await expect(clientB.subscribe('missing-session', { fromSeq: 0 })).rejects.toMatchObject({
      code: 'session_not_found',
    })
  })

  it('reconnects automatically and catches up 10,000 missed events without loss or duplicates', async () => {
    env = await createContractHost()
    const { socketPath, authToken } = await env.host.startAccessServer({
      socketPath: makeSocketPath(),
      authToken: 'token-4',
    })
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const client = await connectClient(socketPath, authToken, {
      autoReconnect: true,
      reconnectDelayMs: 20,
      maxReconnectDelayMs: 100,
    })
    const states: string[] = []
    client.onStateChange((state) => states.push(state))
    const received: number[] = []
    let subscribedCount = 0
    const sub = await client.subscribe(sessionId, {
      fromSeq: 0,
      onEvent: (event) => received.push(event.seq),
      onSubscribed: () => {
        subscribedCount += 1
      },
    })
    expect(received).toEqual([1, 2, 3])
    expect(sub.lastSeq).toBe(3)

    // simulate transport loss, then append 10,000 events while disconnected
    client.dropConnection()
    expect(client.state).toBe('reconnecting')

    const missed = 10_000
    for (let offset = 0; offset < missed; offset += 500) {
      const drafts = Array.from({ length: 500 }, (_, i) => ({
        type: 'message.delta',
        payload: { text: `n-${offset + i}` },
      }))
      await env.host.engine.appendEvents(sessionId, drafts)
    }

    await waitFor(
      async () =>
        client.state === 'connected' &&
        received.length === 3 + missed &&
        subscribedCount >= 2 &&
        sub.lastSeq === 3 + missed,
      'reconnect and 10,000-event catch-up',
      20_000,
    )
    expect(received.length).toBe(3 + missed)
    expect(received[0]).toBe(1)
    expect(received.at(-1)).toBe(3 + missed)
    for (let i = 0; i < received.length; i += 1) {
      expect(received[i]).toBe(i + 1)
    }
    const cache = client.getSessionCache(sessionId)
    expect(cache.size).toBe(3 + missed)
    expect(cache.lastSeq).toBe(3 + missed)
    expect(cache.hasGap()).toBe(false)
    expect(cache.missingSequences()).toEqual([])
    expect(states).toContain('reconnecting')
    expect(states.at(-1)).toBe('connected')
    expect(sub.active).toBe(true)
  }, 30_000)

  it('opens no TCP listeners when serving local IPC (Linux /proc check)', async () => {
    if (process.platform !== 'linux') return
    env = await createContractHost()
    const { socketPath, authToken } = await env.host.startAccessServer({
      socketPath: makeSocketPath(),
      authToken: 'token-5',
    })
    const client = await connectClient(socketPath, authToken)
    await client.request('host.info')

    const tcpListeningInodes = new Set<string>()
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
      try {
        const lines = fs.readFileSync(file, 'utf8').trim().split('\n').slice(1)
        for (const line of lines) {
          const fields = line.trim().split(/\s+/)
          const state = fields[3]
          const inode = fields[9]
          if (state === '0A' && inode && inode !== '0') tcpListeningInodes.add(inode)
        }
      } catch {
        // /proc file unavailable
      }
    }
    const ownSocketInodes = new Set<string>()
    for (const fd of fs.readdirSync('/proc/self/fd')) {
      try {
        const target = fs.readlinkSync(`/proc/self/fd/${fd}`)
        const match = /^socket:\[(\d+)\]$/.exec(target)
        if (match?.[1]) ownSocketInodes.add(match[1])
      } catch {
        // fd closed while iterating
      }
    }
    const ownTcpListeners = [...ownSocketInodes].filter((inode) => tcpListeningInodes.has(inode))
    expect(ownTcpListeners).toEqual([])
  })
})
