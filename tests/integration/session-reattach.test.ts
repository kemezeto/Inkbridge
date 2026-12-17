import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HeadlessHost } from '@inkbridge/server'
import { afterEach, describe, expect, it } from 'vitest'
import { assertSeqContiguous, testAgentPath } from '../contract/acp/helpers'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('session reattach after Host restart', () => {
  it('reattaches a persisted idle session to a fresh agent process and continues seq', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-reattach-'))
    roots.push(root)
    const workspaceRoot = fs.realpathSync(
      fs.mkdirSync(path.join(root, 'workspace'), { recursive: true }) ??
        path.join(root, 'workspace'),
    )
    const dataDir = fs.realpathSync(
      fs.mkdirSync(path.join(root, 'data'), { recursive: true }) ?? path.join(root, 'data'),
    )
    const agent = { command: process.execPath, args: [testAgentPath] }

    const host1 = await HeadlessHost.open({ dataDir, workspaceRoot, agent })
    let sessionId = ''
    try {
      const started = await host1.startSession({ title: 'reattach' })
      sessionId = started.record.id
      expect(started.acpSessionId).toBe('acp-test-1')
      const first = await host1.prompt(sessionId, 'before restart')
      expect(first.stopReason).toBe('end_turn')
    } finally {
      await host1.close()
    }

    const host2 = await HeadlessHost.open({ dataDir, workspaceRoot, agent })
    try {
      const persisted = await host2.getSession(sessionId)
      expect(persisted.state).toBe('idle')

      const second = await host2.prompt(sessionId, 'after restart')
      expect(second.stopReason).toBe('end_turn')

      const events = await host2.store.readAll(sessionId)
      assertSeqContiguous(events.map((event) => event.seq))
      const turnIds = events
        .filter((event) => event.type === 'turn.started')
        .map((event) => (event.payload as { turnId: string }).turnId)
      expect(turnIds).toEqual(['turn-1', 'turn-2'])
      const projection = await host2.engine.getProjection(sessionId)
      expect(projection.messages.map((message) => message.text)).toEqual([
        'before restart',
        'Echo: before restart',
        'after restart',
        'Echo: after restart',
      ])
    } finally {
      await host2.close()
    }
  }, 30_000)
})
