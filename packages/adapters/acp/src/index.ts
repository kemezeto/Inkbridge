export const ADAPTER_ACP_PACKAGE = '@inkbridge/adapter-acp'

export interface AcpLaunchPreset {
  id: string
  displayName: string
  /** Executable expected on PATH (or configured by the user as an absolute path). */
  command: string
  args: string[]
  /** Short note on the upstream integration path (see docs/adr/0010-agent-integration.md). */
  notes: string
}

/**
 * Launch presets for first-batch ACP entry points (M1 Inc 2 configuration package).
 * No implicit downloads are performed; the user installs and authenticates each agent.
 * Command names must be re-verified when the adapters are wired in M2.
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
  },
  {
    id: 'claude-agent-acp',
    displayName: 'Claude Agent (ACP adapter)',
    command: 'claude-agent-acp',
    args: [],
    notes:
      'ACP adapter for the Claude Agent SDK (@agentclientprotocol/claude-agent-acp, Apache-2.0).',
  },
  {
    id: 'codex-acp',
    displayName: 'Codex (ACP adapter)',
    command: 'codex-acp',
    args: [],
    notes: 'ACP adapter for Codex App Server (@agentclientprotocol/codex-acp, Apache-2.0).',
  },
]

export function resolveAcpPreset(id: string): AcpLaunchPreset | undefined {
  return ACP_LAUNCH_PRESETS.find((preset) => preset.id === id)
}
