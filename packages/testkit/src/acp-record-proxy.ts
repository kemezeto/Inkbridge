#!/usr/bin/env node
// ACP recording proxy (M2 Inc 0b): transparent stdio proxy that records JSON-RPC frames in both
// directions to a newline-delimited transcript file.
// Usage: node acp-record-proxy.js --out <transcript.jsonl> [--agent <label>] [--note <text>] -- <cmd> [args...]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import {
  ACP_TRANSCRIPT_FORMAT,
  ACP_TRANSCRIPT_VERSION,
  type AcpTranscriptDirection,
} from './acp-transcript.js'

function fail(message: string): never {
  console.error(`[acp-record-proxy] ${message}`)
  process.exit(1)
}

const argv = process.argv.slice(2)
let outPath: string | undefined
let agentLabel: string | undefined
let note: string | undefined
let commandIndex = -1
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === '--') {
    commandIndex = index + 1
    break
  }
  if (arg === '--out') {
    outPath = argv[index + 1]
    index += 1
  } else if (arg === '--agent') {
    agentLabel = argv[index + 1]
    index += 1
  } else if (arg === '--note') {
    note = argv[index + 1]
    index += 1
  } else {
    fail(`unknown argument: ${arg}`)
  }
}
if (!outPath) fail('missing --out <transcript.jsonl>')
if (commandIndex < 0 || commandIndex >= argv.length) fail('missing agent command after --')
const command = argv[commandIndex] as string
const args = argv.slice(commandIndex + 1)

const fd = fs.openSync(outPath, 'w')
fs.writeSync(
  fd,
  `${JSON.stringify({
    type: 'meta',
    format: ACP_TRANSCRIPT_FORMAT,
    version: ACP_TRANSCRIPT_VERSION,
    recordedAt: new Date().toISOString(),
    agent: agentLabel ?? command,
    ...(note ? { note } : {}),
  })}\n`,
)

function record(dir: AcpTranscriptDirection, message: unknown): void {
  try {
    fs.writeSync(fd, `${JSON.stringify({ type: 'frame', dir, ts: Date.now(), message })}\n`)
  } catch {
    // ignore recording failures; the proxy should keep forwarding the session
  }
}

function attachRecorder(stream: NodeJS.ReadableStream, dir: AcpTranscriptDirection): void {
  let buffer = ''
  stream.on('data', (chunk: Buffer | string) => {
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (line.length > 0) {
        try {
          record(dir, JSON.parse(line))
        } catch {
          // non-JSON output is forwarded untouched but not recorded
        }
      }
      newline = buffer.indexOf('\n')
    }
  })
}

const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
attachRecorder(process.stdin, 'client->agent')
attachRecorder(child.stdout, 'agent->client')
process.stdin.pipe(child.stdin)
child.stdout.pipe(process.stdout)
child.stderr.pipe(process.stderr)
process.stdin.on('end', () => {
  try {
    child.stdin.end()
  } catch {
    // ignore
  }
})

let finished = false
function finish(code: number): void {
  if (finished) return
  finished = true
  try {
    fs.closeSync(fd)
  } catch {
    // ignore
  }
  process.exitCode = code
}
child.once('error', (error) => {
  console.error(`[acp-record-proxy] failed to start agent: ${error.message}`)
  finish(127)
})
child.once('exit', (code, signal) => {
  finish(code ?? (signal ? 1 : 0))
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    try {
      child.kill(signal)
    } catch {
      // ignore
    }
  })
}
