import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HeadlessHost } from '@inkbridge/server'
import {
  parseAcpTranscript,
  serializeAcpTranscript,
  summarizeAcpTranscript,
} from '@inkbridge/testkit'
import { afterEach, describe, expect, it } from 'vitest'
import { assertSeqContiguous } from '../contract/acp/helpers'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const recordProxy = path.join(repoRoot, 'packages/testkit/dist/acp-record-proxy.js')
const replayAgent = path.join(repoRoot, 'packages/testkit/dist/acp-replay-agent.js')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function makeFixture(): { root: string; workspaceRoot: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-transcript-'))
  roots.push(root)
  const rawWorkspace = path.join(root, 'workspace')
  const rawData = path.join(root, 'data')
  fs.mkdirSync(path.join(rawWorkspace, 'src'), { recursive: true })
  fs.mkdirSync(rawData, { recursive: true })
  fs.writeFileSync(path.join(rawWorkspace, 'src', 'existing.txt'), 'hello-existing\n')
  return {
    root,
    workspaceRoot: fs.realpathSync(rawWorkspace),
    dataDir: fs.realpathSync(rawData),
  }
}

async function recordTranscript(
  transcriptPath: string,
  prompt: string,
  autoDecideAsk?: 'allow_once' | 'reject_once',
): Promise<{ lastAssistantText: string; eventTypes: string[] }> {
  const fixture = makeFixture()
  const host = await HeadlessHost.open({
    dataDir: fixture.dataDir,
    workspaceRoot: fixture.workspaceRoot,
    agent: {
      command: process.execPath,
      args: [
        recordProxy,
        '--out',
        transcriptPath,
        '--agent',
        'test-agent',
        '--',
        process.execPath,
        testAgent,
      ],
    },
    ...(autoDecideAsk ? { autoDecideAsk } : {}),
  })
  try {
    const started = await host.startSession({ title: 'recorded' })
    const result = await host.prompt(started.record.id, prompt)
    expect(result.stopReason).toBe('end_turn')
    const events = await host.store.readAll(started.record.id)
    const projection = await host.engine.getProjection(started.record.id)
    const assistant = projection.messages.filter((message) => message.role === 'assistant').at(-1)
    return {
      lastAssistantText: assistant?.text ?? '',
      eventTypes: events.map((event) => event.type),
    }
  } finally {
    await host.close()
  }
}

async function replayTranscript(
  transcriptPath: string,
  prompt: string,
  autoDecideAsk?: 'allow_once' | 'reject_once',
): Promise<{ lastAssistantText: string; eventTypes: string[]; seqs: number[] }> {
  const fixture = makeFixture()
  const host = await HeadlessHost.open({
    dataDir: fixture.dataDir,
    workspaceRoot: fixture.workspaceRoot,
    agent: { command: process.execPath, args: [replayAgent, transcriptPath] },
    ...(autoDecideAsk ? { autoDecideAsk } : {}),
  })
  try {
    const started = await host.startSession({ title: 'replayed' })
    const result = await host.prompt(started.record.id, prompt)
    expect(result.stopReason).toBe('end_turn')
    const events = await host.store.readAll(started.record.id)
    const projection = await host.engine.getProjection(started.record.id)
    const assistant = projection.messages.filter((message) => message.role === 'assistant').at(-1)
    return {
      lastAssistantText: assistant?.text ?? '',
      eventTypes: events.map((event) => event.type),
      seqs: events.map((event) => event.seq),
    }
  } finally {
    await host.close()
  }
}

describe('ACP transcript recording and deterministic replay', () => {
  it('records real test-agent frames and replays the same conversation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-transcript-file-'))
    roots.push(dir)
    const transcriptPath = path.join(dir, 'basic.jsonl')
    const recorded = await recordTranscript(transcriptPath, 'hello transcript')
    expect(recorded.lastAssistantText).toBe('Echo: hello transcript')

    const raw = fs.readFileSync(transcriptPath, 'utf8')
    const parsed = parseAcpTranscript(raw)
    expect(parsed.meta).toMatchObject({ agent: 'test-agent', version: 1 })
    const summary = summarizeAcpTranscript(parsed.frames)
    expect(summary.methods).toEqual(['initialize', 'session/new', 'session/prompt'])
    expect(summary.agentResponses).toBeGreaterThanOrEqual(3)
    expect(summary.agentNotifications).toBeGreaterThan(0)
    expect(parseAcpTranscript(serializeAcpTranscript(parsed)).frames).toHaveLength(
      parsed.frames.length,
    )

    const replayed = await replayTranscript(transcriptPath, 'hello transcript')
    expect(replayed.lastAssistantText).toBe(recorded.lastAssistantText)
    assertSeqContiguous(replayed.seqs)
    // Normalized event sequence matches the recording.
    expect(replayed.eventTypes).toEqual(recorded.eventTypes)
  }, 30_000)

  it('replays an agent-initiated permission request against the live client', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-transcript-perm-'))
    roots.push(dir)
    const transcriptPath = path.join(dir, 'permission.jsonl')
    const recorded = await recordTranscript(transcriptPath, '[permission:write]', 'allow_once')
    expect(recorded.lastAssistantText).toBe('write-allowed')
    expect(recorded.eventTypes).toContain('permission.requested')
    expect(recorded.eventTypes).toContain('permission.resolved')

    const summary = summarizeAcpTranscript(
      parseAcpTranscript(fs.readFileSync(transcriptPath, 'utf8')).frames,
    )
    expect(summary.agentRequests).toBeGreaterThanOrEqual(1)
    expect(summary.clientResponses).toBeGreaterThanOrEqual(1)

    const replayed = await replayTranscript(transcriptPath, '[permission:write]', 'allow_once')
    expect(replayed.lastAssistantText).toBe('write-allowed')
    expect(replayed.eventTypes).toContain('permission.requested')
    expect(replayed.eventTypes).toContain('permission.resolved')
    assertSeqContiguous(replayed.seqs)
    expect(replayed.eventTypes).toEqual(recorded.eventTypes)
  }, 30_000)
})
