import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type ElectronApplication, _electron as electron, type Page } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../../..')
const desktopPackage = path.join(repoRoot, 'apps/desktop/package.json')
const mainEntry = path.join(repoRoot, 'apps/desktop/dist/main.js')
const serverEntry = path.join(repoRoot, 'apps/server/dist/main.js')
const webDist = path.join(repoRoot, 'apps/web/dist')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

export interface TestElectronApp {
  app: ElectronApplication
  page: Page
  root: string
  dataDir: string
  workspaceRoot: string
  stop: () => Promise<void>
}

interface IsolatedFixture {
  root: string
  dataDir: string
  workspaceRoot: string
  configHome: string
}

function createIsolatedFixture(): IsolatedFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-electron-'))
  const dataDir = path.join(root, 'data')
  const rawWorkspaceRoot = path.join(root, 'workspace')
  const configHome = path.join(root, 'config')
  fs.mkdirSync(path.join(rawWorkspaceRoot, 'src'), { recursive: true })
  fs.mkdirSync(configHome, { recursive: true })
  fs.writeFileSync(path.join(rawWorkspaceRoot, 'src', 'existing.txt'), 'hello-existing\n')
  const workspaceRoot = fs.realpathSync(rawWorkspaceRoot)

  const git = (args: string[]) => execFileSync('git', args, { cwd: workspaceRoot, stdio: 'ignore' })
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'Inkbridge E2E'])
  git(['config', 'user.email', 'e2e@inkbridge.local'])
  git(['config', 'commit.gpgsign', 'false'])
  git(['add', '.'])
  git(['commit', '-m', 'chore: initial commit'])
  return { root, dataDir, workspaceRoot, configHome }
}

async function awaitWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow({ timeout: 60_000 })
  await page.waitForLoadState('domcontentloaded')
  return page
}

async function stopApp(app: ElectronApplication, root: string): Promise<void> {
  try {
    await app.close()
  } catch {
    // ignore close errors during cleanup
  }
  fs.rmSync(root, { recursive: true, force: true })
}

/**
 * Launches the built Electron desktop shell (source layout) with an isolated data dir and
 * temporary Git workspace, backed by the deterministic ACP test agent, and waits for the main window.
 */
export async function launchTestElectron(): Promise<TestElectronApp> {
  const requireFromDesktop = createRequire(desktopPackage)
  const electronPath = requireFromDesktop('electron') as unknown as string
  const fixture = createIsolatedFixture()

  const app = await electron.launch({
    executablePath: electronPath,
    args: ['--no-sandbox', '--disable-gpu', mainEntry],
    cwd: repoRoot,
    env: {
      ...process.env,
      INKBRIDGE_SERVER_ENTRY: serverEntry,
      INKBRIDGE_WEB_DIST: webDist,
      INKBRIDGE_TEST_AGENT: testAgent,
      INKBRIDGE_DATA_DIR: fixture.dataDir,
      INKBRIDGE_WORKSPACE_ROOT: fixture.workspaceRoot,
      XDG_CONFIG_HOME: fixture.configHome,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    } as NodeJS.ProcessEnv,
    timeout: 60_000,
  })
  const page = await awaitWindow(app)
  return {
    app,
    page,
    root: fixture.root,
    dataDir: fixture.dataDir,
    workspaceRoot: fixture.workspaceRoot,
    stop: () => stopApp(app, fixture.root),
  }
}

function forwardProcessLogs(app: ElectronApplication): void {
  const child = app.process()
  child.stdout?.on('data', (chunk: Buffer | string) => {
    process.stdout.write(`[electron stdout] ${String(chunk)}`)
  })
  child.stderr?.on('data', (chunk: Buffer | string) => {
    process.stderr.write(`[electron stderr] ${String(chunk)}`)
  })
}

/**
 * Launches a packaged desktop executable (e.g. electron-builder linux-unpacked/inkbridge) with
 * no source-path overrides, exercising the bundled server/testkit resources.
 */
export async function launchPackagedElectron(executablePath: string): Promise<TestElectronApp> {
  const fixture = createIsolatedFixture()
  const app = await electron.launch({
    executablePath,
    args: ['--no-sandbox', '--disable-gpu'],
    cwd: repoRoot,
    env: {
      ...process.env,
      INKBRIDGE_DATA_DIR: fixture.dataDir,
      INKBRIDGE_WORKSPACE_ROOT: fixture.workspaceRoot,
      XDG_CONFIG_HOME: fixture.configHome,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    } as NodeJS.ProcessEnv,
    timeout: 60_000,
  })
  forwardProcessLogs(app)
  const page = await awaitWindow(app)
  return {
    app,
    page,
    root: fixture.root,
    dataDir: fixture.dataDir,
    workspaceRoot: fixture.workspaceRoot,
    stop: () => stopApp(app, fixture.root),
  }
}

/** Finds the embedded Host daemon PID (direct child of the Electron main process). Linux/macOS. */
export function findHostPid(electronMainPid: number): number | null {
  if (process.platform === 'win32') return null
  let output: string
  try {
    output = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' })
  } catch {
    return null
  }
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const ppid = Number(match[2])
    const args = match[3] ?? ''
    if (ppid === electronMainPid && args.includes(serverEntry) && args.includes(' serve ')) {
      return pid
    }
  }
  return null
}
