#!/usr/bin/env node
// Headless Host entrypoint / minimal CLI (M1 Inc 2).
// Usage:
//   inkbridge-server --version | --info
//   inkbridge-server run-prompt --cwd <dir> --agent-command <cmd> [--agent-arg <arg>]...
//       --prompt <text> [--data-dir <dir>] [--allow-asks] [--agent-env KEY=VALUE]...
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ACCESS_PACKAGE } from '@inkbridge/access'
import {
  ADAPTER_ACP_PACKAGE,
  detectAcpAdapters,
  resolveAdapterLaunch,
} from '@inkbridge/adapter-acp'
import { AGENT_RUNTIME_PACKAGE } from '@inkbridge/agent-runtime'
import { CORE_PACKAGE } from '@inkbridge/core'
import { PROTOCOL_VERSION } from '@inkbridge/protocol'
import { openSqlite, SqliteHostStore, STORAGE_PACKAGE } from '@inkbridge/storage'
import { WORKSPACE_PACKAGE } from '@inkbridge/workspace'
import { defaultSocketPath, HostDaemon } from './daemon.js'
import { exportSessionBundle } from './export.js'
import { HeadlessHost } from './host.js'

function printVersion(): void {
  console.log(`inkbridge-server 0.0.0 (protocol v${PROTOCOL_VERSION})`)
}

function printInfo(): void {
  console.log(
    JSON.stringify(
      {
        name: 'inkbridge-server',
        version: '0.0.0',
        stage: 'inc-2-headless-acp',
        protocolVersion: PROTOCOL_VERSION,
        packages: [
          CORE_PACKAGE,
          STORAGE_PACKAGE,
          AGENT_RUNTIME_PACKAGE,
          WORKSPACE_PACKAGE,
          ACCESS_PACKAGE,
          ADAPTER_ACP_PACKAGE,
        ],
      },
      null,
      2,
    ),
  )
}

function printUsage(): void {
  console.log(`Inkbridge headless host (M1 Inc 2)

Usage:
  inkbridge-server --version | --info | --help
  inkbridge-server adapters [--json]
  inkbridge-server run-prompt --cwd <dir> (--agent-command <cmd> | --adapter <id>)
      [--agent-arg <arg>]... --prompt <text> [--data-dir <dir>] [--allow-asks]
      [--agent-env KEY=VALUE]...
  inkbridge-server export --data-dir <dir> --session-id <id> --out <dir>
  inkbridge-server serve --data-dir <dir> --workspace-root <dir>
      (--agent-command <cmd> | --adapter <id>) [--agent-arg <arg>]...
      [--agent-env KEY=VALUE]... [--socket-path <path>] [--auth-token <token>]
      [--web-static <dir>] [--web-port <port>] [--host <addr>]

Commands:
  adapters                  List configured ACP adapter presets and PATH availability

Options:
  --cwd <dir>               Workspace root / agent working directory (default: current directory)
  --agent-command <cmd>     ACP agent executable (stdio JSON-RPC)
  --adapter <id>            Adapter preset: claude-agent-acp | codex-acp | opencode | acp
                            (repeatable for serve to configure multiple agents;
                            with --agent-command, uses that executable as a path override)
  --agent-arg <arg>         Agent argument (repeatable, appended after preset args)
  --agent-env <K=V>         Extra environment variable for the agent (repeatable)
  --prompt <text>           Prompt sent to the ACP agent
  --data-dir <dir>          Host data directory (default: temporary directory)
  --allow-asks              Auto-allow permission requests that require approval
                            (default: auto-reject them; never used by the GUI/remote clients)
  --json                    Machine-readable output for adapters`)
}

interface ParsedArgs {
  flags: Map<string, string[]>
  booleans: Set<string>
}

function parseFlags(argv: string[]): ParsedArgs {
  const flags = new Map<string, string[]>()
  const booleans = new Set<string>()
  const valueFlags = new Set([
    '--cwd',
    '--agent-command',
    '--adapter',
    '--agent-arg',
    '--agent-env',
    '--prompt',
    '--data-dir',
    '--workspace-root',
    '--socket-path',
    '--auth-token',
    '--web-static',
    '--web-port',
    '--host',
    '--session-id',
    '--out',
  ])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) break
    if (arg === '--allow-asks' || arg === '--json') {
      booleans.add(arg)
      continue
    }
    if (valueFlags.has(arg)) {
      const value = argv[i + 1]
      if (value === undefined) throw new Error(`Missing value for ${arg}`)
      const list = flags.get(arg) ?? []
      list.push(value)
      flags.set(arg, list)
      i += 1
      continue
    }
    throw new Error(`Unknown argument: ${arg}`)
  }
  return { flags, booleans }
}

