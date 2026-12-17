import type { EventEnvelope, SessionState } from '@inkbridge/protocol'

export interface TimelineUserItem {
  id: string
  kind: 'user'
  text: string
  ts: number
}

export interface TimelineAssistantItem {
  id: string
  kind: 'assistant'
  text: string
  completed: boolean
  ts: number
}

export interface TimelineThinkingItem {
  id: string
  kind: 'thinking'
  text: string
  completed: boolean
  ts: number
}

export interface TimelineToolItem {
  id: string
  kind: 'tool'
  toolCallId: string
  name: string
  title?: string
  status: string
  input?: unknown
  output?: string
  error?: string
  ts: number
}

export interface TimelinePlanStep {
  id?: string
  title: string
  status: string
}

export interface TimelinePlanItem {
  id: string
  kind: 'plan'
  steps: TimelinePlanStep[]
  ts: number
}

export interface TimelinePermissionSubject {
  type?: string
  command?: string
  cwd?: string
  path?: string
  description?: string
  toolCallId?: string
}

export interface TimelinePermissionItem {
  id: string
  kind: 'permission'
  requestId: string
  title: string
  description?: string
  subject?: TimelinePermissionSubject
  toolCallId?: string
  status: 'pending' | 'resolved'
  decision?: string
  decidedBy?: { kind?: string; id?: string }
  policyBasis?: string
  ts: number
}

export interface TimelineNoticeItem {
  id: string
  kind: 'notice'
  text: string
  ts: number
}

export type TimelineItem =
  | TimelineUserItem
  | TimelineAssistantItem
  | TimelineThinkingItem
  | TimelineToolItem
  | TimelinePlanItem
  | TimelinePermissionItem
  | TimelineNoticeItem

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function optionalString<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const text = asString(value)
  return text !== undefined ? ({ [key]: text } as Record<K, string>) : {}
}

/**
 * Pure UI reducer: projects an ordered session event list into timeline items.
 * Streaming assistant messages and thinking blocks are merged by messageId/turnId;
 * tool calls and permission cards are updated in place; unknown events are ignored.
 */
