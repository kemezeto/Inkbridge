// Terminal PTY baseline benchmark (B-5 prototype, Inc 3): echo latency and output throughput.
// Run after `pnpm build`: node tests/perf/terminal-bench.mjs [throughputMB] [echoSamples]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { TerminalService } from '../../packages/workspace/dist/index.js'

const throughputMB = Number(process.argv[2] ?? 20)
const echoSamples = Number(process.argv[3] ?? 100)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-term-bench-'))
const service = new TerminalService({ defaultCwd: dir })

function pct(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]
}

try {
  // --- echo latency (PTY loopback via cat; includes PTY line discipline + process round trip) ---
  const cat = service.create({ command: '/bin/cat', args: [], cols: 80, rows: 24 })
  const echoLatencies = []
  for (let i = 0; i < echoSamples; i += 1) {
    const token = `echo-token-${i}`
    await new Promise((resolve, reject) => {
      let buffer = ''
      const timer = setTimeout(() => {
        off()
        reject(new Error(`echo timeout at sample ${i}`))
      }, 5000)
      const off = cat.onData((data) => {
        buffer += data
        if (buffer.includes(token)) {
          clearTimeout(timer)
          off()
          echoLatencies.push(performance.now() - t0)
          resolve()
        }
      })
      const t0 = performance.now()
      cat.write(`${token}\n`)
    })
  }
  cat.kill()
  await cat.waitForExit()

  // --- output throughput (5 MB+ streamed from a PTY, byte-exact) ---
  const totalBytes = Math.round(throughputMB * 1024 * 1024)
  const stream = service.create({
    command: '/bin/sh',
    args: ['-c', `head -c ${totalBytes} /dev/zero | tr '\\0' 'x'`],
    cols: 120,
    rows: 30,
    scrollbackLimitBytes: 4096,
  })
  let received = 0
  const start = performance.now()
  stream.onData((data) => {
    received += Buffer.byteLength(data)
  })
  const exit = await stream.waitForExit()
  const elapsedMs = performance.now() - start
  const elapsedS = elapsedMs / 1000

  const result = {
    node: process.version,
    echo: {
      samples: echoSamples,
      latencyMs: {
        p50: +pct(echoLatencies, 50).toFixed(2),
        p95: +pct(echoLatencies, 95).toFixed(2),
        p99: +pct(echoLatencies, 99).toFixed(2),
        max: +Math.max(...echoLatencies).toFixed(2),
      },
      targetP95Ms: 30,
      pass: pct(echoLatencies, 95) <= 30,
    },
    throughput: {
      requestedMB: throughputMB,
      requestedBytes: totalBytes,
      receivedBytes: received,
      lossless: received === totalBytes,
      exitCode: exit.exitCode,
      elapsedMs: Math.round(elapsedMs),
      MBps: +(received / 1e6 / elapsedS).toFixed(1),
      targetMBps: 5,
      pass: received === totalBytes && received / 1e6 / elapsedS >= 5,
    },
  }
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = result.echo.pass && result.throughput.pass ? 0 : 1
} finally {
  await service.disposeAll()
  fs.rmSync(dir, { recursive: true, force: true })
}
