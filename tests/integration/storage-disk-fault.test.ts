import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openSqlite, SqliteHostStore } from '@inkbridge/storage'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const writerFixture = path.join(here, 'fixtures', 'append-until-limit.mjs')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.chmodSync(dir, 0o700)
      for (const entry of fs.readdirSync(dir)) {
        try {
          fs.chmodSync(path.join(dir, entry), 0o600)
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function runWithFileSizeLimit(
  command: string,
  args: string[],
  limitBlocks: number,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    // RLIMIT_FSIZE is enforced by the kernel even for root; ignore SIGXFSZ so write(2) returns
    // EFBIG/ENOSPC to SQLite instead of terminating the writer process.
    const shell = `trap '' XFSZ; ulimit -f ${limitBlocks}; exec "$@"`
    const child = spawn('bash', ['-c', shell, 'bash', command, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.once('error', reject)
    child.once('exit', (code) => resolve({ stdout, stderr, code }))
  })
}

describe('real filesystem fault handling', () => {
  it('handles a kernel file-size limit (disk-full-like EFBIG) without corrupting the log and recovers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-disklimit-'))
    tempDirs.push(dir)
    const dbPath = path.join(dir, 'inkbridge.db')

    const seed = new SqliteHostStore(openSqlite(dbPath))
    await seed.createSession({
      id: 's1',
      workspaceId: 'w1',
      agentId: 'test',
      state: 'created',
      lastSeq: 0,
      createdAt: 1,
      updatedAt: 1,
    })
    await seed.append('s1', [{ type: 'message.delta', payload: { text: 'seed' } }])
    await seed.close()

    // 512 blocks (256 KiB) leaves room for the initial database + WAL, then large events fail.
    const result = await runWithFileSizeLimit(
      process.execPath,
      [writerFixture, dbPath, 's1', String(32 * 1024)],
      512,
    )
    const lines = result.stdout.trim().split('\n').filter(Boolean)
    const report = JSON.parse(lines.at(-1) ?? '{}') as {
      failed?: boolean
      appended?: number
      message?: string
      phase?: string
    }
    expect(result.code).toBe(0)
    expect(report.failed).toBe(true)
    expect(report.phase).not.toBe('open')
    expect(report.appended ?? 0).toBeGreaterThan(0)
    expect(typeof report.message).toBe('string')
    expect(report.message?.length ?? 0).toBeGreaterThan(0)

    const reopened = new SqliteHostStore(openSqlite(dbPath))
    try {
      expect(reopened.integrityCheck()).toBe('ok')
      const events = await reopened.readAll('s1')
      expect(events[0]?.seq).toBe(1)
      for (let index = 0; index < events.length; index += 1) {
        expect(events[index]?.seq).toBe(index + 1)
      }
      expect(events.length).toBe(1 + (report.appended ?? 0))
      // Once space is available again, writing continues with contiguous seq.
      const recovered = await reopened.append('s1', [
        { type: 'message.delta', payload: { text: 'after-fault' } },
      ])
      expect(recovered[0]?.seq).toBe(events.length + 1)
      expect(reopened.integrityCheck()).toBe('ok')
    } finally {
      await reopened.close()
    }
  }, 30_000)

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0
  it.skipIf(isRoot)(
    'reports a clear error on a read-only data directory and recovers after permissions return',
    async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-readonly-'))
      tempDirs.push(dir)
      const dbPath = path.join(dir, 'inkbridge.db')
      const store = new SqliteHostStore(openSqlite(dbPath))
      await store.createSession({
        id: 's1',
        workspaceId: 'w1',
        agentId: 'test',
        state: 'created',
        lastSeq: 0,
        createdAt: 1,
        updatedAt: 1,
      })
      await store.append('s1', [{ type: 'message.delta', payload: { text: 'before' } }])
      await store.close()

      for (const name of fs.readdirSync(dir)) {
        fs.chmodSync(path.join(dir, name), 0o400)
      }
      fs.chmodSync(dir, 0o500)
      let failure: unknown
      try {
        const readonlyStore = new SqliteHostStore(openSqlite(dbPath))
        try {
          await readonlyStore.append('s1', [
            { type: 'message.delta', payload: { text: 'blocked' } },
          ])
        } catch (error) {
          failure = error
        } finally {
          await readonlyStore.close().catch(() => {})
        }
      } catch (error) {
        failure = error
      } finally {
        fs.chmodSync(dir, 0o700)
        for (const name of fs.readdirSync(dir)) {
          fs.chmodSync(path.join(dir, name), 0o600)
        }
      }
      expect(failure).toBeTruthy()
      expect(String(failure)).toMatch(/readonly|read-only|unable to open|disk|write/i)

      const recovered = new SqliteHostStore(openSqlite(dbPath))
      try {
        expect(recovered.integrityCheck()).toBe('ok')
        expect((await recovered.readAll('s1')).map((event) => event.seq)).toEqual([1])
        const next = await recovered.append('s1', [
          { type: 'message.delta', payload: { text: 'after-readonly' } },
        ])
        expect(next[0]?.seq).toBe(2)
      } finally {
        await recovered.close()
      }
    },
    30_000,
  )
})
