import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  AcpClientBridge,
  AgentCapabilitiesView,
  PromptResult,
  StartedSession,
} from '@inkbridge/agent-runtime'
import { AcpSessionRunner } from '@inkbridge/agent-runtime'
import {
  createPendingPermissionTransitionHandler,
  EVENT_TYPES,
  type PendingPermissionInfo,
  PermissionBroker,
  type PermissionDecision,
  type PermissionPolicy,
  type PermissionResolution,
  SessionEngine,
  type SessionRecord,
} from '@inkbridge/core'
import type { Actor } from '@inkbridge/protocol'
import { ContentAddressedBlobStore, openSqlite, SqliteHostStore } from '@inkbridge/storage'
import {
  ChangeSetService,
  type ChangeSetSummary,
  CommandRunner,
  TerminalService,
  WorkspaceFileService,
  WorkspaceGitService,
} from '@inkbridge/workspace'
import { createWorkspaceBridge } from './workspace-bridge.js'

export interface HeadlessHostOptions {
  dataDir: string
  workspaceRoot: string
  agent: { command: string; args?: string[]; env?: Record<string, string> }
  /** Policy overrides; workspaceRoot is always the host workspace root. */
  policy?: Omit<Partial<PermissionPolicy>, 'workspaceRoot'>
  sensitivePaths?: string[]
  workspaceId?: string
  agentId?: string
  clientInfo?: { name: string; version: string }
  /** Optional override for the client fs/terminal bridge (defaults to the workspace-backed bridge). */
  bridgeFactory?: (context: {
    hostSessionId: string
    workspaceRoot: string
    broker: PermissionBroker
  }) => AcpClientBridge | undefined | Promise<AcpClientBridge | undefined>
  /** When set, pending "ask" permissions are auto-resolved with this decision (CLI convenience). */
  autoDecideAsk?: PermissionDecision
}

/**
 * Headless Host composition root (Inc 2/3): storage, session engine, permission broker, workspace
 * services (files, change sets, terminal, command runner, git) and the ACP session runner.
 */
export class HeadlessHost {
  readonly store: SqliteHostStore
  readonly engine: SessionEngine
  readonly broker: PermissionBroker
  readonly runner: AcpSessionRunner
  readonly files: WorkspaceFileService
  readonly changeSets: ChangeSetService
  readonly commandRunner: CommandRunner
  readonly terminals: TerminalService
  readonly git: WorkspaceGitService
  readonly dataDir: string
  readonly workspaceRoot: string
  readonly policy: PermissionPolicy
  private readonly options: HeadlessHostOptions
  private readonly changeSetIds: Map<string, string>

  private constructor(
    options: HeadlessHostOptions,
    parts: {
      store: SqliteHostStore
      engine: SessionEngine
      broker: PermissionBroker
      runner: AcpSessionRunner
      files: WorkspaceFileService
      changeSets: ChangeSetService
      commandRunner: CommandRunner
      terminals: TerminalService
      git: WorkspaceGitService
      policy: PermissionPolicy
      changeSetIds: Map<string, string>
    },
  ) {
    this.options = options
    this.dataDir = options.dataDir
    this.workspaceRoot = options.workspaceRoot
    this.policy = parts.policy
    this.store = parts.store
    this.engine = parts.engine
    this.broker = parts.broker
    this.runner = parts.runner
    this.files = parts.files
    this.changeSets = parts.changeSets
    this.commandRunner = parts.commandRunner
    this.terminals = parts.terminals
    this.git = parts.git
    this.changeSetIds = parts.changeSetIds
  }

