import fs from 'node:fs'
import path from 'node:path'
import type { AgentCapabilitiesView } from '@inkbridge/agent-runtime'

export const ADAPTER_ACP_PACKAGE = '@inkbridge/adapter-acp'

export interface AcpLaunchPreset {
  id: string
  displayName: string
  /** Executable expected on PATH (or configured by the user as an absolute path). */
  command: string
  args: string[]
  /** Short note on the upstream integration path (see docs/adr/0010-agent-integration.md). */
  notes: string
  /** Alternative executable names tried if the primary command is not on PATH. */
  fallbackCommands?: readonly string[]
  /** Hint shown to the user when authentication is still required. */
  authHint?: string
}

/**
 * Launch presets for first-batch ACP entry points (M1 Inc 2 configuration package, extended in
 * M2 Inc 0 for adapter discovery). No implicit downloads are performed; the user installs and
 * authenticates each agent. Command names must be re-verified when adapters are wired.
 */
export const ACP_LAUNCH_PRESETS: readonly AcpLaunchPreset[] = [
  {
    id: 'acp',
    displayName: 'ACP Agent (generic)',
    command: 'acp-agent',
    args: [],
    notes: 'Generic stdio ACP v1 agent; configure command/args explicitly.',
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: 'opencode',
    args: ['acp'],
    notes: 'OpenCode native ACP command (MIT); sign in first with `opencode auth login`.',
    authHint: 'Run `opencode auth login` (or configure provider credentials) before starting.',
  },
  {
    id: 'claude-agent-acp',
    displayName: 'Claude Agent (ACP adapter)',
    command: 'claude-agent-acp',
    args: [],
    notes:
      'ACP adapter for the Claude Agent SDK (@agentclientprotocol/claude-agent-acp, Apache-2.0).',
    fallbackCommands: ['claude-code-acp'],
    authHint: 'Sign in with Claude Code (`claude /login`) or configure ANTHROPIC_API_KEY.',
  },
  {
    id: 'codex-acp',
    displayName: 'Codex (ACP adapter)',
    command: 'codex-acp',
    args: [],
    notes: 'ACP adapter for Codex App Server (@agentclientprotocol/codex-acp, Apache-2.0).',
    authHint: 'Sign in with `codex login` or configure OPENAI_API_KEY.',
  },
]

export function resolveAcpPreset(id: string): AcpLaunchPreset | undefined {
  return ACP_LAUNCH_PRESETS.find((preset) => preset.id === id)
}

export interface ExecutableLookupOptions {
  pathEnv?: string | undefined
  platform?: NodeJS.Platform
  env?: Record<string, string | undefined>
  /** Override filesystem executability check (used by tests). */
  isExecutable?: (filePath: string) => boolean
}

function defaultIsExecutable(filePath: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    if (platform === 'win32') return true
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Finds an executable on PATH (cross-platform, pure filesystem; does not run anything).
 * Commands containing a path separator are checked directly as files.
 */
export function findExecutableOnPath(
  command: string,
  options: ExecutableLookupOptions = {},
): string | null {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const isExecutable =
    options.isExecutable ?? ((candidate: string) => defaultIsExecutable(candidate, platform))
  if (!command) return null

  if (command.includes('/') || command.includes('\\')) {
    const candidate = path.isAbsolute(command) ? command : path.resolve(command)
    return isExecutable(candidate) ? candidate : null
  }

  const pathEnv = options.pathEnv ?? env.PATH ?? env.Path ?? ''
  if (!pathEnv) return null
  const delimiter = platform === 'win32' ? ';' : ':'
  const directories = pathEnv
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)
  const extensions =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .map((ext) => ext.trim())
          .filter(Boolean)
      : ['']
  const hasExtension = path.extname(command) !== ''
  const names =
    platform === 'win32'
      ? hasExtension
        ? [command]
        : extensions.map((ext) => `${command}${ext}`)
      : [command]

  for (const directory of directories) {
    for (const name of names) {
      const candidate = path.join(directory, name)
      if (isExecutable(candidate)) return candidate
    }
  }
  return null
}

