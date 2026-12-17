import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { validateExportBundle } from '../../apps/server/src/export'
import { type ContractEnv, createContractHost } from '../contract/acp/helpers'

const execFileAsync = promisify(execFile)
const here = path.dirname(fileURLToPath(import.meta.url))
const serverEntry = path.resolve(here, '../../apps/server/dist/main.js')

let env: ContractEnv | undefined
const tempDirs: string[] = []

afterEach(async () => {
  if (env) {
    await env.cleanup()
    env = undefined
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function sha256(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

describe('session export (M1 E2E-7 open format)', () => {
  it('exports events, session/change set metadata and objects with verifiable checksums', async () => {
    env = await createContractHost()
    const started = await env.host.startSession({ title: 'export-demo' })
    const sessionId = started.record.id
    await env.host.prompt(sessionId, 'export me')
    const writePrompt = env.host.prompt(sessionId, '[fs:write]')
    const pending = await env.host.waitForPendingPermission(sessionId)
    await env.host.decidePermission(pending.requestId, 'allow_once')
    await writePrompt

    const outDir = path.join(makeTempDir('inkbridge-export-'), 'bundle')
    const result = await env.host.exportSession(sessionId, outDir)
    expect(result.outDir).toBe(outDir)
    expect(result.manifest.format).toBe('inkbridge.session-export')
    expect(result.manifest.formatVersion).toBe(1)
    expect(result.manifest.sessionId).toBe(sessionId)
    expect(result.manifest.eventCount).toBeGreaterThan(10)

    // Independent parse using only filesystem/crypto/JSON (no Host or SQLite)
    const manifestRaw = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')) as {
      format: string
      formatVersion: number
      appVersion: string
      exportedAt: string
      sessionId: string
      eventCount: number
      lastSeq: number
      files: Record<string, { sha256: string; bytes: number }>
    }
    expect(manifestRaw.format).toBe('inkbridge.session-export')
    expect(Number.isNaN(Date.parse(manifestRaw.exportedAt))).toBe(false)
    for (const [relativePath, entry] of Object.entries(manifestRaw.files)) {
      const bytes = fs.readFileSync(path.join(outDir, relativePath))
      expect(bytes.length).toBe(entry.bytes)
      expect(sha256(bytes)).toBe(entry.sha256)
    }

    const sessionFile = JSON.parse(fs.readFileSync(path.join(outDir, 'session.json'), 'utf8')) as {
      session: { id: string; title?: string; state: string }
      changeSet: {
        files: Array<{ path: string; change: string; currentHash: string | null }>
      } | null
    }
    expect(sessionFile.session).toMatchObject({ id: sessionId, title: 'export-demo' })
    expect(sessionFile.changeSet?.files).toHaveLength(1)
    const fileEntry = sessionFile.changeSet?.files[0]
    expect(fileEntry).toMatchObject({ path: 'src/written.txt', change: 'added' })
    expect(fileEntry?.currentHash).toBeTruthy()

    const eventsFile = Object.keys(manifestRaw.files).find((file) => file.startsWith('events/'))
    expect(eventsFile).toBeDefined()
    const lines = fs
      .readFileSync(path.join(outDir, eventsFile ?? ''), 'utf8')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as { seq: number; type: string; sessionId: string })
    expect(lines).toHaveLength(manifestRaw.eventCount)
    expect(lines.map((event) => event.seq)).toEqual(lines.map((_, i) => i + 1))
    expect(lines.every((event) => event.sessionId === sessionId)).toBe(true)
    expect(lines.at(-1)?.seq).toBe(manifestRaw.lastSeq)
    const online = await env.host.store.readAll(sessionId)
    expect(lines.map((event) => event.seq)).toEqual(online.map((event) => event.seq))
    expect(lines.map((event) => event.type)).toEqual(online.map((event) => event.type))

    // referenced object is included and verifiable
    expect(fileEntry?.currentHash).toBeTruthy()
    const objectKey = `objects/${fileEntry?.currentHash ?? ''}`
    expect(manifestRaw.files[objectKey]).toBeTruthy()
    expect(sha256(fs.readFileSync(path.join(outDir, objectKey)))).toBe(fileEntry?.currentHash)

    // no secrets or access tokens are exported
    const manifestText = fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')
    expect(manifestText).not.toContain('gw-secret')
    expect(manifestText).not.toContain('authToken')

    const validation = validateExportBundle(outDir)
    expect(validation.ok).toBe(true)
    expect(validation.errors).toEqual([])
    expect(validation.events?.length).toBe(online.length)

    // tampering with a file is detected by validation
    const tampered = makeTempDir('inkbridge-export-tamper-')
    fs.cpSync(outDir, tampered, { recursive: true })
    const eventsPath = path.join(tampered, eventsFile ?? '')
    fs.appendFileSync(eventsPath, '{"tampered":true}\n')
    const bad = validateExportBundle(tampered)
    expect(bad.ok).toBe(false)
    expect(bad.errors.some((e) => e.includes('Size mismatch'))).toBe(true)

    // CLI export from the same data directory produces a valid bundle
    const cliOut = path.join(makeTempDir('inkbridge-export-cli-'), 'bundle')
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        serverEntry,
        'export',
        '--data-dir',
        env.dataDir,
        '--session-id',
        sessionId,
        '--out',
        cliOut,
      ],
      { encoding: 'utf8' },
    )
    expect(JSON.parse(stdout)).toMatchObject({
      format: 'inkbridge.session-export',
      sessionId,
    })
    expect(validateExportBundle(cliOut).ok).toBe(true)
  }, 20_000)
})
