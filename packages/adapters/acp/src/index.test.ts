import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ACP_LAUNCH_PRESETS,
  CANONICAL_TOOL_NAMES,
  detectAcpAdapters,
  findExecutableOnPath,
  normalizeToolName,
  resolveAcpPreset,
  resolveAdapterLaunch,
  summarizeAdapterCapabilities,
} from './index.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeBinDir(files: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-adapters-'))
  tempDirs.push(dir)
  for (const file of files) {
    const full = path.join(dir, file)
    fs.writeFileSync(full, '#!/bin/sh\nexit 0\n')
    try {
      fs.chmodSync(full, 0o755)
    } catch {
      // ignore on platforms without exec bits
    }
  }
  return dir
}

const existsExecutable = (candidate: string): boolean => fs.existsSync(candidate)
const hostPlatform = process.platform
const hostBinary = (name: string): string => (hostPlatform === 'win32' ? `${name}.CMD` : name)

describe('ACP adapter discovery', () => {
  it('finds executables on host PATH and via direct paths', () => {
    const bin = makeBinDir([hostBinary('opencode')])
    expect(
      findExecutableOnPath('opencode', {
        pathEnv: bin,
        platform: hostPlatform,
        isExecutable: existsExecutable,
      }),
    ).toBe(path.join(bin, hostBinary('opencode')))
    expect(
      findExecutableOnPath('missing-agent', {
        pathEnv: bin,
        platform: hostPlatform,
        isExecutable: existsExecutable,
      }),
    ).toBeNull()
    expect(
      findExecutableOnPath(path.join(bin, hostBinary('opencode')), {
        pathEnv: '',
        platform: hostPlatform,
        isExecutable: existsExecutable,
      }),
    ).toBe(path.join(bin, hostBinary('opencode')))
  })

  it('simulates Windows PATHEXT resolution', () => {
    const bin = makeBinDir(['claude-agent-acp.CMD', 'codex-acp.EXE'])
    const detections = detectAcpAdapters({
      pathEnv: [bin, '/nonexistent'].join(';'),
      platform: 'win32',
      env: { PATHEXT: '.EXE;.CMD' },
    })
    const claude = detections.find((item) => item.preset.id === 'claude-agent-acp')
    const codex = detections.find((item) => item.preset.id === 'codex-acp')
    expect(claude?.available).toBe(true)
    expect(claude?.resolvedCommand).toBe(path.join(bin, 'claude-agent-acp.CMD'))
    expect(codex?.available).toBe(true)
    expect(codex?.resolvedCommand).toBe(path.join(bin, 'codex-acp.EXE'))
  })

  it('detects all presets and falls back to alternate command names', () => {
    const bin = makeBinDir([hostBinary('claude-code-acp')])
    const detections = detectAcpAdapters({
      pathEnv: bin,
      platform: hostPlatform,
      isExecutable: existsExecutable,
    })
    expect(detections).toHaveLength(ACP_LAUNCH_PRESETS.length)
    const claude = detections.find((item) => item.preset.id === 'claude-agent-acp')
    expect(claude).toMatchObject({ available: true })
    expect(claude?.resolvedCommand).toBe(path.join(bin, hostBinary('claude-code-acp')))
    const opencode = detections.find((item) => item.preset.id === 'opencode')
    expect(opencode).toMatchObject({ available: false, resolvedCommand: null })
  })

  it('resolves launch commands with explicit paths and reports actionable errors', () => {
    const bin = makeBinDir([hostBinary('opencode')])
    const resolved = resolveAdapterLaunch('opencode', {
      pathEnv: bin,
      platform: hostPlatform,
      isExecutable: existsExecutable,
    })
    expect(resolved.command).toBe(path.join(bin, hostBinary('opencode')))
    expect(resolved.args).toEqual(['acp'])
    expect(resolveAdapterLaunch('codex-acp', { executablePath: '/opt/codex-acp' }).command).toBe(
      path.resolve('/opt/codex-acp'),
    )
    expect(() =>
      resolveAdapterLaunch('codex-acp', {
        pathEnv: bin,
        platform: hostPlatform,
        isExecutable: existsExecutable,
      }),
    ).toThrow(/not installed.*codex login/i)
    expect(() => resolveAdapterLaunch('nope')).toThrow(/Unknown ACP adapter preset/)
    expect(resolveAcpPreset('opencode')?.displayName).toBe('OpenCode')
  })
})

