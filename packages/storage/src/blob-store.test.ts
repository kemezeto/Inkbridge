import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ContentAddressedBlobStore } from './blob-store'

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-blobs-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('ContentAddressedBlobStore', () => {
  it('stores blobs by sha256, deduplicates and verifies integrity on read', async () => {
    const store = new ContentAddressedBlobStore({ rootDir: makeRoot() })
    const data = new TextEncoder().encode('hello inkbridge')
    const expected = crypto.createHash('sha256').update(data).digest('hex')
    const hash = await store.put(data)
    expect(hash).toBe(expected)
    expect(await store.has(hash)).toBe(true)
    expect(await store.put(data)).toBe(hash)
    expect(new TextDecoder().decode(await store.get(hash))).toBe('hello inkbridge')

    // corrupt the stored file and ensure get() detects it
    const file = path.join(storeRoot(), 'sha256', hash.slice(0, 2), hash)
    fs.writeFileSync(file, 'tampered')
    await expect(store.get(hash)).rejects.toThrow(/integrity check failed/)
    expect(await store.has('not-a-hash')).toBe(false)
    await expect(store.get('not-a-hash')).rejects.toThrow(/Invalid blob hash/)
  })

  it('collects garbage only for old unreferenced blobs', async () => {
    const root = makeRoot()
    const store = new ContentAddressedBlobStore({ rootDir: root, defaultGraceMs: 1000 })
    const referenced = await store.put(new TextEncoder().encode('referenced'))
    const orphan = await store.put(new TextEncoder().encode('orphan'))
    const fresh = await store.put(new TextEncoder().encode('fresh'))
    const old = new Date(Date.now() - 10_000)
    const refFile = path.join(root, 'sha256', referenced.slice(0, 2), referenced)
    const orphanFile = path.join(root, 'sha256', orphan.slice(0, 2), orphan)
    fs.utimesSync(refFile, old, old)
    fs.utimesSync(orphanFile, old, old)

    const result = await store.collectGarbage({
      referenced: new Set([referenced]),
      graceMs: 5000,
      now: Date.now(),
    })
    expect(result.deleted).toEqual([orphan])
    expect(result.kept).toBe(2)
    expect(await store.has(referenced)).toBe(true)
    expect(await store.has(orphan)).toBe(false)
    expect(await store.has(fresh)).toBe(true)
  })
})

// small helper to avoid duplicating path logic in the tamper test
function storeRoot(): string {
  // objectsDir is private; recover root by reading the single temp dir created for this store
  const dirs = tempDirs.filter((dir) => fs.existsSync(path.join(dir, 'sha256')))
  const last = dirs.at(-1)
  if (!last) throw new Error('blob store root not found')
  return last
}
