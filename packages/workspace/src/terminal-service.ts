import * as pty from 'node-pty'
import { type ShellIntegrationEvent, ShellIntegrationParser } from './shell-integration.js'

export interface TerminalCreateOptions {
  cwd?: string
  cols?: number
  rows?: number
  command?: string
  args?: string[]
  env?: Record<string, string>
  title?: string
  scrollbackLimitBytes?: number
}

export interface TerminalExitInfo {
  exitCode: number | null
  signal: number
}

export interface TerminalInfo {
  id: string
  pid: number
  command: string
  args: string[]
  cwd: string
  cols: number
  rows: number
  startedAt: number
  running: boolean
  title?: string
}

export interface TerminalServiceOptions {
  defaultCwd: string
  shell?: string
  shellArgs?: string[]
  env?: Record<string, string>
  scrollbackLimitBytes?: number
  /** Called for every PTY output chunk (used to wake access-layer terminal subscriptions). */
  onTerminalData?: (terminalId: string, data: string) => void
}

export interface TerminalOutputChunk {
  seq: number
  data: string
}

export interface TerminalOutputReadResult {
  chunks: TerminalOutputChunk[]
  truncated: boolean
}

function definedProcessEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  return env
}

/** A single PTY-backed terminal (xterm.js compatible raw byte stream). */
export class TerminalSession {
  readonly id: string
  readonly pid: number
  readonly command: string
  readonly args: string[]
  readonly cwd: string
  readonly startedAt: number
  readonly title?: string
  cols: number
  rows: number

  private readonly process: pty.IPty
  private readonly scrollbackLimit: number
  private scrollback = ''
  private readonly dataListeners = new Set<(data: string) => void>()
  private readonly exitListeners = new Set<(info: TerminalExitInfo) => void>()
  private readonly shellListeners = new Set<(event: ShellIntegrationEvent) => void>()
  private readonly parser: ShellIntegrationParser
  private outputSeq = 0
  private readonly outputChunks: TerminalOutputChunk[] = []
  private readonly maxOutputChunks = 1000
  private exitInfo: TerminalExitInfo | null = null
  private readonly exitPromise: Promise<TerminalExitInfo>
  private resolveExit!: (info: TerminalExitInfo) => void

  constructor(info: {
    id: string
    command: string
    args: string[]
    cwd: string
    cols: number
    rows: number
    env: Record<string, string>
    title?: string
    scrollbackLimitBytes: number
  }) {
    this.id = info.id
    this.command = info.command
    this.args = info.args
    this.cwd = info.cwd
    this.cols = info.cols
    this.rows = info.rows
    this.startedAt = Date.now()
    if (info.title !== undefined) this.title = info.title
    this.scrollbackLimit = info.scrollbackLimitBytes
    this.exitPromise = new Promise<TerminalExitInfo>((resolve) => {
      this.resolveExit = resolve
    })
    this.parser = new ShellIntegrationParser((event) => {
      for (const listener of this.shellListeners) listener(event)
    })
    this.process = pty.spawn(info.command, info.args, {
      name: 'xterm-256color',
      cols: info.cols,
      rows: info.rows,
      cwd: info.cwd,
      env: info.env,
    })
    this.pid = this.process.pid
    this.process.onData((data: string) => {
      this.scrollback += data
      if (this.scrollback.length > this.scrollbackLimit) {
        this.scrollback = this.scrollback.slice(-this.scrollbackLimit)
      }
      this.outputSeq += 1
      this.outputChunks.push({ seq: this.outputSeq, data })
      if (this.outputChunks.length > this.maxOutputChunks) this.outputChunks.shift()
      this.parser.feed(data)
      for (const listener of this.dataListeners) listener(data)
    })
    this.process.onExit(({ exitCode, signal }) => {
      const exit: TerminalExitInfo = { exitCode, signal: signal ?? 0 }
      this.exitInfo = exit
      this.resolveExit(exit)
      for (const listener of this.exitListeners) listener(exit)
    })
  }

  get running(): boolean {
    return this.exitInfo === null
  }

  /** Sequence number of the most recent output chunk (0 when nothing has been emitted). */
  get outputCursor(): number {
    return this.outputSeq
  }

  /** Returns retained output chunks with seq > afterSeq (oldest retained chunks may be missing). */
  readOutputAfter(afterSeq: number): TerminalOutputReadResult {
    const oldest = this.outputChunks[0]?.seq ?? this.outputSeq + 1
    const truncated = afterSeq < oldest - 1 && this.outputChunks.length > 0
    const chunks = this.outputChunks.filter((chunk) => chunk.seq > afterSeq)
    return { chunks, truncated }
  }

