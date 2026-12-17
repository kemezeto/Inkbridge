import type { EventEnvelope } from '@inkbridge/protocol'
import { describe, expect, it } from 'vitest'
import { buildTimeline, deriveSessionState, pendingPermissionItems } from './timeline'

function ev(seq: number, type: string, payload: unknown): EventEnvelope {
  return {
    id: `e${seq}`,
    sessionId: 's1',
    seq,
    ts: 1000 + seq,
    actor: { kind: 'agent', id: 'a1' },
    type,
    schema: 1,
    payload,
  }
}

describe('buildTimeline', () => {
  it('merges streaming messages, thinking, tools, plans, permissions and notices', () => {
    const events: EventEnvelope[] = [
      ev(1, 'session.started', { workspaceId: 'w1', agentId: 'a1' }),
      ev(2, 'session.status_changed', { from: 'created', to: 'starting' }),
      ev(3, 'session.status_changed', { from: 'starting', to: 'idle' }),
      ev(4, 'session.status_changed', { from: 'idle', to: 'running' }),
      ev(5, 'user.message', { text: 'fix the bug' }),
      ev(6, 'thinking.delta', { text: 'Let me ', turnId: 't1' }),
      ev(7, 'thinking.delta', { text: 'think', turnId: 't1' }),
      ev(8, 'thinking.completed', { turnId: 't1' }),
      ev(9, 'message.delta', { text: 'Working ', messageId: 'm1' }),
      ev(10, 'message.delta', { text: 'on it', messageId: 'm1' }),
      ev(11, 'message.completed', { messageId: 'm1' }),
      ev(12, 'tool_call.started', {
        toolCallId: 'tc1',
        name: 'shell',
        title: 'Run tests',
        input: { command: 'npm test' },
      }),
      ev(13, 'tool_call.updated', { toolCallId: 'tc1', status: 'running' }),
      ev(14, 'tool_call.completed', {
        toolCallId: 'tc1',
        status: 'completed',
        output: 'all passed',
      }),
      ev(15, 'plan.updated', {
        steps: [
          { id: 'step-1', title: 'Analyze', status: 'completed' },
          { id: 'step-2', title: 'Fix', status: 'in_progress' },
        ],
      }),
      ev(16, 'permission.requested', {
        requestId: 'p1',
        title: 'Run tests?',
        subject: { type: 'command', command: 'npm test', cwd: '/work/project' },
      }),
      ev(17, 'change_set.updated', {
        changeSetId: 'cs1',
        fileCount: 2,
        additions: 10,
        deletions: 3,
        status: 'pending_review',
      }),
      ev(18, 'permission.resolved', {
        requestId: 'p1',
        decision: 'allow_once',
        decidedBy: { kind: 'user', id: 'u1' },
        policyBasis: 'user_decision',
        decidedAt: 1018,
      }),
    ]

    const items = buildTimeline(events)
    expect(items.map((item) => item.kind)).toEqual([
      'user',
      'thinking',
      'assistant',
      'tool',
      'plan',
      'permission',
      'notice',
    ])
    expect(items[0]).toMatchObject({ kind: 'user', text: 'fix the bug' })
    expect(items[1]).toMatchObject({ kind: 'thinking', text: 'Let me think', completed: true })
    expect(items[2]).toMatchObject({
      kind: 'assistant',
      text: 'Working on it',
      completed: true,
    })
    expect(items[3]).toMatchObject({
      kind: 'tool',
      toolCallId: 'tc1',
      status: 'completed',
      output: 'all passed',
      title: 'Run tests',
      input: { command: 'npm test' },
    })
    expect(items[4]).toMatchObject({
      kind: 'plan',
      steps: [
        { id: 'step-1', title: 'Analyze', status: 'completed' },
        { id: 'step-2', title: 'Fix', status: 'in_progress' },
      ],
    })
    expect(items[5]).toMatchObject({
      kind: 'permission',
      requestId: 'p1',
      title: 'Run tests?',
      status: 'resolved',
      decision: 'allow_once',
      subject: { type: 'command', command: 'npm test', cwd: '/work/project' },
    })
    expect(items[6]).toMatchObject({
      kind: 'notice',
      text: '变更集已更新：2 个文件（+10 / -3）',
    })
    expect(pendingPermissionItems(items)).toEqual([])
    expect(deriveSessionState(events)).toBe('running')
  })

  it('keeps pending permissions and derives ended state', () => {
    const events: EventEnvelope[] = [
      ev(1, 'user.message', { text: 'go' }),
      ev(2, 'permission.requested', { requestId: 'p2', title: 'Write file?' }),
      ev(3, 'session.status_changed', { from: 'running', to: 'awaiting_permission' }),
      ev(4, 'session.ended', { reason: 'done' }),
    ]
    const items = buildTimeline(events)
    const pending = pendingPermissionItems(items)
    expect(pending).toHaveLength(1)
    expect(pending[0]?.requestId).toBe('p2')
    expect(pending[0]?.subject).toBeUndefined()
    expect(deriveSessionState(events)).toBe('ended')
  })
})
