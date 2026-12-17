import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  BlobStore,
  ChangeSetFileRecord,
  ChangeSetRecord,
  ChangeSetStatus,
  ChangeSetStore,
} from '@inkbridge/core'
import { afterEach, describe, expect, it } from 'vitest'
import { ChangeSetService, type ChangeSetSummary } from './change-set'

const tempDirs: string[] = []

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-cs-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

class FakeBlobStore implements BlobStore {
  private readonly blobs = new Map<string, Uint8Array>()

  async put(data: Uint8Array): Promise<string> {
    const hash = crypto.createHash('sha256').update(data).digest('hex')
    this.blobs.set(hash, new Uint8Array(data))
    return hash
  }

  async get(hash: string): Promise<Uint8Array> {
    const data = this.blobs.get(hash)
    if (!data) throw new Error(`missing blob ${hash}`)
    return new Uint8Array(data)
  }

  async has(hash: string): Promise<boolean> {
    return this.blobs.has(hash)
  }

  async collectGarbage(): Promise<{ deleted: string[]; kept: number }> {
    return { deleted: [], kept: this.blobs.size }
  }
}

class FakeChangeSetStore implements ChangeSetStore {
  readonly changeSets = new Map<string, ChangeSetRecord>()
  readonly files = new Map<string, Map<string, ChangeSetFileRecord>>()

  async createChangeSet(record: ChangeSetRecord): Promise<void> {
    this.changeSets.set(record.id, { ...record })
    this.files.set(record.id, new Map())
  }

  async getChangeSet(id: string): Promise<ChangeSetRecord | null> {
    const record = this.changeSets.get(id)
    return record ? { ...record } : null
  }

  async findChangeSetBySession(sessionId: string): Promise<ChangeSetRecord | null> {
    const matches = [...this.changeSets.values()].filter((r) => r.sessionId === sessionId)
    return matches.at(-1) ?? null
  }

  async updateChangeSetStatus(id: string, status: ChangeSetStatus, updatedAt: number) {
    const record = this.changeSets.get(id)
    if (record) this.changeSets.set(id, { ...record, status, updatedAt })
  }

  async listChangeSetFiles(changeSetId: string): Promise<ChangeSetFileRecord[]> {
    const map = this.files.get(changeSetId)
    return map
      ? [...map.values()].map((f) => ({ ...f })).sort((a, b) => a.path.localeCompare(b.path))
      : []
  }

  async upsertChangeSetFile(record: ChangeSetFileRecord): Promise<void> {
    const map = this.files.get(record.changeSetId) ?? new Map<string, ChangeSetFileRecord>()
    map.set(record.path, { ...record })
    this.files.set(record.changeSetId, map)
  }

  async deleteChangeSetFile(changeSetId: string, filePath: string): Promise<void> {
    this.files.get(changeSetId)?.delete(filePath)
  }

  async updateChangeSetFileReview(
    changeSetId: string,
    filePath: string,
    review: ChangeSetFileRecord['review'],
    currentHash: string | null,
    updatedAt: number,
  ): Promise<void> {
    const map = this.files.get(changeSetId)
    const existing = map?.get(filePath)
    if (existing) map?.set(filePath, { ...existing, review, currentHash, updatedAt })
  }
}

