import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, shell } from 'electron'
import { buildHostLaunchPlan, type HostReadyInfo, HostSupervisor } from './supervisor.js'

const currentDir = path.dirname(fileURLToPath(import.meta.url))

let mainWindow: BrowserWindow | null = null
let supervisor: HostSupervisor | null = null
let quitting = false
let allowedOrigin = ''

function resourcePath(envKey: string, devRelativePath: string, packagedPath?: string): string {
  const fromEnv = process.env[envKey]
  if (fromEnv && fromEnv.length > 0) return path.resolve(fromEnv)
  if (app.isPackaged && packagedPath) return packagedPath
  return path.resolve(currentDir, devRelativePath)
}

interface DesktopPaths {
  serverEntry: string
  webStaticDir: string
  testAgentPath: string
}

function resolvePaths(): DesktopPaths {
  const resources = process.resourcesPath
  return {
    serverEntry: resourcePath(
      'INKBRIDGE_SERVER_ENTRY',
      '../../server/dist/main.js',
      path.join(resources, 'server', 'main.mjs'),
    ),
    webStaticDir: resourcePath('INKBRIDGE_WEB_DIST', '../../web/dist', path.join(resources, 'web')),
    testAgentPath: resourcePath(
      'INKBRIDGE_TEST_AGENT',
      '../../../packages/testkit/dist/acp-test-agent.js',
      path.join(resources, 'testkit', 'acp-test-agent.mjs'),
    ),
  }
}

function resolveDefaultAgent(testAgentPath: string): {
  command: string
  args?: string[]
  env?: Record<string, string>
} {
  const configured = process.env.INKBRIDGE_AGENT_COMMAND
  if (configured && configured.length > 0) {
    let args: string[] | undefined
    const rawArgs = process.env.INKBRIDGE_AGENT_ARGS
    if (rawArgs && rawArgs.length > 0) {
      const parsed: unknown = JSON.parse(rawArgs)
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
        throw new Error('INKBRIDGE_AGENT_ARGS must be a JSON array of strings')
      }
      args = parsed as string[]
    }
    return { command: configured, ...(args ? { args } : {}) }
  }
  if (fs.existsSync(testAgentPath)) {
    // M1 development default: the deterministic ACP test agent bundled from testkit.
    return {
      command: process.execPath,
      args: [testAgentPath],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    }
  }
  throw new Error(
    '未找到可用的 ACP Agent。请设置环境变量 INKBRIDGE_AGENT_COMMAND（可选 INKBRIDGE_AGENT_ARGS JSON 数组）。',
  )
}

function socketPathFor(dataDir: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\inkbridge-${process.pid}`
  return path.join(dataDir, 'host.sock')
}

async function startHost(): Promise<HostReadyInfo> {
  const paths = resolvePaths()
  const dataDir = process.env.INKBRIDGE_DATA_DIR
    ? path.resolve(process.env.INKBRIDGE_DATA_DIR)
    : path.join(app.getPath('userData'), 'host-data')
  const workspaceRoot = path.resolve(
    process.env.INKBRIDGE_WORKSPACE_ROOT ?? path.join(os.homedir(), 'InkbridgeWorkspace'),
  )
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(workspaceRoot, { recursive: true })

  const agent = resolveDefaultAgent(paths.testAgentPath)
  const launch = buildHostLaunchPlan({
    executable: process.execPath,
    electronRunAsNode: true,
    serverEntry: paths.serverEntry,
    dataDir,
    workspaceRoot,
    socketPath: socketPathFor(dataDir),
    webStaticDir: paths.webStaticDir,
    webPort: 0,
    webHost: '127.0.0.1',
    agent,
  })

  const sup = new HostSupervisor({
    launch,
    autoRestart: true,
    maxRestarts: 3,
    onLog: (line) => {
      console.warn('[inkbridge-host]', line)
    },
    onExit: (event) => {
      console.warn(
        `[inkbridge] Host exited code=${event.code ?? 'null'} signal=${event.signal ?? 'null'} willRestart=${event.willRestart}`,
      )
    },
    onReady: (info) => {
      if (!mainWindow || mainWindow.isDestroyed() || !info.web) return
      const nextOrigin = new URL(info.web.url).origin
      if (nextOrigin !== allowedOrigin) {
        allowedOrigin = nextOrigin
        void mainWindow.loadURL(info.web.url)
      }
    },
  })
  const info = await sup.start()
  supervisor = sup
  return info
}

function createWindow(url: string): void {
  allowedOrigin = new URL(url).origin
  if (mainWindow && !mainWindow.isDestroyed()) {
    void mainWindow.loadURL(url)
    return
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Inkbridge',
    webPreferences: {
      preload: path.join(currentDir, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  })
  mainWindow = win
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith('https://')) void shell.openExternal(target)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, target) => {
    try {
      if (new URL(target).origin !== allowedOrigin) event.preventDefault()
    } catch {
      event.preventDefault()
    }
  })
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
  win.on('closed', () => {
    mainWindow = null
  })
  void win.loadURL(url)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  void app.whenReady().then(async () => {
    try {
      const info = await startHost()
      if (!info.web) throw new Error('Host Web gateway did not start')
      createWindow(info.web.url)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.error('[inkbridge] startup failed:', message)
      dialog.showErrorBox('Inkbridge 启动失败', message)
      app.quit()
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && supervisor?.info?.web) {
        createWindow(supervisor.info.web.url)
      }
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', (event) => {
    if (quitting || !supervisor) return
    event.preventDefault()
    quitting = true
    const sup = supervisor
    supervisor = null
    void sup
      .stop()
      .catch(() => {})
      .finally(() => {
        app.quit()
      })
  })
}
