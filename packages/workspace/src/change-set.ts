import crypto from 'node:crypto'
import path from 'node:path'
import type {
  BlobStore,
  ChangeSetFileChange,
  ChangeSetFileRecord,
  ChangeSetFileReview,
  ChangeSetRecord,
  ChangeSetStatus,
  ChangeSetStore,
} from '@inkbridge/core'
import { createTwoFilesPatch, diffLines } from 'diff'
import { WorkspaceFileService } from './file-service.js'

export interface ChangeSetFileView {
  path: string
  change: ChangeSetFileChange
  baselineHash: string | null
  currentHash: string | null
  review: ChangeSetFileReview
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangeSetSummary {
  changeSetId: string
  sessionId: string
  status: ChangeSetStatus
  fileCount: number
  additions: number
  deletions: number
  files: ChangeSetFileView[]
}

export interface ChangeSetServiceOptions {
  workspaceRoot: string
  blobs: BlobStore
  store: ChangeSetStore
  files?: WorkspaceFileService
  clock?: () => number
  idGenerator?: () => string
  onUpdated?: (summary: ChangeSetSummary) => void | Promise<void>
}

interface BaselineManifest {
  version: 1
  files: Record<string, string>
}

function sha256(bytes: Uint8Array): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function isBinary(bytes: Uint8Array): boolean {
  return bytes.includes(0)
}

function toText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

function countLines(value: string): number {
  if (value.length === 0) return 0
  const parts = value.split('\n')
  return value.endsWith('\n') ? parts.length - 1 : parts.length
}

function lineStats(
  oldBytes: Uint8Array,
  newBytes: Uint8Array,
): {
  additions: number
  deletions: number
  binary: boolean
} {
  if (isBinary(oldBytes) || isBinary(newBytes)) {
    return { additions: 0, deletions: 0, binary: true }
  }
  let additions = 0
  let deletions = 0
  for (const change of diffLines(toText(oldBytes), toText(newBytes))) {
    const count =
      typeof (change as { count?: unknown }).count === 'number'
        ? (change as { count: number }).count
        : countLines(change.value)
    if (change.added) additions += count
    else if (change.removed) deletions += count
  }
  return { additions, deletions, binary: false }
}

/**
 * Change set service (docs/07 section 3.2, docs/12 E2E-3):
 * - `begin` snapshots the workspace baseline into the content-addressed BlobStore.
 * - `refresh` rescans the workspace and diffs it against the baseline, tracking
 *   added/modified/deleted files and emitting summaries/events through `onUpdated`.
 * - `acceptFile` marks a file accepted; `discardFile` restores the baseline bytes
 *   (or deletes added files) and verifies the restored hash.
 */
export class ChangeSetService {
  readonly workspaceRoot: string
  private readonly blobs: BlobStore
  private readonly store: ChangeSetStore
  private readonly files: WorkspaceFileService
  private readonly clock: () => number
  private readonly idGenerator: () => string
  private readonly onUpdated: ChangeSetServiceOptions['onUpdated']

  constructor(options: ChangeSetServiceOptions) {
    this.workspaceRoot = options.workspaceRoot
    this.blobs = options.blobs
    this.store = options.store
    this.files = options.files ?? new WorkspaceFileService({ workspaceRoot: options.workspaceRoot })
    this.clock = options.clock ?? Date.now
    this.idGenerator = options.idGenerator ?? (() => `cs-${crypto.randomUUID()}`)
    this.onUpdated = options.onUpdated
  }

  async begin(sessionId: string, options: { changeSetId?: string } = {}): Promise<ChangeSetRecord> {
    const now = this.clock()
    const files = await this.scanWorkspace()
    const manifest: BaselineManifest = { version: 1, files }
    const baselineBytes = new TextEncoder().encode(JSON.stringify(manifest))
    const baselineRef = await this.blobs.put(baselineBytes)
    const record: ChangeSetRecord = {
      id: options.changeSetId ?? this.idGenerator(),
      sessionId,
      status: 'open',
      baselineRef,
      createdAt: now,
      updatedAt: now,
    }
    await this.store.createChangeSet(record)
    return record
  }

