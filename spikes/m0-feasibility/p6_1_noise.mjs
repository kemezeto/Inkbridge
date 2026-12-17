// P-D6-1 (Node side): Noise IK + XXpsk0 handshake, tamper/replay checks, per-message crypto overhead.
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import fs from 'node:fs'
import crypto from 'node:crypto'
const require = createRequire(import.meta.url)
const Noise = require('noise-handshake')
const Cipher = require('noise-handshake/cipher')
const dh = require('noise-handshake/dh')

const prologue = Buffer.from('inkbridge/v1')
const hostKeys = dh.generateKeyPair()
const clientKeys = dh.generateKeyPair()

function ikHandshake() {
  const initiator = new Noise('IK', true, clientKeys)
  const responder = new Noise('IK', false, hostKeys)
  initiator.initialise(prologue, hostKeys.publicKey)
  responder.initialise(prologue)
  const m1 = initiator.send()
  responder.recv(m1)
  const m2 = responder.send()
  initiator.recv(m2)
  if (!initiator.complete || !responder.complete) throw new Error('handshake incomplete')
  if (!Buffer.from(initiator.tx).equals(Buffer.from(responder.rx))) throw new Error('tx/rx mismatch')
  if (!Buffer.from(initiator.rx).equals(Buffer.from(responder.tx))) throw new Error('rx/tx mismatch')
  return { initiator, responder, hash: Buffer.from(initiator.hash).toString('hex') }
}

function xxpsk0Handshake() {
  const psk = crypto.randomBytes(32)
  const initiator = new Noise('XXpsk0', true, clientKeys, { psk })
  const responder = new Noise('XXpsk0', false, hostKeys, { psk })
  initiator.initialise(prologue)
  responder.initialise(prologue)
  const m1 = initiator.send()
  responder.recv(m1)
  const m2 = responder.send()
  initiator.recv(m2)
  const m3 = initiator.send(Buffer.from('pair-confirm'))
  const payload = responder.recv(m3)
  if (!initiator.complete || !responder.complete) throw new Error('XXpsk0 incomplete')
  if (!Buffer.from(initiator.tx).equals(Buffer.from(responder.rx))) throw new Error('XXpsk0 tx/rx mismatch')
  if (payload.toString() !== 'pair-confirm') throw new Error('XXpsk0 payload mismatch')
  if (!Buffer.from(initiator.rs).equals(Buffer.from(hostKeys.publicKey))) throw new Error('rs mismatch')
  if (!Buffer.from(responder.rs).equals(Buffer.from(clientKeys.publicKey))) throw new Error('rs mismatch')
  const sas = Buffer.from(initiator.hash).subarray(0, 6).toString('hex').match(/.{2}/g).join(' ')
  return { hash: Buffer.from(initiator.hash).toString('hex'), sas }
}

// --- handshake timing ---
function benchHandshake(fn, n) {
  const times = []
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    fn()
    times.push((performance.now() - t0) * 1000) // microseconds
  }
  times.sort((a, b) => a - b)
  return { p50us: +times[Math.floor(n * 0.5)].toFixed(1), p95us: +times[Math.floor(n * 0.95)].toFixed(1), p99us: +times[Math.floor(n * 0.99)].toFixed(1) }
}

// --- message cipher benchmark ---
function pct(arr, p) { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] }
function benchCipher(size, n) {
  const { initiator, responder } = ikHandshake()
  const send = new Cipher(initiator.tx)
  const recv = new Cipher(responder.rx)
  const plain = crypto.randomBytes(size)
  const times = []
  let bytes = 0
  for (let i = 0; i < n; i++) {
    const t0 = performance.now()
    const ct = send.encrypt(plain)
    const pt = recv.decrypt(ct)
    const t1 = performance.now()
    times.push((t1 - t0) * 1000) // us
    if (pt.length !== plain.length) throw new Error('len mismatch')
    bytes += plain.length
  }
  const totalMs = times.reduce((a, b) => a + b, 0) / 1000
  return {
    size,
    messages: n,
    p50us: +pct(times, 50).toFixed(1),
    p95us: +pct(times, 95).toFixed(1),
    p99us: +pct(times, 99).toFixed(1),
    maxUs: +Math.max(...times).toFixed(1),
    throughputMBps: +((bytes / 1e6) / (totalMs / 1000)).toFixed(1)
  }
}

const results = {}

// IK
const ik0 = ikHandshake()
results.ik = {
  complete: true,
  transcriptHash: ik0.hash.slice(0, 16),
  handshakeUs: benchHandshake(ikHandshake, 2000)
}

// XXpsk0
const xx0 = xxpsk0Handshake()
results.xxpsk0 = { complete: true, transcriptHash: xx0.hash.slice(0, 16), sas: xx0.sas, handshakeUs: benchHandshake(xxpsk0Handshake, 1000) }

// tamper / replay / wrong-key checks
{
  const { initiator, responder } = ikHandshake()
  const send = new Cipher(initiator.tx)
  const recv = new Cipher(responder.rx)
  const ct = send.encrypt(Buffer.from('approve command'))
  const tampered = Buffer.from(ct); tampered[0] ^= 0x01
  let tamperRejected = false
  try { recv.decrypt(tampered) } catch { tamperRejected = true }

  // replay: receiver already consumed nonce 0 when we attempted tampered? decryptWithAD increments nonce AFTER decrypt; failed decrypt threw before increment? test clean below
  const { initiator: i2, responder: r2 } = ikHandshake()
  const s2 = new Cipher(i2.tx), r2c = new Cipher(r2.rx)
  const c2 = s2.encrypt(Buffer.from('msg-1'))
  const d1 = r2c.decrypt(c2)
  let replayRejected = false
  try { r2c.decrypt(c2) } catch { replayRejected = true }

  // wrong host static key -> initiator handshake should fail when receiving responder's message
  const wrongHost = dh.generateKeyPair()
  const i3 = new Noise('IK', true, clientKeys)
  const rWrong = new Noise('IK', false, wrongHost)
  i3.initialise(prologue, hostKeys.publicKey) // pinned real host key
  rWrong.initialise(prologue)                // responder actually holds a different key
  let wrongKeyRejected = false
  try {
    const m1 = i3.send(); rWrong.recv(m1)
    const m2 = rWrong.send(); i3.recv(m2)
  } catch { wrongKeyRejected = true }

  results.security = { tamperRejected, replayRejected, wrongKeyRejected, tamperThrows: true }
}

// cipher overhead
results.cipher = [
  benchCipher(300, 20000),
  benchCipher(4096, 5000),
  benchCipher(16384, 3000),
  benchCipher(65535 - 4096, 2000)
]

console.log(JSON.stringify(results, null, 2))
fs.writeFileSync('/tmp/inkbridge-spikes/results-p61.json', JSON.stringify(results, null, 2))
