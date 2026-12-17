/**
 * Pure permission policy evaluation for Inc 1 (docs/04 section 5, docs/05 section 6).
 * Path canonicalization here is lexical (posix-style); callers must pass real-path-resolved
 * paths when filesystem symlinks are involved.
 */

export type PermissionRequestKind =
  'file.read' | 'file.write' | 'command.execute' | 'network' | 'other'

export interface PermissionRequest {
  kind: PermissionRequestKind
  path?: string
  cwd?: string
  command?: string
  target?: string
}

export type PolicyDecision = 'allow' | 'ask' | 'deny'

export interface PermissionPolicy {
  workspaceRoot: string
  /** Hard-deny paths (file or directory); cannot be overridden by any session/agent setting. */
  sensitivePaths?: readonly string[]
  /** Read inside workspace; default true. */
  allowReadWithinWorkspace?: boolean
  /** Write inside workspace; default 'ask'. */
  writeWithinWorkspace?: PolicyDecision
  /** Access outside workspace; default 'ask'. */
  outsideWorkspace?: PolicyDecision
  /** Command rules (checked in order deny -> allow -> default). Defaults: empty. */
  commandAllow?: readonly string[]
  commandDeny?: readonly string[]
  commandDefault?: PolicyDecision
  networkDefault?: PolicyDecision
}

export interface PermissionEvaluation {
  decision: PolicyDecision
  reason: string
  /** True when the policy is a non-overridable deny (sensitive path, malformed input). */
  hardDeny: boolean
  normalizedPath?: string
  matchedRule?: string
}

export function normalizePosixPath(input: string): string {
  if (input.includes('\0')) throw new Error('path contains NUL byte')
  const isAbsolute = input.startsWith('/')
  const parts = input.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') {
      const last = out[out.length - 1]
      if (last !== undefined && last !== '..') out.pop()
      else if (!isAbsolute) out.push('..')
    } else {
      out.push(part)
    }
  }
  const joined = out.join('/')
  if (isAbsolute) return `/${joined}`
  return joined.length > 0 ? joined : '.'
}

export function resolveLexicalPath(path: string, cwd: string): string {
  if (path.startsWith('/')) return normalizePosixPath(path)
  const base = cwd.endsWith('/') ? cwd.slice(0, -1) : cwd
  return normalizePosixPath(`${base}/${path}`)
}

export function isPathWithin(root: string, target: string): boolean {
  const normalizedRoot = normalizePosixPath(root)
  const normalizedTarget = normalizePosixPath(target)
  if (normalizedTarget === normalizedRoot) return true
  const prefix = normalizedRoot === '/' ? '/' : `${normalizedRoot}/`
  return normalizedTarget.startsWith(prefix)
}

export function matchesCommandPattern(pattern: string, command: string): boolean {
  const trimmedPattern = pattern.trim()
  const trimmedCommand = command.trim()
  if (!trimmedPattern) return false
  if (trimmedPattern.endsWith('*')) {
    return trimmedCommand.startsWith(trimmedPattern.slice(0, -1))
  }
  return trimmedCommand === trimmedPattern || trimmedCommand.startsWith(`${trimmedPattern} `)
}

function clampDecision(value: unknown, fallback: PolicyDecision): PolicyDecision {
  return value === 'allow' || value === 'ask' || value === 'deny' ? value : fallback
}

export function evaluatePermission(
  policy: PermissionPolicy,
  request: PermissionRequest,
): PermissionEvaluation {
  const workspaceRoot = normalizePosixPath(policy.workspaceRoot)

  if (request.kind === 'file.read' || request.kind === 'file.write') {
    if (!request.path) {
      return { decision: 'deny', reason: 'invalid_request_missing_path', hardDeny: true }
    }
    let normalizedPath: string
    try {
      const cwd = request.cwd ? normalizePosixPath(request.cwd) : workspaceRoot
      normalizedPath = resolveLexicalPath(request.path, cwd)
    } catch {
      return { decision: 'deny', reason: 'invalid_request_malformed_path', hardDeny: true }
    }

    for (const sensitive of policy.sensitivePaths ?? []) {
      let sensitiveNormalized: string
      try {
        sensitiveNormalized = normalizePosixPath(sensitive)
      } catch {
        continue
      }
      if (isPathWithin(sensitiveNormalized, normalizedPath)) {
        return {
          decision: 'deny',
          reason: 'sensitive_path',
          hardDeny: true,
          normalizedPath,
          matchedRule: sensitiveNormalized,
        }
      }
    }

    const inside = isPathWithin(workspaceRoot, normalizedPath)
    if (!inside) {
      const decision = clampDecision(policy.outsideWorkspace, 'ask')
      return {
        decision,
        reason: 'outside_workspace',
        hardDeny: false,
        normalizedPath,
      }
    }

    if (request.kind === 'file.read') {
      const allowRead = policy.allowReadWithinWorkspace ?? true
      return {
        decision: allowRead ? 'allow' : 'ask',
        reason: allowRead ? 'workspace_read' : 'workspace_read_requires_approval',
        hardDeny: false,
        normalizedPath,
      }
    }

    const writeDecision = clampDecision(policy.writeWithinWorkspace, 'ask')
    return {
      decision: writeDecision,
      reason: 'workspace_write',
      hardDeny: false,
      normalizedPath,
    }
  }

  if (request.kind === 'command.execute') {
    const command = request.command?.trim() ?? ''
    if (!command) {
      return { decision: 'deny', reason: 'invalid_request_missing_command', hardDeny: true }
    }
    for (const pattern of policy.commandDeny ?? []) {
      if (matchesCommandPattern(pattern, command)) {
        return {
          decision: 'deny',
          reason: 'command_deny_rule',
          hardDeny: false,
          matchedRule: pattern,
        }
      }
    }
    for (const pattern of policy.commandAllow ?? []) {
      if (matchesCommandPattern(pattern, command)) {
        return {
          decision: 'allow',
          reason: 'command_allow_rule',
          hardDeny: false,
          matchedRule: pattern,
        }
      }
    }
    return {
      decision: clampDecision(policy.commandDefault, 'ask'),
      reason: 'command_default',
      hardDeny: false,
    }
  }

  if (request.kind === 'network') {
    return {
      decision: clampDecision(policy.networkDefault, 'ask'),
      reason: 'network_default',
      hardDeny: false,
    }
  }

  return { decision: 'ask', reason: 'other_default', hardDeny: false }
}