describe('canonical tool name normalization', () => {
  it('normalizes Claude Code, Codex and OpenCode tool names', () => {
    expect(normalizeToolName('Read').canonical).toBe('read_file')
    expect(normalizeToolName('Write').canonical).toBe('write_file')
    expect(normalizeToolName('MultiEdit').canonical).toBe('edit_file')
    expect(normalizeToolName('apply_patch').canonical).toBe('edit_file')
    expect(normalizeToolName('Bash').canonical).toBe('run_command')
    expect(normalizeToolName('exec_command').canonical).toBe('run_command')
    expect(normalizeToolName('shell').canonical).toBe('run_command')
    expect(normalizeToolName('Glob').canonical).toBe('list_files')
    expect(normalizeToolName('Grep').canonical).toBe('search_files')
    expect(normalizeToolName('WebFetch').canonical).toBe('web_fetch')
    expect(normalizeToolName('web_search').canonical).toBe('web_search')
    expect(normalizeToolName('TodoWrite').canonical).toBe('todo')
    expect(normalizeToolName('update_plan').canonical).toBe('todo')
    expect(normalizeToolName('Task').canonical).toBe('subagent')
    expect(normalizeToolName('ask_user').canonical).toBe('question')
  })

  it('maps namespaced and unknown tool names while preserving raw text', () => {
    expect(normalizeToolName('functions.read')).toEqual({
      canonical: 'read_file',
      raw: 'functions.read',
    })
    expect(normalizeToolName('mcp__fs__read_file')).toEqual({
      canonical: 'read_file',
      raw: 'mcp__fs__read_file',
    })
    const unknown = normalizeToolName('mcp__browser__screenshot')
    expect(unknown.canonical).toBe('other')
    expect(unknown.raw).toBe('mcp__browser__screenshot')
    expect(CANONICAL_TOOL_NAMES).toContain('other')
  })
})

describe('adapter capability summary', () => {
  it('reports supported features, degradation notes, auth methods and Claude auth hint', () => {
    const summary = summarizeAdapterCapabilities(
      {
        protocolVersion: 1,
        loadSession: false,
        promptImage: true,
        promptAudio: false,
        promptEmbeddedContext: true,
        sessionList: false,
        sessionResume: true,
        sessionClose: false,
        sessionDelete: false,
        additionalDirectories: false,
        authMethods: [{ id: 'claude-login', name: 'Claude login', type: 'agent' }],
        raw: {},
      },
      { adapterId: 'claude-agent-acp' },
    )
    expect(summary.adapterId).toBe('claude-agent-acp')
    expect(summary.displayName).toBe('Claude Agent (ACP adapter)')
    expect(summary.authHint).toMatch(/ANTHROPIC_API_KEY/)
    expect(summary.authMethods).toEqual([
      { id: 'claude-login', name: 'Claude login', type: 'agent' },
    ])
    const byKey = Object.fromEntries(summary.features.map((feature) => [feature.key, feature]))
    expect(byKey['session.resume']?.supported).toBe(true)
    expect(byKey['session.load']?.supported).toBe(false)
    expect(byKey['session.load']?.fallback).toMatch(/加载已有/)
    expect(byKey['prompt.audio']?.supported).toBe(false)
    expect(byKey['prompt.image']?.supported).toBe(true)
    expect(byKey['session.close']?.fallback).toMatch(/仅关闭本地进程/)
  })
})
