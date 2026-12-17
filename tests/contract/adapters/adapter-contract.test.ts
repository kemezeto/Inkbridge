import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HeadlessHost } from '@inkbridge/server'
import { describe, expect, it } from 'vitest'
import { testAgentPath } from '../acp/helpers'

interface AgentLaunch {
  command: string
  args?: string[]
  env?: Record<string, string>
}

interface SmokeResult {
  stopReason: string
  messageCount: number
}

async function runAdapterSmoke(agent: AgentLaunch): Promise<SmokeResult> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-adapter-contract-'))
  const rawWorkspace = path.join(root, 'workspace')
  const rawData = path.join(root, 'data')
  fs.mkdirSync(path.join(rawWorkspace, 'src'), { recursive: true })
  fs.mkdirSync(rawData, { recursive: true })
  fs.writeFileSync(path.join(rawWorkspace, 'src', 'existing.txt'), 'hello-existing\n')
  const workspaceRoot = fs.realpathSync(rawWorkspace)
  const dataDir = fs.realpathSync(rawData)
  const host = await HeadlessHost.open({ dataDir, workspaceRoot, agent })
  try {
    const started = await host.startSession({ title: 'adapter-contract' })
    const caps = started.capabilities
    expect(caps.protocolVersion).toBeGreaterThanOrEqual(1)
    expect(typeof caps.loadSession).toBe('boolean')
    expect(typeof caps.sessionResume).toBe('boolean')
    expect(typeof caps.sessionClose).toBe('boolean')
    expect(Array.isArray(caps.authMethods)).toBe(true)
    expect((await host.getSession(started.record.id)).state).toBe('idle')

    const first = await host.prompt(
      started.record.id,
      'Adapter contract: reply briefly with hello.',
    )
    expect(typeof first.stopReason).toBe('string')
    expect(first.stopReason.length).toBeGreaterThan(0)
    expect((await host.getSession(started.record.id)).state).toBe('idle')

    const second = await host.prompt(started.record.id, 'Adapter contract: second turn.')
    expect(typeof second.stopReason).toBe('string')
    expect((await host.getSession(started.record.id)).state).toBe('idle')

    const events = await host.store.readAll(started.record.id)
    const seqs = events.map((event) => event.seq)
    expect(seqs).toEqual(seqs.map((_, index) => index + 1))
    const eventTypes = events.map((event) => event.type)
    expect(eventTypes[0]).toBe('session.started')
    expect(eventTypes.filter((type) => type === 'turn.started')).toHaveLength(2)
    expect(eventTypes.filter((type) => type === 'turn.completed')).toHaveLength(2)
    expect(eventTypes).toContain('user.message')
    expect(
      eventTypes.some((type) => type === 'message.delta' || type === 'message.completed'),
    ).toBe(true)
    const projection = await host.engine.getProjection(started.record.id)
    expect(projection.messages.length).toBeGreaterThanOrEqual(2)
    return { stopReason: first.stopReason, messageCount: projection.messages.length }
  } finally {
    await host.close().catch(() => {})
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('agent adapter contract (deterministic test agent)', () => {
  it('satisfies the normalized ACP adapter contract for two turns', async () => {
    const result = await runAdapterSmoke({ command: process.execPath, args: [testAgentPath] })
    expect(result.stopReason).toBe('end_turn')
    expect(result.messageCount).toBeGreaterThanOrEqual(4)
  }, 20_000)
})

const externalCommand = process.env.INKBRIDGE_ADAPTER_AGENT
const externalLabel = process.env.INKBRIDGE_ADAPTER_LABEL ?? externalCommand ?? 'external'

describe.skipIf(!externalCommand)(`agent adapter contract (external: ${externalLabel})`, () => {
  it('satisfies the normalized ACP adapter contract', async () => {
    const rawArgs = process.env.INKBRIDGE_ADAPTER_ARGS
    let args: string[] | undefined
    if (rawArgs) {
      const parsed: unknown = JSON.parse(rawArgs)
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
        throw new Error('INKBRIDGE_ADAPTER_ARGS must be a JSON string array')
      }
      args = parsed as string[]
    }
    const rawEnv = process.env.INKBRIDGE_ADAPTER_ENV
    let env: Record<string, string> | undefined
    if (rawEnv) {
      const parsed: unknown = JSON.parse(rawEnv)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('INKBRIDGE_ADAPTER_ENV must be a JSON object')
      }
      env = parsed as Record<string, string>
    }
    await runAdapterSmoke({
      command: externalCommand ?? '',
      ...(args ? { args } : {}),
      ...(env ? { env } : {}),
    })
  }, 180_000)
})
