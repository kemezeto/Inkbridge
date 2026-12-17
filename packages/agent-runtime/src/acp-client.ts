import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import type {
  InitializeResponse,
  PromptResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk'
import * as acp from '@agentclientprotocol/sdk'
import {
  createUpdateTracker,
  mapAcpPermissionRequest,
  mapAcpSessionUpdate,
  toAcpPermissionResponse,
} from './acp-mapping.js'
import type { AcpAgentClientOptions, AcpAuthMethodView, AgentCapabilitiesView } from './types.js'

const ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
]

/** Builds a minimal child-process environment (docs/03 section 7): only allowlisted vars + explicit extras. */
export function buildFilteredEnv(
  extra?: Record<string, string>,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_ALLOWLIST) {
    const value = source[key]
    if (value !== undefined) env[key] = value
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) env[key] = value
  }
  return env
}

function buildCapabilitiesView(init: InitializeResponse): AgentCapabilitiesView {
  const caps = init.agentCapabilities
  const prompt = caps?.promptCapabilities
  const session = caps?.sessionCapabilities
  const authMethods: AcpAuthMethodView[] = (init.authMethods ?? []).map((method) => ({
    id: method.id,
    name: method.name,
    type: 'type' in method && method.type === 'terminal' ? 'terminal' : 'agent',
    ...('description' in method && method.description ? { description: method.description } : {}),
  }))
  return {
    protocolVersion: init.protocolVersion,
    ...(init.agentInfo?.name ? { agentName: init.agentInfo.name } : {}),
    ...(init.agentInfo?.title ? { agentTitle: init.agentInfo.title } : {}),
    ...(init.agentInfo?.version ? { agentVersion: init.agentInfo.version } : {}),
    loadSession: caps?.loadSession === true,
    promptImage: prompt?.image === true,
    promptAudio: prompt?.audio === true,
    promptEmbeddedContext: prompt?.embeddedContext === true,
    sessionList: Boolean(session?.list),
    sessionResume: Boolean(session?.resume),
    sessionClose: Boolean(session?.close),
    sessionDelete: Boolean(session?.delete),
    additionalDirectories: Boolean(session?.additionalDirectories),
    authMethods,
    raw: init,
  }
}

async function bridgeCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof acp.RequestError) throw error
    throw new acp.RequestError(-32000, error instanceof Error ? error.message : String(error))
  }
}

/**
 * ACP v1 client bound to one host session and one agent child process (spawned over stdio JSON-RPC).
 * Incoming session/update notifications are mapped to host event drafts and emitted in order;
 * session/request_permission and client fs/terminal methods are routed through the provided
 * permission handler / workspace bridge.
 */
export class AcpAgentClient {
  readonly sessionId: string
  initialization: InitializeResponse | null = null
  capabilities: AgentCapabilitiesView | null = null

  private readonly options: AcpAgentClientOptions
  private readonly child: ChildProcessWithoutNullStreams
  private readonly connection: acp.ClientConnection
  private readonly tracker = createUpdateTracker()
  private acpSessionId: string | null = null
  private updateChain: Promise<void> = Promise.resolve()
  private updateError: Error | null = null
  private stderrTail = ''
  private closeNotified = false
  private processExited = false
  private readonly exited: Promise<void>
  private resolveExited!: () => void
  private activeMessageIds = new Set<string>()
  private sawUnkeyedMessage = false
  private suppressUpdates = false

