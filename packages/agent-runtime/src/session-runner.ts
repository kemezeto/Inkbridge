import {
  EVENT_TYPES,
  type EventDraft,
  type PendingPermissionInfo,
  type PermissionBroker,
  type PermissionDecision,
  type PermissionResolution,
  type SessionEngine,
  type SessionRecord,
} from '@inkbridge/core'
import type { Actor, EventEnvelope, SessionState } from '@inkbridge/protocol'
import { AcpAgentClient } from './acp-client.js'
import type { AcpClientBridge, AcpPermissionInput, AgentCapabilitiesView } from './types.js'

export interface AgentLaunchConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
}

export interface AcpSessionRunnerOptions {
  engine: SessionEngine
  broker: PermissionBroker
  workspaceRoot: string
  /** Default agent launch (used when resolveAgent is absent or returns undefined). */
  command?: string
  args?: string[]
  env?: Record<string, string>
  /** Per-session agent resolver for multi-agent hosts (keyed by session agentId). */
  resolveAgent?: (agentId: string) => AgentLaunchConfig | undefined
  clientInfo?: { name: string; version: string }
  /** Reads persisted session events (used to recover agent metadata on reattach). */
  readEvents: (sessionId: string) => Promise<EventEnvelope[]>
  bridgeFactory?: (context: {
    hostSessionId: string
    cwd: string
    broker: PermissionBroker
    workspaceRoot: string
  }) => AcpClientBridge | undefined | Promise<AcpClientBridge | undefined>
}

export interface StartedSession {
  record: SessionRecord
  capabilities: AgentCapabilitiesView
  acpSessionId: string
}

export interface PromptResult {
  stopReason: string
}

interface SessionEntry {
  hostSessionId: string
  cwd: string
  client: AcpAgentClient
  capabilities: AgentCapabilitiesView
  closing: boolean
  turnCounter: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Runs ACP agent sessions on top of the host SessionEngine + PermissionBroker (one agent
 * child process per session in M1). Maps ACP updates/cancellation/permissions into the
 * append-only host event log.
 */
export class AcpSessionRunner {
  private readonly options: AcpSessionRunnerOptions
  private readonly sessions = new Map<string, SessionEntry>()

  constructor(options: AcpSessionRunnerOptions) {
    this.options = options
  }

  async startSession(input: {
    workspaceId: string
    agentId: string
    title?: string
    cwd?: string
  }): Promise<StartedSession> {
    const cwd = input.cwd ?? this.options.workspaceRoot
    const record = await this.options.engine.createSession({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      ...(input.title !== undefined ? { title: input.title } : {}),
    })
    const hostSessionId = record.id
    await this.options.engine.transition(hostSessionId, 'starting')

    let client: AcpAgentClient | undefined
    try {
      client = await this.createAgentClient(hostSessionId, cwd, input.agentId)
      const acpSessionId = await client.createSession(cwd)
      if (!client.capabilities) throw new Error('ACP client initialized without capabilities')
      const entry: SessionEntry = {
        hostSessionId,
        cwd,
        client,
        capabilities: client.capabilities,
        closing: false,
        turnCounter: 0,
      }
      this.sessions.set(hostSessionId, entry)
      await this.options.engine.transition(hostSessionId, 'idle', undefined, {
        agentSessionId: acpSessionId,
        cwd,
      })
      return {
        record: await this.options.engine.getSession(hostSessionId),
        capabilities: entry.capabilities,
        acpSessionId,
      }
    } catch (error) {
      if (client) {
        try {
          await client.close()
        } catch {
          // ignore cleanup errors
        }
      }
      await this.markFailed(hostSessionId, `acp_start_failed: ${errorMessage(error)}`)
      throw error
    }
  }

