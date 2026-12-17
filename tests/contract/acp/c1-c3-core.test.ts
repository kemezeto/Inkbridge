import { afterEach, describe, expect, it } from 'vitest'
import { assertSeqContiguous, type ContractEnv, createContractHost } from './helpers'

let env: ContractEnv | undefined

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
})

describe('ACP contract C-1..C-3', () => {
  it('C-1 initialize: records negotiated version and capability view (unsupported flags surfaced)', async () => {
    env = await createContractHost()
    const started = await env.host.startSession({ title: 'C-1' })
    const caps = started.capabilities
    expect(caps.protocolVersion).toBe(1)
    expect(caps.agentName).toBe('inkbridge-acp-test-agent')
    expect(caps.agentVersion).toBe('0.0.0')
    expect(caps.loadSession).toBe(false)
    expect(caps.promptImage).toBe(true)
    expect(caps.promptEmbeddedContext).toBe(true)
    expect(caps.sessionList).toBe(false)
    expect(caps.sessionResume).toBe(false)
    expect(caps.sessionClose).toBe(false)
    expect(caps.authMethods).toEqual([
      { id: 'test-login', name: 'Test login', type: 'agent', description: 'Simulated agent login' },
    ])
  })

  it('C-2 session create: appends started/starting/idle events and exposes an idle session', async () => {
    env = await createContractHost()
    const started = await env.host.startSession({ title: 'C-2' })
    expect(started.acpSessionId).toBe('acp-test-1')
    expect(started.record.state).toBe('idle')
    expect(started.record.title).toBe('C-2')

    const events = await env.host.store.readAll(started.record.id)
    expect(events.map((e) => e.type)).toEqual([
      'session.started',
      'session.status_changed',
      'session.status_changed',
    ])
    assertSeqContiguous(events.map((e) => e.seq))
    const sessions = await env.host.store.listSessions()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.id).toBe(started.record.id)
  })

  it('C-3 prompt streaming: maps chunks, thought, plan, usage, completion and turn end', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const result = await env.host.prompt(started.record.id, 'stream test')
    expect(result.stopReason).toBe('end_turn')

    const events = await env.host.store.readAll(started.record.id)
    assertSeqContiguous(events.map((e) => e.seq))
    const types = events.map((e) => e.type)
    expect(types).toContain('turn.started')
    expect(types).toContain('user.message')
    expect(types.filter((t) => t === 'message.delta').length).toBe(2)
    expect(types).toContain('thinking.delta')
    expect(types).toContain('plan.updated')
    expect(types).toContain('usage.updated')
    expect(types).toContain('message.completed')
    expect(types).toContain('turn.completed')

    const planEvent = events.find((e) => e.type === 'plan.updated')
    expect(planEvent?.payload).toMatchObject({
      steps: [
        { id: 'step-1', title: 'Analyze prompt', status: 'completed' },
        { id: 'step-2', title: 'Reply to user', status: 'in_progress' },
      ],
    })
    const usageEvent = events.find((e) => e.type === 'usage.updated')
    expect(usageEvent?.payload).toMatchObject({ contextUsed: 12, contextSize: 1000 })
    const turnEnd = events.find((e) => e.type === 'turn.completed')
    expect(turnEnd?.payload).toMatchObject({ turnId: 'turn-1', stopReason: 'end_turn' })

    const projection = await env.host.getProjection(started.record.id)
    expect(projection.state).toBe('idle')
    expect(projection.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'stream test', completed: true }),
      expect.objectContaining({ role: 'assistant', text: 'Echo: stream test', completed: true }),
    ])

    // tool call mapping (started / updated / completed) on a second prompt
    await env.host.prompt(started.record.id, '[tool]')
    const afterTool = await env.host.getProjection(started.record.id)
    expect(afterTool.toolCalls['tc-tool']).toMatchObject({
      name: 'read_file',
      title: 'Read file src/index.ts',
      status: 'completed',
      output: 'file-content',
    })
    const toolEvents = (await env.host.store.readAll(started.record.id)).map((e) => e.type)
    expect(toolEvents).toContain('tool_call.started')
    expect(toolEvents).toContain('tool_call.updated')
    expect(toolEvents).toContain('tool_call.completed')
  })
})