  private constructor(options: AcpAgentClientOptions) {
    this.options = options
    this.sessionId = options.sessionId
    this.exited = new Promise<void>((resolve) => {
      this.resolveExited = resolve
    })

    this.child = spawn(options.command, options.args ?? [], {
      cwd: options.cwd,
      env: buildFilteredEnv(options.env),
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stderr.on('data', (chunk: Buffer | string) => {
      this.stderrTail = `${this.stderrTail}${chunk.toString()}`.slice(-4096)
    })
    this.child.on('error', (error) => {
      this.notifyClosed(null, null, `agent process error: ${error.message}`)
    })
    this.child.on('exit', (code, signal) => {
      this.processExited = true
      this.resolveExited()
      this.notifyClosed(code, signal, this.stderrTail.trim())
    })

    const input = Readable.toWeb(this.child.stdout) as ReadableStream<Uint8Array>
    const output = Writable.toWeb(this.child.stdin) as WritableStream<Uint8Array>
    const stream = acp.ndJsonStream(output, input)

    const app = acp
      .client({ name: options.clientInfo?.name ?? 'inkbridge-host' })
      .onNotification(acp.methods.client.session.update, async ({ params }) => {
        await this.enqueueUpdate(params)
      })
      .onRequest(acp.methods.client.session.requestPermission, async ({ params }) =>
        this.handlePermissionRequest(params),
      )
      .onRequest(acp.methods.client.fs.readTextFile, async ({ params }) => {
        const bridge = this.options.bridge?.fs
        if (!bridge) throw acp.RequestError.methodNotFound('fs/read_text_file')
        const opts: { line?: number; limit?: number } = {}
        if (typeof params.line === 'number') opts.line = params.line
        if (typeof params.limit === 'number') opts.limit = params.limit
        return bridgeCall(() => bridge.readTextFile(params.path, opts))
      })
      .onRequest(acp.methods.client.fs.writeTextFile, async ({ params }) => {
        const bridge = this.options.bridge?.fs
        if (!bridge) throw acp.RequestError.methodNotFound('fs/write_text_file')
        await bridgeCall(() => bridge.writeTextFile(params.path, params.content))
      })
      .onRequest(acp.methods.client.terminal.create, async ({ params }) => {
        const bridge = this.options.bridge?.terminal
        if (!bridge) throw acp.RequestError.methodNotFound('terminal/create')
        return bridgeCall(() =>
          bridge.create({
            command: params.command,
            ...(params.args ? { args: params.args } : {}),
            ...(params.cwd ? { cwd: params.cwd } : {}),
            ...(params.env
              ? { env: params.env.map((e) => ({ name: e.name, value: e.value })) }
              : {}),
            ...(params.outputByteLimit != null ? { outputByteLimit: params.outputByteLimit } : {}),
          }),
        )
      })
      .onRequest(acp.methods.client.terminal.output, async ({ params }) => {
        const bridge = this.options.bridge?.terminal
        if (!bridge) throw acp.RequestError.methodNotFound('terminal/output')
        const result = await bridgeCall(() => bridge.output(params.terminalId))
        const exit = result.exitStatus
        const mappedExit =
          exit === undefined || exit === null
            ? undefined
            : {
                exitCode: exit.exitCode ?? null,
                signal: exit.signal ?? null,
              }
        return {
          output: result.output,
          truncated: result.truncated,
          ...(mappedExit !== undefined ? { exitStatus: mappedExit } : {}),
        }
      })
      .onRequest(acp.methods.client.terminal.waitForExit, async ({ params }) => {
        const bridge = this.options.bridge?.terminal
        if (!bridge) throw acp.RequestError.methodNotFound('terminal/wait_for_exit')
        const status = await bridgeCall(() => bridge.waitForExit(params.terminalId))
        return { exitCode: status.exitCode ?? null, signal: status.signal ?? null }
      })
      .onRequest(acp.methods.client.terminal.kill, async ({ params }) => {
        const bridge = this.options.bridge?.terminal
        if (!bridge) throw acp.RequestError.methodNotFound('terminal/kill')
        await bridgeCall(() => bridge.kill(params.terminalId))
      })
      .onRequest(acp.methods.client.terminal.release, async ({ params }) => {
        const bridge = this.options.bridge?.terminal
        if (!bridge) throw acp.RequestError.methodNotFound('terminal/release')
        await bridgeCall(() => bridge.release(params.terminalId))
      })

    this.connection = app.connect(stream)
  }

  static async start(options: AcpAgentClientOptions): Promise<AcpAgentClient> {
    const client = new AcpAgentClient(options)
    try {
      await client.initializeConnection()
      return client
    } catch (error) {
      client.forceStop()
      throw error
    }
  }

  get stderrSnapshot(): string {
    return this.stderrTail
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get closed(): boolean {
    return this.closeNotified
  }

  private async initializeConnection(): Promise<void> {
    const bridge = this.options.bridge
    const clientCapabilities: acp.ClientCapabilities = {
      ...(bridge?.fs ? { fs: { readTextFile: true, writeTextFile: true } } : {}),
      ...(bridge?.terminal ? { terminal: true } : {}),
    }
    const init = (await this.connection.agent.request(acp.methods.agent.initialize, {
      protocolVersion: acp.PROTOCOL_VERSION,
      clientCapabilities,
      clientInfo: this.options.clientInfo ?? { name: 'inkbridge-host', version: '0.0.0' },
    })) as InitializeResponse
    if (init.protocolVersion !== acp.PROTOCOL_VERSION) {
      throw new Error(
        `ACP protocol version mismatch: agent selected ${init.protocolVersion}, client supports ${acp.PROTOCOL_VERSION}`,
      )
    }
    this.initialization = init
    this.capabilities = buildCapabilitiesView(init)
  }

  async createSession(cwd: string): Promise<string> {
    const response = await this.connection.agent.request(acp.methods.agent.session.new, {
      cwd,
      mcpServers: [],
    })
    this.acpSessionId = response.sessionId
    return response.sessionId
  }

  /** Loads an existing ACP session; history notifications replayed during load are suppressed. */
  async loadSession(sessionId: string, cwd: string): Promise<void> {
    this.suppressUpdates = true
    try {
      await this.connection.agent.request(acp.methods.agent.session.load, {
        sessionId,
        cwd,
        mcpServers: [],
      })
      this.acpSessionId = sessionId
    } finally {
      this.suppressUpdates = false
    }
  }

  /** Resumes an existing ACP session without history replay (when the agent supports resume). */
  async resumeSession(sessionId: string, cwd: string): Promise<void> {
    await this.connection.agent.request(acp.methods.agent.session.resume, {
      sessionId,
      cwd,
    })
    this.acpSessionId = sessionId
  }

  async prompt(text: string): Promise<PromptResponse> {
    if (!this.acpSessionId) throw new Error('No ACP session has been created')
    if (this.updateError) throw this.updateError
    this.resetMessageTracking()
    const response = await this.connection.agent.request(acp.methods.agent.session.prompt, {
      sessionId: this.acpSessionId,
      prompt: [{ type: 'text', text }],
    })
    await this.flushUpdates()
    return response
  }

  async cancel(): Promise<void> {
    if (!this.acpSessionId) return
    await this.connection.agent.notify(acp.methods.agent.session.cancel, {
      sessionId: this.acpSessionId,
    })
  }

  async authenticate(methodId: string): Promise<void> {
    const method = this.capabilities?.authMethods.find((m) => m.id === methodId)
    if (!method) throw new Error(`Unknown ACP auth method: ${methodId}`)
    if (method.type === 'terminal') {
      throw new Error(
        `ACP auth method "${methodId}" is terminal-based and must be run as a separate login process`,
      )
    }
    await this.connection.agent.request(acp.methods.agent.authenticate, { methodId })
  }

  /** Returns message keys (ACP messageId or undefined for unkeyed streams) seen during the last prompt. */
  drainMessageKeys(): Array<string | undefined> {
    const keys: Array<string | undefined> = [...this.activeMessageIds]
    if (this.sawUnkeyedMessage) keys.push(undefined)
    this.activeMessageIds = new Set()
    this.sawUnkeyedMessage = false
    return keys
  }

  async flushUpdates(): Promise<void> {
    await this.updateChain
    if (this.updateError) {
      const error = this.updateError
      this.updateError = null
      throw error
    }
  }

  async closeSession(): Promise<void> {
    if (!this.acpSessionId) return
    const sessionId = this.acpSessionId
    this.acpSessionId = null
    if (this.capabilities?.sessionClose) {
      try {
        await this.connection.agent.request(acp.methods.agent.session.close, { sessionId })
      } catch {
        // session close is best effort; the connection/process is torn down below
      }
    }
  }

  async close(): Promise<void> {
    try {
      await this.closeSession()
    } catch {
      // ignore close errors
    }
    this.forceStop()
    if (!this.processExited) {
      this.child.kill('SIGTERM')
      await Promise.race([this.exited, new Promise((r) => setTimeout(r, 500))])
      if (!this.processExited) this.child.kill('SIGKILL')
      await Promise.race([this.exited, new Promise((r) => setTimeout(r, 500))])
    }
  }

  private forceStop(): void {
    try {
      this.connection.close(new Error('ACP client closed'))
    } catch {
      // ignore
    }
    if (!this.processExited) {
      try {
        this.child.kill('SIGKILL')
      } catch {
        // ignore
      }
    }
  }

  private resetMessageTracking(): void {
    this.activeMessageIds = new Set()
    this.sawUnkeyedMessage = false
    this.updateError = null
  }

  private enqueueUpdate(notification: SessionNotification): Promise<void> {
    if (this.suppressUpdates) return this.updateChain
    const update = notification.update
    if (update.sessionUpdate === 'agent_message_chunk') {
      if (update.messageId) this.activeMessageIds.add(update.messageId)
      else this.sawUnkeyedMessage = true
    }
    const drafts = mapAcpSessionUpdate(update, this.tracker)
    if (drafts.length === 0) return this.updateChain
    this.updateChain = this.updateChain
      .then(async () => {
        await this.options.emitEvents(drafts)
      })
      .catch((error: unknown) => {
        this.updateError = error instanceof Error ? error : new Error(String(error))
      })
    return this.updateChain
  }

  private async handlePermissionRequest(
    params: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse> {
    const input = mapAcpPermissionRequest(params, this.options.cwd)
    const result = await this.options.requestPermission(input)
    return toAcpPermissionResponse(params.options, result.decision)
  }

  private notifyClosed(code: number | null, signal: string | null, stderrAndError: string): void {
    if (this.closeNotified) return
    this.closeNotified = true
    const exitDescription = signal
      ? `agent exited via signal ${signal}`
      : `agent exited with code ${code ?? 'unknown'}`
    const error =
      stderrAndError.length > 0 ? `${exitDescription}: ${stderrAndError}` : exitDescription
    try {
      this.connection.close(new Error(error))
    } catch {
      // connection may already be closed
    }
    this.options.onClosed?.({ code, signal, error })
  }
}
