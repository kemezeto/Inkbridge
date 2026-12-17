import { randomUUID } from 'node:crypto'
import type {
  AuditRecord,
  ChangeSetFileRecord,
  ChangeSetRecord,
  ChangeSetStatus,
  ChangeSetStore,
  EventDraft,
  SessionProjection,
  SessionRecord,
  SessionStore,
} from '@inkbridge/core'
import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'
import { SCHEMA_VERSION } from '@inkbridge/protocol'
import type { SqliteDriver } from './driver.js'
import { applyMigrations } from './migrations.js'

interface SessionRow {
  id: string
  workspace_id: string
  agent_id: string
  state: string
  last_seq: number
  title: string | null
  created_at: number
  updated_at: number
}

interface EventRow {
  id: string
  session_id: string
  seq: number
  ts: number
  actor_kind: string
  actor_id: string
  type: string
  schema_version: number
  payload: string
  raw: string | null
  refs: string | null
  redacted: string | null
}

interface AuditRow {
  id: string
  ts: number
  actor_kind: string
  actor_id: string
  action: string
  target: string | null
  outcome: string
  basis: string | null
  session_id: string | null
  request_id: string | null
  details: string | null
}

interface ProjectionRow {
  data: string
}

interface ChangeSetRow {
  id: string
  session_id: string
  status: string
  baseline_ref: string | null
  created_at: number
  updated_at: number
}

interface ChangeSetFileRow {
  change_set_id: string
  path: string
  change: string
  baseline_hash: string | null
  current_hash: string | null
  review: string
  updated_at: number
}

interface PendingAppend {
  sessionId: string
  drafts: readonly EventDraft[]
  options?: { expectedLastSeq?: number }
  enqueuedAt: number
  resolve: (events: EventEnvelope[]) => void
  reject: (error: Error) => void
}

export interface SqliteHostStoreOptions {
  now?: () => number
  idGenerator?: () => string
  /** Max pending append requests merged into one transaction (group commit). */
  maxBatch?: number
}

function rowToSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    state: row.state as SessionState,
    lastSeq: row.last_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.title !== null ? { title: row.title } : {}),
  }
}

function rowToEvent(row: EventRow): EventEnvelope {
  const actor: Actor = { kind: row.actor_kind as Actor['kind'], id: row.actor_id }
  return {
    id: row.id,
    sessionId: row.session_id,
    seq: row.seq,
    ts: row.ts,
    actor,
    type: row.type,
    schema: row.schema_version,
    payload: JSON.parse(row.payload) as unknown,
    ...(row.raw !== null ? { raw: JSON.parse(row.raw) as unknown } : {}),
    ...(row.refs !== null ? { refs: JSON.parse(row.refs) as Record<string, string> } : {}),
    ...(row.redacted !== null ? { redacted: JSON.parse(row.redacted) as string[] } : {}),
  }
}

function rowToAudit(row: AuditRow): AuditRecord {
  return {
    id: row.id,
    ts: row.ts,
    actor: { kind: row.actor_kind as Actor['kind'], id: row.actor_id },
    action: row.action,
    outcome: row.outcome,
    ...(row.target !== null ? { target: row.target } : {}),
    ...(row.basis !== null ? { basis: row.basis } : {}),
    ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    ...(row.request_id !== null ? { requestId: row.request_id } : {}),
    ...(row.details !== null
      ? { details: JSON.parse(row.details) as Record<string, unknown> }
      : {}),
  }
}

function rowToChangeSet(row: ChangeSetRow): ChangeSetRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    status: row.status as ChangeSetStatus,
    baselineRef: row.baseline_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function rowToChangeSetFile(row: ChangeSetFileRow): ChangeSetFileRecord {
  return {
    changeSetId: row.change_set_id,
    path: row.path,
    change: row.change as ChangeSetFileRecord['change'],
    baselineHash: row.baseline_hash,
    currentHash: row.current_hash,
    review: row.review as ChangeSetFileRecord['review'],
    updatedAt: row.updated_at,
  }
}

const EVENT_COLUMNS =
  'id, session_id, seq, ts, actor_kind, actor_id, type, schema_version, payload, raw, refs, redacted'

