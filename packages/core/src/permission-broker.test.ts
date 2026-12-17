import type { EventEnvelope } from '@inkbridge/protocol'
import { describe, expect, it } from 'vitest'
import type { EventDraft } from './events'
import type { PermissionPolicy } from './permission'
import { PermissionBroker } from './permission-broker'
import type { AuditRecord } from './ports'

class FakeStore {
  events: EventEnvelope[] = []
  audits: AuditRecord[] = []
  private seq = 0

  async append(sessionId: string, drafts: readonly EventDraft[]): Promise<EventEnvelope[]> {
    return drafts.map((draft) => {
      this.seq += 1
      const envelope: EventEnvelope = {
        id: `e${this.seq}`,
        sessionId,
        seq: this.seq,
        ts: draft.ts ?? 1000 + this.seq,
        actor: draft.actor ?? { kind: 'host', id: 'host' },
        type: draft.type,
        schema: draft.schema ?? 1,
        payload: draft.payload,
      }
      this.events.push(envelope)
      return envelope
    })
  }

  async appendAudit(record: AuditRecord): Promise<void> {
    this.audits.push(record)
  }
}

const policy: PermissionPolicy = {
  workspaceRoot: '/work/project',
  sensitivePaths: ['/home/dev/.ssh'],
  commandAllow: ['npm test'],
  commandDeny: ['rm -rf*'],
}

function setup() {
  const store = new FakeStore()
  const hooks: Array<{ sessionId: string; count: number; requestId: string }> = []
  let counter = 0
  const broker = new PermissionBroker({
    store,
    resolvePolicy: () => policy,
    clock: () => 5000 + counter,
    idGenerator: () => `id-${++counter}`,
    onPendingCountChange: (sessionId, count, requestId) => {
      hooks.push({ sessionId, count, requestId })
    },
  })
  return { store, broker, hooks }
}

describe('PermissionBroker', () => {
  it('auto-allows workspace reads and records events + audit', async () => {
    const { store, broker } = setup()
    const resolution = await broker.request('s1', {
      policyRequest: { kind: 'file.read', path: 'src/index.ts' },
      title: 'Read file',
    })
    expect(resolution).toMatchObject({
      decision: 'allow_once',
      auto: true,
      policyBasis: 'workspace_read',
    })
    expect(store.events.map((e) => e.type)).toEqual(['permission.requested', 'permission.resolved'])
    expect(store.audits).toHaveLength(1)
    expect(store.audits[0]).toMatchObject({
      action: 'permission.resolve',
      outcome: 'allow_once',
      basis: 'workspace_read',
      target: 'src/index.ts',
      sessionId: 's1',
      requestId: resolution.requestId,
    })
    expect(broker.listPending()).toEqual([])
  })

  it('hard-denies sensitive paths without asking a user', async () => {
    const { store, broker, hooks } = setup()
    const resolution = await broker.request('s1', {
      policyRequest: { kind: 'file.write', path: '/home/dev/.ssh/id_rsa' },
      title: 'Write key',
    })
    expect(resolution).toMatchObject({
      decision: 'reject_once',
      auto: true,
      policyBasis: 'sensitive_path',
    })
    expect(store.events.map((e) => e.type)).toEqual(['permission.requested', 'permission.resolved'])
    expect(store.audits[0]?.outcome).toBe('reject_once')
    expect(hooks).toEqual([])
  })

  it('asks for workspace writes, resolves idempotently and tracks pending count', async () => {
    const { store, broker, hooks } = setup()
    const pending = broker.request('s1', {
      policyRequest: { kind: 'file.write', path: 'src/new.txt' },
      title: 'Write src/new.txt',
      subject: { type: 'file', path: 'src/new.txt' },
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(broker.listPending('s1')).toHaveLength(1)
    expect(broker.listPending('s1')[0]).toMatchObject({
      title: 'Write src/new.txt',
      policyRequest: { kind: 'file.write', path: 'src/new.txt' },
    })
    const [requested] = store.events
    expect(requested?.type).toBe('permission.requested')

    const [r1, r2] = await Promise.all([
      broker.resolve('id-1', 'allow_once', { kind: 'user', id: 'u1' }),
      broker.resolve('id-1', 'allow_once', { kind: 'user', id: 'u1' }),
    ])
    const resolution = await pending
    expect(r1).toEqual(r2)
    expect(r1).toBe(r2)
    expect(resolution).toMatchObject({
      decision: 'allow_once',
      decidedBy: { kind: 'user', id: 'u1' },
      auto: false,
      policyBasis: 'workspace_write',
    })
    // repeated resolve after completion is also idempotent (no new events/audit)
    const eventsAfter = store.events.length
    const auditsAfter = store.audits.length
    expect(await broker.resolve('id-1', 'reject_once')).toEqual(resolution)
    expect(store.events).toHaveLength(eventsAfter)
    expect(store.audits).toHaveLength(auditsAfter)
    expect(eventsAfter).toBe(2)
    expect(store.events[1]?.type).toBe('permission.resolved')
    expect(store.audits).toHaveLength(1)
    expect(store.audits[0]?.outcome).toBe('allow_once')
    expect(hooks.map((h) => h.count)).toEqual([1, 0])
    expect(broker.listPending()).toEqual([])
  })

  it('supports reject and cancelled decisions and validates input', async () => {
    const { store, broker } = setup()
    const p1 = broker.request('s1', {
      policyRequest: { kind: 'command.execute', command: 'git commit -m wip' },
      title: 'Commit changes?',
    })
    await new Promise((resolve) => setImmediate(resolve))
    await broker.resolve('id-1', 'reject_once')
    expect((await p1).decision).toBe('reject_once')

    const p2 = broker.request('s1', {
      policyRequest: { kind: 'command.execute', command: 'curl example.com' },
      title: 'Network command?',
    })
    await new Promise((resolve) => setImmediate(resolve))
    await broker.resolve('id-3', 'cancelled')
    expect((await p2).decision).toBe('cancelled')
    expect(store.events.filter((e) => e.type === 'permission.resolved')).toHaveLength(2)

    await expect(broker.resolve('nope', 'allow_once')).rejects.toThrow(/Unknown permission/)
    await expect(broker.resolve('id-3', 'maybe' as never)).rejects.toThrow(/Invalid permission/)
  })

  it('auto-allows whitelisted commands and honours deny rules', async () => {
    const { broker } = setup()
    const allowed = await broker.request('s1', {
      policyRequest: { kind: 'command.execute', command: 'npm test -- --watch' },
      title: 'Run tests',
    })
    expect(allowed).toMatchObject({
      decision: 'allow_once',
      auto: true,
      policyBasis: 'command_allow_rule',
    })
    const denied = await broker.request('s1', {
      policyRequest: { kind: 'command.execute', command: 'rm -rf /tmp/x' },
      title: 'Delete',
    })
    expect(denied).toMatchObject({
      decision: 'reject_once',
      auto: true,
      policyBasis: 'command_deny_rule',
    })
  })
})
