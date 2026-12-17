// P-D6-2: minimal blind relay + outbound Host + Noise IK end-to-end tunnel.
// Verifies relay only sees ciphertext, measures relay overhead, 100 concurrent tunnels, throughput.
import { WebSocketServer, WebSocket } from 'ws'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import crypto from 'node:crypto'
import fs from 'node:fs'
const require = createRequire(import.meta.url)
const Noise = require('noise-handshake')
const Cipher = require('noise-handshake/cipher')
const dh = require('noise-handshake/dh')

const prologue = Buffer.from('inkbridge/v1')
const hostKeys = dh.generateKeyPair()
const SECRET = 'SECRET_SESSION_TITLE_do_not_leak_9f3c'
const FORBIDDEN = [SECRET, 'workspace-secret-name', 'user prompt text']

function pct(arr, p) { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] }

// ---------- Relay ----------
let relayPort
const relayStats = { frames: 0, bytes: 0, plaintextLeakHits: 0, tunnelsCreated: 0, activePairs: 0 }
const pending = new Map() // route -> { host, client }
let captureFrames = null // capture first tunnel ciphertext frames for evidence

console.error('DBG start'); const wss = new WebSocketServer({ port: 0, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
await new Promise((r) => wss.on('listening', r))
relayPort = wss.address().port; console.error('DBG relay listening', relayPort)

wss.on('connection', (ws, req) => {
  const u = new URL(req.url, 'http://localhost')
  const route = u.searchParams.get('route')
  const role = u.searchParams.get('role')
  if (!route || (role !== 'host' && role !== 'client')) { ws.close(1008); return }
  let entry = pending.get(route)
  if (!entry) { entry = {}; pending.set(route, entry) }
  if (entry[role]) { ws.close(1008); return }
  entry[role] = ws
  let paired = false
  const pair = () => {
    if (paired || !entry.host || !entry.client) return
    paired = true
    relayStats.tunnelsCreated++
    relayStats.activePairs++
    const a = entry.host, b = entry.client
    a.peer = b; b.peer = a
  }
  pair()
  ws.on('message', (data) => {
    pair()
    const peer = ws.peer
    if (!peer || peer.readyState !== WebSocket.OPEN) return
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
    relayStats.frames++
    relayStats.bytes += buf.length
    if (relayStats.tunnelsCreated === 1 && captureFrames && captureFrames.length < 40) {
      captureFrames.push(buf.subarray(0, 64))
    }
    // Simulate a malicious/curious relay scanning content: must never find plaintext markers.
    const text = buf.toString('latin1')
    for (const f of FORBIDDEN) if (text.includes(f)) relayStats.plaintextLeakHits++
    peer.send(buf)
  })
  ws.on('close', () => {
    if (entry[role] === ws) delete entry[role]
    if (ws.peer) relayStats.activePairs--
    const p = ws.peer
    if (p && p.readyState === WebSocket.OPEN) p.close()
  })
  ws.on('error', () => {})
})

// ---------- Noise session over a WebSocket ----------
function makeClientSession(ws) {
  return new Promise((resolve, reject) => {
    const initiator = new Noise('IK', true, dh.generateKeyPair())
    initiator.initialise(prologue, hostKeys.publicKey)
    const m1 = initiator.send()
    ws.send(m1)
    let sendCipher, recvCipher, done = false
    ws.on('message', (data) => {
      const buf = Buffer.from(data)
      if (!done) {
        try {
          initiator.recv(buf)
          if (initiator.complete) {
            sendCipher = new Cipher(initiator.tx)
            recvCipher = new Cipher(initiator.rx)
            done = true
            resolve({ sendCipher, recvCipher })
          } else {
            ws.send(initiator.send())
          }
        } catch (e) { reject(e) }
      }
    })
    ws.on('error', reject)
  })
}

function makeHostSession(ws) {
  return new Promise((resolve, reject) => {
    const responder = new Noise('IK', false, hostKeys)
    responder.initialise(prologue)
    let sendCipher, recvCipher, done = false
    ws.on('message', (data) => {
      const buf = Buffer.from(data)
      if (!done) {
        try {
          responder.recv(buf)
          const reply = responder.send()
          ws.send(reply)
          if (responder.complete) {
            sendCipher = new Cipher(responder.tx)
            recvCipher = new Cipher(responder.rx)
            done = true
            resolve({ sendCipher, recvCipher })
          }
        } catch (e) { reject(e) }
      }
    })
    ws.on('error', reject)
  })
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false })
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

// ---------- Single tunnel: relay vs direct latency, echo correctness, relay blindness ----------
captureFrames = []
const route1 = crypto.randomBytes(8).toString('hex')
const hostWs1 = await connect(`ws://127.0.0.1:${relayPort}/?route=${route1}&role=host`)
console.error('DBG host connected'); const hostSession1 = makeHostSession(hostWs1)
const clientWs1 = await connect(`ws://127.0.0.1:${relayPort}/?route=${route1}&role=client`)
console.error('DBG client ws connected'); const clientSession1 = await makeClientSession(clientWs1)
const hostSess = await hostSession1
const clientSess = await clientSession1; console.error('DBG handshake done')

// host echo loop for tunnel 1
let echoResolvers = []
hostWs1.on('message', (data) => {
  const pt = hostSess.recvCipher.decrypt(Buffer.from(data))
  const reply = hostSess.sendCipher.encrypt(Buffer.concat([Buffer.from('ECHO:'), pt]))
  hostWs1.send(reply)
})
function clientRpc(plaintext) {
  return new Promise((resolve, reject) => {
    const onMsg = (data) => {
      try {
        const pt = clientSess.recvCipher.decrypt(Buffer.from(data))
        clientWs1.off('message', onMsg)
        resolve(pt)
      } catch (e) { reject(e) }
    }
    clientWs1.on('message', onMsg)
    clientWs1.send(clientSess.sendCipher.encrypt(Buffer.from(plaintext)))
  })
}

// correctness with secret payload
const testPayload = JSON.stringify({ type: 'prompt', title: SECRET, text: 'hello through noise' })
console.error('DBG rpc start'); const echoed = await clientRpc(testPayload); console.error('DBG rpc done')
const secretEchoOk = echoed.toString() === 'ECHO:' + testPayload
const capturedHasSecret = captureFrames.some((b) => b.toString('latin1').includes('SECRET'))
const capturedSampleHex = captureFrames.slice(0, 3).map((b) => b.toString('hex'))

// Latency: relay tunnel (same connection) vs direct WS without relay/noise? measure relay+noise vs noise-over-direct-ws
// Direct WS host
const directWss = new WebSocketServer({ port: 0, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
await new Promise((r) => directWss.on('listening', r))
const directPort = directWss.address().port
directWss.on('connection', async (ws) => {
  try {
    const sess = await makeHostSession(ws)
    ws.on('message', (data) => {
      const pt = sess.recvCipher.decrypt(Buffer.from(data))
      ws.send(sess.sendCipher.encrypt(Buffer.concat([Buffer.from('ECHO:'), pt])))
    })
  } catch {}
})
const directWs = await connect(`ws://127.0.0.1:${directPort}/`)
console.error('DBG direct connect'); const directSess = await makeClientSession(directWs); console.error('DBG direct hs done')
directWs.on('message', () => {})
function directRpc(plaintext) {
  return new Promise((resolve, reject) => {
    const onMsg = (data) => {
      try { const pt = directSess.recvCipher.decrypt(Buffer.from(data)); directWs.off('message', onMsg); resolve(pt) } catch (e) { reject(e) }
    }
    directWs.on('message', onMsg)
    directWs.send(directSess.sendCipher.encrypt(Buffer.from(plaintext)))
  })
}
const smallPayload = Buffer.from(JSON.stringify({ type: 'message.delta', text: 'x'.repeat(240) }))
// warmup
for (let i = 0; i < 20; i++) { await clientRpc(smallPayload); await directRpc(smallPayload) }
const relayRtt = [], directRtt = []
for (let i = 0; i < 300; i++) {
  let t0 = performance.now(); await directRpc(smallPayload); directRtt.push(performance.now() - t0)
  t0 = performance.now(); await clientRpc(smallPayload); relayRtt.push(performance.now() - t0)
}
const overhead = relayRtt.map((v, i) => v - directRtt[i])

// Throughput through noise+relay: 8 MB in 60,000-byte chunks
const CHUNK = 60000
const totalChunks = Math.ceil(8 * 1024 * 1024 / CHUNK)
let receivedBytes = 0
let sendChain = Promise.resolve()
const bulkDone = new Promise((resolve) => {
  let count = 0
  hostWs1.on('message', (data) => {
    // note: host handler above also decrypts for tunnel1; this listener runs too for bulk mode.
    if (bulkMode) {
      const pt = hostSess.recvCipher.decrypt(Buffer.from(data))
      receivedBytes += pt.length
      if (++count === totalChunks) resolve()
    }
  })
})
// switch to bulk mode: replace client message handling: host still echoes; we'll ignore echo decrypt failures by detaching? Simpler: stop reading echoes by using a dedicated flag on host.
// Disable echo for bulk: set bulkMode true; host echo loop would decrypt then send echo; bulk listener would double-decrypt same frame -> fails.
// Instead, measure throughput with a separate tunnel 2 that doesn't echo.
var bulkMode = false
bulkMode = true
hostWs1.removeAllListeners('message')
// recreate host echo-free handler on same session
hostWs1.on('message', (data) => {
  const pt = hostSess.recvCipher.decrypt(Buffer.from(data))
  receivedBytes += pt.length
  bulkCount++
  if (bulkCount === totalChunks) bulkResolve()
})
let bulkCount = 0
let bulkResolve
const bulkPromise = new Promise((r) => { bulkResolve = r })
const bulkPlain = crypto.randomBytes(CHUNK)
const cpu0 = process.cpuUsage()
const tBulk0 = performance.now()
for (let i = 0; i < totalChunks; i++) {
  const size = i === totalChunks - 1 ? (8 * 1024 * 1024) - CHUNK * (totalChunks - 1) : CHUNK
  const plain = i === totalChunks - 1 ? bulkPlain.subarray(0, size) : bulkPlain
  clientWs1.send(clientSess.sendCipher.encrypt(plain))
}
await bulkPromise
const bulkMs = performance.now() - tBulk0
const cpuBulk = process.cpuUsage(cpu0)

// ---------- 100 concurrent tunnels ----------
const N = 100
const t1000 = performance.now()
function openTunnel(i) {
  return new Promise(async (resolve) => {
    try {
      const route = crypto.randomBytes(8).toString('hex')
      const hws = await connect(`ws://127.0.0.1:${relayPort}/?route=${route}&role=host`)
      const hsP = makeHostSession(hws)
      const cws = await connect(`ws://127.0.0.1:${relayPort}/?route=${route}&role=client`)
      const csP = makeClientSession(cws)
      const [hs, cs] = await Promise.all([hsP, csP])
      let ok = false
      hws.on('message', (data) => {
        const pt = hs.recvCipher.decrypt(Buffer.from(data))
        hws.send(hs.sendCipher.encrypt(Buffer.from('R:' + pt.toString())))
      })
      for (let k = 0; k < 3; k++) {
        const msg = `tunnel-${i}-msg-${k}`
        const reply = await new Promise((res, rej) => {
          const to = setTimeout(() => rej(new Error('timeout')), 5000)
          const onMsg = (data) => {
            try {
              const pt = cs.recvCipher.decrypt(Buffer.from(data))
              clearTimeout(to); cws.off('message', onMsg); res(pt.toString())
            } catch (e) { clearTimeout(to); rej(e) }
          }
          cws.on('message', onMsg)
          cws.send(cs.sendCipher.encrypt(Buffer.from(msg)))
        })
        if (reply === 'R:' + msg) ok = true
      }
      if (i < 20) { /* keep open briefly for concurrency */ }
      // close after success to avoid fd limit
      hws.close(); cws.close()
      resolve(ok)
    } catch (e) { resolve(false) }
  })
}
console.error('DBG bulk done, start 100'); const results100 = await Promise.all(Array.from({ length: N }, (_, i) => openTunnel(i))); console.error('DBG 100 done')
const t100ms = performance.now() - t1000
const success100 = results100.filter(Boolean).length

// cleanup
hostWs1.close(); clientWs1.close(); directWs.close(); directWss.close()
await new Promise((r) => setTimeout(r, 100))
console.error('DBG latency done'); const relayRssMB = +(process.memoryUsage().rss / 1e6).toFixed(1)

const res = {
  relay: {
    port: relayPort,
    stats: relayStats,
    capturedFrames: captureFrames.length,
    capturedSampleHex,
    capturedHasSecret,
    scanLeakHits: relayStats.plaintextLeakHits
  },
  correctness: { secretEchoOk },
  latency: {
    directNoiseRttMs: { p50: +pct(directRtt, 50).toFixed(3), p95: +pct(directRtt, 95).toFixed(3) },
    relayNoiseRttMs: { p50: +pct(relayRtt, 50).toFixed(3), p95: +pct(relayRtt, 95).toFixed(3) },
    relayOverheadMs: { p50: +pct(overhead, 50).toFixed(3), p95: +pct(overhead, 95).toFixed(3) }
  },
  throughput: {
    MB: 8, chunks: totalChunks, bulkMs: Math.round(bulkMs),
    MBps: +(8 / (bulkMs / 1000)).toFixed(1),
    receivedBytes,
    cpuUserMs: Math.round(cpuBulk.user / 1000), cpuSysMs: Math.round(cpuBulk.system / 1000)
  },
  concurrentTunnels: { requested: N, success: success100, totalMs: Math.round(t100ms), perTunnelMs: +((t100ms / N)).toFixed(1) },
  processRssMB: relayRssMB
}
console.log(JSON.stringify(res, null, 2))
fs.writeFileSync('/tmp/inkbridge-spikes/results-p62.json', JSON.stringify(res, null, 2))
process.exit(0)
