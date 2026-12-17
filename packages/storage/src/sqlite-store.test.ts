import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildSessionProjection, EVENT_TYPES, type SessionProjection } from '@inkbridge/core'
import { afterEach, describe, expect, it } from 'vitest'
import { openSqlite } from './driver'
import { SqliteHostStore } from './sqlite-store'

const tempDirs: string[] = []

function makeStorePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-storage-'))
  tempDirs.push(dir)
  return path.join(dir, 'inkbridge.db')
}

function openStore(dbPath: string, options = {}): SqliteHostStore {
  const driver = openSqlite(dbPath)
  return new SqliteHostStore(driver, options)
}

async function seedSession(store: SqliteHostStore, id = 's1'): Promise<void> {
  await store.createSession({
    id,
    workspaceId: 'w1',
    agentId: 'acp-test',
    state: 'created',
    lastSeq: 0,
    createdAt: 1000,
    updatedAt: 1000,
  })
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('SqliteHostStore', () => {
  it('appends events with contiguous seq, round-trips fields and updates session tail', async () => {
    const dbPath = makeStorePath()
    const store = openStore(dbPath, { now: () => 5000 })
    await seedSession(store)
    const first = await store.append('s1', [
      {
        type: EVENT_TYPES.messageDelta,
        payload: { text: 'hello' },
        actor: { kind: 'agent', id: 'a1' },
        raw: { rawField: 1 },
        refs: { toolCallId: 'tc1' },
        redacted: ['secret'],
      },
      { type: EVENT_TYPES.messageCompleted, payload: { text: 'hello' } },
    ])
    expect(first.map((e) => e.seq)).toEqual([1, 2])
    expect(first[0]?.actor).toEqual({ kind: 'agent', id: 'a1' })
    expect(first[0]?.raw).toEqual({ rawField: 1 })
    expect(first[0]?.refs).toEqual({ toolCallId: 'tc1' })
    expect(first[0]?.redacted).toEqual(['secret'])
    expect(first[1]?.actor).toEqual({ kind: 'host', id: 'host' })

    const second = await store.append('s1', [
      { type: EVENT_TYPES.userMessage, payload: { text: 'hi' } },
    ])
    expect(second[0]?.seq).toBe(3)

    const all = await store.readAll('s1')
    expect(all.map((e) => e.seq)).toEqual([1, 2, 3])
    expect(all[2]?.payload).toEqual({ text: 'hi' })
    const after = await store.readAfter('s1', 1)
    expect(after.map((e) => e.seq)).toEqual([2, 3])
    const limited = await store.readAfter('s1', 0, 2)
    expect(limited.map((e) => e.seq)).toEqual([1, 2])
    expect(await store.lastSeq('s1')).toBe(3)

    const session = await store.getSession('s1')
    expect(session).toMatchObject({ id: 's1', state: 'created', lastSeq: 3 })
    await store.updateSessionState('s1', 'starting', 3, 6000)
    expect((await store.getSession('s1'))?.state).toBe('starting')
    expect(await store.listSessions()).toHaveLength(1)

    expect(store.integrityCheck()).toBe('ok')
    await store.close()

    const reopened = openStore(dbPath)
    expect((await reopened.readAll('s1')).map((e) => e.seq)).toEqual([1, 2, 3])
    await reopened.close()
  })

  it('commits concurrent appends without sequence gaps or duplicates', async () => {
    const dbPath = makeStorePath()
    const store = openStore(dbPath)
    await seedSession(store)
    const results = await Promise.all(
      Array.from({ length: 120 }, (_, i) =>
        store.append('s1', [{ type: EVENT_TYPES.messageDelta, payload: { i } }]),
      ),
    )
    const seqs = results.map((events) => events[0]?.seq).sort((a, b) => (a ?? 0) - (b ?? 0))
    expect(seqs).toEqual(Array.from({ length: 120 }, (_, i) => i + 1))
    await store.flush()
    const all = await store.readAll('s1')
    expect(all).toHaveLength(120)
    expect(all.map((e) => (e.payload as { i: number }).i).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 120 }, (_, i) => i),
    )
    expect((await store.getSession('s1'))?.lastSeq).toBe(120)
    await store.close()
  })

  it('rejects expectedLastSeq conflicts without writing', async () => {
    const store = openStore(makeStorePath())
    await seedSession(store)
    await store.append('s1', [{ type: EVENT_TYPES.userMessage, payload: { text: 'a' } }])
    await expect(
      store.append('s1', [{ type: EVENT_TYPES.userMessage, payload: { text: 'b' } }], {
        expectedLastSeq: 0,
      }),
    ).rejects.toThrow(/Seq conflict/)
    expect(await store.readAll('s1')).toHaveLength(1)
    await store.close()
  })

  it('rejects unknown sessions and empty drafts correctly', async () => {
    const store = openStore(makeStorePath())
    expect(await store.append('missing', [])).toEqual([])
    await expect(
      store.append('missing', [{ type: EVENT_TYPES.userMessage, payload: { text: 'x' } }]),
    ).rejects.toThrow(/unknown session/)
    await store.close()
  })

  it('rolls back the whole batch when one draft fails to serialize', async () => {
    const store = openStore(makeStorePath())
    await seedSession(store)
    await expect(
      store.append('s1', [
        { type: EVENT_TYPES.userMessage, payload: { text: 'ok' } },
        { type: EVENT_TYPES.messageDelta, payload: { text: 'bad', value: 1n } },
      ]),
    ).rejects.toThrow()
    expect(await store.readAll('s1')).toHaveLength(0)
    const next = await store.append('s1', [
      { type: EVENT_TYPES.userMessage, payload: { text: 'after' } },
    ])
    expect(next[0]?.seq).toBe(1)
    await store.close()
  })

  it('persists projections and audit records and rebuilds projections from events', async () => {
    const store = openStore(makeStorePath())
    await seedSession(store)
    await store.append('s1', [
      { type: EVENT_TYPES.userMessage, payload: { text: 'q' }, actor: { kind: 'user', id: 'u1' } },
      { type: EVENT_TYPES.messageDelta, payload: { text: 'ans', turnId: 't1' } },
    ])
    const projection = buildSessionProjection('s1', await store.readAll('s1'))
    await store.saveProjection('s1', projection, 7000)
    const loaded = await store.getProjection('s1')
    expect(loaded).toEqual(projection)
    const updated: SessionProjection = { ...projection, state: 'idle' }
    await store.saveProjection('s1', updated, 8000)
    expect((await store.getProjection('s1'))?.state).toBe('idle')
    expect(await store.getProjection('missing')).toBeNull()

    await store.appendAudit({
      id: 'a1',
      ts: 100,
      actor: { kind: 'user', id: 'u1' },
      action: 'permission.resolve',
      target: 'command:npm test',
      outcome: 'allow_once',
      basis: 'command_allow_rule',
      sessionId: 's1',
      requestId: 'p1',
      details: { command: 'npm test' },
    })
    await store.appendAudit({
      id: 'a2',
      ts: 200,
      actor: { kind: 'user', id: 'u1' },
      action: 'permission.resolve',
      outcome: 'reject_once',
      sessionId: 's1',
    })
    await store.appendAudit({
      id: 'a3',
      ts: 150,
      actor: { kind: 'host', id: 'host' },
      action: 'device.revoke',
      outcome: 'ok',
      sessionId: 'other',
    })
    const audit = await store.listAudit({ sessionId: 's1' })
    expect(audit.map((a) => a.id)).toEqual(['a1', 'a2'])
    expect(audit[0]?.details).toEqual({ command: 'npm test' })
    expect((await store.listAudit()).map((a) => a.id)).toEqual(['a1', 'a3', 'a2'])
    expect((await store.listAudit({ limit: 1 })).map((a) => a.id)).toEqual(['a1'])
    await store.close()
  })
})
