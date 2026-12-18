/**
 * ACP transcript format and helpers (M2 Inc 0b): newline-delimited JSON recordings of ACP v1
 * JSON-RPC frames between a client (Host) and an agent, used by the record proxy and the
 * deterministic replay agent for adapter contract tests.
 */
export const ACP_TRANSCRIPT_FORMAT = 'inkbridge.acp-transcript'
export const ACP_TRANSCRIPT_VERSION = 1

export type AcpTranscriptDirection = 'client->agent' | 'agent->client'

export interface AcpTranscriptMeta {
  type: 'meta'
  format: string
  version: number
  recordedAt: string
  agent?: string
  note?: string
}

export interface AcpTranscriptFrame {
  type: 'frame'
  dir: AcpTranscriptDirection
  ts?: number
  message: unknown
}

export interface ParsedAcpTranscript {
  meta?: AcpTranscriptMeta
  frames: AcpTranscriptFrame[]
}

export interface AcpTranscriptSummary {
  clientRequests: number
  clientNotifications: number
  clientResponses: number
  agentRequests: number
  agentNotifications: number
  agentResponses: number
  methods: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function serializeAcpTranscript(transcript: ParsedAcpTranscript): string {
  const lines: string[] = []
  if (transcript.meta) {
    lines.push(
      JSON.stringify({
        ...transcript.meta,
        type: 'meta',
        format: ACP_TRANSCRIPT_FORMAT,
        version: ACP_TRANSCRIPT_VERSION,
      }),
    )
  }
  for (const frame of transcript.frames) {
    lines.push(JSON.stringify({ ...frame, type: 'frame' }))
  }
  return `${lines.join('\n')}\n`
}

export function parseAcpTranscript(text: string): ParsedAcpTranscript {
  const frames: AcpTranscriptFrame[] = []
  let meta: AcpTranscriptMeta | undefined
  const lines = text.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim()
    if (!line) continue
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch (error) {
      throw new Error(
        `Invalid ACP transcript JSON on line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    if (!isRecord(value)) throw new Error(`Invalid ACP transcript line ${index + 1}: not an object`)
    if (value.type === 'meta') {
      if (value.format !== ACP_TRANSCRIPT_FORMAT) {
        throw new Error(`Unsupported ACP transcript format: ${String(value.format)}`)
      }
      if (value.version !== ACP_TRANSCRIPT_VERSION) {
        throw new Error(`Unsupported ACP transcript version: ${String(value.version)}`)
      }
      const parsedMeta: AcpTranscriptMeta = {
        type: 'meta',
        format: ACP_TRANSCRIPT_FORMAT,
        version: ACP_TRANSCRIPT_VERSION,
        recordedAt: typeof value.recordedAt === 'string' ? value.recordedAt : '',
        ...(typeof value.agent === 'string' ? { agent: value.agent } : {}),
        ...(typeof value.note === 'string' ? { note: value.note } : {}),
      }
      meta = parsedMeta
      continue
    }
    if (value.type !== 'frame') {
      throw new Error(
        `Invalid ACP transcript line ${index + 1}: unknown type ${String(value.type)}`,
      )
    }
    if (value.dir !== 'client->agent' && value.dir !== 'agent->client') {
      throw new Error(`Invalid ACP transcript line ${index + 1}: unknown dir ${String(value.dir)}`)
    }
    if (!isRecord(value.message)) {
      throw new Error(`Invalid ACP transcript line ${index + 1}: message must be an object`)
    }
    frames.push({
      type: 'frame',
      dir: value.dir,
      ...(typeof value.ts === 'number' ? { ts: value.ts } : {}),
      message: value.message,
    })
  }
  return { ...(meta ? { meta } : {}), frames }
}

export function summarizeAcpTranscript(
  frames: readonly AcpTranscriptFrame[],
): AcpTranscriptSummary {
  const summary: AcpTranscriptSummary = {
    clientRequests: 0,
    clientNotifications: 0,
    clientResponses: 0,
    agentRequests: 0,
    agentNotifications: 0,
    agentResponses: 0,
    methods: [],
  }
  for (const frame of frames) {
    if (!isRecord(frame.message)) continue
    const message = frame.message
    const hasMethod = typeof message.method === 'string'
    const hasId = message.id !== undefined && message.id !== null
    if (frame.dir === 'client->agent') {
      if (hasMethod && hasId) {
        summary.clientRequests += 1
        summary.methods.push(message.method as string)
      } else if (hasMethod) summary.clientNotifications += 1
      else if (hasId) summary.clientResponses += 1
    } else if (hasMethod && hasId) summary.agentRequests += 1
    else if (hasMethod) summary.agentNotifications += 1
    else if (hasId) summary.agentResponses += 1
  }
  return summary
}