  get exit(): TerminalExitInfo | null {
    return this.exitInfo
  }

  write(data: string): void {
    if (this.exitInfo) throw new Error(`Terminal ${this.id} has exited`)
    this.process.write(data)
  }

  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
    if (!this.exitInfo) this.process.resize(cols, rows)
  }

  kill(signal = 'SIGTERM'): void {
    if (this.exitInfo) return
    if (process.platform !== 'win32') {
      try {
        process.kill(-this.pid, signal as NodeJS.Signals)
        return
      } catch {
        // fall through to node-pty kill
      }
    }
    try {
      this.process.kill(signal)
    } catch {
      // process may have exited between check and kill
    }
  }

  dispose(): void {
    this.kill()
    this.dataListeners.clear()
    this.exitListeners.clear()
    this.shellListeners.clear()
  }

  onData(listener: (data: string) => void): () => void {
    this.dataListeners.add(listener)
    return () => this.dataListeners.delete(listener)
  }

  onExit(listener: (info: TerminalExitInfo) => void): () => void {
    if (this.exitInfo) {
      const info = this.exitInfo
      queueMicrotask(() => listener(info))
      return () => {}
    }
    this.exitListeners.add(listener)
    return () => this.exitListeners.delete(listener)
  }

  onShellEvent(listener: (event: ShellIntegrationEvent) => void): () => void {
    this.shellListeners.add(listener)
    return () => this.shellListeners.delete(listener)
  }

  getScrollback(): string {
    return this.scrollback
  }

  waitForExit(): Promise<TerminalExitInfo> {
    return this.exitPromise
  }

  info(): TerminalInfo {
    return {
      id: this.id,
      pid: this.pid,
      command: this.command,
      args: this.args,
      cwd: this.cwd,
      cols: this.cols,
      rows: this.rows,
      startedAt: this.startedAt,
      running: this.running,
      ...(this.title !== undefined ? { title: this.title } : {}),
    }
  }
}

/** Manages PTY terminals for a workspace (Inc 3 minimal lifecycle service). */
export class TerminalService {
  private readonly options: TerminalServiceOptions
  private readonly sessions = new Map<string, TerminalSession>()
  private counter = 0

  constructor(options: TerminalServiceOptions) {
    this.options = options
  }

  create(options: TerminalCreateOptions = {}): TerminalSession {
    this.counter += 1
    const id = `term-${this.counter}`
    const defaultShell =
      this.options.shell ??
      (process.platform === 'win32'
        ? (process.env.ComSpec ?? 'cmd.exe')
        : (process.env.SHELL ?? '/bin/sh'))
    const command = options.command ?? defaultShell
    const args = options.args ?? (options.command ? [] : (this.options.shellArgs ?? []))
    const cols = options.cols ?? 80
    const rows = options.rows ?? 24
    const env: Record<string, string> = {
      ...definedProcessEnv(),
      ...this.options.env,
      ...options.env,
    }
    const session = new TerminalSession({
      id,
      command,
      args,
      cwd: options.cwd ?? this.options.defaultCwd,
      cols,
      rows,
      env,
      ...(options.title !== undefined ? { title: options.title } : {}),
      scrollbackLimitBytes:
        options.scrollbackLimitBytes ?? this.options.scrollbackLimitBytes ?? 1024 * 1024,
    })
    this.sessions.set(id, session)
    if (this.options.onTerminalData) {
      const callback = this.options.onTerminalData
      session.onData((data) => callback(id, data))
    }
    return session
  }

  get(id: string): TerminalSession | undefined {
    return this.sessions.get(id)
  }

  remove(id: string): boolean {
    const session = this.sessions.get(id)
    if (!session) return false
    this.sessions.delete(id)
    session.dispose()
    return true
  }

  list(): TerminalInfo[] {
    return [...this.sessions.values()].map((session) => session.info())
  }

  async disposeAll(): Promise<void> {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(
      sessions.map(async (session) => {
        session.kill()
        await Promise.race([
          session.waitForExit(),
          new Promise((resolve) => setTimeout(resolve, 500)),
        ])
        if (session.running) {
          session.kill('SIGKILL')
          await Promise.race([
            session.waitForExit(),
            new Promise((resolve) => setTimeout(resolve, 500)),
          ])
        }
      }),
    )
  }
}
