export const STORAGE_PACKAGE = '@inkbridge/storage'

export type { ContentAddressedBlobStoreOptions } from './blob-store.js'
export { ContentAddressedBlobStore } from './blob-store.js'
export type {
  OpenSqliteOptions,
  SqliteDriver,
  SqliteEngine,
  SqliteParam,
  SqliteStatement,
} from './driver.js'
export { openSqlite } from './driver.js'
export type { Migration, MigrationResult } from './migrations.js'
export { applyMigrations, MIGRATIONS } from './migrations.js'
export type { EncryptedFileSecretStoreOptions } from './secret-store.js'
export { EncryptedFileSecretStore, InMemorySecretStore } from './secret-store.js'
export type { SqliteHostStoreOptions } from './sqlite-store.js'
export { SqliteHostStore } from './sqlite-store.js'
