// P-D5-2: crash consistency — repeated SIGKILL during writes, then verify:
//  - PRAGMA integrity_check ok
//  - every ACKed seq exists, seq contiguous 1..max, no duplicates
//  - projection rebuild from events equals persisted projection
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
const require = createRequire(import.meta.url)

const engine = process.argv[2] || 'better'
const ROUNDS = Number(process.argv[3] || 200)
const base = `/tmp/inkbridge-spikes/data/p52-${engine}-${process.pid}`
fs.rmSync(base, { recursive: true, force: true })
fs.mkdirSync(base, { recursive: true })
const dbFile = path.join(base, 'inkbridge.db')
fs.writeFileSync(path.join(base, 'meta.json'), JSON.stringify({ engine }))

function openDb() {
  if (engine === 'better') {
    const Database = require('better-sqlite3')
    return new Database(dbFile)
  } else {
    const { DatabaseSync } = require('node:sqlite')
    return new DatabaseSync(dbFile)
  }
}

let totalAcked = 0
let roundsWithKill = 0
let maxObservedAfterKill = 0
let truncatedTailTests = 0
let truncatedTailOk = 0
let failures = []
const killLatencies = []

for (let round = 0; round < ROUNDS; round++) {
  const child = spawn(process.execPath, ['/tmp/inkbridge-spikes/p5_2_child.mjs', engine, dbFile], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let buf = ''
  let lastAck = 0
  let ackedThisRound = 0
  const killAfterAcks = 3 + Math.floor(Math.random() * 30)
  const killDelayMs = Math.random() * 6
  let killed = false
  let killAt = 0
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString()
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 1)
      if (line.startsWith('ACK ')) {
        const s = Number(line.slice(4))
        if (s > lastAck) lastAck = s
        ackedThisRound++
        if (!killed && ackedThisRound >= killAfterAcks) {
          killed = true
          setTimeout(() => {
            killAt = performance.now()
            child.kill('SIGKILL')
          }, killDelayMs)
        }
      }
    }
  })
  // safety: ensure termination
  const safety = setTimeout(() => child.kill('SIGKILL'), 5000)
  const ex = await exited
  clearTimeout(safety)
  if (!killed) child.kill('SIGKILL')
  roundsWithKill++
  if (lastAck > totalAcked) totalAcked = lastAck
  maxObservedAfterKill = Math.max(maxObservedAfterKill, lastAck)

  // Truncated-tail WAL simulation: snapshot db+wal right after SIGKILL (before any open/checkpoint),
  // cut the tail of the WAL copy at an arbitrary byte offset, then reopen and verify consistency.
  if (round % 10 === 0) {
    const wal = dbFile + '-wal'
    if (fs.existsSync(wal) && fs.statSync(wal).size > 64) {
      const copyDir = path.join(base, `trunc-${round}`)
      fs.rmSync(copyDir, { recursive: true, force: true })
      fs.mkdirSync(copyDir, { recursive: true })
      fs.copyFileSync(dbFile, path.join(copyDir, 'inkbridge.db'))
      const walData = fs.readFileSync(wal)
      const cut = Math.max(0, walData.length - (17 + Math.floor(Math.random() * 64)))
      fs.writeFileSync(path.join(copyDir, 'inkbridge.db-wal'), walData.subarray(0, cut))
      if (fs.existsSync(dbFile + '-shm')) fs.copyFileSync(dbFile + '-shm', path.join(copyDir, 'inkbridge.db-shm'))
      truncatedTailTests++
      try {
        if (engine === 'better') {
          const Database = require('better-sqlite3')
          const tdb = new Database(path.join(copyDir, 'inkbridge.db'))
          const integ = tdb.pragma('integrity_check')
          const agg = tdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
          const ok = integ.length === 1 && integ[0].integrity_check === 'ok' && (agg.mx === 0 || (agg.mn === 1 && agg.c === agg.mx && agg.d === agg.c))
          if (ok) truncatedTailOk++; else failures.push({ round, reason: 'truncated WAL tail verification failed', integ, agg })
          tdb.close()
        } else {
          const { DatabaseSync } = require('node:sqlite')
          const tdb = new DatabaseSync(path.join(copyDir, 'inkbridge.db'))
          const integ = tdb.prepare('PRAGMA integrity_check').all()
          const agg = tdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
          const ok = integ.length === 1 && integ[0].integrity_check === 'ok' && (agg.mx === 0 || (agg.mn === 1 && agg.c === agg.mx && agg.d === agg.c))
          if (ok) truncatedTailOk++; else failures.push({ round, reason: 'truncated WAL tail verification failed', integ, agg })
          tdb.close()
        }
      } catch (e) {
        failures.push({ round, reason: 'truncated WAL open threw', error: String(e) })
      }
      fs.rmSync(copyDir, { recursive: true, force: true })
    }
  }

  // verify after crash (open normally, like Host restart)
  let db
  try {
    db = openDb()
    const integrity = engine === 'better'
      ? db.pragma('integrity_check')
      : db.prepare('PRAGMA integrity_check').all()
    const okIntegrity = engine === 'better'
      ? (integrity.length === 1 && integrity[0].integrity_check === 'ok')
      : (integrity.length === 1 && integrity[0].integrity_check === 'ok')
    const agg = db.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
    if (!okIntegrity) failures.push({ round, reason: 'integrity_check failed', integrity })
    if (agg.mn !== 1 || agg.c !== agg.mx || agg.d !== agg.c) {
      failures.push({ round, reason: 'seq not contiguous', agg, lastAck })
    }
    if (agg.mx < lastAck) {
      failures.push({ round, reason: 'acked event lost', expectedAtLeast: lastAck, actualMax: agg.mx })
    }
    // rebuild projection from events and compare with persisted projection
    const events = db.prepare('SELECT seq FROM events ORDER BY seq').all()
    const projRows = db.prepare('SELECT seq, digest FROM projection ORDER BY seq').all()
    const projMap = new Map(projRows.map((r) => [r.seq, r.digest]))
    for (const e of events) {
      const expected = (e.seq * 2654435761) >>> 0
      const actual = projMap.get(e.seq)
      if (actual !== expected) {
        failures.push({ round, reason: 'projection mismatch', seq: e.seq, expected, actual })
        break
      }
    }
    if (projRows.length !== events.length) {
      // projection may lag if crash happened between? events & projection written in same tx, so must match
      failures.push({ round, reason: 'projection row count mismatch', proj: projRows.length, events: events.length })
    }
    if (lastAck > 0 && agg.mx > lastAck) {
      // committed-but-not-yet-observed extras are allowed
      totalAcked = Math.max(totalAcked, agg.mx)
    }
  } catch (e) {
    failures.push({ round, reason: 'open/verify threw', error: String(e) })
  } finally {
    try { db?.close() } catch {}
  }
  if (failures.length > 5) break

  // Every 25 rounds: truncated-tail WAL simulation on a copy (only when WAL exists)
  if (round % 25 === 24) {
    const wal = dbFile + '-wal'
    if (fs.existsSync(wal) && fs.statSync(wal).size > 64) {
      const copyDir = path.join(base, `trunc-${round}`)
      fs.rmSync(copyDir, { recursive: true, force: true })
      fs.mkdirSync(copyDir, { recursive: true })
      fs.copyFileSync(dbFile, path.join(copyDir, 'inkbridge.db'))
      const walData = fs.readFileSync(wal)
      const cut = Math.max(0, walData.length - (17 + Math.floor(Math.random() * 64)))
      fs.writeFileSync(path.join(copyDir, 'inkbridge.db-wal'), walData.subarray(0, cut))
      if (fs.existsSync(dbFile + '-shm')) fs.copyFileSync(dbFile + '-shm', path.join(copyDir, 'inkbridge.db-shm'))
      truncatedTailTests++
      try {
        let tdb
        if (engine === 'better') {
          const Database = require('better-sqlite3')
          tdb = new Database(path.join(copyDir, 'inkbridge.db'))
          const integ = tdb.pragma('integrity_check')
          const agg = tdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
          const ok = integ.length === 1 && integ[0].integrity_check === 'ok' && (agg.mx === 0 || (agg.mn === 1 && agg.c === agg.mx && agg.d === agg.c))
          if (ok) truncatedTailOk++
          else failures.push({ round, reason: 'truncated WAL tail verification failed', integ, agg })
          tdb.close()
        } else {
          const { DatabaseSync } = require('node:sqlite')
          tdb = new DatabaseSync(path.join(copyDir, 'inkbridge.db'))
          const integ = tdb.prepare('PRAGMA integrity_check').all()
          const agg = tdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx, COUNT(DISTINCT seq) d FROM events').get()
          const ok = integ.length === 1 && integ[0].integrity_check === 'ok' && (agg.mx === 0 || (agg.mn === 1 && agg.c === agg.mx && agg.d === agg.c))
          if (ok) truncatedTailOk++
          else failures.push({ round, reason: 'truncated WAL tail verification failed', integ, agg })
          tdb.close()
        }
      } catch (e) {
        failures.push({ round, reason: 'truncated WAL open threw', error: String(e) })
      }
      fs.rmSync(copyDir, { recursive: true, force: true })
    }
  }
}

const res = {
  engine, rounds: ROUNDS, roundsWithKill,
  totalAckedEvents: totalAcked,
  truncatedTailTests, truncatedTailOk,
  failures: failures.slice(0, 10),
  pass: failures.length === 0
}
console.log(JSON.stringify(res, null, 2))
fs.writeFileSync(`/tmp/inkbridge-spikes/results-p52-${engine}.json`, JSON.stringify(res, null, 2))
fs.rmSync(base, { recursive: true, force: true })
process.exit(failures.length ? 1 : 0)
