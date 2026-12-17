import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ChangeSetStore, SessionStore } from '@inkbridge/core'
import type { EventEnvelope } from '@inkbridge/protocol'

export const SESSION_EXPORT_FORMAT = 'inkbridge.session-export'
export const SESSION_EXPORT_FORMAT_VERSION = 1

export interface ExportFileEntry {
  sha256: string
  bytes: number
}

export interface SessionExportManifest {
  format: typeof SESSION_EXPORT_FORMAT
  formatVersion: number
  appVersion: string
  exportedAt: string
  sessionId: string
  eventCount: number
  lastSeq: number
  files: Record<string, ExportFileEntry>
}

export interface SessionExportChangeSet {
  id: string
  sessionId: string
  status: string
  baselineRef: string | null
  files: Array<{
    path: string
    change: string
    baselineHash: string | null
    currentHash: string | null
    review: string
  }>
}

export interface SessionExportSessionFile {
  session: {
    id: string
    workspaceId: string
    agentId: string
    state: string
    title?: string
    createdAt: number
    updatedAt: number
    lastSeq: number
  }
  changeSet: SessionExportChangeSet | null
}

export interface ExportSessionOptions {
  /** Host data directory (contains inkbridge.db and objects/sha256/...). */
  dataDir: string
  sessionId: string
  outDir: string
  store: Pick<SessionStore, 'getSession' | 'readAll'> &
    Pick<ChangeSetStore, 'findChangeSetBySession' | 'listChangeSetFiles'>
  appVersion?: string
  now?: () => number
}

export interface SessionExportResult {
  outDir: string
  manifestPath: string
  manifest: SessionExportManifest
}

export interface ExportValidationResult {
  ok: boolean
  errors: string[]
  manifest?: SessionExportManifest
  events?: EventEnvelope[]
  session?: SessionExportSessionFile
}

function sha256Hex(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function objectPath(dataDir: string, hash: string): string {
  return path.join(dataDir, 'objects', 'sha256', hash.slice(0, 2), hash)
}

function writeFileWithEntry(
  outDir: string,
  relativePath: string,
  data: Uint8Array | string,
  files: Record<string, ExportFileEntry>,
): void {
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  const target = path.join(outDir, relativePath)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, bytes)
  files[relativePath] = { sha256: sha256Hex(bytes), bytes: bytes.length }
}

/**
 * Exports one session as an open, self-describing bundle directory (M1 E2E-7):
 *   manifest.json           format/version + SHA-256 checksums of every file
 *   session.json            session metadata + change set metadata (no secrets)
 *   events/<session>.jsonl  append-only event log (one EventEnvelope JSON per line)
 *   objects/<sha256>        content-addressed objects referenced by the change set
 * The bundle does not depend on SQLite or Inkbridge internals to parse.
 */
export async function exportSessionBundle(
  options: ExportSessionOptions,
): Promise<SessionExportResult> {
  const session = await options.store.getSession(options.sessionId)
  if (!session) throw new Error(`Session not found: ${options.sessionId}`)
  const events = await options.store.readAll(options.sessionId)
  const changeSetRecord = await options.store.findChangeSetBySession(options.sessionId)
  let changeSet: SessionExportChangeSet | null = null
  if (changeSetRecord) {
    const files = await options.store.listChangeSetFiles(changeSetRecord.id)
    changeSet = {
      id: changeSetRecord.id,
      sessionId: changeSetRecord.sessionId,
      status: changeSetRecord.status,
      baselineRef: changeSetRecord.baselineRef,
      files: files.map((file) => ({
        path: file.path,
        change: file.change,
        baselineHash: file.baselineHash,
        currentHash: file.currentHash,
        review: file.review,
      })),
    }
  }

  fs.rmSync(options.outDir, { recursive: true, force: true })
  fs.mkdirSync(options.outDir, { recursive: true })
  const files: Record<string, ExportFileEntry> = {}

  const sessionPayload: SessionExportSessionFile = {
    session: {
      id: session.id,
      workspaceId: session.workspaceId,
      agentId: session.agentId,
      state: session.state,
      ...(session.title !== undefined ? { title: session.title } : {}),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      lastSeq: session.lastSeq,
    },
    changeSet,
  }
  writeFileWithEntry(
    options.outDir,
    'session.json',
    `${JSON.stringify(sessionPayload, null, 2)}\n`,
    files,
  )

  const eventsRelative = `events/${session.id.replace(/[^a-zA-Z0-9._-]/g, '_')}.jsonl`
  const eventsJsonl = events.map((event) => JSON.stringify(event)).join('\n')
  writeFileWithEntry(
    options.outDir,
    eventsRelative,
    eventsJsonl.length > 0 ? `${eventsJsonl}\n` : '',
    files,
  )

  if (changeSet) {
    const hashes = new Set<string>()
    for (const file of changeSet.files) {
      if (file.baselineHash) hashes.add(file.baselineHash)
      if (file.currentHash) hashes.add(file.currentHash)
    }
    if (changeSetRecord?.baselineRef) hashes.add(changeSetRecord.baselineRef)
    for (const hash of [...hashes].sort()) {
      if (!/^[a-f0-9]{64}$/.test(hash)) continue
      const source = objectPath(options.dataDir, hash)
      if (!fs.existsSync(source)) continue
      const bytes = fs.readFileSync(source)
      if (sha256Hex(bytes) !== hash) {
        throw new Error(`Object integrity check failed while exporting: ${hash}`)
      }
      writeFileWithEntry(options.outDir, `objects/${hash}`, bytes, files)
    }
  }

  const manifest: SessionExportManifest = {
    format: SESSION_EXPORT_FORMAT,
    formatVersion: SESSION_EXPORT_FORMAT_VERSION,
    appVersion: options.appVersion ?? '0.0.0',
    exportedAt: new Date(options.now ? options.now() : Date.now()).toISOString(),
    sessionId: session.id,
    eventCount: events.length,
    lastSeq: events.at(-1)?.seq ?? 0,
    files,
  }
  const manifestPath = path.join(options.outDir, 'manifest.json')
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
  return { outDir: options.outDir, manifestPath, manifest }
}

