// Storage baseline benchmark (Inc 1): group commit ack latency at a target event rate and projection rebuild.
// Run after `pnpm build`: node tests/perf/storage-bench.mjs [durationSeconds] [eventsPerSecond]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildSessionProjection } from '../../packages/core/dist/index.js'
import { openSqlite, SqliteHostStore } from '../../packages/storage/dist/index.js'

const durationSeconds = Number(process.argv[2] ?? 10)
const rate = Number(process.argv[3] ?? 1000)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-bench-'))
const dbPath = path.join(dir, 'inkbridge.db')
const driver = openSqlite(dbPath)
const store = new SqliteHostStore(driver, { now: () => Date.now() })
const baseTime = Date.now()

function pct(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

try {
  await store.createSession({
    id: 'bench-write',
    workspaceId: 'w1',
    agentId: 'bench',
    state: 'created',
    lastSeq: 0,
    createdAt: baseTime,
    updatedAt: baseTime,
  })

  const payload = 'x'.repeat(240)
  const latencies = []
  let sent = 0
  const pending = []
  const intervalMs = 1000 / rate
  let next = performance.now()
  const start = performance.now()

  while (performance.now() - start < durationSeconds * 1000) {
    const now = performance.now()
    while (now >= next) {
      sent += 1
      const t0 = performance.now()
      pending.push(
        store
          .append('bench-write', [{ type: 'message.delta', payload: { text: payload, n: sent } }])
          .then(() => latencies.push(performance.now() - t0)),
      )
      next += intervalMs
    }
    const wait = Math.min(5, next - performance.now())
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  }
  await Promise.all(pending)
  const elapsedMs = performance.now() - start
  await store.flush()
  const all = await store.readAll('bench-write')
  const contiguous = all.every((event, index) => event.seq === index + 1)

  // Projection rebuild benchmark: 10,000 events
  await store.createSession({
    id: 'bench-projection',
    workspaceId: 'w1',
    agentId: 'bench',
    state: 'created',
    lastSeq: 0,
    createdAt: baseTime,
    updatedAt: baseTime,
  })
  for (let batch = 0; batch < 100; batch += 1) {
    const drafts = []
    for (let i = 0; i < 100; i += 1) {
      const n = batch * 100 + i
      drafts.push({
        type: 'message.delta',
        payload: { text: `chunk-${n} `, turnId: 't1' },
        actor: { kind: 'agent', id: 'bench' },
      })
    }
    await store.append('bench-projection', drafts)
  }
  await store.flush()
  const rebuild0 = performance.now()
  const projectionEvents = await store.readAll('bench-projection')
  const projection = buildSessionProjection('bench-projection', projectionEvents)
  await store.saveProjection('bench-projection', projection, Date.now())
  const rebuildMs = performance.now() - rebuild0

  const result = {
    node: process.version,
    write: {
      targetRatePerSec: rate,
      durationSeconds,
      sent,
      stored: all.length,
      contiguous,
      elapsedMs: Math.round(elapsedMs),
      achievedRatePerSec: Math.round(sent / (elapsedMs / 1000)),
      ackMs: {
        p50: +pct(latencies, 50).toFixed(3),
        p95: +pct(latencies, 95).toFixed(3),
        p99: +pct(latencies, 99).toFixed(3),
        max: +Math.max(...latencies).toFixed(3),
      },
    },
    projectionRebuild: {
      events: projectionEvents.length,
      messages: projection.messages.length,
      lastSeq: projection.lastSeq,
      rebuildMs: +rebuildMs.toFixed(1),
    },
    integrity: store.integrityCheck(),
  }
  console.log(JSON.stringify(result, null, 2))
} finally {
  await store.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
