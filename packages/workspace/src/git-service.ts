import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { assertSafeRelativePath } from './paths.js'

const execFileAsync = promisify(execFile)

export interface GitFileStatus {
  index: string
  worktree: string
  path: string
}

export interface GitStatusResult {
  branch: string | null
  files: GitFileStatus[]
  clean: boolean
}

export interface GitCommitResult {
  hash: string
  message: string
}

export interface GitLogEntry {
  hash: string
  author: string
  date: string
  subject: string
}

/**
 * Git operations via the `git` executable only (no libgit2, no shell interpolation).
 * Credentials are never passed on the command line; GIT_TERMINAL_PROMPT=0 avoids prompts.
 */
export class WorkspaceGitService {
  readonly workspaceRoot: string

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot
  }

  private async runGit(
    args: string[],
    options: { allowFailure?: boolean } = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    try {
      const result = await execFileAsync('git', args, {
        cwd: this.workspaceRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      })
      return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 }
    } catch (error) {
      const failure = error as { code?: number | string; stdout?: string; stderr?: string }
      const exitCode = typeof failure.code === 'number' ? failure.code : 1
      if (options.allowFailure) {
        return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', exitCode }
      }
      const detail = (
        failure.stderr ?? (error instanceof Error ? error.message : String(error))
      ).trim()
      throw new Error(`git ${args[0] ?? ''} failed (exit ${exitCode}): ${detail}`)
    }
  }

  async isRepo(): Promise<boolean> {
    const result = await this.runGit(['rev-parse', '--is-inside-work-tree'], {
      allowFailure: true,
    })
    return result.exitCode === 0 && result.stdout.trim() === 'true'
  }

  async status(): Promise<GitStatusResult> {
    const { stdout } = await this.runGit(['status', '--porcelain=v1', '-b'])
    const lines = stdout.split('\n').filter((line) => line.length > 0)
    let branch: string | null = null
    const files: GitFileStatus[] = []
    for (const line of lines) {
      if (line.startsWith('## ')) {
        const header = line.slice(3).trim()
        const name = header.split('...')[0]?.trim() ?? ''
        branch = name === 'HEAD (no branch)' ? null : (name.split(' ')[0] ?? null)
        continue
      }
      const index = line[0] ?? ' '
      const worktree = line[1] ?? ' '
      const rawPath = line.slice(3)
      const path = rawPath.includes(' -> ') ? (rawPath.split(' -> ').pop() ?? rawPath) : rawPath
      files.push({ index, worktree, path })
    }
    return { branch, files, clean: files.length === 0 }
  }

  async diff(options: { staged?: boolean; path?: string } = {}): Promise<string> {
    const args = ['diff', '--no-color']
    if (options.staged) args.push('--cached')
    if (options.path !== undefined) {
      const safePath = assertSafeRelativePath(options.path)
      args.push('--', safePath)
    }
    const { stdout } = await this.runGit(args)
    return stdout
  }

  async stage(paths?: string[]): Promise<void> {
    const specs = (paths ?? ['.']).map((p) => (p === '.' ? '.' : assertSafeRelativePath(p)))
    await this.runGit(['add', '--', ...specs])
  }

  async unstage(paths?: string[]): Promise<void> {
    const specs = (paths ?? ['.']).map((p) => (p === '.' ? '.' : assertSafeRelativePath(p)))
    const result = await this.runGit(['reset', '-q', 'HEAD', '--', ...specs], {
      allowFailure: true,
    })
    if (result.exitCode !== 0) {
      await this.runGit(['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...specs])
    }
  }

  async commit(
    message: string,
    options: { sessionId?: string; allowEmpty?: boolean } = {},
  ): Promise<GitCommitResult> {
    const trimmed = message.trim()
    if (trimmed.length === 0) throw new Error('Commit message must not be empty')
    const fullMessage =
      options.sessionId !== undefined
        ? `${trimmed}\n\nInkbridge-Session: ${options.sessionId}`
        : trimmed
    const args = ['commit', '-m', fullMessage]
    if (options.allowEmpty) args.push('--allow-empty')
    await this.runGit(args)
    const { stdout } = await this.runGit(['rev-parse', 'HEAD'])
    return { hash: stdout.trim(), message: fullMessage }
  }

  async log(limit = 20): Promise<GitLogEntry[]> {
    const safeLimit = Math.max(1, Math.floor(limit))
    const { stdout } = await this.runGit([
      'log',
      `-n${safeLimit}`,
      '--format=%H%x1f%an%x1f%aI%x1f%s',
    ])
    return stdout
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => {
        const [hash = '', author = '', date = '', subject = ''] = line.split('\x1f')
        return { hash, author, date, subject }
      })
  }

  async headHash(): Promise<string | null> {
    const result = await this.runGit(['rev-parse', '--verify', 'HEAD'], { allowFailure: true })
    return result.exitCode === 0 ? result.stdout.trim() : null
  }
}