/**
 * Validates an exported bundle without using Host/DB code: verifies every checksum,
 * parses session.json and events JSONL, checks seq contiguity, and checks object names.
 */
export function validateExportBundle(outDir: string): ExportValidationResult {
  const errors: string[] = []
  const manifestPath = path.join(outDir, 'manifest.json')
  let manifest: SessionExportManifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SessionExportManifest
  } catch (error) {
    return { ok: false, errors: [`Cannot read manifest.json: ${String(error)}`] }
  }
  if (manifest.format !== SESSION_EXPORT_FORMAT) {
    errors.push(`Unexpected format: ${String(manifest.format)}`)
  }
  if (manifest.formatVersion !== SESSION_EXPORT_FORMAT_VERSION) {
    errors.push(`Unsupported formatVersion: ${String(manifest.formatVersion)}`)
  }
  if (!manifest.files || typeof manifest.files !== 'object') {
    return { ok: false, errors: [...errors, 'manifest.files is missing'] }
  }
  for (const [relativePath, entry] of Object.entries(manifest.files)) {
    if (path.isAbsolute(relativePath) || relativePath.split('/').includes('..')) {
      errors.push(`Unsafe file path in manifest: ${relativePath}`)
      continue
    }
    const fullPath = path.join(outDir, relativePath)
    if (!fs.existsSync(fullPath)) {
      errors.push(`Missing file: ${relativePath}`)
      continue
    }
    const bytes = fs.readFileSync(fullPath)
    if (bytes.length !== entry.bytes) {
      errors.push(`Size mismatch for ${relativePath}: expected ${entry.bytes}, got ${bytes.length}`)
    }
    if (sha256Hex(bytes) !== entry.sha256) {
      errors.push(`Checksum mismatch for ${relativePath}`)
    }
    if (relativePath.startsWith('objects/')) {
      const name = path.basename(relativePath)
      if (sha256Hex(bytes) !== name) errors.push(`Object content hash mismatch for ${relativePath}`)
    }
  }

  let session: SessionExportSessionFile | undefined
  if (manifest.files['session.json']) {
    try {
      session = JSON.parse(
        fs.readFileSync(path.join(outDir, 'session.json'), 'utf8'),
      ) as SessionExportSessionFile
    } catch (error) {
      errors.push(`Cannot parse session.json: ${String(error)}`)
    }
  } else {
    errors.push('session.json is not listed in manifest')
  }

  let events: EventEnvelope[] | undefined
  const eventsEntry = Object.keys(manifest.files).find(
    (file) => file.startsWith('events/') && file.endsWith('.jsonl'),
  )
  if (!eventsEntry) {
    errors.push('events/<session>.jsonl is not listed in manifest')
  } else {
    try {
      const raw = fs.readFileSync(path.join(outDir, eventsEntry), 'utf8')
      const lines = raw.split('\n').filter((line) => line.length > 0)
      events = lines.map((line) => JSON.parse(line) as EventEnvelope)
      if (events.length !== manifest.eventCount) {
        errors.push(
          `Event count mismatch: manifest ${manifest.eventCount}, parsed ${events.length}`,
        )
      }
      for (let index = 0; index < events.length; index += 1) {
        if (events[index]?.seq !== index + 1) {
          errors.push(`Event seq gap at line ${index + 1}`)
          break
        }
      }
      const lastSeq = events.at(-1)?.seq ?? 0
      if (lastSeq !== manifest.lastSeq) {
        errors.push(`lastSeq mismatch: manifest ${manifest.lastSeq}, events ${lastSeq}`)
      }
      for (const event of events) {
        if (event.sessionId !== manifest.sessionId) {
          errors.push(`Event ${event.id} belongs to another session (${event.sessionId})`)
          break
        }
      }
    } catch (error) {
      errors.push(`Cannot parse events JSONL: ${String(error)}`)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    manifest,
    ...(events ? { events } : {}),
    ...(session ? { session } : {}),
  }
}