export interface AdapterDetection {
  preset: AcpLaunchPreset
  available: boolean
  resolvedCommand: string | null
}

/** Detects which configured ACP entry points are installed on PATH without executing them. */
export function detectAcpAdapters(options: ExecutableLookupOptions = {}): AdapterDetection[] {
  return ACP_LAUNCH_PRESETS.map((preset) => {
    const candidates = [preset.command, ...(preset.fallbackCommands ?? [])]
    for (const candidate of candidates) {
      const resolved = findExecutableOnPath(candidate, options)
      if (resolved) {
        return { preset, available: true, resolvedCommand: resolved }
      }
    }
    return { preset, available: false, resolvedCommand: null }
  })
}

export interface AdapterLaunchResolution {
  preset: AcpLaunchPreset
  command: string
  args: string[]
}

/**
 * Resolves the launch command/args for an adapter preset, preferring an explicit executable
 * path, then PATH discovery (including fallback command names).
 */
export function resolveAdapterLaunch(
  id: string,
  options: ExecutableLookupOptions & { executablePath?: string } = {},
): AdapterLaunchResolution {
  const preset = resolveAcpPreset(id)
  if (!preset) throw new Error(`Unknown ACP adapter preset: ${id}`)
  if (options.executablePath) {
    return { preset, command: path.resolve(options.executablePath), args: [...preset.args] }
  }
  const candidates = [preset.command, ...(preset.fallbackCommands ?? [])]
  for (const candidate of candidates) {
    const resolved = findExecutableOnPath(candidate, options)
    if (resolved) return { preset, command: resolved, args: [...preset.args] }
  }
  const hints = candidates.join(' / ')
  const auth = preset.authHint ? ` ${preset.authHint}` : ''
  throw new Error(
    `Agent adapter "${preset.displayName}" is not installed (looked for ${hints} on PATH).${auth}`,
  )
}

export const CANONICAL_TOOL_NAMES = [
  'read_file',
  'write_file',
  'edit_file',
  'run_command',
  'list_files',
  'search_files',
  'web_fetch',
  'web_search',
  'todo',
  'subagent',
  'question',
  'other',
] as const

export type CanonicalToolName = (typeof CANONICAL_TOOL_NAMES)[number]

export interface NormalizedToolName {
  canonical: CanonicalToolName
  raw: string
}

// Keys are lowercase alphanumeric-only (see normalizeToolKey) so aliases cover snake_case,
// kebab-case, dotted and camelCase tool names across Claude Code, Codex and OpenCode.
const TOOL_ALIASES: Readonly<Record<string, CanonicalToolName>> = {
  read: 'read_file',
  readfile: 'read_file',
  view: 'read_file',
  openfile: 'read_file',
  cat: 'read_file',
  write: 'write_file',
  writefile: 'write_file',
  createfile: 'write_file',
  filewrite: 'write_file',
  edit: 'edit_file',
  editfile: 'edit_file',
  multiedit: 'edit_file',
  applypatch: 'edit_file',
  patch: 'edit_file',
  fileedit: 'edit_file',
  runcommand: 'run_command',
  bash: 'run_command',
  shell: 'run_command',
  exec: 'run_command',
  execcommand: 'run_command',
  runterminalcmd: 'run_command',
  terminal: 'run_command',
  command: 'run_command',
  listfiles: 'list_files',
  glob: 'list_files',
  ls: 'list_files',
  listdir: 'list_files',
  findfiles: 'list_files',
  searchfiles: 'search_files',
  grep: 'search_files',
  ripgrep: 'search_files',
  rg: 'search_files',
  search: 'search_files',
  findinfiles: 'search_files',
  webfetch: 'web_fetch',
  fetchurl: 'web_fetch',
  fetch: 'web_fetch',
  websearch: 'web_search',
  searchweb: 'web_search',
  todo: 'todo',
  todowrite: 'todo',
  updateplan: 'todo',
  plan: 'todo',
  tasklist: 'todo',
  subagent: 'subagent',
  task: 'subagent',
  agent: 'subagent',
  spawnagent: 'subagent',
  subagenttask: 'subagent',
  question: 'question',
  askuser: 'question',
  askfollowupquestion: 'question',
  askquestion: 'question',
  elicitation: 'question',
}

