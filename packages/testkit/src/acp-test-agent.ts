#!/usr/bin/env node
// Deterministic ACP v1 test agent (docs/12-m1-acceptance.md section 5).
// Spawned by contract/E2E tests over stdio. Behaviour is selected by prompt directives:
//   default echo, [tool], [permission:write], [permission:outside], [permission:sensitive],
//   [permission:command], [slow], [cancel], [crash], [error], [unknown],
//   [fs:read], [fs:write], [fs:write-sensitive], [terminal]
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionUpdate,
} from '@agentclientprotocol/sdk'
import * as acp from '@agentclientprotocol/sdk'

interface TestSessionState {
  sessionId: string
  cwd: string
  cancelled: boolean
}

const sessions = new Map<string, TestSessionState>()
let sessionCounter = 0
const sensitivePath = process.env.INKBRIDGE_TEST_SENSITIVE_PATH ?? '/home/dev/.ssh/id_rsa'

function textChunk(text: string, messageId?: string): SessionUpdate {
  return {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
    ...(messageId !== undefined ? { messageId } : {}),
  }
}

function thoughtChunk(text: string, messageId?: string): SessionUpdate {
  return {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text },
    ...(messageId !== undefined ? { messageId } : {}),
  }
}

const permissionOptions: RequestPermissionRequest['options'] = [
  { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'allow-always', name: 'Allow always', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
  { optionId: 'reject-always', name: 'Reject always', kind: 'reject_always' },
]

function classifyPermissionOutcome(options: {
  outcome: { outcome: 'cancelled' } | { outcome: 'selected'; optionId: string }
}): 'allowed' | 'rejected' | 'cancelled' {
  if (options.outcome.outcome === 'cancelled') return 'cancelled'
  if (options.outcome.optionId.startsWith('allow')) return 'allowed'
  if (options.outcome.optionId.startsWith('reject')) return 'rejected'
  return 'cancelled'
}

async function runPermissionScenario(
  ctx: {
    client: {
      notify: (method: string, params: unknown) => Promise<void>
      request: (method: string, params: unknown) => Promise<unknown>
    }
  },
  session: TestSessionState,
  variant: 'write' | 'outside' | 'sensitive' | 'command',
): Promise<string> {
  const { sessionId, cwd } = session
  const targetPath =
    variant === 'write'
      ? 'src/new.txt'
      : variant === 'outside'
        ? '../outside.txt'
        : variant === 'sensitive'
          ? sensitivePath
          : undefined
  const isCommand = variant === 'command'
  const rawInput = isCommand ? { command: 'echo hi > marker.txt', cwd } : { path: targetPath, cwd }
  const toolCall = {
    toolCallId: `tc-${variant}`,
    title: isCommand ? 'Run command: echo hi > marker.txt' : `Write file ${targetPath ?? ''}`,
    kind: isCommand ? ('execute' as const) : ('edit' as const),
    status: 'pending' as const,
    rawInput,
  }
  await ctx.client.notify(acp.methods.client.session.update, {
    sessionId,
    update: {
      sessionUpdate: 'tool_call',
      toolCallId: toolCall.toolCallId,
      title: toolCall.title,
      name: isCommand ? 'terminal' : 'write_file',
      kind: toolCall.kind,
      status: 'pending',
      rawInput,
    },
  })
  const response = (await ctx.client.request(acp.methods.client.session.requestPermission, {
    sessionId,
    toolCall,
    options: permissionOptions,
  })) as RequestPermissionResponse
  const outcome = classifyPermissionOutcome(response)
  await ctx.client.notify(acp.methods.client.session.update, {
    sessionId,
    update: {
      sessionUpdate: 'tool_call_update',
      toolCallId: toolCall.toolCallId,
      status: outcome === 'allowed' ? 'completed' : 'failed',
      content:
        outcome === 'allowed'
          ? [{ type: 'content', content: { type: 'text', text: `${variant}:ok` } }]
          : undefined,
    },
  })
  return `${variant}-${outcome}`
}

const app = acp
  .agent({ name: 'inkbridge-acp-test-agent' })
  .onRequest(acp.methods.agent.initialize, async ({ params }) => ({
    protocolVersion: params.protocolVersion,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      mcpCapabilities: { http: false, sse: false },
      sessionCapabilities: { resume: {} },
    },
    authMethods: [{ id: 'test-login', name: 'Test login', description: 'Simulated agent login' }],
    agentInfo: { name: 'inkbridge-acp-test-agent', version: '0.0.0', title: 'ACP Test Agent' },
  }))
  .onRequest(acp.methods.agent.authenticate, async ({ params }) => {
    if (params.methodId !== 'test-login') {
      throw new acp.RequestError(-32602, `Unknown auth method: ${params.methodId}`)
    }
    return {}
  })
  .onRequest(acp.methods.agent.session.new, async ({ params }) => {
    sessionCounter += 1
    const sessionId = `acp-test-${sessionCounter}`
    sessions.set(sessionId, { sessionId, cwd: params.cwd, cancelled: false })
    return { sessionId }
  })
  .onRequest(acp.methods.agent.session.load, async ({ params }) => {
    sessions.set(params.sessionId, {
      sessionId: params.sessionId,
      cwd: params.cwd,
      cancelled: false,
    })
    return {}
  })
  .onRequest(acp.methods.agent.session.resume, async ({ params }) => {
    sessions.set(params.sessionId, {
      sessionId: params.sessionId,
      cwd: params.cwd,
      cancelled: false,
    })
    return {}
  })
  .onNotification(acp.methods.agent.session.cancel, ({ params }) => {
    const session = sessions.get(params.sessionId)
    if (session) session.cancelled = true
  })
  .onRequest(acp.methods.agent.session.prompt, async (ctx) => {
    const { sessionId, prompt } = ctx.params
    const session = sessions.get(sessionId)
    if (!session) throw new acp.RequestError(-32002, `Unknown session: ${sessionId}`)
    session.cancelled = false
    const text = prompt.map((block) => (block.type === 'text' ? block.text : '')).join('')
    const clientCtx = ctx.client
    const notify = (update: SessionUpdate) =>
      clientCtx.notify(acp.methods.client.session.update, { sessionId, update })

    // --- directives ---
    if (text.includes('[crash]')) {
      await notify(textChunk('about-to-crash', 'm-crash'))
      await delay(30)
      process.exit(1)
    }
    if (text.includes('[error]')) {
      throw new acp.RequestError(-32000, 'simulated agent error')
    }
    if (text.includes('[slow]') || text.includes('[cancel]')) {
      await notify(textChunk('partial ', 'm-slow'))
      const deadline = Date.now() + 5000
      while (!session.cancelled && Date.now() < deadline) {
        await delay(10)
      }
      if (session.cancelled) {
        return { stopReason: 'cancelled' as const }
      }
      await notify(textChunk('finished ', 'm-slow'))
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[permission:outside]')) {
      const result = await runPermissionScenario({ client: clientCtx }, session, 'outside')
      await notify(textChunk(result, 'm-perm'))
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[permission:sensitive]')) {
      const result = await runPermissionScenario({ client: clientCtx }, session, 'sensitive')
      await notify(textChunk(result, 'm-perm'))
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[permission:command]')) {
      const result = await runPermissionScenario({ client: clientCtx }, session, 'command')
      await notify(textChunk(result, 'm-perm'))
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[permission:write]')) {
      const result = await runPermissionScenario({ client: clientCtx }, session, 'write')
      await notify(textChunk(result, 'm-perm'))
      return { stopReason: 'end_turn' as const }
    }

    if (text.includes('[fs:read]')) {
      try {
        const res = (await clientCtx.request(acp.methods.client.fs.readTextFile, {
          sessionId,
          path: path.join(session.cwd, 'src', 'existing.txt'),
        })) as { content: string }
        await notify(textChunk(`fs-read:${res.content.trim()}`, 'm-fs'))
      } catch (error) {
        await notify(
          textChunk(`fs-error:${error instanceof Error ? error.message : String(error)}`, 'm-fs'),
        )
      }
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[fs:write-sensitive]')) {
      try {
        await clientCtx.request(acp.methods.client.fs.writeTextFile, {
          sessionId,
          path: sensitivePath,
          content: 'should never be written',
        })
        await notify(textChunk('fs-write-ok', 'm-fs'))
      } catch (error) {
        await notify(
          textChunk(`fs-error:${error instanceof Error ? error.message : String(error)}`, 'm-fs'),
        )
      }
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[fs:write]')) {
      try {
        await clientCtx.request(acp.methods.client.fs.writeTextFile, {
          sessionId,
          path: path.join(session.cwd, 'src', 'written.txt'),
          content: 'written by agent',
        })
        await notify(textChunk('fs-write-ok', 'm-fs'))
      } catch (error) {
        await notify(
          textChunk(`fs-error:${error instanceof Error ? error.message : String(error)}`, 'm-fs'),
        )
      }
      return { stopReason: 'end_turn' as const }
    }
    if (text.includes('[terminal]')) {
      try {
        const created = (await clientCtx.request(acp.methods.client.terminal.create, {
          sessionId,
          command: 'sh',
          args: ['-c', 'printf hello-terminal'],
          cwd: session.cwd,
        })) as { terminalId: string }
        const exit = (await clientCtx.request(acp.methods.client.terminal.waitForExit, {
          sessionId,
          terminalId: created.terminalId,
        })) as { exitCode?: number | null }
        const output = (await clientCtx.request(acp.methods.client.terminal.output, {
          sessionId,
          terminalId: created.terminalId,
        })) as { output: string }
        await clientCtx.request(acp.methods.client.terminal.release, {
          sessionId,
          terminalId: created.terminalId,
        })
        await notify(textChunk(`terminal:${output.output}:exit=${exit.exitCode}`, 'm-term'))
      } catch (error) {
        await notify(
          textChunk(
            `terminal-error:${error instanceof Error ? error.message : String(error)}`,
            'm-term',
          ),
        )
      }
      return { stopReason: 'end_turn' as const }
    }

    if (text.includes('[tool]')) {
      await notify({
        sessionUpdate: 'tool_call',
        toolCallId: 'tc-tool',
        title: 'Read file src/index.ts',
        name: 'read_file',
        kind: 'read',
        status: 'pending',
        rawInput: { path: 'src/index.ts' },
      })
      await notify({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-tool',
        status: 'in_progress',
      })
      await notify({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tc-tool',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'file-content' } }],
      })
      await notify(textChunk('tool-done', 'm-tool'))
      return { stopReason: 'end_turn' as const }
    }

    if (text.includes('[unknown]')) {
      // Unknown top-level notification + valid update with extension _meta: must not break the client.
      await clientCtx.notify('test/unknown_notification', { hello: 'world' })
      await notify({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'still-' },
        messageId: 'm-unknown',
        _meta: { futureField: true },
      })
      await notify(textChunk('alive', 'm-unknown'))
      return { stopReason: 'end_turn' as const }
    }

    // default echo: two chunks, thought, plan, usage -> end_turn
    const echo = `Echo: ${text}`
    const splitAt = Math.max(1, Math.ceil(echo.length / 2))
    await notify(thoughtChunk('thinking about prompt', 'm-thought'))
    await notify(textChunk(echo.slice(0, splitAt), 'm-echo'))
    await notify({
      sessionUpdate: 'plan',
      entries: [
        { content: 'Analyze prompt', priority: 'high', status: 'completed' },
        { content: 'Reply to user', priority: 'medium', status: 'in_progress' },
      ],
    })
    await notify({ sessionUpdate: 'usage_update', used: 12, size: 1000 })
    await notify(textChunk(echo.slice(splitAt), 'm-echo'))
    return { stopReason: 'end_turn' as const }
  })

const stream = acp.ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
)
app.connect(stream)