  async refresh(changeSetId: string): Promise<ChangeSetSummary> {
    const record = await this.getRecord(changeSetId)
    const baseline = await this.loadBaseline(record)
    const current = await this.scanWorkspace()
    const existing = new Map(
      (await this.store.listChangeSetFiles(changeSetId)).map((file) => [file.path, file]),
    )
    const now = this.clock()
    const allPaths = new Set([...Object.keys(baseline), ...Object.keys(current)])
    const changedPaths = new Set<string>()

    for (const filePath of [...allPaths].sort()) {
      const baselineHash = baseline[filePath] ?? null
      const currentHash = current[filePath] ?? null
      if (baselineHash === currentHash) continue
      changedPaths.add(filePath)
      const change: ChangeSetFileChange =
        baselineHash === null ? 'added' : currentHash === null ? 'deleted' : 'modified'
      const previous = existing.get(filePath)
      if (
        previous &&
        previous.change === change &&
        previous.baselineHash === baselineHash &&
        previous.currentHash === currentHash
      ) {
        continue
      }
      await this.store.upsertChangeSetFile({
        changeSetId,
        path: filePath,
        change,
        baselineHash,
        currentHash,
        review: 'pending',
        updatedAt: now,
      })
    }

    for (const previous of existing.values()) {
      if (!changedPaths.has(previous.path)) {
        await this.store.deleteChangeSetFile(changeSetId, previous.path)
      }
    }

    const updatedRecord: ChangeSetRecord = { ...record, updatedAt: now }
    await this.store.updateChangeSetStatus(record.id, record.status, now)
    return this.emitSummary(updatedRecord)
  }

  async getSummary(changeSetId: string): Promise<ChangeSetSummary> {
    const record = await this.getRecord(changeSetId)
    return this.buildSummary(record)
  }

  async getDiff(changeSetId: string, filePath: string): Promise<string> {
    await this.getRecord(changeSetId)
    const record = await this.findFileRecord(changeSetId, filePath)
    const baseline = await this.loadBaseline(await this.getRecord(changeSetId))
    const baselineHash = record.baselineHash ?? baseline[filePath] ?? null
    const currentHash = record.currentHash
    const oldBytes = baselineHash ? await this.blobs.get(baselineHash) : new Uint8Array()
    const newBytes = currentHash ? await this.blobs.get(currentHash) : new Uint8Array()
    if (isBinary(oldBytes) || isBinary(newBytes)) {
      return `Binary files a/${filePath} and b/${filePath} differ\n`
    }
    return createTwoFilesPatch(
      baselineHash ? `a/${filePath}` : '/dev/null',
      currentHash ? `b/${filePath}` : '/dev/null',
      toText(oldBytes),
      toText(newBytes),
      '',
      '',
      { context: 3 },
    )
  }

  async acceptFile(changeSetId: string, filePath: string): Promise<ChangeSetSummary> {
    const record = await this.getRecord(changeSetId)
    const file = await this.findFileRecord(changeSetId, filePath)
    const now = this.clock()
    if (file.review !== 'accepted') {
      await this.store.updateChangeSetFileReview(
        changeSetId,
        filePath,
        'accepted',
        file.currentHash,
        now,
      )
    }
    await this.store.updateChangeSetStatus(record.id, record.status, now)
    return this.emitSummary({ ...record, updatedAt: now })
  }

