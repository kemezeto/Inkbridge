import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { SecretStore } from '@inkbridge/core'

/** Simple in-memory SecretStore for tests and local development. */
export class InMemorySecretStore implements SecretStore {
  private readonly entries = new Map<string, string>()

  async get(name: string): Promise<string | null> {
    return this.entries.get(name) ?? null
  }

  async set(name: string, value: string): Promise<void> {
    this.entries.set(name, value)
  }

  async delete(name: string): Promise<boolean> {
    return this.entries.delete(name)
  }

  async list(): Promise<string[]> {
    return [...this.entries.keys()].sort()
  }
}

interface VaultFile {
  version: 1
  kdf: {
    algorithm: 'argon2id'
    salt: string
    memoryKiB: number
    passes: number
    parallelism: number
  }
  nonce: string
  ciphertext: string
  tag: string
}

export interface EncryptedFileSecretStoreOptions {
  /** Argon2id memory cost in KiB (default 65536 = 64 MiB). */
  memoryKiB?: number
  passes?: number
  parallelism?: number
}

const AAD = Buffer.from('inkbridge-secret-store:v1', 'utf8')

/**
 * Passphrase-encrypted file vault for headless/non-keychain environments (ADR-0008).
 * Uses Argon2id (Node crypto) + AES-256-GCM. Plaintext never touches disk.
 */
export class EncryptedFileSecretStore implements SecretStore {
  private readonly filePath: string
  private readonly options: Required<EncryptedFileSecretStoreOptions>
  private readonly salt: Buffer
  private key: Buffer | null
  private readonly entries = new Map<string, string>()

  constructor(filePath: string, passphrase: string, options: EncryptedFileSecretStoreOptions = {}) {
    if (passphrase.length === 0) throw new Error('Secret vault passphrase must not be empty')
    this.filePath = filePath
    this.options = {
      memoryKiB: options.memoryKiB ?? 65536,
      passes: options.passes ?? 3,
      parallelism: options.parallelism ?? 1,
    }

    if (fs.existsSync(filePath)) {
      const vault = JSON.parse(fs.readFileSync(filePath, 'utf8')) as VaultFile
      if (vault.version !== 1 || vault.kdf.algorithm !== 'argon2id') {
        throw new Error('Unsupported secret vault format')
      }
      this.salt = Buffer.from(vault.kdf.salt, 'base64')
      this.options = {
        memoryKiB: vault.kdf.memoryKiB,
        passes: vault.kdf.passes,
        parallelism: vault.kdf.parallelism,
      }
      this.key = this.deriveKey(passphrase)
      let plaintext: string
      try {
        plaintext = this.decrypt(vault)
      } catch {
        this.lock()
        throw new Error('Failed to unlock secrets vault: invalid passphrase or corrupted data')
      }
      const parsed = JSON.parse(plaintext) as Record<string, string>
      for (const [name, value] of Object.entries(parsed)) this.entries.set(name, value)
    } else {
      this.salt = crypto.randomBytes(16)
      this.key = this.deriveKey(passphrase)
    }
  }

  private deriveKey(passphrase: string): Buffer {
    return crypto.argon2Sync('argon2id', {
      message: Buffer.from(passphrase, 'utf8'),
      nonce: this.salt,
      parallelism: this.options.parallelism,
      tagLength: 32,
      memory: this.options.memoryKiB,
      passes: this.options.passes,
    })
  }

  private requireKey(): Buffer {
    if (!this.key) throw new Error('Secret vault is locked')
    return this.key
  }

  private encrypt(
    plaintext: string,
    key: Buffer,
  ): { nonce: string; ciphertext: string; tag: string } {
    const nonce = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce)
    cipher.setAAD(AAD)
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: tag.toString('base64'),
    }
  }

  private decrypt(vault: VaultFile): string {
    const key = this.requireKey()
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(vault.nonce, 'base64'))
    decipher.setAAD(AAD)
    decipher.setAuthTag(Buffer.from(vault.tag, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(vault.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  }

  private persist(): void {
    const key = this.requireKey()
    const plaintext = JSON.stringify(Object.fromEntries(this.entries))
    const encrypted = this.encrypt(plaintext, key)
    const vault: VaultFile = {
      version: 1,
      kdf: {
        algorithm: 'argon2id',
        salt: this.salt.toString('base64'),
        memoryKiB: this.options.memoryKiB,
        passes: this.options.passes,
        parallelism: this.options.parallelism,
      },
      ...encrypted,
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 })
    const tempPath = `${this.filePath}.tmp-${process.pid}-${crypto.randomUUID()}`
    const fd = fs.openSync(tempPath, 'wx', 0o600)
    try {
      fs.writeSync(fd, JSON.stringify(vault))
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tempPath, this.filePath)
    fs.chmodSync(this.filePath, 0o600)
  }

  async get(name: string): Promise<string | null> {
    this.requireKey()
    return this.entries.get(name) ?? null
  }

  async set(name: string, value: string): Promise<void> {
    this.requireKey()
    this.entries.set(name, value)
    this.persist()
  }

  async delete(name: string): Promise<boolean> {
    this.requireKey()
    const deleted = this.entries.delete(name)
    if (deleted) this.persist()
    return deleted
  }

  async list(): Promise<string[]> {
    this.requireKey()
    return [...this.entries.keys()].sort()
  }

  lock(): void {
    if (this.key) {
      this.key.fill(0)
      this.key = null
    }
    this.entries.clear()
  }
}
