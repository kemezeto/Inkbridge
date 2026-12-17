// P-D5-4: FTS5 trigram index build/query on synthetic corpus + content-addressed object store concurrency/GC.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const FILE_COUNT = Number(process.argv[2] || 50000)
const AVG_SIZE = Number(process.argv[3] || 2500)
const base = `/tmp/inkbridge-spikes/data/p54-${process.pid}`
fs.rmSync(base, { recursive: true, force: true })
fs.mkdirSync(base, { recursive: true })

// deterministic PRNG
let seed = 123456789
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
const words = ['function', 'const', 'return', 'async', 'await', 'import', 'export', 'class', 'interface', 'type', 'render', 'session', 'workspace', 'event', 'permission', 'terminal', 'changeSet', 'commit', 'branch', 'workflow']
const cjk = ['会话', '事件日志', '权限审批', '工作区', '终端输出', '变更集', '提交', '分支', '工作流']
function makeContent(i) {
  const parts = []
  let len = 0
  const target = AVG_SIZE * (0.6 + rnd() * 0.8)
  while (len < target) {
    let tok
    if (rnd() < 0.15) tok = `${words[Math.floor(rnd() * words.length)]}_${(rnd() * 1e9).toString(36).slice(0, 8)}`
    else if (rnd() < 0.05) tok = cjk[Math.floor(rnd() * cjk.length)]
    else tok = words[Math.floor(rnd() * words.length)]
    parts.push(tok)
    len += tok.length + 1
  }
  return `// synthetic file ${i}\n` + parts.join(' ') + '\n'
}

// ---------- generate in-memory corpus (streamed into DB; also written to disk for realism) ----------
const srcDir = path.join(base, 'src')
fs.mkdirSync(srcDir, { recursive: true })
const identifiers = []
const tGen0 = performance.now()
const files = []
for (let i = 0; i < FILE_COUNT; i++) {
  let content = makeContent(i)
  const ident = `ID_${i.toString(36)}_${(rnd() * 0xffffffff).toString(36)}`
  content = content.replace('// synthetic file', `// ${ident} synthetic file`)
  identifiers.push(ident)
  files.push({ path: `src/d${i % 200}/file_${i}.txt`, content })
  if (i % 10 === 0) fs.writeFileSync(path.join(srcDir, `f_${i % 1000}.txt`), content)
}
const genMs = performance.now() - tGen0
const totalBytes = files.reduce((s, f) => s + Buffer.byteLength(f.content), 0)

const searchDb = path.join(base, 'search.db')
const Database = require('better-sqlite3')
let db = new Database(searchDb)
db.pragma('journal_mode = WAL')
db.pragma('synchronous = NORMAL')
db.exec(`CREATE VIRTUAL TABLE files_fts USING fts5(path UNINDEXED, content, tokenize='trigram')`)
const ins = db.prepare('INSERT INTO files_fts (path, content) VALUES (?, ?)')
const tBuild0 = performance.now()
const BATCH = 500
for (let i = 0; i < files.length; i += BATCH) {
  const tx = db.transaction((items) => { for (const f of items) ins.run(f.path, f.content) })
  tx(files.slice(i, i + BATCH))
}
db.exec("INSERT INTO files_fts(files_fts) VALUES('optimize')")
db.pragma('wal_checkpoint(TRUNCATE)')
const buildMs = performance.now() - tBuild0
const dbSize = fs.statSync(searchDb).size

// query benchmark: 100 random identifiers (substring) + 50 CJK substrings
function pct(arr, p) { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] }
const q = db.prepare(`SELECT path FROM files_fts WHERE files_fts MATCH ? LIMIT 20`)
const qTimes = []
let hits = 0
for (let k = 0; k < 100; k++) {
  const ident = identifiers[Math.floor(rnd() * identifiers.length)]
  const term = ident.slice(0, 8 + Math.floor(rnd() * 6))
  const t0 = performance.now()
  const rows = q.all(`"${term}"`)
  qTimes.push(performance.now() - t0)
  hits += rows.length
}
const qTimesCjk = []
for (let k = 0; k < 50; k++) {
  const term = cjk[Math.floor(rnd() * cjk.length)].slice(0, 2 + (k % 2))
  const t0 = performance.now()
  q.all(`"${term}"`)
  qTimesCjk.push(performance.now() - t0)
}
db.close()

