import fs from 'node:fs'
import path from 'node:path'
import type {
  AcpClientBridge,
  AcpFsBridge,
  AcpPermissionResult,
  AcpTerminalBridge,
  AcpTerminalCreateInput,
} from '@inkbridge/agent-runtime'
import type { PermissionBroker } from '@inkbridge/core'
import {
  type ChangeSetService,
  type CommandRunHandle,
  type CommandRunner,
  resolveExternalPath,
  type WorkspaceFileService,
} from '@inkbridge/workspace'

export interface WorkspaceBridgeOptions {
  workspaceRoot: string
  hostSessionId: string
  broker: PermissionBroker
  files: WorkspaceFileService
  changeSets: ChangeSetService
  changeSetId: string
  commandRunner: CommandRunner
}

function isAllowed(resolution: AcpPermissionResult): boolean {
  return resolution.decision === 'allow_once' || resolution.decision === 'allow_session'
}

function tryWorkspaceRelative(files: WorkspaceFileService, realPath: string): string | null {
  try {
    return files.resolve(realPath, { allowMissing: true }).relative
  } catch {
    return null
  }
}

function createFsBridge(options: WorkspaceBridgeOptions): AcpFsBridge {
  const { workspaceRoot, hostSessionId, broker, files, changeSets, changeSetId } = options
  return {
    async readTextFile(filePath, readOptions) {
      // Resolve symlinks first, then let the permission policy decide (sensitive hard-deny,
      // outside-workspace ask, workspace read auto-allow).
      const resolved = resolveExternalPath(workspaceRoot, filePath)
      const resolution = await broker.request(hostSessionId, {
        policyRequest: { kind: 'file.read', path: resolved.real, cwd: workspaceRoot },
        title: `Read file ${resolved.real}`,
        description: resolved.real,
        subject: { type: 'file', path: resolved.real, description: 'read file' },
      })
      if (!isAllowed(resolution)) {
        throw new Error(`Permission denied (${resolution.policyBasis})`)
      }
      const relative = tryWorkspaceRelative(files, resolved.real)
      let content: string
      if (relative !== null) {
        content = await files.readText(relative)
      } else {
        const stat = fs.statSync(resolved.real)
        if (stat.size > 5 * 1024 * 1024) throw new Error('File too large to read as text')
        content = fs.readFileSync(resolved.real, 'utf8')
      }
      if (readOptions?.line !== undefined || readOptions?.limit !== undefined) {
        const lines = content.split('\n')
        const start = Math.max(0, (readOptions.line ?? 1) - 1)
        const end = readOptions.limit !== undefined ? start + readOptions.limit : lines.length
        return { content: lines.slice(start, end).join('\n') }
      }
      return { content }
    },
    async writeTextFile(filePath, content) {
      const resolved = resolveExternalPath(workspaceRoot, filePath, { allowMissing: true })
      const resolution = await broker.request(hostSessionId, {
        policyRequest: { kind: 'file.write', path: resolved.real, cwd: workspaceRoot },
        title: `Write file ${resolved.real}`,
        description: resolved.real,
        subject: { type: 'file', path: resolved.real, description: 'write file' },
      })
      if (!isAllowed(resolution)) {
        throw new Error(`Permission denied (${resolution.policyBasis})`)
      }
      const relative = tryWorkspaceRelative(files, resolved.real)
      if (relative !== null && relative !== '.') {
        await files.writeText(relative, content)
        await changeSets.refresh(changeSetId)
      } else {
        // Explicitly approved outside-workspace write (outside changes are not part of the
        // workspace baseline change set).
        fs.mkdirSync(path.dirname(resolved.real), { recursive: true })
        fs.writeFileSync(resolved.real, content, 'utf8')
      }
    },
  }
}

interface TerminalEntry {
  handle: CommandRunHandle
  record: {
    exitCode: number | null
    signal: string | null
  } | null
}

function createTerminalBridge(options: WorkspaceBridgeOptions): AcpTerminalBridge {
  const { workspaceRoot, hostSessionId, broker, changeSets, changeSetId, commandRunner } = options
  const terminals = new Map<string, TerminalEntry>()
  let counter = 0

  return {
    async create(input: AcpTerminalCreateInput) {
      let cwd = workspaceRoot
      if (input.cwd) {
        try {
          cwd = resolveExternalPath(workspaceRoot, input.cwd).real
        } catch {
          cwd = workspaceRoot
        }
      }
      const commandLine = [input.command, ...(input.args ?? [])].join(' ')
      const resolution = await broker.request(hostSessionId, {
        policyRequest: { kind: 'command.execute', command: commandLine, cwd },
        title: `Run command: ${commandLine}`,
        description: `${commandLine}  (cwd: ${cwd})`,
        subject: { type: 'command', command: commandLine, cwd },
      })
      if (!isAllowed(resolution)) {
        throw new Error(`Permission denied (${resolution.policyBasis})`)
      }
      const handle = commandRunner.run({
        command: input.command,
        ...(input.args ? { args: input.args } : {}),
        cwd,
        ...(input.env ? { env: input.env } : {}),
        ...(input.outputByteLimit !== undefined ? { outputByteLimit: input.outputByteLimit } : {}),
      })
      counter += 1
      const terminalId = `ws-term-${counter}`
      const entry: TerminalEntry = { handle, record: null }
      terminals.set(terminalId, entry)
      return { terminalId }
    },

    async output(terminalId: string) {
      const entry = terminals.get(terminalId)
      if (!entry) throw new Error(`Unknown terminal: ${terminalId}`)
      const exitStatus = entry.record
        ? { exitCode: entry.record.exitCode, signal: entry.record.signal }
        : null
      return {
        output: entry.handle.output(),
        truncated: entry.handle.isTruncated(),
        ...(exitStatus !== null ? { exitStatus } : {}),
      }
    },

    async waitForExit(terminalId: string) {
      const entry = terminals.get(terminalId)
      if (!entry) throw new Error(`Unknown terminal: ${terminalId}`)
      const rec = await entry.handle.waitForExit()
      entry.record = { exitCode: rec.exitCode, signal: rec.signal }
      await changeSets.refresh(changeSetId)
      return { exitCode: rec.exitCode, signal: rec.signal }
    },

    async kill(terminalId: string) {
      terminals.get(terminalId)?.handle.kill('SIGTERM')
    },

    async release(terminalId: string) {
      const entry = terminals.get(terminalId)
      if (!entry) return
      if (!entry.record) entry.handle.kill('SIGTERM')
      terminals.delete(terminalId)
    },
  }
}

/**
 * ACP client bridge backed by Inc 3 workspace services:
 * - fs methods resolve symlinks, go through PermissionBroker, and refresh the change set;
 *   explicit outside-workspace approvals are performed directly (not part of the baseline).
 * - terminal methods run approved commands via CommandRunner and refresh the change set on exit.
 */
export function createWorkspaceBridge(options: WorkspaceBridgeOptions): AcpClientBridge {
  return {
    fs: createFsBridge(options),
    terminal: createTerminalBridge(options),
  }
}
