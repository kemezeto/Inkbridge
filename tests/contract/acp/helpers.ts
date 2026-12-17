import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PermissionPolicy } from '@inkbridge/core'
import { type HeadlessHost, HeadlessHost as Host } from '@inkbridge/server'

const here = path.dirname(fileURLToPath(import.meta.url))
export const repoRoot = path.resolve(here, '../../..')
export const testAgentPath = path.join(repoRoot, 'packages/testkit/dist/acp-test-agent.js')

export const SENSITIVE_PATH = '/home/dev/.ssh/id_rsa'

export interface ContractEnv {
  host: HeadlessHost
  dir: string
  workspaceRoot: string
  dataDir: string
  cleanup: () => Promise<void>
}

export interface ContractHostOptions {
  policy?: Omit<Partial<PermissionPolicy>, 'workspaceRoot'>
  agent?: { command: string; args?: string[]; env?: Record<string, string> }
  autoDecideAsk?: 'allow_once' | 'reject_once' | 'reject_always' | 'cancelled'
}

export async function createContractHost(options: ContractHostOptions = {}): Promise<ContractEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-contract-'))
  const rawWorkspaceRoot = path.join(dir, 'workspace')
  const rawDataDir = path.join(dir, 'data')
  fs.mkdirSync(path.join(rawWorkspaceRoot, 'src'), { recursive: true })
  fs.mkdirSync(rawDataDir, { recursive: true })
  fs.writeFileSync(path.join(rawWorkspaceRoot, 'src', 'existing.txt'), 'hello-existing\n')
  // Use canonical paths so assertions match on macOS where /var -> /private/var.
  const workspaceRoot = fs.realpathSync(rawWorkspaceRoot)
  const dataDir = fs.realpathSync(rawDataDir)

  const host = await Host.open({
    dataDir,
    workspaceRoot,
    sensitivePaths: ['/home/dev/.ssh', dataDir],
    agent: options.agent ?? {
      command: process.execPath,
      args: [testAgentPath],
      env: { INKBRIDGE_TEST_SENSITIVE_PATH: SENSITIVE_PATH },
    },
    ...(options.policy ? { policy: options.policy } : {}),
    ...(options.autoDecideAsk ? { autoDecideAsk: options.autoDecideAsk } : {}),
  })

  return {
    host,
    dir,
    workspaceRoot,
    dataDir,
    cleanup: async () => {
      try {
        await host.close()
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitFor<T>(
  probe: () => Promise<T | null | undefined | false>,
  description: string,
  timeoutMs = 5000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      const value = await probe()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await sleep(10)
  }
  throw new Error(
    `Timed out waiting for ${description}${lastError ? ` (${String(lastError)})` : ''}`,
  )
}

export async function waitForEvent(
  host: HeadlessHost,
  sessionId: string,
  predicate: (event: { type: string; payload: unknown }) => boolean,
  timeoutMs = 5000,
) {
  return waitFor(
    async () => {
      const events = await host.store.readAll(sessionId)
      const found = events.find((event) => predicate(event))
      return found ?? null
    },
    'matching event',
    timeoutMs,
  )
}

export function assertSeqContiguous(seqs: number[]): void {
  for (let index = 0; index < seqs.length; index += 1) {
    if (seqs[index] !== index + 1) {
      throw new Error(`seq gap at index ${index}: got ${seqs[index]}, expected ${index + 1}`)
    }
  }
}
