// P-D5-1: SQLite write path — single writer + group commit + WAL + synchronous=FULL
// Target: 1,000 events/s sustained 60s; ack latency p95 <= 20ms; zero loss.
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const engine = process.argv[2] || 'better'
const RATE = Number(process.argv[3] || 1000)
const DURATION_S = Number(process.argv[4] || 60)
const MODE = process.argv[5] || 'sustained' // sustained | burst
const dir = `/tmp/inkbridge-spikes/data/p51-${engine}-${process.pid}`
fs.rmSync(dir, { recursive: true, force: true })
fs.mkdirSync(dir, { recursive: true })
const dbFile = path.join(dir, 'inkbridge.db')

let db, sqliteMeta
if (engine === 'better') {
  const Database = require('better-sqlite3')
  db = new Database(dbFile)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('wal_autocheckpoint = 1000')
  db.exec(`CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE(session_id, seq)
  )`)
  sqliteMeta = db.prepare('select sqlite_version() v').get()
} else {
  const { DatabaseSync } = require('node:sqlite')
  db = new DatabaseSync(dbFile)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 1000;')
  db.exec(`CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    UNIQUE(session_id, seq)
  )`)
  sqliteMeta = db.prepare('select sqlite_version() v').get()
}

let insertStmt
if (engine === 'better') {
  insertStmt = db.prepare('INSERT INTO events (session_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)')
} else {
  insertStmt = db.prepare('INSERT INTO events (session_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)')
}

// ---- single-writer queue + group commit ----
const queue = []
let seq = 0
let ackLatencies = []
let acked = 0
let inFlight = false
const MAX_BATCH = 256

function commitBatch() {
  if (queue.length === 0) { inFlight = false; return }
  inFlight = true
  const batch = queue.splice(0, MAX_BATCH)
  const t0 = performance.now()
  try {
    if (engine === 'better') {
      const tx = db.transaction((items) => {
        for (const it of items) {
          it.seq = ++seq
          insertStmt.run(it.sessionId, it.seq, it.ts, it.type, it.payload)
        }
      })
      tx(batch)
    } else {
      db.exec('BEGIN IMMEDIATE')
      for (const it of batch) {
        it.seq = ++seq
        insertStmt.run(it.sessionId, it.seq, it.ts, it.type, it.payload)
      }
      db.exec('COMMIT')
    }
  } catch (e) {
    // roll back sequence numbers on failure
    seq -= batch.length
    console.error('commit failed', e)
    for (const it of batch) it.reject(e)
    if (queue.length) setImmediate(commitBatch)
    else inFlight = false
    return
  }
  const t1 = performance.now()
  for (const it of batch) {
    acked++
    ackLatencies.push(t1 - it.enqueuedAt)
    it.resolve(it.seq)
  }
  // yield to event loop, then drain any newly queued items in a fresh transaction
  if (queue.length) setImmediate(commitBatch)
  else inFlight = false
}

function enqueue(sessionId, type, payload) {
  return new Promise((resolve, reject) => {
    queue.push({ sessionId, type, payload, ts: Date.now(), enqueuedAt: performance.now(), resolve, reject })
    if (!inFlight) {
      // small coalescing tick: lets same-turn arrivals join one transaction
      inFlight = true
      setImmediate(commitBatch)
    }
  })
}

function pct(arr, p) {
  if (!arr.length) return NaN
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

// ---- generator ----
const start = performance.now()
const payload = 'x'.repeat(280) // ~ typical event payload
let sent = 0
const sendPromises = []

if (MODE === 'burst') {
  // 1000 events/s in 10-event bursts every 10ms
  const timer = setInterval(() => {
    for (let i = 0; i < 10; i++) {
      sent++
      sendPromises.push(enqueue('s1', 'message.delta', payload).then((s) => { if (s !== sent - (10 - i - 1) && false) {} }))
    }
  }, 10)
  await new Promise((r) => setTimeout(r, DURATION_S * 1000))
  clearInterval(timer)
} else {
  const intervalMs = 1000 / RATE
  let next = performance.now()
  let timer
  await new Promise((resolve) => {
    const tick = () => {
      const now = performance.now()
      while (now >= next) {
        sent++
        sendPromises.push(enqueue('s1', 'message.delta', payload))
        next += intervalMs
      }
      if (now - start >= DURATION_S * 1000) return resolve()
      setTimeout(tick, Math.max(0, Math.min(5, next - performance.now())))
    }
    tick()
  })
}

// wait for all enqueued to be acked
const deadline = Date.now() + 15000
while (queue.length > 0 || inFlight || acked < sent) {
  if (Date.now() > deadline) { console.error('timeout waiting for acks', { sent, acked, queue: queue.length }); break }
  await new Promise((r) => setTimeout(r, 20))
}
await Promise.all(sendPromises)
const totalMs = performance.now() - start

if (engine === 'better') db.close()
else db.close()

// verification: reopen and check seq continuity & count
let verify
if (engine === 'better') {
  const Database = require('better-sqlite3')
  const vdb = new Database(dbFile)
  verify = vdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
  vdb.close()
} else {
  const { DatabaseSync } = require('node:sqlite')
  const vdb = new DatabaseSync(dbFile)
  verify = vdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
  vdb.close()
}

const res = {
  engine, mode: MODE, sqlite: sqliteMeta.v,
  rateTarget: RATE, durationS: DURATION_S,
  sent, acked, elapsedMs: Math.round(totalMs),
  ackMs: {
    p50: +pct(ackLatencies, 50).toFixed(3),
    p95: +pct(ackLatencies, 95).toFixed(3),
    p99: +pct(ackLatencies, 99).toFixed(3),
    max: +Math.max(...ackLatencies).toFixed(3)
  },
  verify
}
console.log(JSON.stringify(res, null, 2))
fs.writeFileSync(`/tmp/inkbridge-spikes/results-p51-${engine}-${MODE}.json`, JSON.stringify(res, null, 2))
