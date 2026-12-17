import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSessionProjection } from '@inkbridge/core'
import { openSqlite, SqliteHostStore } from '@inkbridge/storage'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const childPath = path.join(here, 'helpers', 'store-writer-child.mjs')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

interface ChildRun {
  lastAck: number
  ackCount: number
}

function runWriterAndKill(
  dbPath: string,
  killAfterAcks: number,
  delayMs: number,
): Promise<ChildRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [childPath, dbPath, 's1'], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let buffer = ''
    let lastAck = 0
    let ackCount = 0
    let killed = false
    let killTimer: NodeJS.Timeout | undefined
    const safety = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('writer child timed out'))
    }, 10_000)

    child.stdout.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString()
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line.startsWith('ACK ')) {
          lastAck = Number(line.slice(4))
          ackCount += 1
          if (!killed && ackCount >= killAfterAcks) {
            killed = true
            killTimer = setTimeout(() => child.kill('SIGKILL'), delayMs)
          }
        }
        index = buffer.indexOf('\n')
      }
    })
    child.on('error', (error) => {
      clearTimeout(safety)
      reject(error)
    })
    child.on('exit', () => {
      clearTimeout(safety)
      if (killTimer) clearTimeout(killTimer)
      resolve({ lastAck, ackCount })
    })
  })
}

describe('storage crash recovery (SQLite WAL + group commit)', () => {
  it('keeps acked events, contiguity and integrity across repeated SIGKILL and WAL tail truncation', async () => {
    const dir = makeTempDir('inkbridge-crash-')
    const dbPath = path.join(dir, 'inkbridge.db')

    // pre-create the session so the child only appends
    {
      const store = new SqliteHostStore(openSqlite(dbPath))
      const now = 1000
      await store.createSession({
        id: 's1',
        workspaceId: 'w1',
        agentId: 'crash-test-agent',
        state: 'created',
        lastSeq: 0,
        createdAt: now,
        updatedAt: now,
      })
      await store.close()
    }

    const ROUNDS = Number(process.env.INKBRIDGE_CRASH_ROUNDS ?? 40)
    if (!Number.isInteger(ROUNDS) || ROUNDS < 1) throw new Error('Invalid INKBRIDGE_CRASH_ROUNDS')
    let totalAcked = 0
    let truncatedTailTests = 0
    let truncatedTailOk = 0
    const failures: string[] = []

    for (let round = 0; round < ROUNDS; round += 1) {
      const { lastAck, ackCount } = await runWriterAndKill(
        dbPath,
        2 + Math.floor(Math.random() * 10),
        Math.random() * 6,
      )
      if (ackCount === 0) failures.push(`round ${round}: child produced no ACKs`)
      if (lastAck > totalAcked) totalAcked = lastAck

      // Snapshot db+wal right after SIGKILL (before any open/checkpoint), truncate a tail copy, verify it.
      if (round % 8 === 0) {
        const walPath = `${dbPath}-wal`
        if (fs.existsSync(walPath) && fs.statSync(walPath).size > 64) {
          const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-wal-trunc-'))
          tempDirs.push(copyDir)
          const copyDb = path.join(copyDir, 'copy.db')
          fs.copyFileSync(dbPath, copyDb)
          const walData = fs.readFileSync(walPath)
          const cut = Math.max(0, walData.length - (17 + Math.floor(Math.random() * 64)))
          fs.writeFileSync(`${copyDb}-wal`, walData.subarray(0, cut))
          const shmPath = `${dbPath}-shm`
          if (fs.existsSync(shmPath)) fs.copyFileSync(shmPath, `${copyDb}-shm`)
          truncatedTailTests += 1
          try {
            const copyStore = new SqliteHostStore(openSqlite(copyDb))
            const integrity = copyStore.integrityCheck()
            const events = await copyStore.readAll('s1')
            const contiguous = events.every((event, index) => event.seq === index + 1)
            if (integrity === 'ok' && contiguous) truncatedTailOk += 1
            else
              failures.push(
                `round ${round} truncated copy: integrity=${integrity} contiguous=${contiguous}`,
              )
            await copyStore.close()
          } catch (error) {
            failures.push(`round ${round} truncated copy open failed: ${String(error)}`)
          }
        }
      }

      // Verify the live database after crash.
      const store = new SqliteHostStore(openSqlite(dbPath))
      try {
        const integrity = store.integrityCheck()
        if (integrity !== 'ok') failures.push(`round ${round}: integrity_check=${integrity}`)
        const events = await store.readAll('s1')
        const contiguous = events.every((event, index) => event.seq === index + 1)
        const maxSeq = events.at(-1)?.seq ?? 0
        if (!contiguous)
          failures.push(
            `round ${round}: non-contiguous seq (max=${maxSeq}, count=${events.length})`,
          )
        if (maxSeq < lastAck)
          failures.push(`round ${round}: acked event lost (lastAck=${lastAck}, max=${maxSeq})`)
        const projection = buildSessionProjection('s1', events)
        if (projection.lastSeq !== maxSeq)
          failures.push(`round ${round}: projection lastSeq mismatch`)
      } finally {
        await store.close()
      }
    }

    expect(failures).toEqual([])
    expect(truncatedTailTests).toBeGreaterThan(0)
    expect(truncatedTailOk).toBe(truncatedTailTests)

    const finalStore = new SqliteHostStore(openSqlite(dbPath))
    const finalEvents = await finalStore.readAll('s1')
    expect(finalEvents.length).toBeGreaterThanOrEqual(totalAcked)
    expect(finalEvents.every((event, index) => event.seq === index + 1)).toBe(true)
    expect(finalStore.integrityCheck()).toBe('ok')
    await finalStore.close()
  }, 60_000)
})
