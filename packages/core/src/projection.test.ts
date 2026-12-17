import type { EventEnvelope } from '@inkbridge/protocol'
import { describe, expect, it } from 'vitest'
import { EVENT_TYPES, type EventDraft } from './events'
import { buildSessionProjection } from './projection'

function makeEvents(
  drafts: Array<Pick<EventDraft, 'type' | 'payload'> & { ts?: number }>,
): EventEnvelope[] {
  return drafts.map((draft, index) => ({
    id: `e${index + 1}`,
    sessionId: 's1',
    seq: index + 1,
    ts: draft.ts ?? 100 + index,
    actor: { kind: 'agent', id: 'agent-1' },
    type: draft.type,
    schema: 1,
    payload: draft.payload,
  }))
}

describe('buildSessionProjection', () => {
  it('projects messages, tool calls, permissions and change sets deterministically', () => {
    const events = makeEvents([
      { type: EVENT_TYPES.sessionStarted, payload: { workspaceId: 'w1', agentId: 'a1' } },
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: { from: 'created', to: 'starting' },
      },
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: { from: 'starting', to: 'idle' },
      },
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: { from: 'idle', to: 'running' },
      },
      { type: EVENT_TYPES.userMessage, payload: { text: 'hello' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'Hel', turnId: 't1' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'lo!', turnId: 't1' } },
      { type: EVENT_TYPES.messageCompleted, payload: { text: 'Hello!', turnId: 't1' } },
      {
        type: EVENT_TYPES.toolCallStarted,
        payload: { toolCallId: 'tc1', name: 'shell', title: 'Run tests' },
      },
      {
        type: EVENT_TYPES.toolCallUpdated,
        payload: { toolCallId: 'tc1', status: 'running' },
      },
      {
        type: EVENT_TYPES.toolCallCompleted,
        payload: { toolCallId: 'tc1', status: 'completed', output: 'ok' },
      },
      {
        type: EVENT_TYPES.permissionRequested,
        payload: {
          requestId: 'p1',
          title: 'Run command?',
          subject: { type: 'command', command: 'npm test', cwd: '/work/project' },
        },
      },
      {
        type: EVENT_TYPES.permissionResolved,
        payload: {
          requestId: 'p1',
          decision: 'allow_once',
          decidedBy: { kind: 'user', id: 'u1' },
          policyBasis: 'command_allow_rule',
          decidedAt: 250,
        },
      },
      {
        type: EVENT_TYPES.changeSetUpdated,
        payload: {
          changeSetId: 'cs1',
          fileCount: 2,
          additions: 10,
          deletions: 3,
          status: 'pending_review',
        },
      },
      { type: EVENT_TYPES.usageUpdated, payload: { inputTokens: 12, outputTokens: 34 } },
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: { from: 'running', to: 'awaiting_permission' },
      },
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: { from: 'awaiting_permission', to: 'running' },
      },
      { type: EVENT_TYPES.sessionStatusChanged, payload: { from: 'running', to: 'ended' } },
      { type: EVENT_TYPES.sessionEnded, payload: { reason: 'user_closed' } },
    ])

    const projection = buildSessionProjection('s1', events)
    expect(projection.lastSeq).toBe(events.length)
    expect(projection.state).toBe('ended')
    expect(projection.endingReason).toBe('user_closed')
    expect(projection.messages).toEqual([
      { id: 'e5', role: 'user', text: 'hello', completed: true, ts: 104 },
      { id: 'msg-6', role: 'assistant', text: 'Hello!', completed: true, ts: 105 },
    ])
    expect(projection.toolCalls.tc1).toMatchObject({
      name: 'shell',
      title: 'Run tests',
      status: 'completed',
      output: 'ok',
    })
    expect(projection.pendingPermissions).toEqual({})
    expect(projection.permissionDecisions).toHaveLength(1)
    expect(projection.permissionDecisions[0]?.decision).toBe('allow_once')
    expect(projection.changeSet).toMatchObject({
      changeSetId: 'cs1',
      fileCount: 2,
      additions: 10,
      deletions: 3,
      status: 'pending_review',
    })
    expect(projection.usage).toEqual({ inputTokens: 12, outputTokens: 34 })
  })

  it('keeps pending permissions until resolved and handles multiple assistant messages', () => {
    const events = makeEvents([
      { type: EVENT_TYPES.userMessage, payload: { text: 'q1' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'a1', messageId: 'm1' } },
      { type: EVENT_TYPES.messageCompleted, payload: { messageId: 'm1' } },
      { type: EVENT_TYPES.userMessage, payload: { text: 'q2' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'a2', messageId: 'm1' } },
      { type: EVENT_TYPES.messageCompleted, payload: { messageId: 'm1' } },
      { type: EVENT_TYPES.permissionRequested, payload: { requestId: 'p2', title: 'Write file?' } },
    ])
    const projection = buildSessionProjection('s1', events)
    expect(projection.messages.map((m) => m.text)).toEqual(['q1', 'a1', 'q2', 'a2'])
    expect(projection.pendingPermissions.p2?.title).toBe('Write file?')
    expect(projection.lastSeq).toBe(7)
  })
})