export function buildTimeline(events: readonly EventEnvelope[]): TimelineItem[] {
  const items: TimelineItem[] = []
  const openAssistant = new Map<string, TimelineAssistantItem>()
  const openThinking = new Map<string, TimelineThinkingItem>()
  const tools = new Map<string, TimelineToolItem>()
  const permissions = new Map<string, TimelinePermissionItem>()
  let lastAssistantKey: string | undefined

  const assistantKey = (payload: Record<string, unknown>): string =>
    asString(payload.messageId) ?? asString(payload.turnId) ?? 'assistant'

  for (const event of events) {
    const payload = asRecord(event.payload)
    switch (event.type) {
      case 'user.message': {
        items.push({
          id: event.id,
          kind: 'user',
          text: asString(payload.text) ?? '',
          ts: event.ts,
        })
        break
      }
      case 'message.delta': {
        const key = assistantKey(payload)
        let item =
          openAssistant.get(key) ??
          (key === 'assistant' && lastAssistantKey !== undefined
            ? openAssistant.get(lastAssistantKey)
            : undefined)
        if (!item) {
          item = { id: event.id, kind: 'assistant', text: '', completed: false, ts: event.ts }
          items.push(item)
          openAssistant.set(key, item)
          lastAssistantKey = key
        }
        item.text += asString(payload.text) ?? ''
        break
      }
      case 'message.completed': {
        const key = assistantKey(payload)
        const existing =
          openAssistant.get(key) ??
          (key === 'assistant' && lastAssistantKey !== undefined
            ? openAssistant.get(lastAssistantKey)
            : undefined)
        if (existing) {
          const finalText = asString(payload.text)
          if (existing.text.length === 0 && finalText !== undefined) existing.text = finalText
          existing.completed = true
          openAssistant.delete(key)
          if (key === 'assistant' && lastAssistantKey !== undefined) {
            openAssistant.delete(lastAssistantKey)
          }
        } else {
          items.push({
            id: event.id,
            kind: 'assistant',
            text: asString(payload.text) ?? '',
            completed: true,
            ts: event.ts,
          })
        }
        break
      }
      case 'thinking.delta': {
        const key = assistantKey(payload)
        let item = openThinking.get(key)
        if (!item) {
          item = { id: event.id, kind: 'thinking', text: '', completed: false, ts: event.ts }
          items.push(item)
          openThinking.set(key, item)
        }
        item.text += asString(payload.text) ?? ''
        break
      }
      case 'thinking.completed': {
        const key = assistantKey(payload)
        const item = openThinking.get(key)
        if (item) {
          const finalText = asString(payload.text)
          if (item.text.length === 0 && finalText !== undefined) item.text = finalText
          item.completed = true
          openThinking.delete(key)
        }
        break
      }
      case 'tool_call.started': {
        const toolCallId = asString(payload.toolCallId) ?? event.id
        const title = asString(payload.title)
        const item: TimelineToolItem = {
          id: event.id,
          kind: 'tool',
          toolCallId,
          name: asString(payload.name) ?? 'tool',
          status: 'pending',
          ts: event.ts,
          ...(title !== undefined ? { title } : {}),
          ...(payload.input !== undefined ? { input: payload.input } : {}),
        }
        items.push(item)
        tools.set(toolCallId, item)
        break
      }
      case 'tool_call.updated': {
        const toolCallId = asString(payload.toolCallId)
        const item = toolCallId !== undefined ? tools.get(toolCallId) : undefined
        if (!item) break
        const status = asString(payload.status)
        if (status !== undefined) item.status = status
        const title = asString(payload.title)
        if (title !== undefined) item.title = title
        const output = asString(payload.output)
        if (output !== undefined) item.output = output
        const error = asString(payload.error)
        if (error !== undefined) item.error = error
        break
      }
      case 'tool_call.completed': {
        const toolCallId = asString(payload.toolCallId)
        const item = toolCallId !== undefined ? tools.get(toolCallId) : undefined
        if (!item) break
        item.status = asString(payload.status) ?? 'completed'
        const output = asString(payload.output)
        if (output !== undefined) item.output = output
        const error = asString(payload.error)
        if (error !== undefined) item.error = error
        break
      }
      case 'plan.updated': {
        const rawSteps = Array.isArray(payload.steps) ? payload.steps : []
        const steps: TimelinePlanStep[] = rawSteps.map((step) => {
          const record = asRecord(step)
          const id = asString(record.id)
          return {
            title: asString(record.title) ?? '',
            status: asString(record.status) ?? 'pending',
            ...(id !== undefined ? { id } : {}),
          }
        })
        items.push({ id: event.id, kind: 'plan', steps, ts: event.ts })
        break
      }
      case 'permission.requested': {
        const requestId = asString(payload.requestId) ?? event.id
        const subjectRecord = asRecord(payload.subject)
        const subject =
          Object.keys(subjectRecord).length > 0
            ? (subjectRecord as unknown as TimelinePermissionSubject)
            : undefined
        const description = asString(payload.description)
        const toolCallId = asString(payload.toolCallId)
        const item: TimelinePermissionItem = {
          id: event.id,
          kind: 'permission',
          requestId,
          title: asString(payload.title) ?? '需要授权',
          status: 'pending',
          ts: event.ts,
          ...(description !== undefined ? { description } : {}),
          ...(subject !== undefined ? { subject } : {}),
          ...(toolCallId !== undefined ? { toolCallId } : {}),
        }
        items.push(item)
        permissions.set(requestId, item)
        break
      }
      case 'permission.resolved': {
        const requestId = asString(payload.requestId)
        const item = requestId !== undefined ? permissions.get(requestId) : undefined
        if (!item) break
        item.status = 'resolved'
        const decision = asString(payload.decision)
        if (decision !== undefined) item.decision = decision
        const policyBasis = asString(payload.policyBasis)
        if (policyBasis !== undefined) item.policyBasis = policyBasis
        const by = asRecord(payload.decidedBy)
        const kind = asString(by.kind)
        const id = asString(by.id)
        if (kind !== undefined || id !== undefined) {
          item.decidedBy = {
            ...(kind !== undefined ? { kind } : {}),
            ...(id !== undefined ? { id } : {}),
          }
        }
        break
      }
      case 'change_set.updated': {
        const fileCount = typeof payload.fileCount === 'number' ? payload.fileCount : 0
        const additions = typeof payload.additions === 'number' ? payload.additions : 0
        const deletions = typeof payload.deletions === 'number' ? payload.deletions : 0
        items.push({
          id: event.id,
          kind: 'notice',
          text: `变更集已更新：${fileCount} 个文件（+${additions} / -${deletions}）`,
          ts: event.ts,
        })
        break
      }
      default:
        break
    }
  }
  return items
}

export function deriveSessionState(events: readonly EventEnvelope[]): SessionState {
  let state: SessionState = 'created'
  for (const event of events) {
    if (event.type === 'session.status_changed') {
      const to = asString(asRecord(event.payload).to)
      if (to !== undefined) state = to as SessionState
    } else if (event.type === 'session.ended') {
      state = 'ended'
    }
  }
  return state
}

export function pendingPermissionItems(items: readonly TimelineItem[]): TimelinePermissionItem[] {
  return items.filter(
    (item): item is TimelinePermissionItem =>
      item.kind === 'permission' && item.status === 'pending',
  )
}

export { optionalString }
