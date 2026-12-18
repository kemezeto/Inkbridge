import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AccessMethodError, AccessServer } from '@inkbridge/access'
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
import { type Actor, PROTOCOL_VERSION } from '@inkbridge/protocol'
import { ContentAddressedBlobStore, openSqlite, SqliteHostStore } from '@inkbridge/storage'
import {
  ChangeSetService,
  type ChangeSetSummary,
  CommandRunner,
  TerminalService,
  WorkspaceFileService,
  WorkspaceGitService,
} from '@inkbridge/workspace'
import { exportSessionBundle, type SessionExportResult } from './export.js'
import { WebGateway, type WebGatewayInfo } from './web-gateway.js'
import { createWorkspaceBridge } from './workspace-bridge.js'

export interface AgentLaunchOptions {
  command: string
  args?: string[]
  env?: Record<string, string>
}

export interface HeadlessHostOptions {
  dataDir: string
  workspaceRoot: string
  agent: AgentLaunchOptions
  /** Additional named agents/adapters selectable via session.start `agentId` (M2 multi-agent). */
  agents?: Record<string, AgentLaunchOptions>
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
  private readonly accessHolder: { server?: AccessServer }
  private accessServer: AccessServer | null = null
  private accessInfo: { socketPath: string; authToken: string } | null = null
  private webGateway: WebGateway | null = null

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
      accessHolder: { server?: AccessServer }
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
    this.accessHolder = parts.accessHolder
  }

  static async open(options: HeadlessHostOptions): Promise<HeadlessHost> {
    fs.mkdirSync(options.dataDir, { recursive: true, mode: 0o700 })
    fs.mkdirSync(options.workspaceRoot, { recursive: true })
    // Canonicalize directories (macOS /tmp, /var are symlinks to /private/...) so permission
    // policy evaluation, change sets and bridge paths all compare real paths consistently.
    options.dataDir = fs.realpathSync(options.dataDir)
    options.workspaceRoot = fs.realpathSync(options.workspaceRoot)
    const dbPath = path.join(options.dataDir, 'inkbridge.db')
    const store = new SqliteHostStore(openSqlite(dbPath))
    const accessHolder: { server?: AccessServer } = {}
    const engine = new SessionEngine({
      store,
      onEvents: (sessionId, events) => {
        accessHolder.server?.notifyEvents(sessionId, events)
      },
    })

    const defaultSensitive = [
      options.dataDir,
      path.join(os.homedir(), '.ssh'),
      path.join(os.homedir(), '.gnupg'),
    ]
    const canonicalizeMaybeMissing = (targetPath: string): string => {
      let current = path.resolve(targetPath)
      const tail: string[] = []
      while (!fs.existsSync(current)) {
        const parent = path.dirname(current)
        if (parent === current) break
        tail.unshift(path.basename(current))
        current = parent
      }
      let base = current
      try {
        base = fs.realpathSync(current)
      } catch {
        // keep lexical base when realpath fails
      }
      return path.join(base, ...tail)
    }
    const rawSensitivePaths = options.sensitivePaths ?? defaultSensitive
    // Keep both the user-supplied and canonical forms: Agent permission requests may carry
    // lexical paths while bridge operations use real paths (e.g. /home vs /System/Volumes/Data/home).
    const sensitivePaths = [
      ...new Set([...rawSensitivePaths, ...rawSensitivePaths.map(canonicalizeMaybeMissing)]),
    ]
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
    const terminals = new TerminalService({
      defaultCwd: options.workspaceRoot,
      onTerminalData: (terminalId) => {
        accessHolder.server?.notifyTerminalOutput(terminalId)
      },
    })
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

    const configuredAgents = options.agents
    const resolveAgent = configuredAgents
      ? (agentId: string): AgentLaunchOptions | undefined =>
          configuredAgents[agentId] ??
          (agentId === (options.agentId ?? Object.keys(configuredAgents)[0])
            ? options.agent
            : undefined)
      : undefined
    const runner = new AcpSessionRunner({
      engine,
      broker,
      workspaceRoot: options.workspaceRoot,
      command: options.agent.command,
      ...(options.agent.args ? { args: options.agent.args } : {}),
      ...(options.agent.env ? { env: options.agent.env } : {}),
      ...(resolveAgent ? { resolveAgent } : {}),
      ...(options.clientInfo ? { clientInfo: options.clientInfo } : {}),
      readEvents: (sessionId) => store.readAll(sessionId),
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
      accessHolder,
    })
  }

  /** Ids of agents configured on this Host (used by agent.list / UI selection). */
  listAgentIds(): string[] {
    if (this.options.agents && Object.keys(this.options.agents).length > 0) {
      return Object.keys(this.options.agents)
    }
    return [this.options.agentId ?? 'acp-agent']
  }

  defaultAgentId(): string {
    return this.options.agentId ?? this.listAgentIds()[0] ?? 'acp-agent'
  }

  startSession(
    input: { title?: string; cwd?: string; agentId?: string } = {},
  ): Promise<StartedSession> {
    const agentId = input.agentId ?? this.defaultAgentId()
    if (this.options.agents && !this.options.agents[agentId]) {
      throw new Error(`Unknown agent: ${agentId}`)
    }
    return this.runner.startSession({
      workspaceId: this.options.workspaceId ?? 'default',
      agentId,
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

  /** Starts the local IPC access server and registers Host methods (Inc 4). */
  async startAccessServer(
    options: { socketPath?: string; authToken?: string } = {},
  ): Promise<{ socketPath: string; authToken: string }> {
    if (this.accessServer) throw new Error('Access server is already running')
    const socketPath = options.socketPath ?? path.join(this.dataDir, 'host.sock')
    const authToken = options.authToken ?? crypto.randomBytes(24).toString('hex')
    const server = new AccessServer({
      socketPath,
      authToken,
      serverInfo: { name: 'inkbridge-host', version: '0.0.0' },
      events: this.store,
      hasSession: async (sessionId) => (await this.store.getSession(sessionId)) !== null,
      terminals: {
        exists: (terminalId) => this.terminals.get(terminalId) !== undefined,
        cursor: (terminalId) => {
          const session = this.terminals.get(terminalId)
          if (!session) throw new Error(`Unknown terminal: ${terminalId}`)
          return session.outputCursor
        },
        readAfter: (terminalId, afterSeq) => {
          const session = this.terminals.get(terminalId)
          if (!session) return { chunks: [], truncated: false }
          return session.readOutputAfter(afterSeq)
        },
      },
    })
    this.registerAccessMethods(server)
    await server.listen()
    this.accessServer = server
    this.accessHolder.server = server
    this.accessInfo = { socketPath, authToken }
    return { socketPath, authToken }
  }

  get access(): { socketPath: string; authToken: string } | null {
    return this.accessInfo
  }

  /** Starts the loopback HTTP/WebSocket gateway for the built Web client (Inc 5, M1 trusted LAN/loopback). */
  async startWebGateway(
    options: { port?: number; host?: string; staticDir?: string } = {},
  ): Promise<WebGatewayInfo> {
    if (this.webGateway) return this.webGateway.info()
    if (!this.accessInfo) throw new Error('Start the access server before the web gateway')
    const gateway = await WebGateway.start({
      accessSocketPath: this.accessInfo.socketPath,
      authToken: this.accessInfo.authToken,
      ...(options.staticDir !== undefined ? { staticDir: options.staticDir } : {}),
      ...(options.host !== undefined ? { host: options.host } : {}),
      ...(options.port !== undefined ? { port: options.port } : {}),
    })
    this.webGateway = gateway
    return gateway.info()
  }

  private registerAccessMethods(server: AccessServer): void {
    const asObject = (params: unknown): Record<string, unknown> => {
      if (!params || typeof params !== 'object' || Array.isArray(params)) {
        throw new AccessMethodError('invalid_params', 'params must be an object')
      }
      return params as Record<string, unknown>
    }
    const requireString = (obj: Record<string, unknown>, key: string): string => {
      const value = obj[key]
      if (typeof value !== 'string' || value.length === 0) {
        throw new AccessMethodError('invalid_params', `Missing or invalid "${key}"`)
      }
      return value
    }
    const optionalString = (obj: Record<string, unknown>, key: string): string | undefined => {
      const value = obj[key]
      if (value === undefined) return undefined
      if (typeof value !== 'string') {
        throw new AccessMethodError('invalid_params', `Invalid "${key}"`)
      }
      return value
    }
    const optionalNumber = (obj: Record<string, unknown>, key: string): number | undefined => {
      const value = obj[key]
      if (value === undefined) return undefined
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new AccessMethodError('invalid_params', `Invalid "${key}"`)
      }
      return value
    }

    server
      .registerMethod('host.info', async () => ({
        name: 'inkbridge-host',
        version: '0.0.0',
        protocolVersion: PROTOCOL_VERSION,
        workspaceRoot: this.workspaceRoot,
        defaultAgentId: this.defaultAgentId(),
        agents: this.listAgentIds(),
      }))
      .registerMethod('agent.list', async () => ({
        agents: this.listAgentIds(),
        defaultAgentId: this.defaultAgentId(),
      }))
      .registerMethod('session.list', async () => this.store.listSessions())
      .registerMethod('session.get', async (params) => {
        const sessionId = requireString(asObject(params), 'sessionId')
        return {
          session: await this.engine.getSession(sessionId),
          projection: await this.engine.getProjection(sessionId),
          changeSet: await this.getChangeSetSummary(sessionId),
        }
      })
      .registerMethod('session.events', async (params) => {
        const obj = asObject(params)
        const sessionId = requireString(obj, 'sessionId')
        const afterSeq = optionalNumber(obj, 'afterSeq') ?? 0
        const limit = optionalNumber(obj, 'limit') ?? 1000
        return this.store.readAfter(sessionId, afterSeq, limit)
      })
      .registerMethod('session.start', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        const title = optionalString(obj, 'title')
        const cwd = optionalString(obj, 'cwd')
        const agentId = optionalString(obj, 'agentId')
        let started: StartedSession
        try {
          started = await this.startSession({
            ...(title !== undefined ? { title } : {}),
            ...(cwd !== undefined ? { cwd } : {}),
            ...(agentId !== undefined ? { agentId } : {}),
          })
        } catch (error) {
          if (error instanceof Error && error.message.startsWith('Unknown agent:')) {
            throw new AccessMethodError('invalid_params', error.message)
          }
          throw error
        }
        return {
          session: started.record,
          capabilities: started.capabilities,
          acpSessionId: started.acpSessionId,
        }
      })
      .registerMethod('session.prompt', async (params) => {
        const obj = asObject(params)
        return this.prompt(requireString(obj, 'sessionId'), requireString(obj, 'text'))
      })
      .registerMethod('session.cancel', async (params) => {
        await this.cancel(requireString(asObject(params), 'sessionId'))
        return {}
      })
      .registerMethod('session.end', async (params) => {
        const obj = asObject(params)
        const sessionId = requireString(obj, 'sessionId')
        const reason = optionalString(obj, 'reason')
        await this.endSession(sessionId, reason)
        return {}
      })
      .registerMethod('permission.list', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        return this.listPendingPermissions(optionalString(obj, 'sessionId'))
      })
      .registerMethod('permission.resolve', async (params) => {
        const obj = asObject(params)
        const requestId = requireString(obj, 'requestId')
        const decision = obj.decision
        if (
          decision !== 'allow_once' &&
          decision !== 'allow_session' &&
          decision !== 'reject_once' &&
          decision !== 'reject_always' &&
          decision !== 'cancelled'
        ) {
          throw new AccessMethodError('invalid_params', 'Invalid permission decision')
        }
        const decidedByRaw = obj.decidedBy
        let decidedBy: Actor = { kind: 'user', id: 'user' }
        if (decidedByRaw !== undefined) {
          const actor = asObject(decidedByRaw)
          const kind = actor.kind
          const id = actor.id
          if (
            typeof kind !== 'string' ||
            typeof id !== 'string' ||
            !['user', 'agent', 'host', 'workflow', 'plugin', 'terminal'].includes(kind)
          ) {
            throw new AccessMethodError('invalid_params', 'Invalid decidedBy actor')
          }
          decidedBy = { kind: kind as Actor['kind'], id }
        }
        return this.decidePermission(requestId, decision, decidedBy)
      })
      .registerMethod('changeSet.summary', async (params) => {
        return this.getChangeSetSummary(requireString(asObject(params), 'sessionId'))
      })
      .registerMethod('changeSet.diff', async (params) => {
        const obj = asObject(params)
        const patch = await this.getChangeSetDiff(
          requireString(obj, 'sessionId'),
          requireString(obj, 'path'),
        )
        return { patch }
      })
      .registerMethod('changeSet.accept', async (params) => {
        const obj = asObject(params)
        return this.acceptChangeSetFile(requireString(obj, 'sessionId'), requireString(obj, 'path'))
      })
      .registerMethod('changeSet.discard', async (params) => {
        const obj = asObject(params)
        return this.discardChangeSetFile(
          requireString(obj, 'sessionId'),
          requireString(obj, 'path'),
        )
      })
      .registerMethod('git.status', async () => this.git.status())
      .registerMethod('git.diff', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        const staged = obj.staged === true
        const pathValue = optionalString(obj, 'path')
        return {
          patch: await this.git.diff({
            staged,
            ...(pathValue !== undefined ? { path: pathValue } : {}),
          }),
        }
      })
      .registerMethod('git.stage', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        const paths = obj.paths
        if (
          paths !== undefined &&
          (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string'))
        ) {
          throw new AccessMethodError('invalid_params', 'paths must be an array of strings')
        }
        await this.git.stage(paths as string[] | undefined)
        return {}
      })
      .registerMethod('git.unstage', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        const paths = obj.paths
        if (
          paths !== undefined &&
          (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string'))
        ) {
          throw new AccessMethodError('invalid_params', 'paths must be an array of strings')
        }
        await this.git.unstage(paths as string[] | undefined)
        return {}
      })
      .registerMethod('git.commit', async (params) => {
        const obj = asObject(params)
        const message = requireString(obj, 'message')
        const sessionId = optionalString(obj, 'sessionId')
        return this.git.commit(message, {
          ...(sessionId !== undefined ? { sessionId } : {}),
        })
      })
      .registerMethod('terminal.list', async () => this.terminals.list())
      .registerMethod('terminal.create', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        const colsRaw = obj.cols
        const rowsRaw = obj.rows
        if (
          colsRaw !== undefined &&
          (typeof colsRaw !== 'number' ||
            !Number.isInteger(colsRaw) ||
            colsRaw < 20 ||
            colsRaw > 500)
        ) {
          throw new AccessMethodError(
            'invalid_params',
            'cols must be an integer between 20 and 500',
          )
        }
        if (
          rowsRaw !== undefined &&
          (typeof rowsRaw !== 'number' ||
            !Number.isInteger(rowsRaw) ||
            rowsRaw < 5 ||
            rowsRaw > 300)
        ) {
          throw new AccessMethodError('invalid_params', 'rows must be an integer between 5 and 300')
        }
        const cwdParam = optionalString(obj, 'cwd')
        let cwd = this.workspaceRoot
        if (cwdParam !== undefined) {
          try {
            cwd = this.files.resolve(cwdParam).real
          } catch (error) {
            throw new AccessMethodError(
              'invalid_params',
              error instanceof Error ? error.message : String(error),
            )
          }
        }
        const session = this.terminals.create({
          cwd,
          ...(colsRaw !== undefined ? { cols: colsRaw as number } : {}),
          ...(rowsRaw !== undefined ? { rows: rowsRaw as number } : {}),
        })
        return { terminal: session.info(), lastSeq: session.outputCursor }
      })
      .registerMethod('terminal.write', async (params) => {
        const obj = asObject(params)
        const terminalId = requireString(obj, 'terminalId')
        const data = obj.data
        if (typeof data !== 'string') {
          throw new AccessMethodError('invalid_params', 'Missing or invalid "data"')
        }
        const session = this.terminals.get(terminalId)
        if (!session)
          throw new AccessMethodError('terminal_not_found', `Unknown terminal: ${terminalId}`)
        session.write(data)
        return {}
      })
      .registerMethod('terminal.resize', async (params) => {
        const obj = asObject(params)
        const terminalId = requireString(obj, 'terminalId')
        const cols = obj.cols
        const rows = obj.rows
        if (typeof cols !== 'number' || !Number.isInteger(cols) || cols < 20 || cols > 500) {
          throw new AccessMethodError(
            'invalid_params',
            'cols must be an integer between 20 and 500',
          )
        }
        if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 5 || rows > 300) {
          throw new AccessMethodError('invalid_params', 'rows must be an integer between 5 and 300')
        }
        const session = this.terminals.get(terminalId)
        if (!session)
          throw new AccessMethodError('terminal_not_found', `Unknown terminal: ${terminalId}`)
        session.resize(cols, rows)
        return {}
      })
      .registerMethod('terminal.close', async (params) => {
        const obj = asObject(params)
        const terminalId = requireString(obj, 'terminalId')
        return { closed: this.terminals.remove(terminalId) }
      })
      .registerMethod('terminal.output', async (params) => {
        const obj = asObject(params)
        const terminalId = requireString(obj, 'terminalId')
        const afterSeq = optionalNumber(obj, 'afterSeq') ?? 0
        const session = this.terminals.get(terminalId)
        if (!session)
          throw new AccessMethodError('terminal_not_found', `Unknown terminal: ${terminalId}`)
        const result = session.readOutputAfter(afterSeq)
        return {
          chunks: result.chunks,
          truncated: result.truncated,
          cursor: session.outputCursor,
          running: session.running,
        }
      })
      .registerMethod('workspace.files.list', async (params) => {
        const obj = params === undefined ? {} : asObject(params)
        return this.files.list(optionalString(obj, 'dir') ?? '.')
      })
      .registerMethod('workspace.files.read', async (params) => {
        const obj = asObject(params)
        return { content: await this.files.readText(requireString(obj, 'path')) }
      })
  }

  /** Exports a session as an open-format bundle directory (M1 E2E-7). */
  async exportSession(sessionId: string, outDir: string): Promise<SessionExportResult> {
    return exportSessionBundle({
      dataDir: this.dataDir,
      sessionId,
      outDir,
      store: this.store,
    })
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
    if (this.webGateway) {
      const gateway = this.webGateway
      this.webGateway = null
      await gateway.close()
    }
    if (this.accessServer) {
      const server = this.accessServer
      this.accessServer = null
      delete this.accessHolder.server
      this.accessInfo = null
      await server.close()
    }
    await this.runner.close()
    await this.terminals.disposeAll()
    await this.store.close()
  }
}
