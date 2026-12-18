import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalSocketTransport } from '@inkbridge/access'
import { AccessClient, AccessClientError } from '@inkbridge/client-sdk'
import { HeadlessHost } from '@inkbridge/server'
import { afterEach, describe, expect, it } from 'vitest'
import { testAgentPath } from '../contract/acp/helpers'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function makeFixture(): { workspaceRoot: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-multi-agent-'))
  roots.push(root)
  const rawWorkspace = path.join(root, 'workspace')
  const rawData = path.join(root, 'data')
  fs.mkdirSync(rawWorkspace, { recursive: true })
  fs.mkdirSync(rawData, { recursive: true })
  return { workspaceRoot: fs.realpathSync(rawWorkspace), dataDir: fs.realpathSync(rawData) }
}

const agentLaunch = () => ({ command: process.execPath, args: [testAgentPath] })
const agents = () => ({ alpha: agentLaunch(), beta: agentLaunch() })

describe('multi-agent Host configuration', () => {
  it('selects configured agents per session, validates ids and resolves via access API', async () => {
    const fixture = makeFixture()
    const host = await HeadlessHost.open({
      ...fixture,
      agent: agentLaunch(),
      agents: agents(),
    })
    try {
      expect(host.listAgentIds()).toEqual(['alpha', 'beta'])
      expect(host.defaultAgentId()).toBe('alpha')

      const defaultStarted = await host.startSession({ title: 'default-agent' })
      expect(defaultStarted.record.agentId).toBe('alpha')
      await host.prompt(defaultStarted.record.id, 'hello alpha')

      const betaStarted = await host.startSession({ title: 'beta-session', agentId: 'beta' })
      expect(betaStarted.record.agentId).toBe('beta')
      const betaResult = await host.prompt(betaStarted.record.id, 'hello beta')
      expect(betaResult.stopReason).toBe('end_turn')
      expect((await host.engine.getProjection(betaStarted.record.id)).messages.at(-1)?.text).toBe(
        'Echo: hello beta',
      )

      expect(() => host.startSession({ agentId: 'missing' })).toThrow(/Unknown agent: missing/)

      const access = await host.startAccessServer({
        socketPath: path.join(fixture.dataDir, 'run', 'host.sock'),
        authToken: 'multi-secret',
      })
      const client = new AccessClient({
        transport: new LocalSocketTransport(access.socketPath),
        authToken: access.authToken,
        autoReconnect: false,
      })
      try {
        await client.connect()
        expect(await client.request('agent.list')).toEqual({
          agents: ['alpha', 'beta'],
          defaultAgentId: 'alpha',
        })
        const started = await client.request<{ session: { agentId: string } }>('session.start', {
          title: 'via-access',
          agentId: 'beta',
        })
        expect(started.session.agentId).toBe('beta')
        await expect(
          client.request('session.start', { title: 'bad', agentId: 'nope' }),
        ).rejects.toBeInstanceOf(AccessClientError)
        await expect(
          client.request('session.start', { title: 'bad', agentId: 'nope' }),
        ).rejects.toMatchObject({ code: 'invalid_params' })
      } finally {
        await client.close()
      }
    } finally {
      await host.close()
    }
  }, 30_000)

  it('reattaches a persisted session using its own agentId after Host restart', async () => {
    const fixture = makeFixture()
    const first = await HeadlessHost.open({ ...fixture, agent: agentLaunch(), agents: agents() })
    let sessionId = ''
    try {
      const started = await first.startSession({ agentId: 'beta', title: 'beta-persist' })
      sessionId = started.record.id
      await first.prompt(sessionId, 'before restart')
    } finally {
      await first.close()
    }

    const second = await HeadlessHost.open({ ...fixture, agent: agentLaunch(), agents: agents() })
    try {
      const result = await second.prompt(sessionId, 'after restart')
      expect(result.stopReason).toBe('end_turn')
      expect((await second.getSession(sessionId)).agentId).toBe('beta')
      expect((await second.engine.getProjection(sessionId)).messages.at(-1)?.text).toBe(
        'Echo: after restart',
      )
    } finally {
      await second.close()
    }
  }, 30_000)
})
