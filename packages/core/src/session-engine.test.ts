import type { EventEnvelope, SessionState } from '@inkbridge/protocol'
import { describe, expect, it } from 'vitest'
import { EVENT_TYPES, type EventDraft } from './events'
import type { AuditRecord, SessionRecord, SessionStore } from './ports'
import type { SessionProjection } from './projection'
import { SessionEngine, SessionNotFoundError } from './session-engine'
import { InvalidSessionTransitionError } from './session-state'

class InMemoryStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly events = new Map<string, EventEnvelope[]>()
  private readonly projections = new Map<string, SessionProjection>()
  private readonly audits: AuditRecord[] = []
  private counter = 0

  append = async (
    sessionId: string,
    drafts: readonly EventDraft[],
    options?: { expectedLastSeq?: number },
  ): Promise<EventEnvelope[]> => {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`unknown session ${sessionId}`)
    if (options?.expectedLastSeq !== undefined && options.expectedLastSeq !== session.lastSeq) {
      throw new Error('seq conflict')
    }
    const list = this.events.get(sessionId) ?? []
    const envelopes: EventEnvelope[] = []
    let seq = session.lastSeq
    for (const draft of drafts) {
      seq += 1
      this.counter += 1
      const envelope: EventEnvelope = {
        id: `evt-${this.counter}`,
        sessionId,
        seq,
        ts: draft.ts ?? 1000 + this.counter,
        actor: draft.actor ?? { kind: 'host', id: 'host' },
        type: draft.type,
        schema: draft.schema ?? 1,
        payload: draft.payload,
      }
      list.push(envelope)
      envelopes.push(envelope)
    }
    this.events.set(sessionId, list)
    this.sessions.set(sessionId, {
      ...session,
      lastSeq: seq,
      updatedAt: envelopes.at(-1)?.ts ?? session.updatedAt,
    })
    return envelopes
  }

  readAfter = async (sessionId: string, afterSeq: number, limit = 1000): Promise<EventEnvelope[]> =>
    (this.events.get(sessionId) ?? []).filter((event) => event.seq > afterSeq).slice(0, limit)

  readAll = async (sessionId: string): Promise<EventEnvelope[]> => [
    ...(this.events.get(sessionId) ?? []),
  ]

  lastSeq = async (sessionId: string): Promise<number> =>
    (this.events.get(sessionId) ?? []).at(-1)?.seq ?? 0

  createSession = async (record: SessionRecord): Promise<void> => {
    if (this.sessions.has(record.id)) throw new Error('duplicate session')
    this.sessions.set(record.id, { ...record })
  }

  getSession = async (id: string): Promise<SessionRecord | null> => {
    const session = this.sessions.get(id)
    return session ? { ...session } : null
  }

  listSessions = async (): Promise<SessionRecord[]> =>
    [...this.sessions.values()].map((session) => ({ ...session }))

  updateSessionState = async (
    id: string,
    state: SessionState,
    lastSeq: number,
    updatedAt: number,
  ): Promise<void> => {
    const session = this.sessions.get(id)
    if (!session) throw new Error(`unknown session ${id}`)
    this.sessions.set(id, {
      ...session,
      state,
      lastSeq: Math.max(session.lastSeq, lastSeq),
      updatedAt,
    })
  }

  appendAudit = async (record: AuditRecord): Promise<void> => {
    this.audits.push(record)
  }

  listAudit = async (filter: { sessionId?: string; limit?: number } = {}): Promise<AuditRecord[]> =>
    this.audits
      .filter((a) => filter.sessionId === undefined || a.sessionId === filter.sessionId)
      .slice(0, filter.limit ?? 1000)

  saveProjection = async (sessionId: string, projection: SessionProjection): Promise<void> => {
    this.projections.set(sessionId, projection)
  }

  getProjection = async (sessionId: string): Promise<SessionProjection | null> =>
    this.projections.get(sessionId) ?? null
}

function makeEngine(): SessionEngine {
  let tick = 1000
  let counter = 0
  return new SessionEngine({
    store: new InMemoryStore(),
    clock: () => {
      tick += 1
      return tick
    },
    idGenerator: () => {
      counter += 1
      return `s${counter}`
    },
  })
}

describe('SessionEngine', () => {
  it('creates a session and appends session.started as seq 1', async () => {
    const engine = makeEngine()
    const record = await engine.createSession({
      workspaceId: 'w1',
      agentId: 'acp-test',
      title: 'Demo',
    })
    expect(record.id).toBe('s1')
    expect(record.state).toBe('created')
    expect(record.lastSeq).toBe(1)
    const projection = await engine.getProjection(record.id)
    expect(projection.lastSeq).toBe(1)
    expect(projection.state).toBe('created')
  })

  it('validates transitions and records status events', async () => {
    const engine = makeEngine()
    const session = await engine.createSession({ workspaceId: 'w1', agentId: 'acp-test' })
    const id = session.id

    await engine.transition(id, 'starting')
    await engine.transition(id, 'idle')
    await engine.transition(id, 'running')
    await engine.appendEvents(id, [
      { type: EVENT_TYPES.userMessage, payload: { text: 'hi' }, actor: { kind: 'user', id: 'u1' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'hello', turnId: 't1' } },
      { type: EVENT_TYPES.messageCompleted, payload: { text: 'hello', turnId: 't1' } },
    ])
    await engine.transition(id, 'awaiting_permission', 'permission requested')
    await engine.transition(id, 'running')
    await engine.transition(id, 'idle')
    const ending = await engine.transition(id, 'ended', 'user_closed')

    expect(ending.map((event) => event.type)).toEqual([
      EVENT_TYPES.sessionStatusChanged,
      EVENT_TYPES.sessionEnded,
    ])
    const projection = await engine.getProjection(id)
    expect(projection.state).toBe('ended')
    expect(projection.endingReason).toBe('user_closed')
    expect(projection.messages.map((m) => m.text)).toEqual(['hi', 'hello'])
    const stored = await engine.getSession(id)
    expect(stored.state).toBe('ended')
    expect(stored.lastSeq).toBe(projection.lastSeq)
  })

  it('rejects invalid transitions and unknown sessions', async () => {
    const engine = makeEngine()
    const session = await engine.createSession({ workspaceId: 'w1', agentId: 'acp-test' })
    await expect(engine.transition(session.id, 'running')).rejects.toBeInstanceOf(
      InvalidSessionTransitionError,
    )
    await expect(engine.transition('missing', 'starting')).rejects.toBeInstanceOf(
      SessionNotFoundError,
    )
    await expect(
      engine.appendEvents('missing', [{ type: EVENT_TYPES.userMessage, payload: { text: 'x' } }]),
    ).rejects.toBeInstanceOf(SessionNotFoundError)
  })

  it('rebuilds and persists projections deterministically', async () => {
    const engine = makeEngine()
    const session = await engine.createSession({ workspaceId: 'w1', agentId: 'acp-test' })
    await engine.appendEvents(session.id, [
      { type: EVENT_TYPES.userMessage, payload: { text: 'q' }, actor: { kind: 'user', id: 'u1' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'a', turnId: 't1' } },
    ])
    const rebuilt = await engine.rebuildProjection(session.id)
    const again = await engine.rebuildProjection(session.id)
    expect(again).toEqual(rebuilt)
    expect(rebuilt.messages.map((m) => m.text)).toEqual(['q', 'a'])
    expect(rebuilt.lastSeq).toBe(3)
  })
})
