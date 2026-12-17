import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'
import type {
  ChangeSetUpdatedPayload,
  MessageCompletedPayload,
  MessageDeltaPayload,
  PermissionDecision,
  PermissionRequestedPayload,
  PermissionResolvedPayload,
  PermissionSubject,
  SessionEndedPayload,
  SessionStatusChangedPayload,
  ToolCallCompletedPayload,
  ToolCallStartedPayload,
  ToolCallStatus,
  ToolCallUpdatedPayload,
  UsageUpdatedPayload,
  UserMessagePayload,
} from './events.js'

export interface MessageView {
  id: string
  role: 'user' | 'assistant'
  text: string
  completed: boolean
  ts: number
}

export interface ToolCallView {
  toolCallId: string
  name: string
  title?: string
  input?: unknown
  status: ToolCallStatus
  output?: string
  error?: string
  startedAt: number
  updatedAt: number
}

export interface PendingPermissionView {
  requestId: string
  title: string
  description?: string
  subject?: PermissionSubject
  toolCallId?: string
  requestedAt: number
}

export interface PermissionDecisionView {
  requestId: string
  decision: PermissionDecision
  decidedBy: Actor
  basis: string
  decidedAt: number
}

export interface ChangeSetSummaryView {
  changeSetId: string
  fileCount: number
  additions: number
  deletions: number
  status: string
  updatedAt: number
}

export interface SessionProjection {
  sessionId: string
  state: SessionState
  lastSeq: number
  lastEventTs: number
  messages: MessageView[]
  toolCalls: Record<string, ToolCallView>
  pendingPermissions: Record<string, PendingPermissionView>
  permissionDecisions: PermissionDecisionView[]
  changeSet?: ChangeSetSummaryView
  usage?: UsageUpdatedPayload
  endingReason?: string
}

export function emptyProjection(sessionId: string): SessionProjection {
  return {
    sessionId,
    state: 'created',
    lastSeq: 0,
    lastEventTs: 0,
    messages: [],
    toolCalls: {},
    pendingPermissions: {},
    permissionDecisions: [],
  }
}

/**
 * Pure projection of a session event stream into UI-facing views.
 * Events are expected in `seq` order (EventLog.readAll guarantees ordering).
 * Deterministic and side-effect free so it can be used for rebuilds and tests.
 */