function normalizeToolKey(rawName: string): string {
  return rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

/**
 * Maps Agent-specific tool names (Claude Code / Codex / OpenCode / MCP-prefixed) to a stable
 * canonical tool name for UI and analytics; unknown tools are reported as `other` with raw preserved.
 */
export function normalizeToolName(rawName: string): NormalizedToolName {
  const direct = TOOL_ALIASES[normalizeToolKey(rawName)]
  if (direct) return { canonical: direct, raw: rawName }
  const segments = rawName.split(/[./\\:]+|__/).filter(Boolean)
  const tail = segments.at(-1)
  if (tail) {
    const mapped = TOOL_ALIASES[normalizeToolKey(tail)]
    if (mapped) return { canonical: mapped, raw: rawName }
  }
  return { canonical: 'other', raw: rawName }
}

export interface AdapterFeatureSupport {
  key:
    | 'session.resume'
    | 'session.load'
    | 'session.list'
    | 'session.close'
    | 'prompt.image'
    | 'prompt.audio'
    | 'prompt.embeddedContext'
  supported: boolean
  /** User-facing degradation note when the feature is not supported. */
  fallback?: string
}

export interface AdapterCapabilitySummary {
  adapterId?: string
  displayName?: string
  features: AdapterFeatureSupport[]
  authMethods: AgentCapabilitiesView['authMethods']
  authHint?: string
}

/**
 * Summarizes negotiated Agent capabilities for UI/CLI presentation and explicit degradation
 * when an adapter/agent lacks optional features (M2 adapter contract).
 */
export function summarizeAdapterCapabilities(
  capabilities: AgentCapabilitiesView,
  options: { adapterId?: string } = {},
): AdapterCapabilitySummary {
  const preset = options.adapterId ? resolveAcpPreset(options.adapterId) : undefined
  const features: AdapterFeatureSupport[] = [
    {
      key: 'session.resume',
      supported: capabilities.sessionResume,
      ...(!capabilities.sessionResume
        ? {
            fallback: capabilities.loadSession
              ? '使用 session/load 重附着（历史由 Host 事件日志提供）'
              : 'Host 重启后无法重附着旧会话，需新建会话',
          }
        : {}),
    },
    {
      key: 'session.load',
      supported: capabilities.loadSession,
      ...(!capabilities.loadSession ? { fallback: '不支持加载已有 ACP 会话' } : {}),
    },
    {
      key: 'session.list',
      supported: capabilities.sessionList,
      ...(!capabilities.sessionList ? { fallback: '不显示 Agent 侧历史会话列表' } : {}),
    },
    {
      key: 'session.close',
      supported: capabilities.sessionClose,
      ...(!capabilities.sessionClose
        ? { fallback: '结束会话时仅关闭本地进程，不发送 session/close' }
        : {}),
    },
    {
      key: 'prompt.image',
      supported: capabilities.promptImage,
      ...(!capabilities.promptImage ? { fallback: '不支持图片附件输入' } : {}),
    },
    {
      key: 'prompt.audio',
      supported: capabilities.promptAudio,
      ...(!capabilities.promptAudio ? { fallback: '不支持音频输入' } : {}),
    },
    {
      key: 'prompt.embeddedContext',
      supported: capabilities.promptEmbeddedContext,
      ...(!capabilities.promptEmbeddedContext ? { fallback: '不支持嵌入上下文内容块' } : {}),
    },
  ]
  return {
    ...(options.adapterId ? { adapterId: options.adapterId } : {}),
    ...(preset ? { displayName: preset.displayName } : {}),
    features,
    authMethods: capabilities.authMethods.map((method) => ({ ...method })),
    ...(preset?.authHint ? { authHint: preset.authHint } : {}),
  }
}