  async discardFile(changeSetId: string, filePath: string): Promise<ChangeSetSummary> {
    const record = await this.getRecord(changeSetId)
    const file = await this.findFileRecord(changeSetId, filePath)
    const baseline = await this.loadBaseline(record)
    const baselineHash = file.baselineHash ?? baseline[filePath] ?? null
    const now = this.clock()

    if (baselineHash !== null) {
      const baselineBytes = await this.blobs.get(baselineHash)
      await this.files.writeBytes(filePath, baselineBytes)
      const restored = this.files.readWorkspaceFile(filePath)
      if (sha256(restored) !== baselineHash) {
        throw new Error(`Discard verification failed for ${filePath}`)
      }
    } else {
      await this.files.deleteFile(filePath)
    }

    await this.store.updateChangeSetFileReview(
      changeSetId,
      filePath,
      'discarded',
      baselineHash,
      now,
    )
    await this.store.updateChangeSetStatus(record.id, record.status, now)
    return this.emitSummary({ ...record, updatedAt: now })
  }

  /** Restores every non-discarded changed file to the baseline (or deletes added files). */
  async discardAll(changeSetId: string): Promise<ChangeSetSummary> {
    const files = await this.store.listChangeSetFiles(changeSetId)
    let summary = await this.getSummary(changeSetId)
    for (const file of files) {
      if (file.review === 'discarded') continue
      summary = await this.discardFile(changeSetId, file.path)
    }
    return summary
  }

  async getChangeSet(changeSetId: string): Promise<ChangeSetRecord | null> {
    return this.store.getChangeSet(changeSetId)
  }

  async findBySession(sessionId: string): Promise<ChangeSetRecord | null> {
    return this.store.findChangeSetBySession(sessionId)
  }

  private async scanWorkspace(): Promise<Record<string, string>> {
    const relativePaths = await this.files.scanFiles()
    const result: Record<string, string> = {}
    for (const relativePath of relativePaths) {
      const bytes = this.files.readWorkspaceFile(relativePath)
      result[relativePath] = await this.blobs.put(bytes)
    }
    return result
  }

  private async loadBaseline(record: ChangeSetRecord): Promise<Record<string, string>> {
    if (!record.baselineRef) throw new Error(`Change set ${record.id} has no baseline`)
    const bytes = await this.blobs.get(record.baselineRef)
    const manifest = JSON.parse(toText(bytes)) as BaselineManifest
    if (manifest.version !== 1) throw new Error(`Unsupported baseline manifest version`)
    return manifest.files
  }

  private async getRecord(changeSetId: string): Promise<ChangeSetRecord> {
    const record = await this.store.getChangeSet(changeSetId)
    if (!record) throw new Error(`Change set not found: ${changeSetId}`)
    return record
  }

  private async findFileRecord(
    changeSetId: string,
    filePath: string,
  ): Promise<ChangeSetFileRecord> {
    const normalized = filePath.split(path.sep).join('/')
    const files = await this.store.listChangeSetFiles(changeSetId)
    const found = files.find((file) => file.path === normalized)
    if (!found) throw new Error(`File is not part of change set ${changeSetId}: ${filePath}`)
    return found
  }

  private async buildSummary(record: ChangeSetRecord): Promise<ChangeSetSummary> {
    const records = await this.store.listChangeSetFiles(record.id)
    const views: ChangeSetFileView[] = []
    let additions = 0
    let deletions = 0
    for (const file of records) {
      const oldBytes = file.baselineHash
        ? await this.blobs.get(file.baselineHash)
        : new Uint8Array()
      const newBytes = file.currentHash ? await this.blobs.get(file.currentHash) : new Uint8Array()
      const stats = lineStats(oldBytes, newBytes)
      additions += stats.additions
      deletions += stats.deletions
      views.push({
        path: file.path,
        change: file.change,
        baselineHash: file.baselineHash,
        currentHash: file.currentHash,
        review: file.review,
        additions: stats.additions,
        deletions: stats.deletions,
        binary: stats.binary,
      })
    }
    return {
      changeSetId: record.id,
      sessionId: record.sessionId,
      status: record.status,
      fileCount: views.length,
      additions,
      deletions,
      files: views,
    }
  }

  private async emitSummary(record: ChangeSetRecord): Promise<ChangeSetSummary> {
    const summary = await this.buildSummary(record)
    await this.onUpdated?.(summary)
    return summary
  }
}
