import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../../..')
const serverEntry = path.join(repoRoot, 'apps/server/dist/main.js')
const webDist = path.join(repoRoot, 'apps/web/dist')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

export interface TestHost {
  url: string
  wsUrl: string
  dataDir: string
  workspaceRoot: string
  root: string
  stop: () => Promise<void>
}

interface ReadyInfo {
  ready: true
  web?: { url: string; wsUrl: string }
}

/**
 * Starts a real Inkbridge Host daemon + loopback Web gateway serving the built Web client,
 * backed by the deterministic ACP test agent and a temporary workspace (Git repo by default).
 */
export async function startTestHost(options: { withGit?: boolean } = {}): Promise<TestHost> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-e2e-'))
  const dataDir = path.join(root, 'data')
  const rawWorkspaceRoot = path.join(root, 'workspace')
  fs.mkdirSync(path.join(rawWorkspaceRoot, 'src'), { recursive: true })
  fs.writeFileSync(path.join(rawWorkspaceRoot, 'src', 'existing.txt'), 'hello-existing\n')
  const workspaceRoot = fs.realpathSync(rawWorkspaceRoot)
  if (options.withGit !== false) {
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: workspaceRoot, stdio: 'ignore' })
    git(['init', '-b', 'main'])
    git(['config', 'user.name', 'Inkbridge E2E'])
    git(['config', 'user.email', 'e2e@inkbridge.local'])
    git(['config', 'commit.gpgsign', 'false'])
    git(['add', '.'])
    git(['commit', '-m', 'chore: initial commit'])
  }

  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    [
      serverEntry,
      'serve',
      '--data-dir',
      dataDir,
      '--workspace-root',
      workspaceRoot,
      '--socket-path',
      path.join(root, 'run', 'host.sock'),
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
  let stderr = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk
  })
  const ready = await new Promise<ReadyInfo>((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error(`daemon not ready: ${stderr}`)), 20_000)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const index = buffer.indexOf('\n')
      if (index >= 0) {
        clearTimeout(timer)
        try {
          resolve(JSON.parse(buffer.slice(0, index).trim()) as ReadyInfo)
        } catch (error) {
          reject(new Error(`invalid ready line: ${String(error)}`))
        }
      }
    })
    child.once('exit', (code, signal) => {
      clearTimeout(timer)
      reject(new Error(`daemon exited early code=${code} signal=${signal}: ${stderr}`))
    })
  })
  if (!ready.web) throw new Error('Host Web gateway did not report a URL')

  const stop = async (): Promise<void> => {
    try {
      child.stdin.end()
      child.kill('SIGTERM')
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve()
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        resolve()
      }, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    fs.rmSync(root, { recursive: true, force: true })
  }

  return {
    url: ready.web.url,
    wsUrl: ready.web.wsUrl,
    dataDir,
    workspaceRoot,
    root,
    stop,
  }
}
