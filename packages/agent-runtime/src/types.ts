import type {
  EventDraft,
  PermissionDecision,
  PermissionRequest,
  PermissionSubject,
} from '@inkbridge/core'
import type { Actor } from '@inkbridge/protocol'

export interface AcpAuthMethodView {
  id: string
  name: string
  description?: string
  type: 'agent' | 'terminal'
}

export interface AgentCapabilitiesView {
  protocolVersion: number
  agentName?: string
  agentTitle?: string
  agentVersion?: string
  loadSession: boolean
  promptImage: boolean
  promptAudio: boolean
  promptEmbeddedContext: boolean
  sessionList: boolean
  sessionResume: boolean
  sessionClose: boolean
  sessionDelete: boolean
  additionalDirectories: boolean
  authMethods: AcpAuthMethodView[]
  raw: unknown
}

export interface AcpPermissionInput {
  policyRequest: PermissionRequest
  title: string
  description?: string
  subject?: PermissionSubject
  toolCallId?: string
}

export interface AcpPermissionResult {
  requestId: string
  decision: PermissionDecision
  decidedBy: Actor
  policyBasis: string
  auto: boolean
}

export interface AcpFsBridge {
  readTextFile(
    path: string,
    options?: { line?: number; limit?: number },
  ): Promise<{ content: string }>
  writeTextFile(path: string, content: string): Promise<void>
}

export interface AcpTerminalCreateInput {
  command: string
  args?: string[]
  cwd?: string
  env?: Array<{ name: string; value: string }>
  outputByteLimit?: number
}

export interface AcpTerminalExitStatus {
  exitCode?: number | null
  signal?: string | null
}

export interface AcpTerminalOutput {
  output: string
  truncated: boolean
  exitStatus?: AcpTerminalExitStatus | null
}

export interface AcpTerminalBridge {
  create(input: AcpTerminalCreateInput): Promise<{ terminalId: string }>
  output(terminalId: string): Promise<AcpTerminalOutput>
  waitForExit(terminalId: string): Promise<AcpTerminalExitStatus>
  kill(terminalId: string): Promise<void>
  release(terminalId: string): Promise<void>
}

export interface AcpClientBridge {
  fs?: AcpFsBridge
  terminal?: AcpTerminalBridge
}

export interface AcpAgentClientOptions {
  /** Host session id this ACP connection belongs to (one agent process per session in M1). */
  sessionId: string
  cwd: string
  command: string
  args?: string[]
  env?: Record<string, string>
  clientInfo?: { name: string; version: string }
  bridge?: AcpClientBridge
  emitEvents: (drafts: EventDraft[]) => Promise<void> | void
  requestPermission: (input: AcpPermissionInput) => Promise<AcpPermissionResult>
  onClosed?: (info: { code: number | null; signal: string | null; error: string }) => void
}

export interface AcpAgentClosedInfo {
  code: number | null
  signal: string | null
  error: string
}
