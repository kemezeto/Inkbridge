import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'

export interface HostLaunchPlan {
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
}

export interface HostReadyInfo {
  ready: true
  pid?: number
  protocolVersion: number
  dataDir: string
  workspaceRoot: string
  socketPath: string
  authToken: string
  web?: { host: string; port: number; url: string; wsUrl: string }
}

export interface BuildHostLaunchPlanInput {
  /** Executable used to run the Host daemon (Electron binary with ELECTRON_RUN_AS_NODE or a Node binary). */
  executable: string
  /** Extra arguments placed before the server entry (e.g. Electron flags). */
  baseArgs?: string[]
  /** When true, sets ELECTRON_RUN_AS_NODE=1 so the Electron binary runs as plain Node. */
  electronRunAsNode?: boolean
  serverEntry: string
  dataDir: string
  workspaceRoot: string
  socketPath: string
  webStaticDir: string
  webPort?: number
  webHost?: string
  agent: { command: string; args?: string[]; env?: Record<string, string> }
  extraEnv?: Record<string, string>
  /** Environment source; defaults to process.env. */
  env?: NodeJS.ProcessEnv
}

export function buildHostLaunchPlan(input: BuildHostLaunchPlanInput): HostLaunchPlan {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.env ?? process.env)) {
    if (value !== undefined) env[key] = value
  }
  if (input.electronRunAsNode) env.ELECTRON_RUN_AS_NODE = '1'
  env.INKBRIDGE_EXIT_WITH_STDIN = '1'
  if (input.extraEnv) Object.assign(env, input.extraEnv)

  const args: string[] = [
    ...(input.baseArgs ?? []),
    input.serverEntry,
    'serve',
    '--data-dir',
    input.dataDir,
    '--workspace-root',
    input.workspaceRoot,
    '--socket-path',
    input.socketPath,
    '--web-static',
    input.webStaticDir,
    ...(input.webPort !== undefined ? ['--web-port', String(input.webPort)] : []),
    ...(input.webHost !== undefined ? ['--host', input.webHost] : []),
    '--agent-command',
    input.agent.command,
  ]
  for (const arg of input.agent.args ?? []) args.push('--agent-arg', arg)
  for (const [key, value] of Object.entries(input.agent.env ?? {})) {
    args.push('--agent-env', `${key}=${value}`)
  }
  return { command: input.executable, args, env, cwd: input.workspaceRoot }
}

export interface HostExitEvent {
  code: number | null
  signal: NodeJS.Signals | null
  willRestart: boolean
  error?: string
}

export interface HostSupervisorOptions {
  launch: HostLaunchPlan
  autoRestart?: boolean
  maxRestarts?: number
  restartBaseDelayMs?: number
  restartMaxDelayMs?: number
  readyTimeoutMs?: number
  stopTimeoutMs?: number
  onReady?: (info: HostReadyInfo) => void
  onExit?: (event: HostExitEvent) => void
  onLog?: (line: string) => void
}

/**
 * Supervises the embedded Host daemon child process for the Electron desktop shell:
 * parses the JSON ready line, keeps the child's stdin pipe open (daemon exits if the parent
 * dies), restarts on unexpected exit with exponential backoff, and shuts down gracefully.
 */
export class HostSupervisor {
  private readonly options: HostSupervisorOptions
  private child: ChildProcessWithoutNullStreams | null = null
  private currentInfo: HostReadyInfo | null = null
  private stopping = false
  private generation = 0
  private restartCount = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private resolveStopped: (() => void) | null = null

  constructor(options: HostSupervisorOptions) {
    this.options = options
  }

  get info(): HostReadyInfo | null {
    return this.currentInfo
  }

  get running(): boolean {
    return this.child !== null
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  get restarts(): number {
    return this.restartCount
  }

  start(): Promise<HostReadyInfo> {
    if (this.child) throw new Error('HostSupervisor is already running')
    this.stopping = false
    this.restartCount = 0
    return this.spawnChild(false)
  }

  async stop(): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const child = this.child
    if (!child) return
    const stopped = new Promise<void>((resolve) => {
      this.resolveStopped = resolve
    })
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    try {
      child.kill('SIGTERM')
    } catch {
      // ignore
    }
    const timeoutMs = this.options.stopTimeoutMs ?? 3000
    const timer = setTimeout(() => {
      if (this.child === child) {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
      }
    }, timeoutMs)
    await stopped
    clearTimeout(timer)
    this.resolveStopped = null
  }

