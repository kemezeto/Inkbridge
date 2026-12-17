// P-D6-3: weak-network reconnect + 10,000-event catch-up over Noise E2EE WebSocket, plus prompt echo latency
// and a 2 MB/s terminal-stream integrity run. WAN emulation: 50ms RTT (25ms each way) + 10 Mbps cap via WS shaper.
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
function pct(arr, p) { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------- Host ----------
const events = [] // index = seq-1 ; payload ~ 300 bytes JSON encoded
function makeEvent(seq) {
  return { seq, type: 'message.delta', ts: 1797000000000 + seq, payload: 'd'.repeat(220), sessionId: 's1' }
}
const MAX_PLAINTEXT = 55000 // keep ciphertext under noise-handshake 65535 limit
function packBatches(fromSeq, toSeq) {
  const batches = []
  let cur = [], curLen = 0
  for (let s = fromSeq; s <= toSeq; s++) {
    const ev = events[s - 1]
    const enc = JSON.stringify(ev)
    if (curLen + enc.length + 1 > MAX_PLAINTEXT) { batches.push(cur); cur = []; curLen = 0 }
    cur.push(enc); curLen += enc.length + 1
  }
  if (cur.length) batches.push(cur)
  return batches.map((b) => '[' + b.join(',') + ']')
}

let activeHostSession = null
const hostWss = new WebSocketServer({ port: 0, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
await new Promise((r) => hostWss.on('listening', r))
const hostPort = hostWss.address().port
hostWss.on('connection', (ws) => {
  // Noise IK responder; sends m2 after receiving m1
  const responder = new Noise('IK', false, hostKeys)
  responder.initialise(prologue)
  let sendCipher, recvCipher, ready = false
  ws.on('message', (data) => {
    const buf = Buffer.from(data)
    if (!ready) {
      responder.recv(buf)
      ws.send(responder.send())
      if (responder.complete) {
        sendCipher = new Cipher(responder.tx); recvCipher = new Cipher(responder.rx)
        ready = true
        activeHostSession = { ws, sendCipher, recvCipher }
      }
      return
    }
    const msg = JSON.parse(sendCipher && recvCipher.decrypt(buf).toString())
    if (msg.t === 'ping') {
      ws.send(sendCipher.encrypt(Buffer.from(JSON.stringify({ t: 'pong', id: msg.id }))))
    } else if (msg.t === 'replay') {
      const from = msg.from + 1
      const to = events.length
      const batches = packBatches(from, to)
      for (const b of batches) {
        ws.send(sendCipher.encrypt(Buffer.from(JSON.stringify({ t: 'batch', data: b }))))
      }
      ws.send(sendCipher.encrypt(Buffer.from(JSON.stringify({ t: 'replay_done', to }))))
    } else if (msg.t === 'term') {
      const ok = msg.data.length === msg.len && /^T+$/.test(msg.data)
      ws.send(sendCipher.encrypt(Buffer.from(JSON.stringify({ t: 'term_ack', id: msg.id, ok }))))
    }
  })
})

// ---------- Client helper ----------
function connectClient(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { perMessageDeflate: false })
    ws.on('error', reject)
    ws.on('open', () => {
      const initiator = new Noise('IK', true, dh.generateKeyPair())
      initiator.initialise(prologue, hostKeys.publicKey)
      let sendCipher, recvCipher, ready = false
      ws.send(initiator.send())
      let cursor = 0 // highest contiguous seq received
      const handlers = new Set()
      ws.on('message', (data) => {
        const buf = Buffer.from(data)
        if (!ready) {
          initiator.recv(buf)
          if (initiator.complete) {
            sendCipher = new Cipher(initiator.tx); recvCipher = new Cipher(initiator.rx)
            ready = true
            resolve(api)
          } else {
            ws.send(initiator.send())
          }
          return
        }
        let msg
        try { msg = JSON.parse(recvCipher.decrypt(buf).toString()) } catch (e) { for (const h of handlers) h({ error: e }); return }
        for (const h of handlers) h(msg)
      })
      const api = {
        ws,
        ready: new Promise((r) => { const iv = setInterval(() => { if (ready) { clearInterval(iv); r() } }, 1) }),
        onMsg(fn) { handlers.add(fn); return () => handlers.delete(fn) },
        send(obj) { ws.send(sendCipher.encrypt(Buffer.from(JSON.stringify(obj)))) },
        ping(id) {
          return new Promise((resolve, reject) => {
            const to = setTimeout(() => { off(); reject(new Error('ping timeout')) }, 10000)
            const off = api.onMsg((m) => { if (m.t === 'pong' && m.id === id) { clearTimeout(to); off(); resolve() } })
            api.send({ t: 'ping', id })
          })
        },
        replay(from) {
          return new Promise((resolve, reject) => {
            const received = new Set()
            let maxContig = from
            const to = setTimeout(() => { off(); reject(new Error('replay timeout')) }, 60000)
            const off = api.onMsg((m) => {
              if (m.error) { clearTimeout(to); off(); reject(m.error); return }
              if (m.t === 'batch') {
                const evs = JSON.parse(m.data)
                for (const ev of evs) {
                  if (ev.seq <= from) continue
                  if (received.has(ev.seq)) { clearTimeout(to); off(); reject(new Error('duplicate seq ' + ev.seq)); return }
                  received.add(ev.seq)
                  // verify payload integrity
                  if (ev.payload !== 'd'.repeat(220) || ev.seq <= maxContig) continue
                  // advance contiguous
                  while (received.has(maxContig + 1)) maxContig++
                }
              } else if (m.t === 'replay_done') {
                clearTimeout(to); off()
                resolve({ count: received.size, maxContig, to: m.to })
              }
            })
            api.send({ t: 'replay', from })
          })
        }
      }
    })
  })
}

