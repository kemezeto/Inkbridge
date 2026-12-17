import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { resolveWorkspacePath } from './paths.js'

export const DEFAULT_IGNORE_DIRS: readonly string[] = ['.git', 'node_modules', 'dist', '.turbo']

export interface FileEntry {
  /** POSIX-style path relative to the workspace root. */
  path: string
  type: 'file' | 'directory'
  size?: number
}

export interface WorkspaceFileServiceOptions {
  workspaceRoot: string
  ignoreDirs?: readonly string[]
  maxTextFileBytes?: number
}

export interface ReadTextOptions {
  maxBytes?: number
}

/**
 * Minimal workspace file service (Inc 3): safe path resolution, listing, text/binary read and
 * atomic write. Symlinks that escape the workspace root are rejected by resolveWorkspacePath.
 */
export class WorkspaceFileService {
  readonly workspaceRoot: string
  readonly ignoreDirs: ReadonlySet<string>
  private readonly maxTextFileBytes: number

  constructor(options: WorkspaceFileServiceOptions) {
    this.workspaceRoot = fs.realpathSync(options.workspaceRoot)
    this.ignoreDirs = new Set(options.ignoreDirs ?? DEFAULT_IGNORE_DIRS)
    this.maxTextFileBytes = options.maxTextFileBytes ?? 5 * 1024 * 1024
  }

  resolve(candidate: string, options: { allowMissing?: boolean } = {}) {
    return resolveWorkspacePath(this.workspaceRoot, candidate, options)
  }

  async exists(candidate: string): Promise<boolean> {
    try {
      const resolved = resolveWorkspacePath(this.workspaceRoot, candidate)
      return fs.statSync(resolved.real).isFile()
    } catch {
      return false
    }
  }

  async list(relativeDir = '.'): Promise<FileEntry[]> {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativeDir)
    const entries = fs.readdirSync(resolved.real, { withFileTypes: true })
    const result: FileEntry[] = []
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory() && this.ignoreDirs.has(entry.name)) continue
      const childRelative = path
        .relative(this.workspaceRoot, path.join(resolved.real, entry.name))
        .split(path.sep)
        .join('/')
      if (entry.isDirectory()) {
        result.push({ path: childRelative, type: 'directory' })
      } else if (entry.isFile()) {
        const stat = fs.statSync(path.join(resolved.real, entry.name))
        result.push({ path: childRelative, type: 'file', size: stat.size })
      }
    }
    result.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.path.localeCompare(b.path)
    })
    return result
  }

  async readBytes(relativePath: string): Promise<Uint8Array> {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativePath)
    return new Uint8Array(fs.readFileSync(resolved.real))
  }

  async readText(relativePath: string, options: ReadTextOptions = {}): Promise<string> {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativePath)
    const stat = fs.statSync(resolved.real)
    const maxBytes = options.maxBytes ?? this.maxTextFileBytes
    if (stat.size > maxBytes) {
      throw new Error(
        `File too large to read as text (${stat.size} bytes > ${maxBytes}): ${relativePath}`,
      )
    }
    return fs.readFileSync(resolved.real, 'utf8')
  }

  async writeBytes(relativePath: string, bytes: Uint8Array): Promise<void> {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativePath, { allowMissing: true })
    if (resolved.relative === '.') throw new Error('Cannot write to the workspace root directory')
    fs.mkdirSync(path.dirname(resolved.real), { recursive: true })
    const tempPath = `${resolved.real}.inkbridge-tmp-${process.pid}-${crypto.randomUUID()}`
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    fs.writeFileSync(tempPath, buffer, { mode: 0o644 })
    fs.renameSync(tempPath, resolved.real)
  }

  async writeText(relativePath: string, content: string): Promise<void> {
    await this.writeBytes(relativePath, new TextEncoder().encode(content))
  }

  async deleteFile(relativePath: string): Promise<void> {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativePath, { allowMissing: true })
    if (resolved.relative === '.') throw new Error('Cannot delete the workspace root')
    try {
      fs.unlinkSync(resolved.real)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  /** Recursively lists all regular files (relative POSIX paths); skips ignored dirs and symlinks. */
  async scanFiles(): Promise<string[]> {
    const files: string[] = []
    const walk = (dirAbsolute: string): void => {
      for (const entry of fs.readdirSync(dirAbsolute, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          if (this.ignoreDirs.has(entry.name)) continue
          walk(path.join(dirAbsolute, entry.name))
        } else if (entry.isFile()) {
          if (entry.name === '.DS_Store') continue
          const rel = path.relative(this.workspaceRoot, path.join(dirAbsolute, entry.name))
          files.push(rel.split(path.sep).join('/'))
        }
      }
    }
    walk(this.workspaceRoot)
    files.sort()
    return files
  }

  /** Reads raw bytes for a path already known to be relative to the workspace root. */
  readWorkspaceFile(relativePath: string): Uint8Array {
    const resolved = resolveWorkspacePath(this.workspaceRoot, relativePath)
    return new Uint8Array(fs.readFileSync(resolved.real))
  }
}