  private spawnChild(isRestart: boolean): Promise<HostReadyInfo> {
    return new Promise<HostReadyInfo>((resolve, reject) => {
      const generation = ++this.generation
      const { launch } = this.options
      const child = spawn(launch.command, launch.args, {
        cwd: launch.cwd,
        env: launch.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      this.child = child
      let ready = false
      let stdoutBuffer = ''
      let stderrTail = ''
      const readyTimeoutMs = this.options.readyTimeoutMs ?? 15_000
      const timer = setTimeout(() => {
        if (ready) return
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        reject(new Error(`Host did not become ready within ${readyTimeoutMs} ms`))
      }, readyTimeoutMs)

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk
        let index = stdoutBuffer.indexOf('\n')
        while (index >= 0) {
          const line = stdoutBuffer.slice(0, index).trim()
          stdoutBuffer = stdoutBuffer.slice(index + 1)
          if (line.length > 0) {
            try {
              const parsed = JSON.parse(line) as HostReadyInfo
              if (
                parsed &&
                parsed.ready === true &&
                typeof parsed.socketPath === 'string' &&
                typeof parsed.authToken === 'string' &&
                parsed.web &&
                typeof parsed.web.url === 'string'
              ) {
                if (!ready) {
                  ready = true
                  clearTimeout(timer)
                  this.currentInfo = parsed
                  this.options.onReady?.(parsed)
                  resolve(parsed)
                }
              } else {
                this.options.onLog?.(line)
              }
            } catch {
              this.options.onLog?.(line)
            }
          }
          index = stdoutBuffer.indexOf('\n')
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk: string) => {
        stderrTail = `${stderrTail}${chunk}`.slice(-4096)
        const trimmed = chunk.trimEnd()
        if (trimmed.length > 0) this.options.onLog?.(trimmed)
      })
      child.on('error', (error) => {
        if (!ready) {
          clearTimeout(timer)
          reject(error)
        }
      })
      child.on('exit', (code, signal) => {
        clearTimeout(timer)
        if (this.generation !== generation) return
        if (this.child === child) this.child = null
        const wasReady = ready
        if (wasReady) this.currentInfo = null
        const errorText = stderrTail.trim()
        if (!wasReady) {
          reject(
            new Error(
              `Host exited before ready (code=${code ?? 'null'}, signal=${signal ?? 'null'})${
                errorText ? `: ${errorText}` : ''
              }`,
            ),
          )
        }
        if (this.stopping) {
          this.resolveStopped?.()
          return
        }
        const autoRestart = this.options.autoRestart !== false
        const maxRestarts = this.options.maxRestarts ?? 3
        if (wasReady) {
          const canRestart = autoRestart && this.restartCount < maxRestarts
          if (canRestart) {
            this.restartCount += 1
            this.scheduleRestart()
          }
          this.options.onExit?.({
            code,
            signal,
            willRestart: canRestart,
            ...(errorText ? { error: errorText } : {}),
          })
        } else if (isRestart && autoRestart && this.restartCount < maxRestarts) {
          this.restartCount += 1
          this.scheduleRestart()
        }
      })
    })
  }

  private scheduleRestart(): void {
    if (this.stopping || this.restartTimer) return
    const attempt = Math.max(0, this.restartCount - 1)
    const base = this.options.restartBaseDelayMs ?? 250
    const max = this.options.restartMaxDelayMs ?? 5000
    const delay = Math.min(max, base * 2 ** Math.min(attempt, 6))
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping) return
      void this.spawnChild(true).catch((error: unknown) => {
        this.options.onLog?.(
          `Host restart attempt failed: ${error instanceof Error ? error.message : String(error)}`,
        )
        const autoRestart = this.options.autoRestart !== false
        const maxRestarts = this.options.maxRestarts ?? 3
        if (autoRestart && this.restartCount < maxRestarts) {
          this.restartCount += 1
          this.scheduleRestart()
        }
      })
    }, delay)
  }
}
