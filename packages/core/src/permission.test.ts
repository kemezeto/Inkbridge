import { describe, expect, it } from 'vitest'
import {
  evaluatePermission,
  isPathWithin,
  matchesCommandPattern,
  normalizePosixPath,
  type PermissionPolicy,
  resolveLexicalPath,
} from './permission'

const basePolicy: PermissionPolicy = {
  workspaceRoot: '/work/project',
  sensitivePaths: ['/home/dev/.ssh', '/home/dev/.inkbridge'],
  commandAllow: ['npm test', 'git status'],
  commandDeny: ['rm -rf*', 'git push --force*'],
}

describe('path helpers', () => {
  it('normalizes posix paths and resolves relative paths lexically', () => {
    expect(normalizePosixPath('/work/project/./src/../README.md')).toBe('/work/project/README.md')
    expect(normalizePosixPath('/../../etc/passwd')).toBe('/etc/passwd')
    expect(resolveLexicalPath('../outside.txt', '/work/project')).toBe('/work/outside.txt')
    expect(normalizePosixPath('a/b/../../c')).toBe('c')
  })

  it('checks path containment without prefix confusion', () => {
    expect(isPathWithin('/work/project', '/work/project')).toBe(true)
    expect(isPathWithin('/work/project', '/work/project/src/a.ts')).toBe(true)
    expect(isPathWithin('/work/project', '/work/project-other/a.ts')).toBe(false)
    expect(isPathWithin('/', '/anything')).toBe(true)
    expect(isPathWithin('/home/dev/.ssh', '/home/dev/.ssh/id_rsa')).toBe(true)
  })
})

describe('command pattern matching', () => {
  it('matches exact, argument-prefixed and wildcard patterns', () => {
    expect(matchesCommandPattern('npm test', 'npm test')).toBe(true)
    expect(matchesCommandPattern('npm test', 'npm test -- --watch')).toBe(true)
    expect(matchesCommandPattern('npm test', 'npm testing')).toBe(false)
    expect(matchesCommandPattern('rm -rf*', 'rm -rf /tmp/x')).toBe(true)
    expect(matchesCommandPattern('rm -rf*', 'rm -f x')).toBe(false)
  })
})

describe('evaluatePermission', () => {
  it('allows reads inside workspace by default and asks for writes', () => {
    const read = evaluatePermission(basePolicy, {
      kind: 'file.read',
      path: 'src/index.ts',
      cwd: '/work/project',
    })
    expect(read.decision).toBe('allow')
    expect(read.normalizedPath).toBe('/work/project/src/index.ts')

    const write = evaluatePermission(basePolicy, {
      kind: 'file.write',
      path: 'src/index.ts',
    })
    expect(write.decision).toBe('ask')
    expect(write.reason).toBe('workspace_write')
    expect(write.hardDeny).toBe(false)
  })

  it('asks for writes outside workspace and normalizes traversal', () => {
    const res = evaluatePermission(basePolicy, {
      kind: 'file.write',
      path: '../outside.txt',
    })
    expect(res.decision).toBe('ask')
    expect(res.reason).toBe('outside_workspace')
    expect(res.normalizedPath).toBe('/work/outside.txt')
  })

  it('hard-denies sensitive paths even when outside-workspace policy is allow', () => {
    const policy: PermissionPolicy = { ...basePolicy, outsideWorkspace: 'allow' }
    const res = evaluatePermission(policy, {
      kind: 'file.write',
      path: '/home/dev/.ssh/id_rsa',
    })
    expect(res.decision).toBe('deny')
    expect(res.reason).toBe('sensitive_path')
    expect(res.hardDeny).toBe(true)
    expect(res.matchedRule).toBe('/home/dev/.ssh')
  })

  it('hard-denies malformed paths and missing request fields', () => {
    expect(evaluatePermission(basePolicy, { kind: 'file.read', path: '/work/a\0b' }).hardDeny).toBe(
      true,
    )
    expect(evaluatePermission(basePolicy, { kind: 'file.write' }).reason).toBe(
      'invalid_request_missing_path',
    )
    expect(evaluatePermission(basePolicy, { kind: 'command.execute' }).hardDeny).toBe(true)
  })

  it('prefers deny rules over allow rules for commands', () => {
    const policy: PermissionPolicy = {
      ...basePolicy,
      commandAllow: ['git *'],
      commandDeny: ['git push --force*'],
    }
    const denied = evaluatePermission(policy, {
      kind: 'command.execute',
      command: 'git push --force origin main',
    })
    expect(denied.decision).toBe('deny')
    expect(denied.reason).toBe('command_deny_rule')

    const allowed = evaluatePermission(policy, {
      kind: 'command.execute',
      command: 'git status --short',
    })
    expect(allowed.decision).toBe('allow')
    expect(allowed.reason).toBe('command_allow_rule')

    const asked = evaluatePermission(policy, {
      kind: 'command.execute',
      command: 'curl https://example.com',
    })
    expect(asked.decision).toBe('ask')
    expect(asked.reason).toBe('command_default')
  })

  it('honors explicit policy overrides for read/write/network', () => {
    const policy: PermissionPolicy = {
      ...basePolicy,
      allowReadWithinWorkspace: false,
      writeWithinWorkspace: 'allow',
      networkDefault: 'deny',
    }
    expect(evaluatePermission(policy, { kind: 'file.read', path: 'a.txt' }).decision).toBe('ask')
    expect(evaluatePermission(policy, { kind: 'file.write', path: 'a.txt' }).decision).toBe('allow')
    expect(evaluatePermission(policy, { kind: 'network', target: 'example.com' }).decision).toBe(
      'deny',
    )
  })
})
