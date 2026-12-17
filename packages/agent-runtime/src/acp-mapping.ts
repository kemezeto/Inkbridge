import type {
  ToolCallStatus as AcpToolCallStatus,
  ContentBlock,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
  ToolCallContent,
} from '@agentclientprotocol/sdk'
import {
  EVENT_TYPES,
  type EventDraft,
  type PermissionDecision,
  type ToolCallStatus,
} from '@inkbridge/core'
import type { AcpPermissionInput } from './types.js'

export interface AcpUpdateTracker {
  toolStatus: Map<string, ToolCallStatus>
}

export function createUpdateTracker(): AcpUpdateTracker {
  return { toolStatus: new Map<string, ToolCallStatus>() }
}

export function mapAcpToolStatus(
  status: AcpToolCallStatus | null | undefined,
): ToolCallStatus | undefined {
  if (!status) return undefined
  switch (status) {
    case 'pending':
      return 'pending'
    case 'in_progress':
      return 'running'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    default:
      return 'running'
  }
}

function textFromContent(content: ContentBlock | undefined): string | undefined {
  if (content && content.type === 'text') return content.text
  return undefined
}

function toolContentToText(content: ToolCallContent[] | null | undefined): string | undefined {
  if (!content || content.length === 0) return undefined
  const parts: string[] = []
  for (const item of content) {
    if (item.type === 'content') {
      const text = textFromContent(item.content)
      if (text !== undefined) parts.push(text)
    } else if (item.type === 'diff') {
      parts.push(`--- ${item.path}\n+++ ${item.path}\n${item.newText}`)
    }
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

/**
 * Maps one ACP v1 session/update notification payload to host event drafts.
 * Unknown update kinds are ignored for forward compatibility (contract C-6).
 */
export function mapAcpSessionUpdate(
  update: SessionUpdate,
  tracker: AcpUpdateTracker,
): EventDraft[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = textFromContent(update.content)
      if (text === undefined) return []
      return [
        {
          type: EVENT_TYPES.messageDelta,
          payload: {
            text,
            ...(update.messageId ? { messageId: update.messageId } : {}),
          },
        },
      ]
    }
    case 'agent_thought_chunk': {
      const text = textFromContent(update.content)
      if (text === undefined) return []
      return [
        {
          type: EVENT_TYPES.thinkingDelta,
          payload: {
            text,
            ...(update.messageId ? { messageId: update.messageId } : {}),
          },
        },
      ]
    }
    case 'tool_call': {
      const status = mapAcpToolStatus(update.status)
      const drafts: EventDraft[] = [
        {
          type: EVENT_TYPES.toolCallStarted,
          payload: {
            toolCallId: update.toolCallId,
            name: update.name ?? update.title ?? 'tool',
            title: update.title,
            ...(update.rawInput !== undefined ? { input: update.rawInput } : {}),
          },
        },
      ]
      const effective = status ?? 'pending'
      tracker.toolStatus.set(update.toolCallId, effective)
      if (effective !== 'pending') {
        drafts.push({
          type: EVENT_TYPES.toolCallUpdated,
          payload: { toolCallId: update.toolCallId, status: effective, title: update.title },
        })
      }
      return drafts
    }
    case 'tool_call_update': {
      const previous = tracker.toolStatus.get(update.toolCallId) ?? 'pending'
      const next = mapAcpToolStatus(update.status) ?? previous
      tracker.toolStatus.set(update.toolCallId, next)
      const output = toolContentToText(update.content)
      if (next === 'completed' || next === 'failed' || next === 'cancelled') {
        const finalStatus: 'completed' | 'failed' | 'cancelled' = next
        return [
          {
            type: EVENT_TYPES.toolCallCompleted,
            payload: {
              toolCallId: update.toolCallId,
              status: finalStatus,
              ...(output !== undefined ? { output } : {}),
            },
          },
        ]
      }
      return [
        {
          type: EVENT_TYPES.toolCallUpdated,
          payload: {
            toolCallId: update.toolCallId,
            status: next,
            ...(update.title ? { title: update.title } : {}),
            ...(output !== undefined ? { output } : {}),
          },
        },
      ]
    }
    case 'plan': {
      return [
        {
          type: EVENT_TYPES.planUpdated,
          payload: {
            steps: update.entries.map((entry, index) => ({
              id: `step-${index + 1}`,
              title: entry.content,
              status: entry.status,
            })),
          },
        },
      ]
    }
    case 'usage_update': {
      const cost = update.cost ?? undefined
      return [
        {
          type: EVENT_TYPES.usageUpdated,
          payload: {
            contextUsed: update.used,
            contextSize: update.size,
            ...(cost ? { costAmount: cost.amount, currency: cost.currency } : {}),
          },
        },
      ]
    }
    default:
      return []
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return undefined
}

function firstString(
  record: Record<string, unknown> | undefined,
  keys: string[],
): string | undefined {
  if (!record) return undefined
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

/**
 * Converts an ACP v1 session/request_permission request into the structured permission
 * input evaluated by the host PermissionBroker. The returned facts are what the approval UI
 * displays (command, cwd, resolved path, tool call) - never only the agent's prose title.
 */
export function mapAcpPermissionRequest(
  request: RequestPermissionRequest,
  fallbackCwd: string,
): AcpPermissionInput {
  const toolCall = request.toolCall
  const title = toolCall.title ?? 'Permission required'
  const toolCallId = toolCall.toolCallId
  const rawInput = asRecord(toolCall.rawInput)
  const command = firstString(rawInput, ['command', 'cmd', 'script'])
  const rawCwd = firstString(rawInput, ['cwd', 'workingDirectory', 'working_directory'])
  const cwd = rawCwd ?? fallbackCwd
  const rawPath = firstString(rawInput, ['path', 'file_path', 'filePath', 'target_file'])
  const locationPath = toolCall.locations?.[0]?.path
  const path = rawPath ?? locationPath
  const kind = toolCall.kind

  if (kind === 'execute' || command !== undefined) {
    const effectiveCommand = command ?? title
    return {
      policyRequest: { kind: 'command.execute', command: effectiveCommand, cwd },
      title,
      description: `${effectiveCommand}  (cwd: ${cwd})`,
      subject: { type: 'command', command: effectiveCommand, cwd },
      toolCallId,
    }
  }

  if (kind === 'read' || kind === 'search') {
    if (path !== undefined) {
      return {
        policyRequest: { kind: 'file.read', path, cwd: fallbackCwd },
        title,
        description: path,
        subject: { type: 'file', path, description: title },
        toolCallId,
      }
    }
  } else if (kind === 'edit' || kind === 'delete' || kind === 'move' || path !== undefined) {
    const targetPath = path ?? title
    return {
      policyRequest: { kind: 'file.write', path: targetPath, cwd: fallbackCwd },
      title,
      description: targetPath,
      subject: { type: 'file', path: targetPath, description: title },
      toolCallId,
    }
  }

  return {
    policyRequest: { kind: 'other', target: title },
    title,
    ...(toolCall.rawInput !== undefined ? { description: title } : {}),
    subject: { type: 'other', description: title },
    toolCallId,
  }
}

export function selectPermissionOptionId(
  options: RequestPermissionRequest['options'],
  decision: PermissionDecision,
): string | undefined {
  if (decision === 'cancelled') return undefined
  const preference: Record<Exclude<PermissionDecision, 'cancelled'>, string[]> = {
    allow_once: ['allow_once', 'allow_always'],
    allow_session: ['allow_always', 'allow_once'],
    reject_once: ['reject_once', 'reject_always'],
    reject_always: ['reject_always', 'reject_once'],
  }
  for (const wantedKind of preference[decision]) {
    const match = options.find((option) => option.kind === wantedKind)
    if (match) return match.optionId
  }
  return undefined
}

export function toAcpPermissionResponse(
  options: RequestPermissionRequest['options'],
  decision: PermissionDecision,
): RequestPermissionResponse {
  const optionId = selectPermissionOptionId(options, decision)
  if (optionId === undefined) return { outcome: { outcome: 'cancelled' } }
  return { outcome: { outcome: 'selected', optionId } }
}