describe('ChangeSetService', () => {
  it('tracks modified/added/deleted files, diffs, accept and discard with byte-identical restore', async () => {
    const root = makeWorkspace()
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'line1\nline2\n')
    fs.writeFileSync(path.join(root, 'c.txt'), 'keep\n')
    fs.writeFileSync(path.join(root, '.git'), 'ignored') // file named .git is outside scan dirs? scan includes files; use directory ignore check separately

    const blobs = new FakeBlobStore()
    const store = new FakeChangeSetStore()
    const updates: ChangeSetSummary[] = []
    const service = new ChangeSetService({
      workspaceRoot: root,
      blobs,
      store,
      idGenerator: () => 'cs-1',
      clock: () => 1000,
      onUpdated: (summary) => {
        updates.push(summary)
      },
    })
    fs.rmSync(path.join(root, '.git'))
    const record = await service.begin('s1')
    expect(record).toMatchObject({ id: 'cs-1', sessionId: 's1', status: 'open' })

    // modify a, add b, delete c
    fs.writeFileSync(path.join(root, 'src', 'a.txt'), 'line1\nCHANGED\nline3\n')
    fs.writeFileSync(path.join(root, 'b.txt'), 'new file\n')
    fs.rmSync(path.join(root, 'c.txt'))

    const summary = await service.refresh(record.id)
    expect(summary.fileCount).toBe(3)
    expect(summary.files.map((f) => [f.path, f.change, f.review])).toEqual([
      ['b.txt', 'added', 'pending'],
      ['c.txt', 'deleted', 'pending'],
      ['src/a.txt', 'modified', 'pending'],
    ])
    expect(summary.additions).toBe(3)
    expect(summary.deletions).toBe(2)
    expect(updates).toHaveLength(1)

    const diffA = await service.getDiff(record.id, 'src/a.txt')
    expect(diffA).toContain('-line2')
    expect(diffA).toContain('+CHANGED')
    expect(diffA).toContain('+line3')
    const diffB = await service.getDiff(record.id, 'b.txt')
    expect(diffB).toContain('+new file')

    const accepted = await service.acceptFile(record.id, 'src/a.txt')
    expect(accepted.files.find((f) => f.path === 'src/a.txt')?.review).toBe('accepted')

    const afterDiscardB = await service.discardFile(record.id, 'b.txt')
    expect(fs.existsSync(path.join(root, 'b.txt'))).toBe(false)
    expect(afterDiscardB.files.find((f) => f.path === 'b.txt')?.review).toBe('discarded')

    const deletedBaselineHash = summary.files.find((f) => f.path === 'c.txt')?.baselineHash
    await service.discardFile(record.id, 'c.txt')
    expect(fs.readFileSync(path.join(root, 'c.txt'), 'utf8')).toBe('keep\n')
    expect(
      crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(root, 'c.txt')))
        .digest('hex'),
    ).toBe(deletedBaselineHash)

    const originalA = summary.files.find((f) => f.path === 'src/a.txt')?.baselineHash
    await service.discardFile(record.id, 'src/a.txt')
    expect(fs.readFileSync(path.join(root, 'src', 'a.txt'), 'utf8')).toBe('line1\nline2\n')
    expect(
      crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(root, 'src', 'a.txt')))
        .digest('hex'),
    ).toBe(originalA)

    // after restoring everything to baseline, refresh drops all entries
    const clean = await service.refresh(record.id)
    expect(clean.fileCount).toBe(0)
  })

  it('marks binary changes and supports discardAll', async () => {
    const root = makeWorkspace()
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]))
    const service = new ChangeSetService({
      workspaceRoot: root,
      blobs: new FakeBlobStore(),
      store: new FakeChangeSetStore(),
    })
    const record = await service.begin('s1')
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 9, 9]))
    fs.writeFileSync(path.join(root, 'extra.txt'), 'extra\n')
    const summary = await service.refresh(record.id)
    const bin = summary.files.find((f) => f.path === 'bin.dat')
    expect(bin).toMatchObject({ change: 'modified', binary: true, additions: 0, deletions: 0 })
    expect(await service.getDiff(record.id, 'bin.dat')).toContain('Binary files')
    const after = await service.discardAll(record.id)
    expect(after.files.every((f) => f.review === 'discarded')).toBe(true)
    expect(fs.existsSync(path.join(root, 'extra.txt'))).toBe(false)
    expect([...fs.readFileSync(path.join(root, 'bin.dat'))]).toEqual([0, 1, 2, 3])
  })
})