function parseAgentEnv(flags: Map<string, string[]>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const entry of flags.get('--agent-env') ?? []) {
    const eq = entry.indexOf('=')
    if (eq <= 0) throw new Error(`Invalid --agent-env "${entry}", expected KEY=VALUE`)
    env[entry.slice(0, eq)] = entry.slice(eq + 1)
  }
  return env
}

type CliAgentLaunch = { command: string; args: string[]; env: Record<string, string> }

function resolveCliAgent(
  flags: Map<string, string[]>,
  commandLabel: string,
): {
  agent: CliAgentLaunch
  agents?: Record<string, CliAgentLaunch>
  adapterId?: string
} {
  const adapterIds = flags.get('--adapter') ?? []
  const agentCommand = flags.get('--agent-command')?.[0]
  const extraArgs = flags.get('--agent-arg') ?? []
  const env = parseAgentEnv(flags)
  if (adapterIds.length > 1) {
    if (agentCommand || extraArgs.length > 0 || Object.keys(env).length > 0) {
      throw new Error(
        '--agent-command/--agent-arg/--agent-env are only supported with a single --adapter',
      )
    }
    const agents: Record<string, CliAgentLaunch> = {}
    for (const adapterId of adapterIds) {
      const resolved = resolveAdapterLaunch(adapterId)
      if (agents[resolved.preset.id]) {
        throw new Error(`Duplicate --adapter preset: ${resolved.preset.id}`)
      }
      agents[resolved.preset.id] = {
        command: resolved.command,
        args: [...resolved.args],
        env: {},
      }
    }
    const firstId = Object.keys(agents)[0]
    if (!firstId) throw new Error('No adapters configured')
    return { agent: agents[firstId] as CliAgentLaunch, agents, adapterId: firstId }
  }
  const adapterId = adapterIds[0]
  if (adapterId) {
    const resolved = resolveAdapterLaunch(
      adapterId,
      agentCommand ? { executablePath: agentCommand } : {},
    )
    return {
      agent: { command: resolved.command, args: [...resolved.args, ...extraArgs], env },
      adapterId: resolved.preset.id,
    }
  }
  if (!agentCommand) {
    throw new Error(`${commandLabel} requires --agent-command or --adapter (see --help)`)
  }
  return { agent: { command: agentCommand, args: extraArgs, env } }
}

async function runAdapters(argv: string[]): Promise<number> {
  const { booleans } = parseFlags(argv)
  const entries = detectAcpAdapters().map(({ preset, available, resolvedCommand }) => ({
    id: preset.id,
    displayName: preset.displayName,
    command: preset.command,
    args: preset.args,
    available,
    resolvedCommand,
    authHint: preset.authHint ?? null,
    notes: preset.notes,
  }))
  if (booleans.has('--json')) {
    console.log(JSON.stringify(entries, null, 2))
    return 0
  }
  for (const entry of entries) {
    console.log(
      `${entry.available ? '✓' : '·'} ${entry.id} (${entry.displayName}) — ${
        entry.available ? entry.resolvedCommand : `not found: ${entry.command}`
      }`,
    )
    if (entry.authHint) console.log(`    auth: ${entry.authHint}`)
  }
  return 0
}