/**
 * SQLite-backed SessionStore: append-only event log with single-writer group commit,
 * session catalog, audit records and persisted projections.
 * Acknowledges an append only after the enclosing COMMIT returns (WAL + synchronous=FULL).
 */
export class SqliteHostStore implements SessionStore, ChangeSetStore {
  private readonly driver: SqliteDriver
  private readonly now: () => number
  private readonly idGenerator: () => string
  private readonly maxBatch: number
  private readonly queue: PendingAppend[] = []
  private readonly lastSeqBySession = new Map<string, number>()
  private scheduled = false
  private closed = false

  constructor(driver: SqliteDriver, options: SqliteHostStoreOptions = {}) {
    this.driver = driver
    this.now = options.now ?? Date.now
    this.idGenerator = options.idGenerator ?? randomUUID
    this.maxBatch = Math.max(1, options.maxBatch ?? 256)
    applyMigrations(driver, { now: this.now })
  }

  get schemaDriver(): SqliteDriver {
    return this.driver
  }

  integrityCheck(): string {
    return this.driver.integrityCheck()
  }

  append(
    sessionId: string,
    drafts: readonly EventDraft[],
    options?: { expectedLastSeq?: number },
  ): Promise<EventEnvelope[]> {
    if (this.closed) return Promise.reject(new Error('SqliteHostStore is closed'))
    if (drafts.length === 0) return Promise.resolve([])
    return new Promise<EventEnvelope[]>((resolve, reject) => {
      this.queue.push({
        sessionId,
        drafts,
        ...(options !== undefined ? { options } : {}),
        enqueuedAt: this.now(),
        resolve,
        reject,
      })
      this.scheduleFlush()
    })
  }

