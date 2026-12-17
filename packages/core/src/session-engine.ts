import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'
import { EVENT_TYPES, type EventDraft } from './events.js'
import type { SessionRecord, SessionStore } from './ports.js'
import { buildSessionProjection, type SessionProjection } from './projection.js'
import { canTransition, InvalidSessionTransitionError } from './session-state.js'

export interface SessionEngineOptions {
  store: SessionStore
  clock?: () => number
  idGenerator?: () => string
  /** Called after events are durably appended (used by the access layer for live subscriptions). */
  onEvents?: (sessionId: string, events: EventEnvelope[]) => void
}

export class SessionNotFoundError extends Error {
  constructor(sessionId: string) {
    super(`Session not found: ${sessionId}`)
    this.name = 'SessionNotFoundError'
  }
}

/**
 * Session engine: owns session creation, validated state transitions and event appends
 * on top of the SessionStore port. Storage implementations provide durability/ordering.
 */
export class SessionEngine {
  private readonly store: SessionStore
  private readonly clock: () => number
  private readonly idGenerator: () => string
  private readonly onEvents: SessionEngineOptions['onEvents']

  constructor(options: SessionEngineOptions) {
    this.store = options.store
    this.clock = options.clock ?? Date.now
    this.idGenerator = options.idGenerator ?? (() => `sess-${Math.random().toString(36).slice(2)}`)
    this.onEvents = options.onEvents
  }

  private emitAppended(sessionId: string, events: EventEnvelope[]): void {
    if (!this.onEvents || events.length === 0) return
    try {
      this.onEvents(sessionId, events)
    } catch {
      // listener failures must never break event persistence
    }
  }

  async createSession(input: {
    workspaceId: string
    agentId: string
    title?: string
  }): Promise<SessionRecord> {
    const now = this.clock()
    const record: SessionRecord = {
      id: this.idGenerator(),
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      state: 'created',
      lastSeq: 0,
      createdAt: now,
      updatedAt: now,
      ...(input.title !== undefined ? { title: input.title } : {}),
    }
    await this.store.createSession(record)
    const events = await this.store.append(record.id, [
      {
        type: EVENT_TYPES.sessionStarted,
        payload: {
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          ...(input.title !== undefined ? { title: input.title } : {}),
        },
        actor: { kind: 'host', id: 'host' },
        ts: now,
      },
    ])
    this.emitAppended(record.id, events)
    const last = events[events.length - 1]
    return {
      ...record,
      lastSeq: last ? last.seq : 0,
      updatedAt: last ? last.ts : now,
    }
  }

  async getSession(sessionId: string): Promise<SessionRecord> {
    const session = await this.store.getSession(sessionId)
    if (!session) throw new SessionNotFoundError(sessionId)
    return session
  }

  async transition(
    sessionId: string,
    to: SessionState,
    reason?: string,
    metadata?: { agentSessionId?: string; cwd?: string },
  ): Promise<EventEnvelope[]> {
    const session = await this.store.getSession(sessionId)
    if (!session) throw new SessionNotFoundError(sessionId)
    if (!canTransition(session.state, to)) {
      throw new InvalidSessionTransitionError(session.state, to)
    }
    const now = this.clock()
    const drafts: EventDraft[] = [
      {
        type: EVENT_TYPES.sessionStatusChanged,
        payload: {
          from: session.state,
          to,
          ...(reason !== undefined ? { reason } : {}),
          ...(metadata?.agentSessionId !== undefined
            ? { agentSessionId: metadata.agentSessionId }
            : {}),
          ...(metadata?.cwd !== undefined ? { cwd: metadata.cwd } : {}),
        },
        actor: { kind: 'host', id: 'host' },
        ts: now,
      },
    ]
    if (to === 'ended') {
      drafts.push({
        type: EVENT_TYPES.sessionEnded,
        payload: { reason: reason ?? 'ended' },
        actor: { kind: 'host', id: 'host' },
        ts: now,
      })
    }
    const events = await this.store.append(sessionId, drafts, {
      expectedLastSeq: session.lastSeq,
    })
    const last = events[events.length - 1]
    await this.store.updateSessionState(sessionId, to, last ? last.seq : session.lastSeq, now)
    this.emitAppended(sessionId, events)
    return events
  }

  async appendEvents(
    sessionId: string,
    drafts: readonly EventDraft[],
    actor: Actor = { kind: 'host', id: 'host' },
  ): Promise<EventEnvelope[]> {
    const session = await this.store.getSession(sessionId)
    if (!session) throw new SessionNotFoundError(sessionId)
    const events = await this.store.append(
      sessionId,
      drafts.map((draft) => ({ ...draft, actor: draft.actor ?? actor })),
    )
    this.emitAppended(sessionId, events)
    return events
  }

  async getProjection(sessionId: string): Promise<SessionProjection> {
    const events = await this.store.readAll(sessionId)
    return buildSessionProjection(sessionId, events)
  }

  async rebuildProjection(sessionId: string): Promise<SessionProjection> {
    const session = await this.store.getSession(sessionId)
    if (!session) throw new SessionNotFoundError(sessionId)
    const projection = await this.getProjection(sessionId)
    await this.store.saveProjection(sessionId, projection, this.clock())
    return projection
  }
}
