import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { BlobStore } from '@inkbridge/core'

const HASH_RE = /^[a-f0-9]{64}$/

export interface ContentAddressedBlobStoreOptions {
  rootDir: string
  /** Files younger than this are not deleted by GC even if currently unreferenced. */
  defaultGraceMs?: number
}

/**
 * Filesystem content-addressed object store (ADR-0008):
 * objects live at `<rootDir>/sha256/<first2>/<hash>`, written via temp file + fsync + atomic rename.
 */
export class ContentAddressedBlobStore implements BlobStore {
  private readonly objectsDir: string
  private readonly defaultGraceMs: number

  constructor(options: ContentAddressedBlobStoreOptions) {
    this.objectsDir = path.join(options.rootDir, 'sha256')
    this.defaultGraceMs = options.defaultGraceMs ?? 24 * 60 * 60 * 1000
    fs.mkdirSync(this.objectsDir, { recursive: true })
  }

  private pathFor(hash: string): string {
    if (!HASH_RE.test(hash)) throw new Error(`Invalid blob hash: ${hash}`)
    return path.join(this.objectsDir, hash.slice(0, 2), hash)
  }

  private static sha256(data: Uint8Array): string {
    return crypto.createHash('sha256').update(data).digest('hex')
  }

  async put(data: Uint8Array): Promise<string> {
    const hash = ContentAddressedBlobStore.sha256(data)
    const target = this.pathFor(hash)
    if (fs.existsSync(target)) return hash
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const tempPath = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`
    const fd = fs.openSync(tempPath, 'wx', 0o600)
    try {
      const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
      let offset = 0
      while (offset < buffer.length) {
        offset += fs.writeSync(fd, buffer, offset, buffer.length - offset)
      }
      fs.fsyncSync(fd)
    } catch (error) {
      fs.closeSync(fd)
      try {
        fs.unlinkSync(tempPath)
      } catch {
        // ignore cleanup failures
      }
      throw error
    }
    fs.closeSync(fd)
    fs.renameSync(tempPath, target)
    return hash
  }

  async get(hash: string): Promise<Uint8Array> {
    const target = this.pathFor(hash)
    const data = fs.readFileSync(target)
    const actual = ContentAddressedBlobStore.sha256(data)
    if (actual !== hash) {
      throw new Error(`Blob integrity check failed for ${hash}: got ${actual}`)
    }
    return data
  }

  async has(hash: string): Promise<boolean> {
    try {
      const target = this.pathFor(hash)
      return fs.statSync(target).isFile()
    } catch {
      return false
    }
  }

  async collectGarbage(options: {
    referenced: ReadonlySet<string>
    graceMs?: number
    now?: number
  }): Promise<{ deleted: string[]; kept: number }> {
    const graceMs = options.graceMs ?? this.defaultGraceMs
    const now = options.now ?? Date.now()
    const deleted: string[] = []
    let kept = 0
    if (!fs.existsSync(this.objectsDir)) return { deleted, kept }

    for (const shard of fs.readdirSync(this.objectsDir, { withFileTypes: true })) {
      if (!shard.isDirectory()) continue
      const shardDir = path.join(this.objectsDir, shard.name)
      for (const entry of fs.readdirSync(shardDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        if (!HASH_RE.test(entry.name)) continue
        const filePath = path.join(shardDir, entry.name)
        if (options.referenced.has(entry.name)) {
          kept += 1
          continue
        }
        const stat = fs.statSync(filePath)
        if (now - stat.mtimeMs < graceMs) {
          kept += 1
          continue
        }
        fs.unlinkSync(filePath)
        deleted.push(entry.name)
      }
    }
    return { deleted, kept }
  }
}
