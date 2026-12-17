import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, SENSITIVE_PATH } from './helpers'

let env: ContractEnv | undefined

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
})

describe('ACP contract C-9: client fs/terminal methods go through the permission proxy', () => {
  it('allows workspace reads via policy, records events and audit', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const result = await env.host.prompt(sessionId, '[fs:read]')
    expect(result.stopReason).toBe('end_turn')
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toBe('fs-read:hello-existing')
    expect(projection.permissionDecisions[0]).toMatchObject({
      decision: 'allow_once',
      basis: 'workspace_read',
    })
    const audit = await env.host.store.listAudit({ sessionId })
    expect(audit.some((a) => a.outcome === 'allow_once' && a.basis === 'workspace_read')).toBe(true)
  })

  it('requires approval for fs/write_text_file and writes only when allowed', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const target = path.join(env.workspaceRoot, 'src', 'written.txt')
    const promptPromise = env.host.prompt(sessionId, '[fs:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    expect(pending.policyRequest).toMatchObject({ kind: 'file.write', path: target })
    expect(fs.existsSync(target)).toBe(false)
    await env.host.decidePermission(pending.requestId, 'allow_once')
    await promptPromise
    expect(fs.readFileSync(target, 'utf8')).toBe('written by agent')
    expect((await env.host.getProjection(sessionId)).messages.at(-1)?.text).toBe('fs-write-ok')
  })

  it('rejects fs/write_text_file without touching the filesystem when denied', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const target = path.join(env.workspaceRoot, 'src', 'written.txt')
    const promptPromise = env.host.prompt(sessionId, '[fs:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'reject_once')
    await promptPromise
    expect(fs.existsSync(target)).toBe(false)
    expect((await env.host.getProjection(sessionId)).messages.at(-1)?.text).toContain(
      'fs-error:Permission denied',
    )
  })

  it('hard-denies fs/write_text_file for sensitive paths without prompting', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const result = await env.host.prompt(sessionId, '[fs:write-sensitive]')
    expect(result.stopReason).toBe('end_turn')
    expect(env.host.listPendingPermissions(sessionId)).toEqual([])
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toContain(
      'fs-error:Permission denied (sensitive_path)',
    )
    expect(projection.permissionDecisions[0]).toMatchObject({
      decision: 'reject_once',
      basis: 'sensitive_path',
    })
    expect(fs.existsSync(SENSITIVE_PATH)).toBe(false)
  })

  it('routes terminal/create through command approval and returns output/exit status', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[terminal]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    expect(pending.policyRequest).toEqual({
      kind: 'command.execute',
      command: 'sh -c printf hello-terminal',
      cwd: env.workspaceRoot,
    })
    expect(pending.subject).toEqual({
      type: 'command',
      command: 'sh -c printf hello-terminal',
      cwd: env.workspaceRoot,
    })
    await env.host.decidePermission(pending.requestId, 'allow_once')
    await promptPromise
    expect((await env.host.getProjection(sessionId)).messages.at(-1)?.text).toBe(
      'terminal:hello-terminal:exit=0',
    )
  }, 20_000)
})

describe('ACP contract C-10: authentication methods', () => {
  it('surfaces auth methods and triggers an agent-handled login', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    expect(started.capabilities.authMethods.map((m) => m.id)).toEqual(['test-login'])
    await expect(env.host.authenticate(sessionId, 'test-login')).resolves.toBeUndefined()
    await expect(env.host.authenticate(sessionId, 'unknown-method')).rejects.toThrow(
      /Unknown ACP auth method/,
    )
    // session still usable after auth calls
    const result = await env.host.prompt(sessionId, 'after auth')
    expect(result.stopReason).toBe('end_turn')
  }, 20_000)
})