export function buildSessionProjection(
  sessionId: string,
  events: ReadonlyArray<EventEnvelope>,
): SessionProjection {
  const projection = emptyProjection(sessionId)
  const openAssistant = new Map<string, MessageView>()
  let lastAssistantKey: string | undefined

  const assistantKey = (payload: { messageId?: string; turnId?: string }): string =>
    payload.messageId ?? payload.turnId ?? 'assistant'

  const findOrCreateAssistant = (
    event: EventEnvelope,
    payload: { messageId?: string; turnId?: string },
  ): MessageView => {
    const key = assistantKey(payload)
    let message = openAssistant.get(key)
    if (!message && key === 'assistant' && lastAssistantKey) {
      message = openAssistant.get(lastAssistantKey)
    }
    if (!message) {
      message = {
        id: payload.messageId ?? `msg-${event.seq}`,
        role: 'assistant',
        text: '',
        completed: false,
        ts: event.ts,
      }
      projection.messages.push(message)
      openAssistant.set(key, message)
      lastAssistantKey = key
    }
    return message
  }

  for (const event of events) {
    if (event.seq > projection.lastSeq) projection.lastSeq = event.seq
    if (event.ts > projection.lastEventTs) projection.lastEventTs = event.ts

    switch (event.type) {
      case 'session.status_changed': {
        const payload = event.payload as SessionStatusChangedPayload
        projection.state = payload.to
        break
      }
      case 'session.ended': {
        const payload = event.payload as SessionEndedPayload
        projection.state = 'ended'
        projection.endingReason = payload.reason
        break
      }
      case 'user.message': {
        const payload = event.payload as UserMessagePayload
        projection.messages.push({
          id: event.id,
          role: 'user',
          text: payload.text,
          completed: true,
          ts: event.ts,
        })
        break
      }
      case 'message.delta': {
        const payload = event.payload as MessageDeltaPayload
        const message = findOrCreateAssistant(event, payload)
        message.text += payload.text
        break
      }
      case 'message.completed': {
        const payload = event.payload as MessageCompletedPayload
        const key = assistantKey(payload)
        const existing =
          openAssistant.get(key) ??
          (key === 'assistant' && lastAssistantKey
            ? openAssistant.get(lastAssistantKey)
            : undefined)
        if (existing) {
          if (existing.text.length === 0 && payload.text !== undefined) existing.text = payload.text
          existing.completed = true
          if (existing.text.length === 0 && payload.text === undefined) existing.text = ''
          openAssistant.delete(key)
          if (key === 'assistant') openAssistant.delete(lastAssistantKey ?? '')
        } else {
          projection.messages.push({
            id: payload.messageId ?? `msg-${event.seq}`,
            role: 'assistant',
            text: payload.text ?? '',
            completed: true,
            ts: event.ts,
          })
        }
        break
      }
      case 'tool_call.started': {
        const payload = event.payload as ToolCallStartedPayload
        const view: ToolCallView = {
          toolCallId: payload.toolCallId,
          name: payload.name,
          status: 'pending',
          startedAt: event.ts,
          updatedAt: event.ts,
          ...(payload.title !== undefined ? { title: payload.title } : {}),
          ...(payload.input !== undefined ? { input: payload.input } : {}),
        }
        projection.toolCalls[payload.toolCallId] = view
        break
      }
      case 'tool_call.updated': {
        const payload = event.payload as ToolCallUpdatedPayload
        const view = projection.toolCalls[payload.toolCallId]
        if (view) {
          view.status = payload.status
          view.updatedAt = event.ts
          if (payload.title !== undefined) view.title = payload.title
          if (payload.output !== undefined) view.output = payload.output
          if (payload.error !== undefined) view.error = payload.error
        }
        break
      }
      case 'tool_call.completed': {
        const payload = event.payload as ToolCallCompletedPayload
        const view = projection.toolCalls[payload.toolCallId]
        if (view) {
          view.status = payload.status
          view.updatedAt = event.ts
          if (payload.output !== undefined) view.output = payload.output
          if (payload.error !== undefined) view.error = payload.error
        }
        break
      }
      case 'permission.requested': {
        const payload = event.payload as PermissionRequestedPayload
        projection.pendingPermissions[payload.requestId] = {
          requestId: payload.requestId,
          title: payload.title,
          requestedAt: event.ts,
          ...(payload.description !== undefined ? { description: payload.description } : {}),
          ...(payload.subject !== undefined ? { subject: payload.subject } : {}),
          ...(payload.toolCallId !== undefined ? { toolCallId: payload.toolCallId } : {}),
        }
        break
      }
      case 'permission.resolved': {
        const payload = event.payload as PermissionResolvedPayload
        delete projection.pendingPermissions[payload.requestId]
        projection.permissionDecisions.push({
          requestId: payload.requestId,
          decision: payload.decision,
          decidedBy: payload.decidedBy,
          basis: payload.policyBasis,
          decidedAt: payload.decidedAt,
        })
        break
      }
      case 'change_set.updated': {
        const payload = event.payload as ChangeSetUpdatedPayload
        projection.changeSet = {
          changeSetId: payload.changeSetId,
          fileCount: payload.fileCount,
          additions: payload.additions ?? 0,
          deletions: payload.deletions ?? 0,
          status: payload.status ?? 'in_progress',
          updatedAt: event.ts,
        }
        break
      }
      case 'usage.updated': {
        projection.usage = { ...(event.payload as UsageUpdatedPayload) }
        break
      }
      default:
        break
    }
  }

  return projection
}
