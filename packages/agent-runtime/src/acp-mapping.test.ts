import type { RequestPermissionRequest, SessionUpdate } from '@agentclientprotocol/sdk'
import { describe, expect, it } from 'vitest'
import { buildFilteredEnv } from './acp-client'
import {
  createUpdateTracker,
  mapAcpPermissionRequest,
  mapAcpSessionUpdate,
  selectPermissionOptionId,
  toAcpPermissionResponse,
} from './acp-mapping'

describe('buildFilteredEnv', () => {
  it('keeps only allowlisted variables and applies explicit extras', () => {
    const env = buildFilteredEnv(
      { EXTRA_FLAG: '1', PATH: '/custom/bin' },
      {
        PATH: '/usr/bin',
        HOME: '/home/user',
        SECRET_API_KEY: 'should-not-leak',
        RANDOM_VAR: 'nope',
      },
    )
    expect(env.PATH).toBe('/custom/bin')
    expect(env.HOME).toBe('/home/user')
    expect(env.EXTRA_FLAG).toBe('1')
    expect(env.SECRET_API_KEY).toBeUndefined()
    expect(env.RANDOM_VAR).toBeUndefined()
  })
})

describe('mapAcpSessionUpdate', () => {
  it('maps message and thought chunks and ignores unknown updates', () => {
    const tracker = createUpdateTracker()
    const delta = mapAcpSessionUpdate(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'hi' },
        messageId: 'm1',
      },
      tracker,
    )
    expect(delta).toEqual([{ type: 'message.delta', payload: { text: 'hi', messageId: 'm1' } }])
    const thought = mapAcpSessionUpdate(
      {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'hmm' },
      },
      tracker,
    )
    expect(thought).toEqual([{ type: 'thinking.delta', payload: { text: 'hmm' } }])
    const unknown = mapAcpSessionUpdate(
      { sessionUpdate: 'future_update_kind' } as unknown as SessionUpdate,
      tracker,
    )
    expect(unknown).toEqual([])
  })

  it('maps tool call lifecycle statuses and output content', () => {
    const tracker = createUpdateTracker()
    const started = mapAcpSessionUpdate(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't1',
        title: 'Run ls',
        name: 'shell',
        kind: 'execute',
        status: 'in_progress',
        rawInput: { command: 'ls' },
      },
      tracker,
    )
    expect(started.map((d) => d.type)).toEqual(['tool_call.started', 'tool_call.updated'])
    expect(tracker.toolStatus.get('t1')).toBe('running')
    const completed = mapAcpSessionUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'out' } }],
      },
      tracker,
    )
    expect(completed).toEqual([
      {
        type: 'tool_call.completed',
        payload: { toolCallId: 't1', status: 'completed', output: 'out' },
      },
    ])
    const activeTracker = createUpdateTracker()
    mapAcpSessionUpdate(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't2',
        title: 'T',
        status: 'in_progress',
      },
      activeTracker,
    )
    const updateWithoutStatus = mapAcpSessionUpdate(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 't2',
        title: 'Renamed',
      },
      activeTracker,
    )
    expect(updateWithoutStatus).toEqual([
      {
        type: 'tool_call.updated',
        payload: { toolCallId: 't2', status: 'running', title: 'Renamed' },
      },
    ])
  })

  it('maps plan and usage updates', () => {
    const tracker = createUpdateTracker()
    expect(
      mapAcpSessionUpdate(
        {
          sessionUpdate: 'plan',
          entries: [{ content: 'A', priority: 'high', status: 'pending' }],
        },
        tracker,
      ),
    ).toEqual([
      {
        type: 'plan.updated',
        payload: { steps: [{ id: 'step-1', title: 'A', status: 'pending' }] },
      },
    ])
    expect(
      mapAcpSessionUpdate(
        {
          sessionUpdate: 'usage_update',
          used: 10,
          size: 200,
          cost: { amount: 0.25, currency: 'USD' },
        },
        tracker,
      ),
    ).toEqual([
      {
        type: 'usage.updated',
        payload: { contextUsed: 10, contextSize: 200, costAmount: 0.25, currency: 'USD' },
      },
    ])
  })
})

describe('mapAcpPermissionRequest', () => {
  const baseRequest = (
    toolCall: RequestPermissionRequest['toolCall'],
  ): RequestPermissionRequest => ({
    sessionId: 's1',
    toolCall,
    options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
      { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
      { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      { optionId: 'reject-always', name: 'Never', kind: 'reject_always' },
    ],
  })

  it('extracts structured command facts', () => {
    const input = mapAcpPermissionRequest(
      baseRequest({
        toolCallId: 'tc1',
        title: 'Run command',
        kind: 'execute',
        rawInput: { command: 'npm test', cwd: '/work/project' },
      }),
      '/fallback',
    )
    expect(input).toMatchObject({
      policyRequest: { kind: 'command.execute', command: 'npm test', cwd: '/work/project' },
      subject: { type: 'command', command: 'npm test', cwd: '/work/project' },
      toolCallId: 'tc1',
    })
  })

  it('extracts file write/read paths and falls back to other', () => {
    const write = mapAcpPermissionRequest(
      baseRequest({
        toolCallId: 'tc2',
        title: 'Edit file',
        kind: 'edit',
        rawInput: { path: 'src/a.ts' },
      }),
      '/workspace',
    )
    expect(write.policyRequest).toEqual({ kind: 'file.write', path: 'src/a.ts', cwd: '/workspace' })
    const read = mapAcpPermissionRequest(
      baseRequest({
        toolCallId: 'tc3',
        title: 'Read file',
        kind: 'read',
        locations: [{ path: '/workspace/README.md' }],
      }),
      '/workspace',
    )
    expect(read.policyRequest).toEqual({
      kind: 'file.read',
      path: '/workspace/README.md',
      cwd: '/workspace',
    })
    const other = mapAcpPermissionRequest(
      baseRequest({ toolCallId: 'tc4', title: 'Something else', kind: 'other' }),
      '/workspace',
    )
    expect(other.policyRequest).toEqual({ kind: 'other', target: 'Something else' })
  })

  it('selects matching permission options and never treats missing options as approval', () => {
    const options = baseRequest({ toolCallId: 'x', title: 'x' }).options
    expect(selectPermissionOptionId(options, 'allow_once')).toBe('allow')
    expect(selectPermissionOptionId(options, 'allow_session')).toBe('allow-always')
    expect(selectPermissionOptionId(options, 'reject_once')).toBe('reject')
    expect(selectPermissionOptionId(options, 'reject_always')).toBe('reject-always')
    expect(selectPermissionOptionId(options, 'cancelled')).toBeUndefined()
    expect(toAcpPermissionResponse(options, 'cancelled')).toEqual({
      outcome: { outcome: 'cancelled' },
    })
    const rejectOnly = options.filter((o) => o.kind.startsWith('reject'))
    expect(toAcpPermissionResponse(rejectOnly, 'allow_once')).toEqual({
      outcome: { outcome: 'cancelled' },
    })
  })
})
