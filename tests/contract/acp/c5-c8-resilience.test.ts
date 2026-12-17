import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, sleep, waitFor, waitForEvent } from './helpers'

let env: ContractEnv | undefined

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
})

describe('ACP contract C-5..C-8: cancellation, compatibility, errors and crash isolation', () => {
  it('C-5 cancel: session/cancel stops the turn with stopReason cancelled and no further output', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[slow]')
    await waitForEvent(
      env.host,
      sessionId,
      (event) =>
        event.type === 'message.delta' && (event.payload as { text?: string }).text === 'partial ',
    )
    await env.host.cancel(sessionId)
    const result = await promptPromise
    expect(result.stopReason).toBe('cancelled')

    const events = await env.host.store.readAll(sessionId)
    const deltas = events
      .filter((e) => e.type === 'message.delta')
      .map((e) => (e.payload as { text: string }).text)
    expect(deltas).toEqual(['partial '])
    const turnEnd = events.find((e) => e.type === 'turn.completed')
    expect(turnEnd?.payload).toMatchObject({ stopReason: 'cancelled' })
    const projection = await env.host.getProjection(sessionId)
    expect(projection.state).toBe('idle')
    expect(projection.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'partial ',
      completed: true,
    })

    // the session remains usable after cancellation
    const next = await env.host.prompt(sessionId, 'after cancel')
    expect(next.stopReason).toBe('end_turn')
    expect((await env.host.getProjection(sessionId)).messages.at(-1)?.text).toBe(
      'Echo: after cancel',
    )
  })

  it('C-6 unknown notifications and extension metadata are ignored without breaking the stream', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const result = await env.host.prompt(sessionId, '[unknown]')
    expect(result.stopReason).toBe('end_turn')
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'still-alive',
      completed: true,
    })
    expect(projection.state).toBe('idle')

    const again = await env.host.prompt(sessionId, 'still works')
    expect(again.stopReason).toBe('end_turn')
    expect((await env.host.getProjection(sessionId)).messages.at(-1)?.text).toBe(
      'Echo: still works',
    )
  })

  it('C-7 malformed agent output fails initialization cleanly without crashing the host', async () => {
    env = await createContractHost({
      agent: {
        command: process.execPath,
        args: [
          '-e',
          "process.stdout.write('this is not json-rpc\\n'); setTimeout(() => process.exit(1), 30)",
        ],
      },
    })
    await expect(env.host.startSession()).rejects.toThrow()
    const sessions = await env.host.store.listSessions()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.state).toBe('failed')
    // host storage still healthy after the failure
    expect(env.host.store.integrityCheck()).toBe('ok')
  })

  it('C-7 agent JSON-RPC error responses reject the prompt and mark the session failed', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    await expect(env.host.prompt(sessionId, '[error]')).rejects.toThrow(/simulated agent error/)
    const session = await env.host.getSession(sessionId)
    expect(session.state).toBe('failed')
    expect(env.host.listPendingPermissions(sessionId)).toEqual([])
  })

  it('C-8 agent crash mid-turn fails only that session; a new session works', async () => {
    env = await createContractHost()
    const first = await env.host.startSession({ title: 'crash-victim' })
    await expect(env.host.prompt(first.record.id, '[crash]')).rejects.toThrow()
    await waitFor(async () => {
      const session = await env.host.getSession(first.record.id)
      return session.state === 'failed' ? session : null
    }, 'failed state for crashed session')

    const second = await env.host.startSession({ title: 'healthy' })
    const result = await env.host.prompt(second.record.id, 'hello again')
    expect(result.stopReason).toBe('end_turn')
    const projection = await env.host.getProjection(second.record.id)
    expect(projection.messages.at(-1)?.text).toBe('Echo: hello again')
    expect((await env.host.getSession(first.record.id)).state).toBe('failed')
    expect((await env.host.getSession(second.record.id)).state).toBe('idle')
    await sleep(10)
  }, 20_000)
})
