import path from 'node:path'
import type { PermissionDecision, PermissionPolicy } from '@inkbridge/core'
import { PROTOCOL_VERSION } from '@inkbridge/protocol'
import { type AgentLaunchOptions, HeadlessHost, type HeadlessHostOptions } from './host.js'
import type { WebGatewayInfo } from './web-gateway.js'

export interface HostDaemonOptions {
  dataDir: string
  workspaceRoot: string
  socketPath?: string
  authToken?: string
  agent: AgentLaunchOptions
  agents?: Record<string, AgentLaunchOptions>
  policy?: Omit<Partial<PermissionPolicy>, 'workspaceRoot'>
  sensitivePaths?: string[]
  workspaceId?: string
  agentId?: string
  /** When set, serve the built Web client and bridge WebSocket access on loopback. */
  webStaticDir?: string
  webPort?: number
  webHost?: string
  autoDecideAsk?: PermissionDecision
  clientInfo?: { name: string; version: string }
}

export interface HostDaemonInfo {
  pid: number
  protocolVersion: number
  dataDir: string
  workspaceRoot: string
  socketPath: string
  authToken: string
  web?: WebGatewayInfo
}

export function defaultSocketPath(dataDir: string): string {
  if (process.platform === 'win32') {
    const safe = dataDir.replace(/[^a-zA-Z0-9]/g, '').slice(-24)
    return `\\\\.\\pipe\\inkbridge-${safe}`
  }
  return path.join(dataDir, 'host.sock')
}

/**
 * Long-running Host process used by the Electron desktop shell (and `serve` CLI):
 * opens the HeadlessHost, starts the local IPC access server and optional loopback Web gateway.
 */
export class HostDaemon {
  readonly host: HeadlessHost
  readonly info: HostDaemonInfo
  private closed = false

  private constructor(host: HeadlessHost, info: HostDaemonInfo) {
    this.host = host
    this.info = info
  }

  static async start(options: HostDaemonOptions): Promise<HostDaemon> {
    const socketPath = options.socketPath ?? defaultSocketPath(options.dataDir)
    const hostOptions: HeadlessHostOptions = {
      dataDir: options.dataDir,
      workspaceRoot: options.workspaceRoot,
      agent: options.agent,
      ...(options.agents ? { agents: options.agents } : {}),
      ...(options.policy ? { policy: options.policy } : {}),
      ...(options.sensitivePaths ? { sensitivePaths: options.sensitivePaths } : {}),
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      ...(options.agentId ? { agentId: options.agentId } : {}),
      ...(options.clientInfo ? { clientInfo: options.clientInfo } : {}),
      ...(options.autoDecideAsk ? { autoDecideAsk: options.autoDecideAsk } : {}),
    }
    const host = await HeadlessHost.open(hostOptions)
    try {
      const access = await host.startAccessServer({
        socketPath,
        ...(options.authToken !== undefined ? { authToken: options.authToken } : {}),
      })
      const web = options.webStaticDir
        ? await host.startWebGateway({
            staticDir: options.webStaticDir,
            ...(options.webPort !== undefined ? { port: options.webPort } : {}),
            ...(options.webHost !== undefined ? { host: options.webHost } : {}),
          })
        : undefined
      const info: HostDaemonInfo = {
        pid: process.pid,
        protocolVersion: PROTOCOL_VERSION,
        dataDir: options.dataDir,
        workspaceRoot: options.workspaceRoot,
        socketPath: access.socketPath,
        authToken: access.authToken,
        ...(web ? { web } : {}),
      }
      return new HostDaemon(host, info)
    } catch (error) {
      await host.close().catch(() => {})
      throw error
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.host.close()
  }
}
