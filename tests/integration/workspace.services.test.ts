import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CommandRunner, TerminalService } from '@inkbridge/workspace'
import { afterEach, describe, expect, it } from 'vitest'
import { type ContractEnv, createContractHost } from '../contract/acp/helpers'

let env: ContractEnv | undefined
const extraDirs: string[] = []

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
  for (const dir of extraDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('workspace services integration', () => {
  it('records Agent file writes in the change set, emits events, accepts and discards', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const target = path.join(env.workspaceRoot, 'src', 'written.txt')

    const promptPromise = env.host.prompt(sessionId, '[fs:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'allow_once')
    await promptPromise

    const summary = await env.host.getChangeSetSummary(sessionId)
    expect(summary).not.toBeNull()
    expect(summary?.fileCount).toBe(1)
    expect(summary?.files[0]).toMatchObject({
      path: 'src/written.txt',
      change: 'added',
      review: 'pending',
      additions: 1,
    })
    expect(summary?.additions).toBe(1)
    const diff = await env.host.getChangeSetDiff(sessionId, 'src/written.txt')
    expect(diff).toContain('+written by agent')

    const events = await env.host.store.readAll(sessionId)
    const changeSetEvents = events.filter((event) => event.type === 'change_set.updated')
    expect(changeSetEvents.length).toBeGreaterThan(0)
    expect(changeSetEvents.at(-1)?.payload).toMatchObject({
      changeSetId: summary?.changeSetId,
      fileCount: 1,
      additions: 1,
      deletions: 0,
      status: 'pending_review',
    })

    // accept keeps the file and marks it accepted
    const accepted = await env.host.acceptChangeSetFile(sessionId, 'src/written.txt')
    expect(accepted.files[0]?.review).toBe('accepted')
    expect(fs.existsSync(target)).toBe(true)

    // discard an added file removes it and marks it discarded
    const discarded = await env.host.discardChangeSetFile(sessionId, 'src/written.txt')
    expect(discarded.files[0]).toMatchObject({ review: 'discarded', currentHash: null })
    expect(fs.existsSync(target)).toBe(false)
  })

  it('tracks modified and deleted files through the workspace service and restores byte-identical content', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const changeSetId = env.host.getChangeSetId(sessionId)
    expect(changeSetId).toBeDefined()
    if (!changeSetId) return

    const original = 'hello-existing\n'
    const originalHash = crypto.createHash('sha256').update(original).digest('hex')
    const existingPath = path.join(env.workspaceRoot, 'src', 'existing.txt')

    await env.host.files.writeText('src/existing.txt', 'changed content\n')
    const summary = await env.host.changeSets.refresh(changeSetId)
    expect(summary.files.map((f) => [f.path, f.change])).toEqual([['src/existing.txt', 'modified']])
    const diff = await env.host.getChangeSetDiff(sessionId, 'src/existing.txt')
    expect(diff).toContain('-hello-existing')
    expect(diff).toContain('+changed content')

    const after = await env.host.discardChangeSetFile(sessionId, 'src/existing.txt')
    expect(after.files[0]?.review).toBe('discarded')
    expect(fs.readFileSync(existingPath, 'utf8')).toBe(original)
    expect(crypto.createHash('sha256').update(fs.readFileSync(existingPath)).digest('hex')).toBe(
      originalHash,
    )

    // deletion is detected and restored byte-for-byte on discard
    fs.rmSync(existingPath)
    const deletedSummary = await env.host.changeSets.refresh(changeSetId)
    expect(deletedSummary.files.map((f) => [f.path, f.change])).toEqual([
      ['src/existing.txt', 'deleted'],
    ])
    const restored = await env.host.discardChangeSetFile(sessionId, 'src/existing.txt')
    expect(restored.files[0]?.change).toBe('deleted')
    expect(fs.readFileSync(existingPath, 'utf8')).toBe(original)
    expect(crypto.createHash('sha256').update(fs.readFileSync(existingPath)).digest('hex')).toBe(
      originalHash,
    )
  })

  it('routes Agent terminal commands through approval: denial gives an error and no execution', async () => {
    env = await createContractHost()
    const started = await env.host.startSession()
    const sessionId = started.record.id
    const promptPromise = env.host.prompt(sessionId, '[terminal]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'reject_once')
    await promptPromise
    const projection = await env.host.getProjection(sessionId)
    expect(projection.messages.at(-1)?.text).toContain('terminal-error:Permission denied')
    expect(env.host.commandRunner.runs).toHaveLength(0)
    expect((await env.host.getSession(sessionId)).state).toBe('idle')
  })

  it('CommandRunner records command, cwd, exit code, duration and supports interruption', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-cmd-'))
    extraDirs.push(dir)
    const runner = new CommandRunner({ workspaceRoot: dir })
    const okHandle = runner.run({
      command: '/bin/sh',
      args: ['-c', 'printf out; exit 3'],
      cwd: dir,
    })
    const okRecord = await okHandle.waitForExit()
    expect(okRecord).toMatchObject({
      command: '/bin/sh',
      args: ['-c', 'printf out; exit 3'],
      cwd: dir,
      exitCode: 3,
      signal: null,
      truncated: false,
    })
    expect(okHandle.output()).toBe('out')
    expect(okRecord.durationMs).toBeGreaterThanOrEqual(0)

    const slowHandle = runner.run({ command: '/bin/sh', args: ['-c', 'sleep 5'], cwd: dir })
    await new Promise((resolve) => setTimeout(resolve, 30))
    slowHandle.kill('SIGTERM')
    const slowRecord = await slowHandle.waitForExit()
    expect(slowRecord.durationMs).toBeLessThan(3000)
    expect(slowRecord.exitCode !== 0 || slowRecord.signal === 'SIGTERM').toBe(true)
    expect(runner.runs).toHaveLength(2)

    const truncHandle = runner.run({
      command: '/bin/sh',
      args: ['-c', 'printf 1234567890'],
      cwd: dir,
      outputByteLimit: 4,
    })
    const truncRecord = await truncHandle.waitForExit()
    expect(truncRecord.truncated).toBe(true)
    expect(truncHandle.output()).toBe('7890')
  })

  it('TerminalService provides independent tabs and interrupt support', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-tabs-'))
    extraDirs.push(dir)
    const service = new TerminalService({ defaultCwd: dir, shell: '/bin/sh', shellArgs: [] })
    const t1 = service.create({ cols: 80, rows: 24 })
    const t2 = service.create({ cols: 80, rows: 24 })
    let out1 = ''
    let out2 = ''
    t1.onData((d) => {
      out1 += d
    })
    t2.onData((d) => {
      out2 += d
    })
    const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (!predicate()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for terminal output')
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    t1.write('echo tab-one\n')
    t2.write('echo tab-two\n')
    await waitFor(() => out1.includes('tab-one') && out2.includes('tab-two'))
    expect(out1).not.toContain('tab-two')
    expect(out2).not.toContain('tab-one')

    // start a long-running command and interrupt it with Ctrl+C
    t1.write('sleep 10\n')
    await new Promise((resolve) => setTimeout(resolve, 150))
    t1.write('\u0003')
    await new Promise((resolve) => setTimeout(resolve, 150))
    t1.write('echo after-interrupt\n')
    await waitFor(() => out1.includes('after-interrupt'))
    expect(t1.running).toBe(true)
    await service.disposeAll()
    expect(t1.running).toBe(false)
    expect(t2.running).toBe(false)
  })
})