// ---------- object store ----------
const objDir = path.join(base, 'objects')
fs.mkdirSync(objDir, { recursive: true })
const refDbPath = path.join(base, 'meta.db')
const meta = new Database(refDbPath)
meta.pragma('journal_mode = WAL')
meta.exec('CREATE TABLE refs (hash TEXT PRIMARY KEY, refcount INTEGER NOT NULL)')
function objPath(hash) { return path.join(objDir, hash.slice(0, 2), hash) }
function putObject(buf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex')
  const p = objPath(hash)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  if (!fs.existsSync(p)) {
    const tmp = p + `.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
    const fd = fs.openSync(tmp, 'w')
    fs.writeSync(fd, buf)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fs.renameSync(tmp, p)
  }
  return hash
}
const putRef = meta.prepare('INSERT INTO refs(hash, refcount) VALUES (?, 1) ON CONFLICT(hash) DO UPDATE SET refcount = refcount + 1')

const tObj0 = performance.now()
const blobs = []
for (let i = 0; i < 2000; i++) {
  const buf = crypto.randomBytes(1024 + Math.floor(rnd() * 16384))
  // make ~15% duplicate content to test dedupe
  const data = i % 7 === 0 && blobs.length ? blobs[0].buf : buf
  const hash = putObject(data)
  putRef.run(hash)
  blobs.push({ hash, buf: data })
}
const writeMs = performance.now() - tObj0
const uniqueHashes = new Set(blobs.map((b) => b.hash))

// concurrent reads verify hash
const tRead0 = performance.now()
const readResults = await Promise.all(Array.from({ length: 50 }, (_, w) => (async () => {
  for (let i = w; i < blobs.length; i += 50) {
    const b = blobs[i]
    const data = fs.readFileSync(objPath(b.hash))
    const h = crypto.createHash('sha256').update(data).digest('hex')
    if (h !== b.hash) throw new Error('hash mismatch')
  }
})()))
const readMs = performance.now() - tRead0

// GC simulation: add unreferenced blobs, mark-and-sweep by refs table, ensure referenced survive and orphan removed
for (let i = 0; i < 50; i++) putObject(crypto.randomBytes(2048)) // orphan objects not in refs
const allFiles = []
function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else allFiles.push(p) } }
walk(objDir)
const referenced = new Set(meta.prepare('SELECT hash FROM refs WHERE refcount > 0').all().map((r) => r.hash))
let deleted = 0, kept = 0
for (const p of allFiles) {
  const h = path.basename(p)
  if (!referenced.has(h)) { fs.unlinkSync(p); deleted++ } else kept++
}
// verify all referenced blobs still readable
let refOk = true
for (const h of referenced) {
  const p = objPath(h)
  if (!fs.existsSync(p)) { refOk = false; break }
  const h2 = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')
  if (h2 !== h) { refOk = false; break }
}
meta.close()

const res = {
  corpus: { files: FILE_COUNT, avgBytes: Math.round(totalBytes / FILE_COUNT), totalMB: +(totalBytes / 1e6).toFixed(1), genMs: Math.round(genMs) },
  search: {
    buildMs: Math.round(buildMs),
    indexSizeMB: +(dbSize / 1e6).toFixed(1),
    queries: qTimes.length, hits,
    queryMs: { p50: +pct(qTimes, 50).toFixed(2), p95: +pct(qTimes, 95).toFixed(2), p99: +pct(qTimes, 99).toFixed(2), max: +Math.max(...qTimes).toFixed(2) },
    cjkQueryMs: { p50: +pct(qTimesCjk, 50).toFixed(2), p95: +pct(qTimesCjk, 95).toFixed(2) }
  },
  objectStore: {
    puts: blobs.length, uniqueHashes: uniqueHashes.size, dedupeRatio: +(1 - uniqueHashes.size / blobs.length).toFixed(3),
    writeMs: Math.round(writeMs), putsPerSec: Math.round(blobs.length / (writeMs / 1000)),
    readMs: Math.round(readMs), readMB: +(blobs.reduce((s, b) => s + b.buf.length, 0) / 1e6).toFixed(1),
    gc: { before: allFiles.length, referenced: referenced.size, kept, deleted, refOk }
  }
}
console.log(JSON.stringify(res, null, 2))
fs.writeFileSync(`/tmp/inkbridge-spikes/results-p54.json`, JSON.stringify(res, null, 2))
fs.rmSync(base, { recursive: true, force: true })