  async prompt(hostSessionId: string, text: string): Promise<PromptResult> {
    const entry = this.sessions.get(hostSessionId) ?? (await this.reattachSession(hostSessionId))
    const session = await this.options.engine.getSession(hostSessionId)
    if (session.state !== 'idle') {
      throw new Error(`Session ${hostSessionId} is not idle (state=${session.state})`)
    }
    await this.options.engine.transition(hostSessionId, 'running')
    entry.turnCounter += 1
    const turnId = `turn-${entry.turnCounter}`

    try {
      await this.options.engine.appendEvents(hostSessionId, [
        { type: EVENT_TYPES.turnStarted, payload: { turnId }, actor: { kind: 'host', id: 'host' } },
        { type: EVENT_TYPES.userMessage, payload: { text }, actor: { kind: 'user', id: 'user' } },
      ])
      const response = await entry.client.prompt(text)
      await entry.client.flushUpdates()
      const keys = entry.client.drainMessageKeys()
      const tail: EventDraft[] = keys.map((key) => ({
        type: EVENT_TYPES.messageCompleted,
        payload: key !== undefined ? { messageId: key } : {},
      }))
      tail.push({
        type: EVENT_TYPES.turnCompleted,
        payload: { turnId, stopReason: response.stopReason },
      })
      await this.options.engine.appendEvents(hostSessionId, tail)
      await this.transitionToIdle(hostSessionId)
      return { stopReason: response.stopReason }
    } catch (error) {
      entry.closing = true
      await this.markFailed(hostSessionId, `agent_error: ${errorMessage(error)}`)
      this.sessions.delete(hostSessionId)
      try {
        await entry.client.close()
      } catch {
        // ignore cleanup errors
      }
      await this.cancelPendingPermissions(hostSessionId)
      throw error
    }
  }

  async cancel(hostSessionId: string): Promise<void> {
    const entry = this.requireEntry(hostSessionId)
    await entry.client.cancel()
  }

  async endSession(hostSessionId: string, reason = 'user_closed'): Promise<void> {
    const entry = this.requireEntry(hostSessionId)
    entry.closing = true
    try {
      await entry.client.close()
    } finally {
      this.sessions.delete(hostSessionId)
    }
    const session = await this.options.engine.getSession(hostSessionId)
    if (session.state !== 'ended' && session.state !== 'archived') {
      await this.options.engine.transition(hostSessionId, 'ended', reason)
    }
  }

  async authenticate(hostSessionId: string, methodId: string): Promise<void> {
    const entry = this.requireEntry(hostSessionId)
    await entry.client.authenticate(methodId)
  }

  getCapabilities(hostSessionId: string): AgentCapabilitiesView {
    return this.requireEntry(hostSessionId).capabilities
  }

  listPendingPermissions(sessionId?: string): PendingPermissionInfo[] {
    return this.options.broker.listPending(sessionId)
  }

  resolvePermission(
    requestId: string,
    decision: PermissionDecision,
    decidedBy: Actor = { kind: 'user', id: 'user' },
  ): Promise<PermissionResolution> {
    return this.options.broker.resolve(requestId, decision, decidedBy)
  }

  async close(): Promise<void> {
    const entries = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(
      entries.map(async (entry) => {
        entry.closing = true
        try {
          await entry.client.close()
        } catch {
          // ignore
        }
      }),
    )
  }

  private async createAgentClient(
    hostSessionId: string,
    cwd: string,
    agentId: string,
  ): Promise<AcpAgentClient> {
    const configured = this.options.resolveAgent?.(agentId)
    const launch: AgentLaunchConfig | undefined =
      configured ??
      (this.options.command
        ? {
            command: this.options.command,
            ...(this.options.args ? { args: this.options.args } : {}),
            ...(this.options.env ? { env: this.options.env } : {}),
          }
        : undefined)
    if (!launch) throw new Error(`No agent launch configuration for agent: ${agentId}`)
    const bridge = await this.options.bridgeFactory?.({
      hostSessionId,
      cwd,
      broker: this.options.broker,
      workspaceRoot: this.options.workspaceRoot,
    })
    return AcpAgentClient.start({
      sessionId: hostSessionId,
      cwd,
      command: launch.command,
      ...(launch.args ? { args: launch.args } : {}),
      ...(launch.env ? { env: launch.env } : {}),
      ...(this.options.clientInfo ? { clientInfo: this.options.clientInfo } : {}),
      ...(bridge ? { bridge } : {}),
      emitEvents: (drafts) => this.emitAgentEvents(hostSessionId, drafts),
      requestPermission: (permission) => this.requestPermission(hostSessionId, permission),
      onClosed: (info) => {
        void this.handleClientClosed(hostSessionId, info.error)
      },
    })
  }

