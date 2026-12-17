import fs from 'node:fs'
import path from 'node:path'
import { isPathWithin } from '@inkbridge/core'

export interface ResolvedWorkspacePath {
  /** Lexical absolute path requested (useful for error messages). */
  lexical: string
  /** Canonical path with symlinks resolved; guaranteed to stay within the workspace root. */
  real: string
  /** POSIX-style path relative to the workspace root ('.' for the root itself). */
  relative: string
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

function realpathNearestExisting(target: string): string {
  let current = target
  const tail: string[] = []
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    tail.unshift(path.basename(current))
    current = parent
  }
  let realBase: string
  try {
    realBase = fs.realpathSync(current)
  } catch {
    realBase = current
  }
  return path.join(realBase, ...tail)
}

/**
 * Resolves a workspace-relative or absolute path, follows symlinks for existing files (or the
 * nearest existing ancestor for new files), and rejects anything that escapes the workspace root.
 */
export function resolveWorkspacePath(
  workspaceRoot: string,
  candidate: string,
  options: { allowMissing?: boolean } = {},
): ResolvedWorkspacePath {
  if (candidate.includes('\0')) throw new Error('Path contains NUL byte')
  if (candidate.length === 0) throw new Error('Path must not be empty')
  const rootReal = fs.realpathSync(workspaceRoot)
  const lexical = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(rootReal, candidate)

  const exists = fs.existsSync(lexical)
  const real = exists ? fs.realpathSync(lexical) : realpathNearestExisting(lexical)

  if (!isPathWithin(toPosix(rootReal), toPosix(real))) {
    throw new Error(`Path escapes workspace root: ${candidate}`)
  }
  if (!exists && !options.allowMissing) {
    throw new Error(`Path does not exist: ${candidate}`)
  }
  const relativeRaw = path.relative(rootReal, real)
  return {
    lexical,
    real,
    relative: relativeRaw === '' ? '.' : toPosix(relativeRaw),
  }
}

/** Validates a workspace-relative path for use as a Git pathspec argument (no absolute/.. escapes). */
export function assertSafeRelativePath(input: string): string {
  if (input.includes('\0')) throw new Error('Path contains NUL byte')
  if (path.isAbsolute(input)) throw new Error(`Expected a relative path: ${input}`)
  const normalized = path.posix.normalize(toPosix(input))
  if (normalized === '..' || normalized.startsWith('../') || normalized === '.') {
    throw new Error(`Unsafe relative path: ${input}`)
  }
  return normalized
}

/**
 * Resolves a path against a base directory with symlink resolution but WITHOUT enforcing a
 * workspace boundary. Callers must run permission evaluation on the returned real path before
 * touching the filesystem (outside-workspace and sensitive-path rules live in core policy).
 */
export function resolveExternalPath(
  baseDir: string,
  candidate: string,
  options: { allowMissing?: boolean } = {},
): { lexical: string; real: string } {
  if (candidate.includes('\0')) throw new Error('Path contains NUL byte')
  if (candidate.length === 0) throw new Error('Path must not be empty')
  const baseReal = fs.realpathSync(baseDir)
  const lexical = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(baseReal, candidate)
  let real: string
  if (fs.existsSync(lexical)) {
    real = fs.realpathSync(lexical)
  } else if (options.allowMissing) {
    real = realpathNearestExisting(lexical)
  } else {
    throw new Error(`Path does not exist: ${candidate}`)
  }
  return { lexical, real }
}
