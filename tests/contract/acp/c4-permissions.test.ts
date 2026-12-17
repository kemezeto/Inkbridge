import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost, waitForEvent } from './helpers'

let env: ContractEnv | undefined

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
})

describe('ACP contract C-4: permission requests', () => {
  it('asks for workspace writes, transitions to awaiting_permission and records decision + audit', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[permission:write]')

    const pending = await env.host.waitForPendingPermission(sessionId)
    expect(pending.policyRequest).toMatchObject({ kind: 'file.write', path: 'src/new.txt' })
    expect(pending.title).toContain('Write file')
    expect(pending.subject).toMatchObject({ type: 'file', path: 'src/new.txt' })
    expect(pending.toolCallId).toBe('tc-write')
    expect((await env.host.getSession(sessionId)).state).toBe('awaiting_permission')
    await waitForEvent(env.host, sessionId, (e) => e.type === 'permission.requested')

    const resolution = await env.host.decidePermission(pending.requestId, 'allow_once')
    expect(resolution).toMatchObject({
      decision: 'allow_once',
      decidedBy: { kind: 'user', id: 'user' },
      auto: false,
      policyBasis: 'workspace_write',
    })
    const result = await promptPromise
    expect(result.stopReason).toBe('end_turn')

    const projection = await env.host.getProjection(sessionId)
    expect(projection.state).toBe('idle')
    expect(projection.pendingPermissions).toEqual({})
    expect(projection.messages.at(-1)?.text).toBe('write-allowed')
    expect(projection.toolCalls['tc-write']).toMatchObject({
      status: 'completed',
      output: 'write:ok',
    })
    expect(projection.permissionDecisions).toHaveLength(1)
    expect(projection.permissionDecisions[0]).toMatchObject({
      requestId: pending.requestId,
      decision: 'allow_once',
      basis: 'workspace_write',
    })

    const audit = await env.host.store.listAudit({ sessionId })
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({
      action: 'permission.resolve',
      outcome: 'allow_once',
      basis: 'workspace_write',
      target: 'src/new.txt',
      requestId: pending.requestId,
      actor: { kind: 'user', id: 'user' },
    })
  })

  it('propagates rejection to the agent and records the outcome', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[permission:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'reject_once')
    await promptPromise
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toBe('write-rejected')
    expect(projection.toolCalls['tc-write']?.status).toBe('failed')
    const audit = await env.host.store.listAudit({ sessionId })
    expect(audit[0]?.outcome).toBe('reject_once')
  })

  it('treats a cancelled decision as not-approved', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[permission:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'cancelled')
    await promptPromise
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toBe('write-cancelled')
    expect(projection.toolCalls['tc-write']?.status).toBe('failed')
    expect(projection.permissionDecisions[0]?.decision).toBe('cancelled')
  })

  it('hard-denies sensitive paths without asking and records policy basis', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const result = await env.host.prompt(sessionId, '[permission:sensitive]')
    expect(result.stopReason).toBe('end_turn')
    expect(env.host.listPendingPermissions(sessionId)).toEqual([])
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toBe('sensitive-rejected')
    expect(projection.permissionDecisions[0]).toMatchObject({
      decision: 'reject_once',
      basis: 'sensitive_path',
      decidedBy: { kind: 'host', id: 'host' },
    })
    const audit = await env.host.store.listAudit({ sessionId })
    expect(audit[0]).toMatchObject({
      outcome: 'reject_once',
      basis: 'sensitive_path',
      target: '/home/dev/.ssh/id_rsa',
    })
  })

  it('maps command permission requests with command + cwd facts', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[permission:command]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    expect(pending.policyRequest).toEqual({
      kind: 'command.execute',
      command: 'echo hi > marker.txt',
      cwd: env.workspaceRoot,
    })
    expect(pending.subject).toEqual({
      type: 'command',
      command: 'echo hi > marker.txt',
      cwd: env.workspaceRoot,
    })
    await env.host.decidePermission(pending.requestId, 'allow_once')
    await promptPromise
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toBe('command-allowed')
  })
})