  static async open(options: HeadlessHostOptions): Promise<HeadlessHost> {
    fs.mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(options.workspaceRoot, { recursive: true })
    const dbPath = path.join(options.dataDir, 'inkbridge.db')
    const store = new SqliteHostStore(openSqlite(dbPath))
    const engine = new SessionEngine({ store })

    const defaultSensitive = [
      options.dataDir,
      path.join(os.homedir(), '.ssh'),
      path.join(os.homedir(), '.gnupg'),
    ]
    const sensitivePaths = options.sensitivePaths ?? defaultSensitive
    const policy: PermissionPolicy = {
      workspaceRoot: options.workspaceRoot,
      sensitivePaths,
      ...options.policy,
    }

    const stateSync = createPendingPermissionTransitionHandler(engine)
    let broker!: PermissionBroker
    broker = new PermissionBroker({
      store,
      resolvePolicy: () => policy,
      onPendingCountChange: async (sessionId, pendingCount, requestId) => {
        await stateSync(sessionId, pendingCount)
        if (pendingCount > 0 && options.autoDecideAsk) {
          void broker
            .resolve(requestId, options.autoDecideAsk, { kind: 'host', id: 'headless-host' })
            .catch(() => {})
        }
      },
    })

    const files = new WorkspaceFileService({ workspaceRoot: options.workspaceRoot })
    const blobs = new ContentAddressedBlobStore({ rootDir: path.join(options.dataDir, 'objects') })
    const changeSets = new ChangeSetService({
      workspaceRoot: options.workspaceRoot,
      blobs,
      store,
      files,
      onUpdated: async (summary) => {
        try {
          await engine.appendEvents(summary.sessionId, [
            {
              type: EVENT_TYPES.changeSetUpdated,
              payload: {
                changeSetId: summary.changeSetId,
                fileCount: summary.fileCount,
                additions: summary.additions,
                deletions: summary.deletions,
                status: summary.files.some((file) => file.review === 'pending')
                  ? 'pending_review'
                  : 'accepted',
              },
              actor: { kind: 'host', id: 'host' },
            },
          ])
        } catch {
          // session may already be closed when a refresh completes
        }
      },
    })
    const commandRunner = new CommandRunner({ workspaceRoot: options.workspaceRoot })
    const terminals = new TerminalService({ defaultCwd: options.workspaceRoot })
    const git = new WorkspaceGitService(options.workspaceRoot)
    const changeSetIds = new Map<string, string>()

    const bridgeFactory =
      options.bridgeFactory ??
      (async (ctx: { hostSessionId: string; workspaceRoot: string; broker: PermissionBroker }) => {
        const changeSet = await changeSets.begin(ctx.hostSessionId)
        changeSetIds.set(ctx.hostSessionId, changeSet.id)
        return createWorkspaceBridge({
          workspaceRoot: options.workspaceRoot,
          hostSessionId: ctx.hostSessionId,
          broker: ctx.broker,
          files,
          changeSets,
          changeSetId: changeSet.id,
          commandRunner,
        })
      })

    const runner = new AcpSessionRunner({
      engine,
      broker,
      workspaceRoot: options.workspaceRoot,
      command: options.agent.command,
      ...(options.agent.args ? { args: options.agent.args } : {}),
      ...(options.agent.env ? { env: options.agent.env } : {}),
      ...(options.clientInfo ? { clientInfo: options.clientInfo } : {}),
      bridgeFactory,
    })

    return new HeadlessHost(options, {
      store,
      engine,
      broker,
      runner,
      files,
      changeSets,
      commandRunner,
      terminals,
      git,
      policy,
      changeSetIds,
    })
  }

  startSession(input: { title?: string; cwd?: string } = {}): Promise<StartedSession> {
    return this.runner.startSession({
      workspaceId: this.options.workspaceId ?? 'default',
      agentId: this.options.agentId ?? 'acp-agent',
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    })
  }

  prompt(sessionId: string, text: string): Promise<PromptResult> {
    return this.runner.prompt(sessionId, text)
  }

  cancel(sessionId: string): Promise<void> {
    return this.runner.cancel(sessionId)
  }

  async endSession(sessionId: string, reason?: string): Promise<void> {
    await this.runner.endSession(sessionId, reason)
  }

  authenticate(sessionId: string, methodId: string): Promise<void> {
    return this.runner.authenticate(sessionId, methodId)
  }

  capabilities(sessionId: string): AgentCapabilitiesView {
    return this.runner.getCapabilities(sessionId)
  }

  listPendingPermissions(sessionId?: string): PendingPermissionInfo[] {
    return this.runner.listPendingPermissions(sessionId)
  }

  decidePermission(
    requestId: string,
    decision: PermissionDecision,
    decidedBy: Actor = { kind: 'user', id: 'user' },
  ): Promise<PermissionResolution> {
    return this.runner.resolvePermission(requestId, decision, decidedBy)
  }

  async getSession(sessionId: string): Promise<SessionRecord> {
    return this.engine.getSession(sessionId)
  }

  async getProjection(sessionId: string) {
    return this.engine.getProjection(sessionId)
  }

  getChangeSetId(sessionId: string): string | undefined {
    return this.changeSetIds.get(sessionId)
  }

  async getChangeSetSummary(sessionId: string): Promise<ChangeSetSummary | null> {
    const changeSetId = this.changeSetIds.get(sessionId)
    if (!changeSetId) return null
    const record = await this.changeSets.getChangeSet(changeSetId)
    if (!record) return null
    return this.changeSets.getSummary(changeSetId)
  }

  async acceptChangeSetFile(sessionId: string, filePath: string): Promise<ChangeSetSummary> {
    const changeSetId = this.requireChangeSetId(sessionId)
    return this.changeSets.acceptFile(changeSetId, filePath)
  }

  async discardChangeSetFile(sessionId: string, filePath: string): Promise<ChangeSetSummary> {
    const changeSetId = this.requireChangeSetId(sessionId)
    return this.changeSets.discardFile(changeSetId, filePath)
  }

  async getChangeSetDiff(sessionId: string, filePath: string): Promise<string> {
    const changeSetId = this.requireChangeSetId(sessionId)
    return this.changeSets.getDiff(changeSetId, filePath)
  }

  private requireChangeSetId(sessionId: string): string {
    const changeSetId = this.changeSetIds.get(sessionId)
    if (!changeSetId) throw new Error(`No change set for session ${sessionId}`)
    return changeSetId
  }

  /** Waits until a pending permission appears for the session (or rejects on timeout). */
  async waitForPendingPermission(
    sessionId: string,
    timeoutMs = 5000,
  ): Promise<PendingPermissionInfo> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const pending = this.listPendingPermissions(sessionId)
      if (pending[0]) return pending[0]
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`Timed out waiting for a pending permission in session ${sessionId}`)
  }

  async close(): Promise<void> {
    await this.runner.close()
    await this.terminals.disposeAll()
    await this.store.close()
  }
}