  async flush(): Promise<void> {
    while (this.queue.length > 0 || this.scheduled) {
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    await this.flush()
    this.closed = true
    this.driver.close()
  }

  private scheduleFlush(): void {
    if (this.scheduled) return
    this.scheduled = true
    setImmediate(() => {
      this.scheduled = false
      this.flushNow()
    })
  }

  private flushNow(): void {
    const batch = this.queue.splice(0, this.maxBatch)
    if (batch.length === 0) return
    const results: EventEnvelope[][] = new Array(batch.length)
    const state = { nextSeq: new Map(this.lastSeqBySession) }
    try {
      this.driver.transaction(() => {
        const sessionStmt = this.driver.prepare('SELECT id FROM sessions WHERE id = ?')
        const maxSeqStmt = this.driver.prepare(
          'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM events WHERE session_id = ?',
        )
        const insertStmt = this.driver.prepare(
          `INSERT INTO events (${EVENT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        const updateSessionStmt = this.driver.prepare(
          'UPDATE sessions SET last_seq = ?, updated_at = MAX(updated_at, ?) WHERE id = ?',
        )

        batch.forEach((job, index) => {
          const session = sessionStmt.get<{ id: string }>(job.sessionId)
          if (!session) {
            throw new Error(`Cannot append to unknown session: ${job.sessionId}`)
          }
          let seq = state.nextSeq.get(job.sessionId)
          if (seq === undefined) {
            const maxRow = maxSeqStmt.get<{ maxSeq: number }>(job.sessionId)
            seq = maxRow?.maxSeq ?? 0
          }
          if (job.options?.expectedLastSeq !== undefined && job.options.expectedLastSeq !== seq) {
            throw new Error(
              `Seq conflict for session ${job.sessionId}: expected ${job.options.expectedLastSeq}, actual ${seq}`,
            )
          }

          const envelopes: EventEnvelope[] = []
          let lastTs = job.enqueuedAt
          for (const draft of job.drafts) {
            seq += 1
            const ts = draft.ts ?? job.enqueuedAt
            if (ts > lastTs) lastTs = ts
            const actor: Actor = draft.actor ?? { kind: 'host', id: 'host' }
            const schema = draft.schema ?? SCHEMA_VERSION
            const envelope: EventEnvelope = {
              id: this.idGenerator(),
              sessionId: job.sessionId,
              seq,
              ts,
              actor,
              type: draft.type,
              schema,
              payload: draft.payload,
              ...(draft.raw !== undefined ? { raw: draft.raw } : {}),
              ...(draft.refs !== undefined ? { refs: draft.refs } : {}),
              ...(draft.redacted !== undefined ? { redacted: draft.redacted } : {}),
            }
            insertStmt.run(
              envelope.id,
              job.sessionId,
              seq,
              ts,
              actor.kind,
              actor.id,
              draft.type,
              schema,
              JSON.stringify(draft.payload),
              draft.raw !== undefined ? JSON.stringify(draft.raw) : null,
              draft.refs !== undefined ? JSON.stringify(draft.refs) : null,
              draft.redacted !== undefined ? JSON.stringify(draft.redacted) : null,
            )
            envelopes.push(envelope)
          }
          state.nextSeq.set(job.sessionId, seq)
          updateSessionStmt.run(seq, lastTs, job.sessionId)
          results[index] = envelopes
        })
      })
      this.lastSeqBySession.clear()
      for (const [sessionId, seq] of state.nextSeq) this.lastSeqBySession.set(sessionId, seq)
      for (let index = 0; index < batch.length; index += 1) {
        const job = batch[index]
        if (job) job.resolve(results[index] ?? [])
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error))
      for (const job of batch) job.reject(err)
    }
    if (this.queue.length > 0) this.scheduleFlush()
  }

  async readAfter(sessionId: string, afterSeq: number, limit = 1000): Promise<EventEnvelope[]> {
    const rows = this.driver
      .prepare(
        `SELECT ${EVENT_COLUMNS} FROM events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
      )
      .all<EventRow>(sessionId, afterSeq, limit)
    return rows.map(rowToEvent)
  }

  async readAll(sessionId: string): Promise<EventEnvelope[]> {
    const rows = this.driver
      .prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE session_id = ? ORDER BY seq ASC`)
      .all<EventRow>(sessionId)
    return rows.map(rowToEvent)
  }

  async lastSeq(sessionId: string): Promise<number> {
    const row = this.driver
      .prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM events WHERE session_id = ?')
      .get<{ maxSeq: number }>(sessionId)
    return row?.maxSeq ?? 0
  }

  async createSession(record: SessionRecord): Promise<void> {
    this.driver
      .prepare(
        `INSERT INTO sessions (id, workspace_id, agent_id, state, last_seq, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.workspaceId,
        record.agentId,
        record.state,
        record.lastSeq,
        record.title ?? null,
        record.createdAt,
        record.updatedAt,
      )
  }

  async getSession(id: string): Promise<SessionRecord | null> {
    const row = this.driver
      .prepare(
        'SELECT id, workspace_id, agent_id, state, last_seq, title, created_at, updated_at FROM sessions WHERE id = ?',
      )
      .get<SessionRow>(id)
    return row ? rowToSession(row) : null
  }

  async listSessions(): Promise<SessionRecord[]> {
    const rows = this.driver
      .prepare(
        'SELECT id, workspace_id, agent_id, state, last_seq, title, created_at, updated_at FROM sessions ORDER BY updated_at DESC, id ASC',
      )
      .all<SessionRow>()
    return rows.map(rowToSession)
  }

  async updateSessionState(
    id: string,
    state: SessionState,
    lastSeq: number,
    updatedAt: number,
  ): Promise<void> {
    this.driver
      .prepare(
        `UPDATE sessions SET state = ?, last_seq = MAX(last_seq, ?), updated_at = MAX(updated_at, ?) WHERE id = ?`,
      )
      .run(state, lastSeq, updatedAt, id)
  }

  async appendAudit(record: AuditRecord): Promise<void> {
    this.driver
      .prepare(
        `INSERT INTO audit_records (id, ts, actor_kind, actor_id, action, target, outcome, basis, session_id, request_id, details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.ts,
        record.actor.kind,
        record.actor.id,
        record.action,
        record.target ?? null,
        record.outcome,
        record.basis ?? null,
        record.sessionId ?? null,
        record.requestId ?? null,
        record.details !== undefined ? JSON.stringify(record.details) : null,
      )
  }

  async listAudit(filter: { sessionId?: string; limit?: number } = {}): Promise<AuditRecord[]> {
    const limit = filter.limit ?? 1000
    const rows =
      filter.sessionId !== undefined
        ? this.driver
            .prepare(
              `SELECT id, ts, actor_kind, actor_id, action, target, outcome, basis, session_id, request_id, details
               FROM audit_records WHERE session_id = ? ORDER BY ts ASC, id ASC LIMIT ?`,
            )
            .all<AuditRow>(filter.sessionId, limit)
        : this.driver
            .prepare(
              `SELECT id, ts, actor_kind, actor_id, action, target, outcome, basis, session_id, request_id, details
               FROM audit_records ORDER BY ts ASC, id ASC LIMIT ?`,
            )
            .all<AuditRow>(limit)
    return rows.map(rowToAudit)
  }

  async saveProjection(
    sessionId: string,
    projection: SessionProjection,
    updatedAt: number,
  ): Promise<void> {
    this.driver
      .prepare(
        `INSERT INTO session_projections (session_id, last_seq, data, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET last_seq = excluded.last_seq, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(sessionId, projection.lastSeq, JSON.stringify(projection), updatedAt)
  }

  async getProjection(sessionId: string): Promise<SessionProjection | null> {
    const row = this.driver
      .prepare('SELECT data FROM session_projections WHERE session_id = ?')
      .get<ProjectionRow>(sessionId)
    return row ? (JSON.parse(row.data) as SessionProjection) : null
  }

  async createChangeSet(record: ChangeSetRecord): Promise<void> {
    this.driver
      .prepare(
        `INSERT INTO change_sets (id, session_id, status, baseline_ref, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.sessionId,
        record.status,
        record.baselineRef,
        record.createdAt,
        record.updatedAt,
      )
  }

  async getChangeSet(id: string): Promise<ChangeSetRecord | null> {
    const row = this.driver
      .prepare(
        'SELECT id, session_id, status, baseline_ref, created_at, updated_at FROM change_sets WHERE id = ?',
      )
      .get<ChangeSetRow>(id)
    return row ? rowToChangeSet(row) : null
  }

  async findChangeSetBySession(sessionId: string): Promise<ChangeSetRecord | null> {
    const row = this.driver
      .prepare(
        `SELECT id, session_id, status, baseline_ref, created_at, updated_at
         FROM change_sets WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get<ChangeSetRow>(sessionId)
    return row ? rowToChangeSet(row) : null
  }

  async updateChangeSetStatus(
    id: string,
    status: ChangeSetStatus,
    updatedAt: number,
  ): Promise<void> {
    this.driver
      .prepare('UPDATE change_sets SET status = ?, updated_at = ? WHERE id = ?')
      .run(status, updatedAt, id)
  }

  async listChangeSetFiles(changeSetId: string): Promise<ChangeSetFileRecord[]> {
    const rows = this.driver
      .prepare(
        `SELECT change_set_id, path, change, baseline_hash, current_hash, review, updated_at
         FROM change_set_files WHERE change_set_id = ? ORDER BY path ASC`,
      )
      .all<ChangeSetFileRow>(changeSetId)
    return rows.map(rowToChangeSetFile)
  }

  async upsertChangeSetFile(record: ChangeSetFileRecord): Promise<void> {
    this.driver
      .prepare(
        `INSERT INTO change_set_files (change_set_id, path, change, baseline_hash, current_hash, review, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(change_set_id, path) DO UPDATE SET
           change = excluded.change,
           baseline_hash = excluded.baseline_hash,
           current_hash = excluded.current_hash,
           review = excluded.review,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.changeSetId,
        record.path,
        record.change,
        record.baselineHash,
        record.currentHash,
        record.review,
        record.updatedAt,
      )
  }

  async deleteChangeSetFile(changeSetId: string, path: string): Promise<void> {
    this.driver
      .prepare('DELETE FROM change_set_files WHERE change_set_id = ? AND path = ?')
      .run(changeSetId, path)
  }

  async updateChangeSetFileReview(
    changeSetId: string,
    path: string,
    review: ChangeSetFileRecord['review'],
    currentHash: string | null,
    updatedAt: number,
  ): Promise<void> {
    this.driver
      .prepare(
        `UPDATE change_set_files SET review = ?, current_hash = ?, updated_at = ?
         WHERE change_set_id = ? AND path = ?`,
      )
      .run(review, currentHash, updatedAt, changeSetId, path)
  }
}