  /**
   * Reattaches a persisted idle session to a fresh agent process after Host restart using the
   * ACP session/resume (preferred) or session/load capability and persisted metadata.
   */
  private async reattachSession(hostSessionId: string): Promise<SessionEntry> {
    const session = await this.options.engine.getSession(hostSessionId)
    if (session.state !== 'idle') {
      throw new Error(`Session ${hostSessionId} is not idle (state=${session.state})`)
    }
    const events = await this.options.readEvents(hostSessionId)
    let acpSessionId: string | undefined
    let cwd: string | undefined
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (!event || event.type !== EVENT_TYPES.sessionStatusChanged) continue
      const payload = event.payload as { agentSessionId?: unknown; cwd?: unknown }
      if (typeof payload.agentSessionId === 'string' && typeof payload.cwd === 'string') {
        acpSessionId = payload.agentSessionId
        cwd = payload.cwd
        break
      }
    }
    if (!acpSessionId || !cwd) {
      throw new Error(
        `Session ${hostSessionId} cannot be reattached: missing agent session metadata`,
      )
    }
    let client: AcpAgentClient | undefined
    try {
      client = await this.createAgentClient(hostSessionId, cwd, session.agentId)
      const capabilities = client.capabilities
      if (!capabilities) throw new Error('ACP client initialized without capabilities')
      if (capabilities.sessionResume) {
        await client.resumeSession(acpSessionId, cwd)
      } else if (capabilities.loadSession) {
        await client.loadSession(acpSessionId, cwd)
      } else {
        throw new Error('Agent does not support session/resume or session/load')
      }
      let turnCounter = 0
      for (const event of events) {
        if (event.type === EVENT_TYPES.turnStarted) turnCounter += 1
      }
      const entry: SessionEntry = {
        hostSessionId,
        cwd,
        client,
        capabilities,
        closing: false,
        turnCounter,
      }
      this.sessions.set(hostSessionId, entry)
      return entry
    } catch (error) {
      if (client) {
        try {
          await client.close()
        } catch {
          // ignore cleanup errors
        }
      }
      await this.markFailed(hostSessionId, `acp_reattach_failed: ${errorMessage(error)}`)
      throw error
    }
  }

  private requireEntry(hostSessionId: string): SessionEntry {
    const entry = this.sessions.get(hostSessionId)
    if (!entry) throw new Error(`No active agent session: ${hostSessionId}`)
    return entry
  }

  private async emitAgentEvents(hostSessionId: string, drafts: EventDraft[]): Promise<void> {
    await this.options.engine.appendEvents(hostSessionId, drafts)
  }

  private requestPermission(
    hostSessionId: string,
    input: AcpPermissionInput,
  ): Promise<PermissionResolution> {
    return this.options.broker.request(hostSessionId, input)
  }

  private async transitionToIdle(hostSessionId: string): Promise<void> {
    const session = await this.options.engine.getSession(hostSessionId)
    if (session.state === 'idle') return
    if (session.state === 'running') {
      await this.options.engine.transition(hostSessionId, 'idle')
      return
    }
    if (session.state === 'awaiting_permission' || session.state === 'awaiting_input') {
      await this.options.engine.transition(hostSessionId, 'running', 'turn finishing')
      await this.options.engine.transition(hostSessionId, 'idle')
    }
  }

  private async markFailed(hostSessionId: string, reason: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const session = await this.options.engine.getSession(hostSessionId)
        if (
          session.state === 'failed' ||
          session.state === 'ended' ||
          session.state === 'archived'
        ) {
          return
        }
        const target: SessionState = 'failed'
        if (session.state === 'created') {
          await this.options.engine.transition(hostSessionId, 'starting', reason)
        }
        await this.options.engine.transition(hostSessionId, target, reason)
        return
      } catch {
        // A concurrent event append may have changed the session tail; retry with a fresh read.
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    }
  }

  private async cancelPendingPermissions(hostSessionId: string): Promise<void> {
    const pending = this.options.broker.listPending(hostSessionId)
    for (const item of pending) {
      try {
        await this.options.broker.resolve(item.requestId, 'cancelled', {
          kind: 'host',
          id: 'host',
        })
      } catch {
        // ignore
      }
    }
  }

  private async handleClientClosed(hostSessionId: string, error: string): Promise<void> {
    const entry = this.sessions.get(hostSessionId)
    if (!entry || entry.closing) return
    entry.closing = true
    await this.markFailed(hostSessionId, `agent_process_exited: ${error}`)
    this.sessions.delete(hostSessionId)
    await this.cancelPendingPermissions(hostSessionId)
  }
}
