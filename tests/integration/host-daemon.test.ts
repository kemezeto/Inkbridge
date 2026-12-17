import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AccessClient, WebSocketTransport } from '@inkbridge/client-sdk'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const serverEntry = path.join(repoRoot, 'apps/server/dist/main.js')
const webDist = path.join(repoRoot, 'apps/web/dist')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

interface DaemonReady {
  ready: true
  pid: number
  socketPath: string
  authToken: string
  protocolVersion: number
  web?: { host: string; port: number; url: string; wsUrl: string }
}

const tempDirs: string[] = []
const children: ChildProcessWithoutNullStreams[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-daemon-'))
  tempDirs.push(dir)
  return dir
}

function spawnDaemon(root: string): {
  child: ChildProcessWithoutNullStreams
  ready: Promise<DaemonReady>
  stderr: () => string
} {
  const dataDir = path.join(root, 'data')
  const workspaceRoot = path.join(root, 'workspace')
  const socketPath = path.join(root, 'run', 'host.sock')
  const child = spawn(
    process.execPath,
    [
      serverEntry,
      'serve',
      '--data-dir',
      dataDir,
      '--workspace-root',
      workspaceRoot,
      '--socket-path',
      socketPath,
      '--web-static',
      webDist,
      '--agent-command',
      process.execPath,
      '--agent-arg',
      testAgent,
      '--agent-env',
      'INKBRIDGE_TEST_SENSITIVE_PATH=/home/dev/.ssh/id_rsa',
    ],
    {
      cwd: repoRoot,
      env: { ...process.env, INKBRIDGE_EXIT_WITH_STDIN: '1' } as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  children.push(child)
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk
  })
  const ready = new Promise<DaemonReady>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error(`daemon not ready: ${stderr}`)), 15_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const index = buffer.indexOf('\n')
      if (index >= 0) {
        const line = buffer.slice(0, index).trim()
        try {
          clearTimeout(timer)
          resolve(JSON.parse(line) as DaemonReady)
        } catch (error) {
          clearTimeout(timer)
          reject(new Error(`invalid ready line: ${line} (${String(error)})`))
        }
      }
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`daemon exited early code=${code} signal=${signal}: ${stderr}`))
    })
  })
  return { child, ready, stderr: () => stderr }
}

async function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  if (child.exitCode !== null) return child.exitCode
  return new Promise((resolve) => {
    child.once('exit', (code) => resolve(code))
  })
}

describe('HostDaemon (`serve` CLI) lifecycle', () => {
  it('serves Web + access, survives kill -9 restart with persisted data, and stops cleanly', async () => {
    const root = makeTempRoot()
    const first = spawnDaemon(root)
    const info = await first.ready
    expect(info.ready).toBe(true)
    expect(info.protocolVersion).toBe(1)
    expect(info.web?.url).toBe(`http://127.0.0.1:${info.web?.port}/`)
    expect(fs.statSync(info.socketPath).mode & 0o077).toBe(0)

    // built Web client is served by the embedded Host gateway
    const page = await fetch(info.web?.url ?? '')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('id="root"')
    const config = (await (await fetch(`${info.web?.url}client-config.json`)).json()) as {
      authToken: string
    }
    expect(config.authToken).toBe(info.authToken)

    const connect = async (wsUrl: string, token: string): Promise<AccessClient> => {
      const client = new AccessClient({
        transport: new WebSocketTransport(wsUrl),
        authToken: token,
        autoReconnect: false,
      })
      await client.connect()
      return client
    }

    const client1 = await connect(info.web?.wsUrl ?? '', info.authToken)
    const started = await client1.request<{ session: { id: string } }>('session.start', {
      title: 'persisted',
    })
    const sessionId = started.session.id
    const prompt = await client1.request<{ stopReason: string }>('session.prompt', {
      sessionId,
      text: 'hello daemon',
    })
    expect(prompt.stopReason).toBe('end_turn')
    const detail = await client1.request<{
      projection: { messages: Array<{ role: string; text: string }> }
    }>('session.get', { sessionId })
    expect(detail.projection.messages.at(-1)?.text).toBe('Echo: hello daemon')
    await client1.close()

    // hard-kill the Host daemon (simulating a crash); socket file is left behind
    first.child.kill('SIGKILL')
    await waitForExit(first.child)
    expect(fs.existsSync(info.socketPath)).toBe(true)

    // a fresh daemon on the same data directory cleans up the stale socket and keeps data
    const second = spawnDaemon(root)
    const info2 = await second.ready
    expect(info2.socketPath).toBe(info.socketPath)
    const client2 = await connect(info2.web?.wsUrl ?? '', info2.authToken)
    const sessions = await client2.request<Array<{ id: string; title?: string }>>('session.list')
    expect(sessions.map((s) => s.id)).toContain(sessionId)
    const persisted = await client2.request<{
      session: { id: string }
      projection: { messages: Array<{ role: string; text: string }> }
    }>('session.get', { sessionId })
    expect(persisted.projection.messages.at(-1)?.text).toBe('Echo: hello daemon')

    // and can run new sessions after restart
    const next = await client2.request<{ session: { id: string } }>('session.start', {
      title: 'after-restart',
    })
    const nextPrompt = await client2.request<{ stopReason: string }>('session.prompt', {
      sessionId: next.session.id,
      text: 'still alive',
    })
    expect(nextPrompt.stopReason).toBe('end_turn')
    await client2.close()

    // graceful shutdown via parent stdin pipe close (desktop parent-death detection)
    second.child.stdin.end()
    const code = await waitForExit(second.child)
    expect(code).toBe(0)
    expect(fs.existsSync(info2.socketPath)).toBe(false)
  }, 30_000)
})
