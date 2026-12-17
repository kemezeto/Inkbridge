import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'
import type { EventDraft } from './events.js'
import type { SessionProjection } from './projection.js'

/**
 * Repository and infrastructure ports defined by the core (ADR-0006).
 * Concrete implementations (SQLite, filesystem, OS keychain) live in packages/storage.
 */

export interface EventLog {
  append(
    sessionId: string,
    drafts: readonly EventDraft[],
    options?: { expectedLastSeq?: number },
  ): Promise<EventEnvelope[]>
  readAfter(sessionId: string, afterSeq: number, limit?: number): Promise<EventEnvelope[]>
  readAll(sessionId: string): Promise<EventEnvelope[]>
  lastSeq(sessionId: string): Promise<number>
  flush?(): Promise<void>
  close(): Promise<void> | void
}

export interface SessionRecord {
  id: string
  workspaceId: string
  agentId: string
  state: SessionState
  lastSeq: number
  createdAt: number
  updatedAt: number
  title?: string
}

export interface SessionRepository {
  createSession(record: SessionRecord): Promise<void>
  getSession(id: string): Promise<SessionRecord | null>
  listSessions(): Promise<SessionRecord[]>
  updateSessionState(
    id: string,
    state: SessionState,
    lastSeq: number,
    updatedAt: number,
  ): Promise<void>
}

export interface AuditRecord {
  id: string
  ts: number
  actor: Actor
  action: string
  target?: string
  outcome: string
  basis?: string
  sessionId?: string
  requestId?: string
  details?: Record<string, unknown>
}

export interface AuditLog {
  appendAudit(record: AuditRecord): Promise<void>
  listAudit(filter?: { sessionId?: string; limit?: number }): Promise<AuditRecord[]>
}

export interface ProjectionStore {
  saveProjection(sessionId: string, projection: SessionProjection, updatedAt: number): Promise<void>
  getProjection(sessionId: string): Promise<SessionProjection | null>
}

/** Storage port used by the session engine: event log + session catalog + audit + projections. */
export interface SessionStore extends EventLog, SessionRepository, AuditLog, ProjectionStore {}

export interface BlobStore {
  /** Stores bytes content-addressed by SHA-256; returns the hex hash. Idempotent. */
  put(data: Uint8Array): Promise<string>
  /** Reads bytes and verifies their hash; throws if missing or corrupted. */
  get(hash: string): Promise<Uint8Array>
  has(hash: string): Promise<boolean>
  collectGarbage(options: {
    referenced: ReadonlySet<string>
    graceMs?: number
    now?: number
  }): Promise<{ deleted: string[]; kept: number }>
}

export interface SecretStore {
  get(name: string): Promise<string | null>
  set(name: string, value: string): Promise<void>
  delete(name: string): Promise<boolean>
  list(): Promise<string[]>
}

export type ChangeSetStatus = 'open' | 'committed' | 'closed'
export type ChangeSetFileChange = 'modified' | 'added' | 'deleted'
export type ChangeSetFileReview = 'pending' | 'accepted' | 'discarded'

export interface ChangeSetRecord {
  id: string
  sessionId: string
  status: ChangeSetStatus
  baselineRef: string | null
  createdAt: number
  updatedAt: number
}

export interface ChangeSetFileRecord {
  changeSetId: string
  path: string
  change: ChangeSetFileChange
  baselineHash: string | null
  currentHash: string | null
  review: ChangeSetFileReview
  updatedAt: number
}

export interface ChangeSetStore {
  createChangeSet(record: ChangeSetRecord): Promise<void>
  getChangeSet(id: string): Promise<ChangeSetRecord | null>
  findChangeSetBySession(sessionId: string): Promise<ChangeSetRecord | null>
  updateChangeSetStatus(id: string, status: ChangeSetStatus, updatedAt: number): Promise<void>
  listChangeSetFiles(changeSetId: string): Promise<ChangeSetFileRecord[]>
  upsertChangeSetFile(record: ChangeSetFileRecord): Promise<void>
  deleteChangeSetFile(changeSetId: string, path: string): Promise<void>
  updateChangeSetFileReview(
    changeSetId: string,
    path: string,
    review: ChangeSetFileReview,
    currentHash: string | null,
    updatedAt: number,
  ): Promise<void>
}