async function runPrompt(argv: string[]): Promise<number> {
  const { flags, booleans } = parseFlags(argv)
  const cwd = path.resolve(flags.get('--cwd')?.[0] ?? process.cwd())
  const prompt = flags.get('--prompt')?.[0]
  if (prompt === undefined) {
    console.error('run-prompt requires --prompt (and --agent-command or --adapter)')
    return 1
  }
  let resolvedAgent: ReturnType<typeof resolveCliAgent>
  try {
    resolvedAgent = resolveCliAgent(flags, 'run-prompt')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
  const providedDataDir = flags.get('--data-dir')?.[0]
  const dataDir = providedDataDir
    ? path.resolve(providedDataDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-cli-'))

  const host = await HeadlessHost.open({
    dataDir,
    workspaceRoot: cwd,
    agent: resolvedAgent.agent,
    ...(resolvedAgent.agents ? { agents: resolvedAgent.agents } : {}),
    ...(resolvedAgent.adapterId ? { agentId: resolvedAgent.adapterId } : {}),
    autoDecideAsk: booleans.has('--allow-asks') ? 'allow_once' : 'reject_once',
  })
  try {
    const started = await host.startSession({ title: 'cli-session', cwd })
    const result = await host.prompt(started.record.id, prompt)
    const events = await host.store.readAll(started.record.id)
    const session = await host.getSession(started.record.id)
    const output = {
      sessionId: session.id,
      state: session.state,
      stopReason: result.stopReason,
      eventCount: events.length,
      events: events.map((event) => ({
        seq: event.seq,
        type: event.type,
        payload: event.payload,
      })),
    }
    console.log(JSON.stringify(output, null, 2))
    await host.endSession(started.record.id, 'cli_done')
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    await host.close()
    if (!providedDataDir) fs.rmSync(dataDir, { recursive: true, force: true })
  }
}

async function runExport(argv: string[]): Promise<number> {
  const { flags } = parseFlags(argv)
  const dataDir = path.resolve(
    flags.get('--data-dir')?.[0] ?? path.join(os.homedir(), '.inkbridge'),
  )
  const sessionId = flags.get('--session-id')?.[0]
  const out = flags.get('--out')?.[0]
  if (!sessionId || !out) {
    console.error('export requires --session-id and --out (see --help)')
    return 1
  }
  const dbPath = path.join(dataDir, 'inkbridge.db')
  if (!fs.existsSync(dbPath)) {
    console.error(`Host data directory not found: ${dataDir}`)
    return 1
  }
  const store = new SqliteHostStore(openSqlite(dbPath))
  try {
    const result = await exportSessionBundle({
      dataDir,
      sessionId,
      outDir: path.resolve(out),
      store,
    })
    console.log(JSON.stringify(result.manifest, null, 2))
    return 0
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    await store.close()
  }
}

async function runServe(argv: string[]): Promise<number> {
  const { flags } = parseFlags(argv)
  const dataDir = path.resolve(
    flags.get('--data-dir')?.[0] ?? path.join(os.homedir(), '.inkbridge'),
  )
  const workspaceRoot = path.resolve(
    flags.get('--workspace-root')?.[0] ?? flags.get('--cwd')?.[0] ?? process.cwd(),
  )
  let resolvedAgent: ReturnType<typeof resolveCliAgent>
  try {
    resolvedAgent = resolveCliAgent(flags, 'serve')
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return 1
  }
  const socketPath = flags.get('--socket-path')?.[0] ?? defaultSocketPath(dataDir)
  const authToken = flags.get('--auth-token')?.[0]
  const webStatic = flags.get('--web-static')?.[0]
  const webPortRaw = flags.get('--web-port')?.[0]
  const webPort = webPortRaw !== undefined ? Number(webPortRaw) : undefined
  if (webPort !== undefined && (!Number.isInteger(webPort) || webPort < 0 || webPort > 65535)) {
    console.error('Invalid --web-port')
    return 1
  }
  const host = flags.get('--host')?.[0]

  const daemon = await HostDaemon.start({
    dataDir,
    workspaceRoot,
    socketPath,
    ...(authToken !== undefined ? { authToken } : {}),
    agent: resolvedAgent.agent,
    ...(resolvedAgent.agents ? { agents: resolvedAgent.agents } : {}),
    ...(resolvedAgent.adapterId ? { agentId: resolvedAgent.adapterId } : {}),
    ...(webStatic !== undefined ? { webStaticDir: path.resolve(webStatic) } : {}),
    ...(webPort !== undefined ? { webPort } : {}),
    ...(host !== undefined ? { webHost: host } : {}),
  })

  const ready = { ready: true as const, ...daemon.info }
  await new Promise<void>((resolve) => {
    let stopping = false
    const shutdown = (): void => {
      if (stopping) return
      stopping = true
      void daemon
        .close()
        .catch(() => {})
        .finally(() => resolve())
    }
    process.once('SIGTERM', shutdown)
    process.once('SIGINT', shutdown)
    if (process.env.INKBRIDGE_EXIT_WITH_STDIN === '1') {
      process.stdin.resume()
      process.stdin.once('end', shutdown)
      process.stdin.once('close', shutdown)
    }
    process.stdout.write(`${JSON.stringify(ready)}\n`)
  })
  return 0
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  if (args.includes('--version')) {
    printVersion()
    return 0
  }
  if (args.includes('--info')) {
    printInfo()
    return 0
  }
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage()
    return 0
  }
  if (args[0] === 'run-prompt') {
    return runPrompt(args.slice(1))
  }
  if (args[0] === 'serve') {
    return runServe(args.slice(1))
  }
  if (args[0] === 'export') {
    return runExport(args.slice(1))
  }
  if (args[0] === 'adapters') {
    return runAdapters(args.slice(1))
  }
  console.error(`Unknown command: ${args[0] ?? ''} (see --help)`)
  return 1
}

const exitCode = await main()
process.exitCode = exitCode
