// Shared protocol skeleton (M1 Inc 0). Kept dependency-free and portable across Node and browsers.
// See docs/04-sessions-and-data-model.md and docs/14-m1-kickoff.md.

/** Version of the persisted/exported event envelope schema. */
export const SCHEMA_VERSION = 1 as const

/** Version of the local/remote access frame protocol (bumped on breaking changes). */
export const PROTOCOL_VERSION = 1 as const

export type SessionState =
  | 'created'
  | 'starting'
  | 'idle'
  | 'running'
  | 'awaiting_permission'
  | 'awaiting_input'
  | 'paused'
  | 'ended'
  | 'failed'
  | 'archived'

export type ActorKind = 'user' | 'agent' | 'host' | 'workflow' | 'plugin' | 'terminal'

export interface Actor {
  kind: ActorKind
  id: string
}

/** Append-only session event envelope (docs/04-sessions-and-data-model.md section 2.2). */
export interface EventEnvelope<TPayload = unknown> {
  id: string
  sessionId: string
  seq: number
  ts: number
  actor: Actor
  type: string
  schema: number
  payload: TPayload
  raw?: unknown
  refs?: Record<string, string>
  redacted?: string[]
}

export interface AccessRequest<TParams = unknown> {
  id: string
  method: string
  params: TParams
  idempotencyKey?: string
}

export interface AccessError {
  code: string
  message: string
  details?: unknown
}

export interface AccessSuccess<TResult = unknown> {
  id: string
  ok: true
  result: TResult
}

export interface AccessFailure {
  id: string
  ok: false
  error: AccessError
}

export type AccessResponse<TResult = unknown> = AccessSuccess<TResult> | AccessFailure

export interface SubscriptionCursor {
  sessionId: string
  lastSeq: number
}

export type AccessClientMessage =
  | AccessRequest
  | { kind: 'subscribe'; subscriptionId: string; sessionId: string; fromSeq?: number }
  | { kind: 'unsubscribe'; subscriptionId: string }
  | { kind: 'ping'; id: string }

export type AccessServerMessage =
  | AccessResponse
  | { kind: 'event'; subscriptionId: string; event: EventEnvelope }
  | { kind: 'subscribed'; subscriptionId: string; sessionId: string; lastSeq: number }
  | { kind: 'pong'; id: string }
  | { kind: 'protocol_error'; error: AccessError }
