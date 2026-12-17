import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openSqlite, type SqliteDriver, SqliteHostStore } from '@inkbridge/storage'
import { afterEach, describe, expect, it } from 'vitest'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

class FaultInjectingDriver implements SqliteDriver {
  failNextCommit = false
  failNextRun = false
  private readonly inner: SqliteDriver

  constructor(inner: SqliteDriver) {
    this.inner = inner
  }

  exec(sql: string): void {
    if (this.failNextCommit && sql.trim().toUpperCase() === 'COMMIT') {
      this.failNextCommit = false
      throw new Error('simulated disk full (ENOSPC) during commit')
    }
    this.inner.exec(sql)
  }

  prepare(sql: string) {
    const statement = this.inner.prepare(sql)
    const isInsert = sql.trim().toUpperCase().startsWith('INSERT INTO EVENTS')
    return {
      run: (...params: Parameters<typeof statement.run>) => {
        if (this.failNextRun && isInsert) {
          this.failNextRun = false
          throw new Error('simulated I/O error (EIO) during insert')
        }
        statement.run(...params)
      },
      get: <T = unknown>(...params: Parameters<typeof statement.get>) =>
        statement.get<T>(...params),
      all: <T = unknown>(...params: Parameters<typeof statement.all>) =>
        statement.all<T>(...params),
    }
  }

  transaction<T>(fn: () => T): T {
    this.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.exec('ROLLBACK')
      } catch {
        // ignore rollback errors
      }
      throw error
    }
  }

  close(): void {
    this.inner.close()
  }

  integrityCheck(): string {
    return this.inner.integrityCheck()
  }
}

describe('storage fault handling (simulated disk errors)', () => {
  it('rolls back failed commits/inserts without corrupting sequence or data and recovers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-fault-'))
    tempDirs.push(dir)
    const dbPath = path.join(dir, 'inkbridge.db')
    const realDriver = openSqlite(dbPath)
    const faultDriver = new FaultInjectingDriver(realDriver)
    const store = new SqliteHostStore(faultDriver)
    await store.createSession({
      id: 's1',
      workspaceId: 'w1',
      agentId: 'test',
      state: 'created',
      lastSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    })
    const first = await store.append('s1', [{ type: 'message.delta', payload: { text: 'ok-1' } }])
    expect(first[0]?.seq).toBe(1)

    // Failure during INSERT rolls back the transaction and does not consume a seq.
    faultDriver.failNextRun = true
    await expect(
      store.append('s1', [{ type: 'message.delta', payload: { text: 'lost' } }]),
    ).rejects.toThrow(/simulated I\/O error/)
    expect((await store.readAll('s1')).map((event) => event.seq)).toEqual([1])

    // Failure during COMMIT also rolls back and surfaces a clear error.
    faultDriver.failNextCommit = true
    await expect(
      store.append('s1', [{ type: 'message.delta', payload: { text: 'lost-commit' } }]),
    ).rejects.toThrow(/simulated disk full/)
    const afterFailures = await store.readAll('s1')
    expect(afterFailures.map((event) => event.seq)).toEqual([1])
    expect((afterFailures[0]?.payload as { text: string } | undefined)?.text).toBe('ok-1')

    // The store remains usable after the transient fault clears.
    const recovered = await store.append('s1', [
      { type: 'message.delta', payload: { text: 'ok-2' } },
    ])
    expect(recovered[0]?.seq).toBe(2)
    expect((await store.getSession('s1'))?.lastSeq).toBe(2)
    expect(store.integrityCheck()).toBe('ok')
    await store.close()

    const reopened = new SqliteHostStore(openSqlite(dbPath))
    expect((await reopened.readAll('s1')).map((event) => event.seq)).toEqual([1, 2])
    expect(reopened.integrityCheck()).toBe('ok')
    await reopened.close()
  })
})
