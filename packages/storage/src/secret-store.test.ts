import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EncryptedFileSecretStore, InMemorySecretStore } from './secret-store'

const tempDirs: string[] = []

function makeVaultPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-vault-'))
  tempDirs.push(dir)
  return path.join(dir, 'secrets.vault.json')
}

const fastOptions = { memoryKiB: 4096, passes: 2, parallelism: 1 }

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('InMemorySecretStore', () => {
  it('supports get/set/delete/list', async () => {
    const store = new InMemorySecretStore()
    expect(await store.get('missing')).toBeNull()
    await store.set('b', '2')
    await store.set('a', '1')
    expect(await store.list()).toEqual(['a', 'b'])
    expect(await store.delete('a')).toBe(true)
    expect(await store.delete('a')).toBe(false)
    expect(await store.get('b')).toBe('2')
  })
})

describe('EncryptedFileSecretStore', () => {
  it('encrypts contents, persists across reopen and rejects wrong passphrases', async () => {
    const filePath = makeVaultPath()
    const store = new EncryptedFileSecretStore(filePath, 'correct horse battery', fastOptions)
    await store.set('ssh-passphrase', 'super-secret-value')
    await store.set('api-token', 'token-123')
    expect(await store.list()).toEqual(['api-token', 'ssh-passphrase'])

    const raw = fs.readFileSync(filePath, 'utf8')
    expect(raw).not.toContain('super-secret-value')
    expect(raw).not.toContain('token-123')
    expect(raw).toContain('"algorithm":"argon2id"')
    if (process.platform !== 'win32') {
      expect(fs.statSync(filePath).mode & 0o077).toBe(0)
    }

    const reopened = new EncryptedFileSecretStore(filePath, 'correct horse battery', fastOptions)
    expect(await reopened.get('ssh-passphrase')).toBe('super-secret-value')
    expect(await reopened.get('missing')).toBeNull()

    expect(() => new EncryptedFileSecretStore(filePath, 'wrong passphrase', fastOptions)).toThrow(
      /invalid passphrase or corrupted data/,
    )

    await reopened.delete('api-token')
    reopened.lock()
    await expect(reopened.get('ssh-passphrase')).rejects.toThrow(/locked/)
    const afterDelete = new EncryptedFileSecretStore(filePath, 'correct horse battery', fastOptions)
    expect(await afterDelete.list()).toEqual(['ssh-passphrase'])
    afterDelete.lock()
  })

  it('rejects empty passphrases and tampered files', async () => {
    expect(() => new EncryptedFileSecretStore(makeVaultPath(), '', fastOptions)).toThrow()
    const filePath = makeVaultPath()
    const store = new EncryptedFileSecretStore(filePath, 'passphrase', fastOptions)
    await store.set('k', 'v')
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { ciphertext: string }
    raw.ciphertext = Buffer.from('tampered').toString('base64')
    fs.writeFileSync(filePath, JSON.stringify(raw))
    expect(() => new EncryptedFileSecretStore(filePath, 'passphrase', fastOptions)).toThrow(
      /invalid passphrase or corrupted data/,
    )
  })
})
