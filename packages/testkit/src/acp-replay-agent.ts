#!/usr/bin/env node
// Deterministic ACP replay agent (M2 Inc 0b): replays the agent side of a recorded transcript
// (see acp-record-proxy.ts) over JSON-RPC stdio. Agent-initiated requests (permission, fs,
// terminal) are sent live to the client and replay continues after the client responds; the
// recorded client response is discarded. Client notifications such as session/cancel are
// ignored (recorded prompt flow continues) — replay is intended for contract regression of
// successful/denied flows, not timing-sensitive cancellation tests.
// Usage: node acp-replay-agent.js <transcript.jsonl>  (or INKBRIDGE_REPLAY_TRANSCRIPT env)
import fs from 'node:fs'
import readline from 'node:readline'
import { parseAcpTranscript } from './acp-transcript.js'

interface JsonRpcMessage {
  jsonrpc?: string
  id?: unknown
  method?: string
  params?: unknown
  result?: unknown
  error?: unknown
}

type ScriptEntry =
  | { kind: 'notification'; method: string; params?: unknown }
  | { kind: 'agent_request'; method: string; params?: unknown }
  | { kind: 'response'; result?: unknown; error?: unknown }

interface RequestScript {
  method: string
  entries: ScriptEntry[]
  used: boolean
  hasResponse: boolean
}

function asMessage(value: unknown): JsonRpcMessage | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRpcMessage)
    : null
}

const transcriptPath = process.argv[2] ?? process.env.INKBRIDGE_REPLAY_TRANSCRIPT
if (!transcriptPath) {
  console.error(
    '[acp-replay-agent] missing transcript path (argument or INKBRIDGE_REPLAY_TRANSCRIPT)',
  )
  process.exit(1)
}
let parsed: ReturnType<typeof parseAcpTranscript>
try {
  parsed = parseAcpTranscript(fs.readFileSync(transcriptPath, 'utf8'))
} catch (error) {
  console.error(
    `[acp-replay-agent] failed to read transcript: ${error instanceof Error ? error.message : String(error)}`,
  )
  process.exit(1)
}

// Build replay scripts keyed by client request method (occurrence order).
const scriptsByMethod = new Map<string, RequestScript[]>()
const scriptsById = new Map<string, RequestScript>()
let activeScript: RequestScript | null = null
for (const frame of parsed.frames) {
  const message = asMessage(frame.message)
  if (!message) continue
  const hasMethod = typeof message.method === 'string'
  const hasId = message.id !== undefined && message.id !== null
  if (frame.dir === 'client->agent') {
    if (hasMethod && hasId) {
      const script: RequestScript = {
        method: message.method as string,
        entries: [],
        used: false,
        hasResponse: false,
      }
      scriptsById.set(String(message.id), script)
      const list = scriptsByMethod.get(script.method) ?? []
      list.push(script)
      scriptsByMethod.set(script.method, list)
      activeScript = script
    }
    // Client responses (to agent requests) and notifications are driven live / ignored.
    continue
  }
  if (!activeScript) continue
  if (hasMethod && hasId) {
    activeScript.entries.push({
      kind: 'agent_request',
      method: message.method as string,
      ...(message.params !== undefined ? { params: message.params } : {}),
    })
  } else if (hasMethod) {
    activeScript.entries.push({
      kind: 'notification',
      method: message.method as string,
      ...(message.params !== undefined ? { params: message.params } : {}),
    })
  } else if (hasId) {
    const script = scriptsById.get(String(message.id))
    if (!script) continue
    if (message.error !== undefined) {
      script.entries.push({ kind: 'response', error: message.error })
    } else {
      script.entries.push({ kind: 'response', result: message.result })
    }
    script.hasResponse = true
    if (activeScript === script) activeScript = null
  }
}

function send(message: JsonRpcMessage): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

const pendingAgentRequests = new Map<string, (message: JsonRpcMessage) => void>()
let agentRequestCounter = 0

async function playScript(clientId: unknown, script: RequestScript): Promise<void> {
  script.used = true
  let responded = false
  for (const entry of script.entries) {
    if (entry.kind === 'notification') {
      send({
        method: entry.method,
        ...(entry.params !== undefined ? { params: entry.params } : {}),
      })
    } else if (entry.kind === 'agent_request') {
      agentRequestCounter += 1
      const requestId = `replay-${agentRequestCounter}`
      const responsePromise = new Promise<JsonRpcMessage>((resolve) => {
        pendingAgentRequests.set(requestId, resolve)
      })
      send({
        id: requestId,
        method: entry.method,
        ...(entry.params !== undefined ? { params: entry.params } : {}),
      })
      await responsePromise
    } else {
      if (entry.error !== undefined) {
        send({ id: clientId, error: entry.error })
      } else {
        send({ id: clientId, result: entry.result ?? null })
      }
      responded = true
    }
  }
  if (!responded) {
    send({
      id: clientId,
      error: { code: -32000, message: 'Transcript has no recorded response for this request' },
    })
  }
  script.used = true
}

const input = readline.createInterface({ input: process.stdin })
input.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let message: JsonRpcMessage | null
  try {
    message = asMessage(JSON.parse(trimmed))
  } catch {
    return
  }
  if (!message) return
  const hasMethod = typeof message.method === 'string'
  const hasId = message.id !== undefined && message.id !== null
  if (!hasMethod && hasId) {
    const requestId = String(message.id)
    const resolve = pendingAgentRequests.get(requestId)
    if (resolve) {
      pendingAgentRequests.delete(requestId)
      resolve(message)
    }
    return
  }
  if (!hasMethod || !hasId) return // client notifications (e.g. session/cancel) ignored
  const method = message.method as string
  const candidates = scriptsByMethod.get(method) ?? []
  const script = candidates.find((item) => !item.used)
  if (!script) {
    send({
      id: message.id,
      error: {
        code: -32000,
        message: `No recorded response for ${method} in transcript ${transcriptPath}`,
      },
    })
    return
  }
  void playScript(message.id, script).catch((error: unknown) => {
    send({
      id: message.id,
      error: {
        code: -32000,
        message: `Replay failed: ${error instanceof Error ? error.message : String(error)}`,
      },
    })
  })
})
input.on('close', () => {
  process.exitCode = 0
})
