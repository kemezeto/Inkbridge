import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFileService } from './file-service'

const tempDirs: string[] = []

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-fs-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('WorkspaceFileService', () => {
  it('lists, reads, writes, deletes and scans workspace files while skipping ignored dirs', async () => {
    const root = makeWorkspace()
    fs.mkdirSync(path.join(root, 'src'))
    fs.mkdirSync(path.join(root, '.git'))
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(root, 'src', 'hello.txt'), 'hello\n')
    fs.writeFileSync(path.join(root, '.git', 'config'), 'ignored')
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'ignored')

    const files = new WorkspaceFileService({ workspaceRoot: root })
    const top = await files.list('.')
    expect(top.map((entry) => entry.path)).toEqual(['src'])

    const src = await files.list('src')
    expect(src).toEqual([{ path: 'src/hello.txt', type: 'file', size: 6 }])
    expect(await files.readText('src/hello.txt')).toBe('hello\n')
    expect(await files.exists('src/hello.txt')).toBe(true)
    expect(await files.exists('src/missing.txt')).toBe(false)

    await files.writeText('src/nested/new.txt', 'written')
    expect(await files.readText('src/nested/new.txt')).toBe('written')

    const scanned = await files.scanFiles()
    expect(scanned).toEqual(['src/hello.txt', 'src/nested/new.txt'])

    await files.deleteFile('src/nested/new.txt')
    expect(await files.exists('src/nested/new.txt')).toBe(false)
    await files.deleteFile('src/nested/new.txt')
  })

  it('rejects workspace escapes, traversal and symlinks pointing outside', async () => {
    const root = makeWorkspace()
    const outside = makeWorkspace()
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    fs.writeFileSync(path.join(root, 'inside.txt'), 'ok')
    fs.symlinkSync(outside, path.join(root, 'escape-dir'))
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'escape-file.txt'))

    const files = new WorkspaceFileService({ workspaceRoot: root })
    expect(files.resolve('inside.txt').relative).toBe('inside.txt')
    expect(() => files.resolve('../outside.txt')).toThrow(/escapes workspace root/)
    expect(() => files.resolve(path.join(outside, 'secret.txt'))).toThrow(/escapes workspace root/)
    expect(() => files.resolve('escape-dir/secret.txt')).toThrow(/escapes workspace root/)
    await expect(files.readText('escape-file.txt')).rejects.toThrow(/escapes workspace root/)
    await expect(files.writeText('escape-dir/new.txt', 'x')).rejects.toThrow(
      /escapes workspace root/,
    )
    expect(() => files.resolve('missing.txt')).toThrow(/does not exist/)
    expect(files.resolve('new-dir/new.txt', { allowMissing: true }).relative).toBe(
      'new-dir/new.txt',
    )
  })
})