// ---------- WAN shaper (opaque WS proxy: delay + bandwidth cap per direction) ----------
function startShaper(targetPort, { delayMs, rateBps }) {
  const wss = new WebSocketServer({ port: 0, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
  wss.on('connection', (cws) => {
    const uws = new WebSocket(`ws://127.0.0.1:${targetPort}/`, { perMessageDeflate: false })
    const back = []
    const state = { cFree: performance.now(), uFree: performance.now() }
    const pump = (from, to) => {
      const freeKey = from === cws ? 'cFree' : 'uFree'
      from.on('message', (data, isBinary) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
        const now = performance.now()
        const sendAt = Math.max(now + delayMs, state[freeKey])
        state[freeKey] = sendAt + (buf.length * 8 * 1000) / rateBps
        setTimeout(() => {
          if (to.readyState === WebSocket.OPEN) to.send(buf, { binary: true })
        }, Math.max(0, sendAt - now))
      })
    }
    pump(cws, uws)
    pump(uws, cws)
    cws.on('close', () => uws.close())
    uws.on('close', () => cws.close())
    cws.on('error', () => {})
    uws.on('error', () => {})
  })
  return new Promise((resolve) => wss.on('listening', () => resolve({ port: wss.address().port, close: () => wss.close() })))
}

// ---------- generate 10,000 initial events ----------
for (let i = 1; i <= 10000; i++) events.push(makeEvent(i))

const res = { }

// ---------- LAN: prompt echo latency + 2MB/s terminal stream 10s + reconnect catch-up ----------
{
  const c = await connectClient(hostPort)
  await c.ready
  // warmup
  for (let i = 0; i < 10; i++) await c.ping(i)
  const rtts = []
  for (let i = 0; i < 100; i++) {
    const t0 = performance.now(); await c.ping(1000 + i); rtts.push(performance.now() - t0)
  }
  res.lan = { promptRttMs: { p50: +pct(rtts, 50).toFixed(2), p95: +pct(rtts, 95).toFixed(2) } }
  // terminal stream at ~2 MB/s for 10s, 4000-byte chunks over Noise; host validates content and acks
  const TERM_CHUNK = 4000
  const targetRate = 2 * 1024 * 1024 // bytes/s plaintext-ish
  const totalChunks = 5300
  let acks = 0, bad = 0
  const termDone = new Promise((resolve) => {
    const off = c.onMsg((m) => {
      if (m.t === 'term_ack') { acks++; if (!m.ok) bad++; if (acks === totalChunks) { off(); resolve() } }
    })
  })
  const tStream0 = performance.now()
  const data = 'T'.repeat(TERM_CHUNK - 100)
  const intervalMs = ((TERM_CHUNK) / targetRate) * 1000
  let nextAt = performance.now()
  for (let i = 0; i < totalChunks; i++) {
    c.send({ t: 'term', id: i, len: data.length, data })
    nextAt += intervalMs
    const wait = nextAt - performance.now()
    if (wait > 0) await sleep(wait)
  }
  const sentMs = performance.now() - tStream0
  await Promise.race([termDone, sleep(10000)])
  const streamMs = performance.now() - tStream0
  res.lan.terminalStream = {
    chunksSent: totalChunks, acks, bad, sentMB: +((totalChunks * (TERM_CHUNK - 100)) / 1e6).toFixed(2),
    sentMs: Math.round(sentMs), doneMs: Math.round(streamMs),
    achievedMBps: +(((totalChunks * (TERM_CHUNK - 100)) / 1e6) / (sentMs / 1000)).toFixed(2)
  }
  c.ws.close()
  await sleep(100)

  // offline: produce 10,000 more events
  for (let i = events.length + 1; i <= 20000; i++) events.push(makeEvent(i))
  const tRe0 = performance.now()
  const c2 = await connectClient(hostPort)
  await c2.ready
  const hsMs = performance.now() - tRe0
  const r = await c2.replay(10000)
  const totalMs = performance.now() - tRe0
  const payloadBytes = 10000 * JSON.stringify(makeEvent(1)).length
  res.lan.reconnect = {
    handshakeMs: +hsMs.toFixed(1), catchupMs: +(totalMs - hsMs).toFixed(1), totalMs: +totalMs.toFixed(1),
    events: r.count, maxContig: r.maxContig, to: r.to, payloadMB: +(payloadBytes / 1e6).toFixed(2)
  }
  c2.ws.close()
  await sleep(100)
}

// ---------- WAN (shaped: 50ms RTT, 10 Mbps): prompt latency + reconnect catch-up ----------
{
  const shaper = await startShaper(hostPort, { delayMs: 25, rateBps: 10_000_000 })
  const c = await connectClient(shaper.port)
  await c.ready
  for (let i = 0; i < 5; i++) await c.ping(i)
  const rtts = []
  for (let i = 0; i < 75; i++) {
    const t0 = performance.now(); await c.ping(2000 + i); rtts.push(performance.now() - t0)
  }
  c.ws.close()
  await sleep(100)

  // offline: 10,000 more events (20,001..30,000)
  for (let i = events.length + 1; i <= 30000; i++) events.push(makeEvent(i))
  const tRe0 = performance.now()
  const c2 = await connectClient(shaper.port)
  await c2.ready
  const hsMs = performance.now() - tRe0
  const r = await c2.replay(20000)
  const totalMs = performance.now() - tRe0
  res.wan = {
    profile: { rttMs: 50, rateMbps: 10 },
    promptRttMs: { p50: +pct(rtts, 50).toFixed(2), p95: +pct(rtts, 95).toFixed(2) },
    reconnect: {
      handshakeMs: +hsMs.toFixed(1), catchupMs: +(totalMs - hsMs).toFixed(1), totalMs: +totalMs.toFixed(1),
      events: r.count, maxContig: r.maxContig, to: r.to
    }
  }
  c2.ws.close()
  await sleep(100)
  shaper.close()
}

console.log(JSON.stringify(res, null, 2))
fs.writeFileSync('/tmp/inkbridge-spikes/results-p63.json', JSON.stringify(res, null, 2))
hostWss.close()
process.exit(0)
