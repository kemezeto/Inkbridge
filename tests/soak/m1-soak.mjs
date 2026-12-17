// M1 soak harness: repeatedly drives sessions, Agent prompts, file writes, change sets and PTY
// terminals, reporting memory drift and data integrity. Usage:
//   node tests/soak/m1-soak.mjs [durationSeconds] [sessionEveryNCycles]
// For the full M1 8-hour soak run with SOAK_DURATION=28800 in the nightly pipeline.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { HeadlessHost } from '../../apps/server/dist/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')
const durationSec = Number(process.argv[2] ?? 60)
const newSessionEvery = Math.max(1, Number(process.argv[3] ?? 25))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-soak-'))
const dataDir = path.join(root, 'data')
const workspaceRoot = path.join(root, 'workspace')
fs.mkdirSync(path.join(workspaceRoot, 'src'), { recursive: true })
fs.writeFileSync(path.join(workspaceRoot, 'src', 'seed.txt'), 'seed\n')

function rssMB() {
  return +(process.memoryUsage().rss / 1e6).toFixed(1)
}

const host = await HeadlessHost.open({
  dataDir,
  workspaceRoot,
  agent: { command: process.execPath, args: [testAgent] },
  autoDecideAsk: 'allow_once',
})
function collectGarbage() {
  if (typeof globalThis.gc === 'function') {
    globalThis.gc()
    globalThis.gc()
  }
}

const startedAt = performance.now()
const rssStart = rssMB()
let cycles = 0
let failures = 0
let rssWarm = rssStart
let heapWarm = +(process.memoryUsage().heapUsed / 1e6).toFixed(1)
let session = await host.startSession({ title: 'soak-0' })

try {
  while (performance.now() - startedAt < durationSec * 1000) {
    try {
      await host.prompt(session.record.id, `soak echo ${cycles}`)
      await host.prompt(session.record.id, '[fs:write]')
      await host.prompt(session.record.id, '[terminal]')
      const terminal = host.terminals.create({ command: '/bin/cat', args: [], cols: 80, rows: 24 })
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000)
        const off = terminal.onData((data) => {
          if (data.includes('soak-terminal')) {
            clearTimeout(timer)
            off()
            resolve()
          }
        })
        terminal.write('soak-terminal\n')
      })
      host.terminals.remove(terminal.id)
      cycles += 1
      if (cycles === 10) {
        collectGarbage()
        rssWarm = rssMB()
        heapWarm = +(process.memoryUsage().heapUsed / 1e6).toFixed(1)
      }
      if (cycles % newSessionEvery === 0) {
        await host.endSession(session.record.id, 'soak-rotate')
        session = await host.startSession({ title: `soak-${cycles}` })
      }
    } catch (error) {
      failures += 1
      console.error('[soak] cycle failed:', error instanceof Error ? error.message : String(error))
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  await host.endSession(session.record.id, 'soak-done')
  collectGarbage()
  const rssEnd = rssMB()
  const heapEnd = +(process.memoryUsage().heapUsed / 1e6).toFixed(1)
  const integrity = host.store.integrityCheck()
  const sessions = await host.store.listSessions()
  const unfinished = sessions.filter((item) => item.state !== 'ended' && item.state !== 'failed')
  const result = {
    durationSec,
    elapsedSec: +((performance.now() - startedAt) / 1000).toFixed(1),
    cycles,
    failures,
    rssStartMB: rssStart,
    rssWarmMB: rssWarm,
    rssEndMB: rssEnd,
    rssDriftFromWarmPct: rssWarm > 0 ? +(((rssEnd - rssWarm) / rssWarm) * 100).toFixed(2) : 0,
    rssDriftPct: rssStart > 0 ? +(((rssEnd - rssStart) / rssStart) * 100).toFixed(2) : 0,
    heapWarmMB: heapWarm,
    heapEndMB: heapEnd,
    heapDriftFromWarmPct: heapWarm > 0 ? +(((heapEnd - heapWarm) / heapWarm) * 100).toFixed(2) : 0,
    integrity,
    sessionsTotal: sessions.length,
    unfinishedSessions: unfinished.length,
    pendingPermissions: host.listPendingPermissions().length,
  }
  console.log(JSON.stringify(result, null, 2))
  process.exitCode = integrity === 'ok' && failures === 0 ? 0 : 1
} finally {
  await host.close()
  fs.rmSync(root, { recursive: true, force: true })
}
