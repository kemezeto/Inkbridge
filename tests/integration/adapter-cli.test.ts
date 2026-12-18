import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const cli = path.join(repoRoot, 'apps/server/dist/main.js')
const testAgent = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')
const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-adapter-cli-'))
  roots.push(root)
  return root
}

const posixOnly = process.platform === 'win32'

describe.skipIf(posixOnly)('adapter CLI integration', () => {
  it('lists adapter availability and runs a prompt via --adapter discovery', () => {
    const root = makeTempRoot()
    const workspace = path.join(root, 'workspace')
    const binDir = path.join(root, 'bin')
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(binDir, { recursive: true })
    const wrapper = path.join(binDir, 'claude-agent-acp')
    fs.writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${testAgent}" "$@"\n`)
    fs.chmodSync(wrapper, 0o755)

    const env = { ...process.env, PATH: binDir }
    const listed = spawnSync(process.execPath, [cli, 'adapters', '--json'], {
      env,
      encoding: 'utf8',
    })
    expect(listed.status).toBe(0)
    const entries = JSON.parse(listed.stdout) as Array<{
      id: string
      available: boolean
      resolvedCommand: string | null
      authHint: string | null
    }>
    const claude = entries.find((entry) => entry.id === 'claude-agent-acp')
    expect(claude).toMatchObject({ available: true, resolvedCommand: wrapper })
    expect(claude?.authHint).toMatch(/ANTHROPIC_API_KEY/)
    expect(entries.find((entry) => entry.id === 'opencode')?.available).toBe(false)

    const prompt = spawnSync(
      process.execPath,
      [
        cli,
        'run-prompt',
        '--cwd',
        workspace,
        '--adapter',
        'claude-agent-acp',
        '--prompt',
        'hello via adapter',
      ],
      { env, encoding: 'utf8' },
    )
    expect(prompt.status, prompt.stderr).toBe(0)
    const output = JSON.parse(prompt.stdout) as {
      stopReason: string
      events: Array<{ type: string; payload: unknown }>
    }
    expect(output.stopReason).toBe('end_turn')
    expect(output.events.some((event) => event.type === 'message.delta')).toBe(true)
    expect(
      output.events.some(
        (event) =>
          event.type === 'session.started' &&
          (event.payload as { agentId?: string }).agentId === 'claude-agent-acp',
      ),
    ).toBe(true)

    // Explicit --agent-command overrides PATH discovery while keeping preset args.
    const explicit = spawnSync(
      process.execPath,
      [
        cli,
        'run-prompt',
        '--cwd',
        workspace,
        '--adapter',
        'claude-agent-acp',
        '--agent-command',
        wrapper,
        '--prompt',
        'hello explicit',
      ],
      { env: { ...process.env, PATH: path.join(root, 'empty-bin') }, encoding: 'utf8' },
    )
    expect(explicit.status, explicit.stderr).toBe(0)
  }, 30_000)

  it('reports actionable errors when an adapter is missing or unknown', () => {
    const root = makeTempRoot()
    const emptyBin = path.join(root, 'bin')
    fs.mkdirSync(emptyBin, { recursive: true })
    const env = { ...process.env, PATH: emptyBin }
    const missing = spawnSync(
      process.execPath,
      [cli, 'run-prompt', '--cwd', root, '--adapter', 'codex-acp', '--prompt', 'hello'],
      { env, encoding: 'utf8' },
    )
    expect(missing.status).not.toBe(0)
    expect(missing.stderr).toMatch(/not installed/)
    expect(missing.stderr).toMatch(/codex login/i)

    const unknown = spawnSync(
      process.execPath,
      [cli, 'run-prompt', '--cwd', root, '--adapter', 'nope', '--prompt', 'hello'],
      { env, encoding: 'utf8' },
    )
    expect(unknown.status).not.toBe(0)
    expect(unknown.stderr).toMatch(/Unknown ACP adapter preset/)

    const neither = spawnSync(process.execPath, [cli, 'run-prompt', '--prompt', 'hello'], {
      env,
      encoding: 'utf8',
    })
    expect(neither.status).not.toBe(0)
    expect(neither.stderr).toMatch(/requires --agent-command or --adapter/)
  }, 20_000)
})
