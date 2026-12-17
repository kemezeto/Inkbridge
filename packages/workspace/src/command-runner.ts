import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

const ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
]

export function buildCommandEnv(
  extra?: Record<string, string>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_ALLOWLIST) {
    const value = source[key]
    if (value !== undefined) env[key] = value
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) env[key] = value
  }
  return env
}

export interface CommandRunInput {
  command: string
  args?: string[]
  cwd?: string
  env?: Array<{ name: string; value: string }>
  outputByteLimit?: number
  timeoutMs?: number
  onOutput?: (chunk: string) => void
}

export interface CommandRunRecord {
  id: string
  command: string
  args: string[]
  cwd: string
  startedAt: number
  endedAt: number
  durationMs: number
  exitCode: number | null
  signal: string | null
  outputBytes: number
  truncated: boolean
}

export interface CommandRunHandle {
  readonly id: string
  output(): string
  isTruncated(): boolean
  kill(signal?: NodeJS.Signals): void
  waitForExit(): Promise<CommandRunRecord>
}

export interface CommandRunnerOptions {
  workspaceRoot: string
  env?: Record<string, string>
  clock?: () => number
  defaultOutputByteLimit?: number
}

/**
 * Runs one-off commands for Agent terminal requests (non-PTY) and records structured
 * CommandRun entries (command, cwd, exit code, duration, output size). Permission approval
 * is performed by the caller before `run` is invoked.
 */
export class CommandRunner {
  readonly workspaceRoot: string
  readonly runs: CommandRunRecord[] = []
  private readonly env: Record<string, string> | undefined
  private readonly clock: () => number
  private readonly defaultOutputByteLimit: number

  constructor(options: CommandRunnerOptions) {
    this.workspaceRoot = options.workspaceRoot
    this.env = options.env
    this.clock = options.clock ?? Date.now
    this.defaultOutputByteLimit = options.defaultOutputByteLimit ?? 1024 * 1024
  }

  run(input: CommandRunInput): CommandRunHandle {
    const id = `run-${crypto.randomUUID()}`
    const args = input.args ?? []
    const cwd = input.cwd ?? this.workspaceRoot
    const limit = input.outputByteLimit ?? this.defaultOutputByteLimit
    const extra: Record<string, string> = { ...this.env }
    for (const entry of input.env ?? []) extra[entry.name] = entry.value
    const startedAt = this.clock()
    const child = spawn(input.command, args, {
      cwd,
      env: buildCommandEnv(extra),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const killProcessTree = (signal: NodeJS.Signals): void => {
      if (settled) return
      if (process.platform !== 'win32' && child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal)
          return
        } catch {
          // fall back to signaling the direct child
        }
      }
      child.kill(signal)
    }

    let output = Buffer.alloc(0)
    let truncated = false
    const append = (chunk: Buffer): void => {
      output = Buffer.concat([output, chunk])
      if (output.length > limit) {
        truncated = true
        output = output.subarray(output.length - limit)
      }
      input.onOutput?.(chunk.toString('utf8'))
    }
    child.stdout.on('data', append)
    child.stderr.on('data', append)

    let settled = false
    let timer: NodeJS.Timeout | undefined
    let killTimer: NodeJS.Timeout | undefined
    let resolveExit!: (record: CommandRunRecord) => void
    const exitPromise = new Promise<CommandRunRecord>((resolve) => {
      resolveExit = resolve
    })

    const finish = (exitCode: number | null, signal: string | null): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      const endedAt = this.clock()
      const record: CommandRunRecord = {
        id,
        command: input.command,
        args,
        cwd,
        startedAt,
        endedAt,
        durationMs: Math.max(0, endedAt - startedAt),
        exitCode,
        signal,
        outputBytes: output.length,
        truncated,
      }
      this.runs.push(record)
      resolveExit(record)
    }

    child.on('error', (error) => {
      append(Buffer.from(`\n[spawn error] ${error.message}`))
      finish(null, null)
    })
    child.on('close', (code, signal) => {
      finish(code, signal ?? null)
    })

    if (input.timeoutMs !== undefined && input.timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return
        killProcessTree('SIGTERM')
        killTimer = setTimeout(() => {
          if (!settled) killProcessTree('SIGKILL')
        }, 500)
      }, input.timeoutMs)
    }

    return {
      id,
      output: () => output.toString('utf8'),
      isTruncated: () => truncated,
      kill: (signal = 'SIGTERM') => {
        killProcessTree(signal)
      },
      waitForExit: () => exitPromise,
    }
  }
}
