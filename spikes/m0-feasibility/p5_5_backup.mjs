// P-D5-5: online backup during active writes + restore verification + checksum tamper detection.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const Database = require('better-sqlite3')

const base = `/tmp/inkbridge-spikes/data/p55-${process.pid}`
fs.rmSync(base, { recursive: true, force: true })
fs.mkdirSync(base, { recursive: true })
const dbFile = path.join(base, 'inkbridge.db')
const db = new Database(dbFile)
db.pragma('journal_mode = WAL')
db.pragma('synchronous = FULL')
db.exec('CREATE TABLE events (seq INTEGER PRIMARY KEY, payload TEXT NOT NULL)')
const ins = db.prepare('INSERT INTO events (seq, payload) VALUES (?, ?)')

let seq = 0
let stop = false
const payloadFor = (s) => `event-${s}-` + 'z'.repeat(64)

// writer: commits ~1,000 events/s in small batches
async function writer() {
  while (!stop) {
    const tx = db.transaction(() => {
      for (let i = 0; i < 5; i++) { seq++; ins.run(seq, payloadFor(seq)) }
    })
    tx()
    await new Promise((r) => setTimeout(r, 5))
  }
}

const backups = []
async function takeBackup(idx) {
  const dest = path.join(base, `backup-${idx}.db`)
  const t0 = performance.now()
  await db.backup(dest)
  const ms = performance.now() - t0
  // compute checksum manifest
  const bytes = fs.readFileSync(dest)
  const sha = crypto.createHash('sha256').update(bytes).digest('hex')
  fs.writeFileSync(dest + '.sha256', sha)
  backups.push({ dest, ms, sha })
}

const w = writer()
const backupStartSeq = []
for (let i = 0; i < 5; i++) {
  await new Promise((r) => setTimeout(r, 400))
  backupStartSeq.push(seq)
  await takeBackup(i)
  await new Promise((r) => setTimeout(r, 300))
}
stop = true
await w
db.close()

// verify each backup
const checks = []
for (let i = 0; i < backups.length; i++) {
  const b = backups[i]
  const shaNow = crypto.createHash('sha256').update(fs.readFileSync(b.dest)).digest('hex')
  const manifestOk = shaNow === fs.readFileSync(b.dest + '.sha256', 'utf8')
  const rdb = new Database(b.dest, { readonly: true })
  const integ = rdb.pragma('integrity_check')
  const agg = rdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx FROM events').get()
  // verify content of prefix sample
  let contentOk = true
  for (const s of [1, Math.floor(agg.mx / 2), agg.mx]) {
    if (s >= 1) {
      const row = rdb.prepare('SELECT payload FROM events WHERE seq = ?').get(s)
      if (!row || row.payload !== payloadFor(s)) contentOk = false
    }
  }
  rdb.close()
  const ok = manifestOk && integ.length === 1 && integ[0].integrity_check === 'ok' && agg.mn === 1 && agg.c === agg.mx && agg.mx >= backupStartSeq[i] && contentOk
  checks.push({ backup: i, sizeMB: +(fs.statSync(b.dest).size / 1e6).toFixed(2), backupMs: Math.round(b.ms), rows: agg.mx, minBackupSeq: backupStartSeq[i], manifestOk, integrityOk: integ[0]?.integrity_check === 'ok', contentOk, contiguous: agg.mn === 1 && agg.c === agg.mx, ok })
}
const allOk = checks.every((c) => c.ok)

// tamper detection: flip one byte in a copy of backup-0 and verify checksum mismatch
const tampered = path.join(base, 'tampered.db')
const bytes = fs.readFileSync(backups[0].dest, 'utf8')
const tamperedBytes = Buffer.from(bytes)
tamperedBytes[tamperedBytes.length - 100] ^= 0xff
fs.writeFileSync(tampered, tamperedBytes)
const tamperedDetected = crypto.createHash('sha256').update(fs.readFileSync(tampered)).digest('hex') !== backups[0].sha

// restore roundtrip: open backup-4 as a fresh host DB and continue writing
const restored = path.join(base, 'restored.db')
fs.copyFileSync(backups[backups.length - 1].dest, restored)
const rdb = new Database(restored)
rdb.pragma('journal_mode = WAL')
const maxSeq = rdb.prepare('SELECT MAX(seq) m FROM events').get().m
rdb.prepare('INSERT INTO events (seq, payload) VALUES (?, ?)').run(maxSeq + 1, payloadFor(maxSeq + 1))
const after = rdb.prepare('SELECT COUNT(*) c, MIN(seq) mn, MAX(seq) mx FROM events').get()
rdb.close()
const restoreOk = after.mn === 1 && after.c === after.mx && after.mx === maxSeq + 1

const res = {
  activeWritesTotal: seq,
  checks,
  allBackupsOk: allOk,
  tamperedDetected,
  restoreOk,
  restore: { backupRows: maxSeq, afterContinue: after }
}
console.log(JSON.stringify(res, null, 2))
fs.writeFileSync('/tmp/inkbridge-spikes/results-p55.json', JSON.stringify(res, null, 2))
fs.rmSync(base, { recursive: true, force: true })
process.exit(allOk && tamperedDetected && restoreOk ? 0 : 1)
