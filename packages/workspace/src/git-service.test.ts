import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceGitService } from './git-service'

const tempDirs: string[] = []

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-git-'))
  tempDirs.push(dir)
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'Inkbridge Test'])
  git(['config', 'user.email', 'test@inkbridge.local'])
  git(['config', 'commit.gpgsign', 'false'])
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\n')
  git(['add', 'README.md'])
  git(['commit', '-m', 'chore: initial commit'])
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('WorkspaceGitService', () => {
  it('reports status/diff, stages, commits with session trailer and reads log', async () => {
    const dir = makeRepo()
    const git = new WorkspaceGitService(dir)
    expect(await git.isRepo()).toBe(true)
    const cleanStatus = await git.status()
    expect(cleanStatus.branch).toBe('main')
    expect(cleanStatus.clean).toBe(true)

    fs.writeFileSync(path.join(dir, 'README.md'), '# Demo\nUpdated line\n')
    fs.writeFileSync(path.join(dir, 'new.txt'), 'brand new\n')
    const status = await git.status()
    expect(status.clean).toBe(false)
    expect(status.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'README.md', worktree: 'M' }),
        expect.objectContaining({ path: 'new.txt', index: '?', worktree: '?' }),
      ]),
    )
    const diff = await git.diff()
    expect(diff).toContain('+Updated line')
    const diffReadme = await git.diff({ path: 'README.md' })
    expect(diffReadme).toContain('+Updated line')
    expect(diffReadme).not.toContain('brand new')

    await git.stage(['README.md', 'new.txt'])
    const staged = await git.status()
    expect(staged.files.every((f) => f.index !== ' ' && f.index !== '?')).toBe(true)
    const stagedDiff = await git.diff({ staged: true })
    expect(stagedDiff).toContain('+brand new')

    await git.unstage(['new.txt'])
    const afterUnstage = await git.status()
    expect(afterUnstage.files.find((f) => f.path === 'new.txt')?.index).toBe('?')

    await git.stage()
    const commit = await git.commit('feat: add changes', { sessionId: 'sess-42' })
    expect(commit.hash).toMatch(/^[0-9a-f]{40}$/)
    expect(commit.message).toBe('feat: add changes\n\nInkbridge-Session: sess-42')
    expect(await git.headHash()).toBe(commit.hash)
    expect((await git.status()).clean).toBe(true)

    const rawMessage = execFileSync('git', ['log', '-1', '--format=%B'], {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(rawMessage).toContain('Inkbridge-Session: sess-42')
    const log = await git.log(5)
    expect(log[0]).toMatchObject({ hash: commit.hash, subject: 'feat: add changes' })
    expect(log).toHaveLength(2)
  })

  it('validates inputs and rejects unsafe paths or empty messages', async () => {
    const dir = makeRepo()
    const git = new WorkspaceGitService(dir)
    await expect(git.stage(['../outside.txt'])).rejects.toThrow(/Unsafe relative path/)
    await expect(git.diff({ path: '/etc/passwd' })).rejects.toThrow(/Expected a relative path/)
    await expect(git.commit('   ')).rejects.toThrow(/must not be empty/)

    const nonRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-nogit-'))
    tempDirs.push(nonRepo)
    const noGit = new WorkspaceGitService(nonRepo)
    expect(await noGit.isRepo()).toBe(false)
    expect(await noGit.headHash()).toBeNull()
  })
})
