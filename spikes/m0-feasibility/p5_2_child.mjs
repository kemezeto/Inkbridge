// P-D5-2 child: continuously commits event batches; prints "ACK <lastSeq>" after each COMMIT.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const [engine, dbFile, startDelayMs] = process.argv.slice(2)
let db, sql, meta
if (engine === 'better') {
  const Database = require('better-sqlite3')
  db = new Database(dbFile)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('wal_autocheckpoint = 1000')
  db.exec('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL UNIQUE, type TEXT NOT NULL, payload TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS projection (seq INTEGER PRIMARY KEY, digest INTEGER NOT NULL)')
  sql = {
    max: db.prepare('SELECT COALESCE(MAX(seq),0) m FROM events'),
    ins: db.prepare('INSERT INTO events (seq, type, payload) VALUES (?, ?, ?)'),
    proj: db.prepare('INSERT INTO projection (seq, digest) VALUES (?, ?)'),
  }
} else {
  const { DatabaseSync } = require('node:sqlite')
  db = new DatabaseSync(dbFile)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA wal_autocheckpoint = 1000;')
  db.exec('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL UNIQUE, type TEXT NOT NULL, payload TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS projection (seq INTEGER PRIMARY KEY, digest INTEGER NOT NULL)')
  sql = {
    max: db.prepare('SELECT COALESCE(MAX(seq),0) m FROM events'),
    ins: db.prepare('INSERT INTO events (seq, type, payload) VALUES (?, ?, ?)'),
    proj: db.prepare('INSERT INTO projection (seq, digest) VALUES (?, ?)'),
  }
}

let seq = sql.max.get().m
let running = true
const payload = 'y'.repeat(256)

function ack(s) {
  return new Promise((resolve) => {
    process.stdout.write(`ACK ${s}\n`, () => resolve())
  })
}

async function loop() {
  let n = 0
  while (running) {
    const batchSize = 1 + Math.floor(Math.random() * 5)
    const start = seq
    if (engine === 'better') {
      const tx = db.transaction((count) => {
        for (let i = 0; i < count; i++) {
          seq++
          const digest = (seq * 2654435761) >>> 0
          sql.ins.run(seq, 'message.delta', payload)
          sql.proj.run(seq, digest)
        }
      })
      tx(batchSize)
    } else {
      db.exec('BEGIN IMMEDIATE')
      for (let i = 0; i < batchSize; i++) {
        seq++
        const digest = (seq * 2654435761) >>> 0
        sql.ins.run(seq, 'message.delta', payload)
        sql.proj.run(seq, digest)
      }
      db.exec('COMMIT')
    }
    await ack(seq)
    n++
    // Small pause every so often so the killer can hit mid-write at varied points
    if (n % 17 === 0) await new Promise((r) => setTimeout(r, Math.random() * 2))
  }
}
await loop()
