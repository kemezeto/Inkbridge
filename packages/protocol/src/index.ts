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
  /** Optional discriminant (omitted on the wire by the server for compactness). */
  kind?: 'response'
  id: string
  ok: true
  result: TResult
}

export interface AccessFailure {
  kind?: 'response'
  id: string
  ok: false
  error: AccessError
}

export type AccessResponse<TResult = unknown> = AccessSuccess<TResult> | AccessFailure

export interface SubscriptionCursor {
  sessionId: string
  lastSeq: number
}

export interface AccessClientInfo {
  name: string
  version: string
}

/** First frame sent by a client on a local IPC connection before any request. */
export interface AccessHello {
  kind: 'hello'
  protocolVersion: number
  /** Local launch token (when the host requires one). */
  token?: string
  clientInfo?: AccessClientInfo
}

/** Server response to a valid hello; invalid handshakes receive protocol_error and are closed. */
export interface AccessWelcome {
  kind: 'welcome'
  protocolVersion: number
  serverInfo?: AccessClientInfo
}

export interface AccessSubscribeMessage {
  kind: 'subscribe'
  subscriptionId: string
  sessionId: string
  /** Replay events with seq > fromSeq; omit to receive only future events. */
  fromSeq?: number
}

/** Subscribe to a terminal's output chunks (Inc 5/6 terminal panel). */
export interface AccessTerminalSubscribeMessage {
  kind: 'terminal_subscribe'
  subscriptionId: string
  terminalId: string
  /** Replay terminal output chunks with seq > fromSeq; omit to receive only future chunks. */
  fromSeq?: number
}

export type AccessClientMessage =
  | AccessHello
  | AccessRequest
  | AccessSubscribeMessage
  | AccessTerminalSubscribeMessage
  | { kind: 'unsubscribe'; subscriptionId: string }
  | { kind: 'ping'; id: string }

export type AccessServerMessage =
  | AccessWelcome
  | AccessResponse
  | { kind: 'event'; subscriptionId: string; event: EventEnvelope }
  | { kind: 'subscribed'; subscriptionId: string; sessionId: string; lastSeq: number }
  | {
      kind: 'terminal_output'
      subscriptionId: string
      terminalId: string
      seq: number
      data: string
    }
  | {
      kind: 'terminal_subscribed'
      subscriptionId: string
      terminalId: string
      lastSeq: number
    }
  | { kind: 'pong'; id: string }
  | { kind: 'protocol_error'; error: AccessError }

/**
 * Transport abstraction used by client-sdk for one full-duplex message stream (NDJSON frames).
 * Node local sockets are implemented in packages/access; browser transports can implement the
 * same interface without Node builtins.
 */
export interface AccessTransportConnection {
  send(data: string): void
  close(): void
  onData(listener: (chunk: string) => void): void
  onClose(listener: () => void): void
  onError(listener: (error: Error) => void): void
}

export interface AccessTransport {
  connect(): Promise<AccessTransportConnection>
}
