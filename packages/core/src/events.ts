import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'

/** Event type constants used across the Host (docs/03-agent-integration.md section 5, docs/04). */
export const EVENT_TYPES = {
  sessionStarted: 'session.started',
  sessionStatusChanged: 'session.status_changed',
  sessionEnded: 'session.ended',
  userMessage: 'user.message',
  turnStarted: 'turn.started',
  turnCompleted: 'turn.completed',
  messageDelta: 'message.delta',
  messageCompleted: 'message.completed',
  thinkingDelta: 'thinking.delta',
  thinkingCompleted: 'thinking.completed',
  toolCallStarted: 'tool_call.started',
  toolCallUpdated: 'tool_call.updated',
  toolCallCompleted: 'tool_call.completed',
  permissionRequested: 'permission.requested',
  permissionResolved: 'permission.resolved',
  changeSetUpdated: 'change_set.updated',
  terminalOutput: 'terminal.output',
  terminalExit: 'terminal.exit',
  planUpdated: 'plan.updated',
  usageUpdated: 'usage.updated',
} as const

export type KnownEventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES]

export type ToolCallStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'

export type PermissionDecision =
  'allow_once' | 'allow_session' | 'reject_once' | 'reject_always' | 'cancelled'

export interface PermissionSubject {
  type: 'command' | 'tool_call' | 'file' | 'other'
  command?: string
  cwd?: string
  path?: string
  toolCallId?: string
  description?: string
}

export interface SessionStartedPayload {
  workspaceId: string
  agentId: string
  cwd?: string
  title?: string
}

export interface SessionStatusChangedPayload {
  from: SessionState
  to: SessionState
  reason?: string
  /** Present on the starting -> idle transition once the ACP agent session is created. */
  agentSessionId?: string
  /** Canonical working directory of the session (used to reattach after Host restart). */
  cwd?: string
}

export interface SessionEndedPayload {
  reason: string
}

export interface UserMessagePayload {
  text: string
}

export interface TurnStartedPayload {
  turnId: string
}

export interface TurnCompletedPayload {
  turnId: string
  stopReason: string
}

export interface MessageDeltaPayload {
  text: string
  turnId?: string
  messageId?: string
}

export interface MessageCompletedPayload {
  text?: string
  turnId?: string
  messageId?: string
}

export interface ThinkingDeltaPayload {
  text: string
  turnId?: string
  messageId?: string
}

export interface ThinkingCompletedPayload {
  text?: string
  turnId?: string
  messageId?: string
}

export interface ToolCallStartedPayload {
  toolCallId: string
  name: string
  title?: string
  input?: unknown
}

export interface ToolCallUpdatedPayload {
  toolCallId: string
  status: ToolCallStatus
  title?: string
  output?: string
  error?: string
}

export interface ToolCallCompletedPayload {
  toolCallId: string
  status: 'completed' | 'failed' | 'cancelled'
  output?: string
  error?: string
}

export interface PermissionRequestedPayload {
  requestId: string
  title: string
  description?: string
  subject?: PermissionSubject
  toolCallId?: string
}

export interface PermissionResolvedPayload {
  requestId: string
  decision: PermissionDecision
  decidedBy: Actor
  policyBasis: string
  decidedAt: number
}

export interface ChangeSetUpdatedPayload {
  changeSetId: string
  fileCount: number
  additions?: number
  deletions?: number
  status?: string
}

export interface TerminalOutputPayload {
  terminalId: string
  data: string
}

export interface TerminalExitPayload {
  terminalId: string
  exitCode: number | null
  signal?: string
}

export interface PlanUpdatedPayload {
  steps: Array<{ id: string; title: string; status: string }>
}

export interface UsageUpdatedPayload {
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  /** Context tokens currently used (ACP usage_update.used). */
  contextUsed?: number
  /** Total context window size (ACP usage_update.size). */
  contextSize?: number
  /** Cost amount/currency when reported by the agent. */
  costAmount?: number
  currency?: string
}

export interface EventPayloadMap {
  [EVENT_TYPES.sessionStarted]: SessionStartedPayload
  [EVENT_TYPES.sessionStatusChanged]: SessionStatusChangedPayload
  [EVENT_TYPES.sessionEnded]: SessionEndedPayload
  [EVENT_TYPES.userMessage]: UserMessagePayload
  [EVENT_TYPES.turnStarted]: TurnStartedPayload
  [EVENT_TYPES.turnCompleted]: TurnCompletedPayload
  [EVENT_TYPES.messageDelta]: MessageDeltaPayload
  [EVENT_TYPES.messageCompleted]: MessageCompletedPayload
  [EVENT_TYPES.thinkingDelta]: ThinkingDeltaPayload
  [EVENT_TYPES.thinkingCompleted]: ThinkingCompletedPayload
  [EVENT_TYPES.toolCallStarted]: ToolCallStartedPayload
  [EVENT_TYPES.toolCallUpdated]: ToolCallUpdatedPayload
  [EVENT_TYPES.toolCallCompleted]: ToolCallCompletedPayload
  [EVENT_TYPES.permissionRequested]: PermissionRequestedPayload
  [EVENT_TYPES.permissionResolved]: PermissionResolvedPayload
  [EVENT_TYPES.changeSetUpdated]: ChangeSetUpdatedPayload
  [EVENT_TYPES.terminalOutput]: TerminalOutputPayload
  [EVENT_TYPES.terminalExit]: TerminalExitPayload
  [EVENT_TYPES.planUpdated]: PlanUpdatedPayload
  [EVENT_TYPES.usageUpdated]: UsageUpdatedPayload
}

export type KnownEvent = {
  [K in keyof EventPayloadMap]: EventEnvelope<EventPayloadMap[K]> & { type: K }
}[keyof EventPayloadMap]

/** Draft passed to EventLog.append before seq/id/ts are assigned by storage. */
export interface EventDraft<TPayload = unknown> {
  type: string
  payload: TPayload
  actor?: Actor
  schema?: number
  raw?: unknown
  refs?: Record<string, string>
  redacted?: string[]
  ts?: number
}
