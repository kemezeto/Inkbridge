import { createRequire } from 'node:module'
import type { SQLInputValue } from 'node:sqlite'
import { DatabaseSync } from 'node:sqlite'

export type SqliteParam = string | number | bigint | null | Uint8Array

export interface SqliteStatement {
  run(...params: SqliteParam[]): void
  get<T = unknown>(...params: SqliteParam[]): T | undefined
  all<T = unknown>(...params: SqliteParam[]): T[]
}

export interface SqliteDriver {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  /** Runs fn inside BEGIN IMMEDIATE ... COMMIT; rolls back on throw. Not re-entrant. */
  transaction<T>(fn: () => T): T
  close(): void
  integrityCheck(): string
}

export type SqliteEngine = 'node' | 'better'

export interface OpenSqliteOptions {
  engine?: SqliteEngine
  synchronous?: 'FULL' | 'NORMAL' | 'OFF'
  busyTimeoutMs?: number
  walAutocheckpoint?: number
}

function applyPragmas(driver: Pick<SqliteDriver, 'exec'>, options: OpenSqliteOptions): void {
  driver.exec('PRAGMA journal_mode = WAL')
  driver.exec(`PRAGMA synchronous = ${options.synchronous ?? 'FULL'}`)
  driver.exec('PRAGMA foreign_keys = ON')
  driver.exec(`PRAGMA busy_timeout = ${options.busyTimeoutMs ?? 5000}`)
  driver.exec(`PRAGMA wal_autocheckpoint = ${options.walAutocheckpoint ?? 1000}`)
}

function makeTransactionalDriver(base: {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
  integrityCheck(): string
}): SqliteDriver {
  let inTransaction = false
  return {
    exec: base.exec,
    prepare: base.prepare,
    close: base.close,
    integrityCheck: base.integrityCheck,
    transaction<T>(fn: () => T): T {
      if (inTransaction) throw new Error('Nested SQLite transactions are not supported')
      inTransaction = true
      base.exec('BEGIN IMMEDIATE')
      try {
        const result = fn()
        base.exec('COMMIT')
        return result
      } catch (error) {
        try {
          base.exec('ROLLBACK')
        } catch {
          // ignore rollback errors; original error is more important
        }
        throw error
      } finally {
        inTransaction = false
      }
    },
  }
}

function openNodeDriver(filePath: string): SqliteDriver {
  const db = new DatabaseSync(filePath)
  return makeTransactionalDriver({
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = db.prepare(sql)
      return {
        run: (...params) => {
          statement.run(...(params as SQLInputValue[]))
        },
        get: <T = unknown>(...params: SqliteParam[]): T | undefined =>
          statement.get(...(params as SQLInputValue[])) as T | undefined,
        all: <T = unknown>(...params: SqliteParam[]): T[] =>
          statement.all(...(params as SQLInputValue[])) as T[],
      }
    },
    close: () => db.close(),
    integrityCheck: () => {
      const row = db.prepare('PRAGMA integrity_check').get() as
        | { integrity_check?: string }
        | undefined
      return row?.integrity_check ?? 'unknown'
    },
  })
}

interface BetterStatement {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
}

interface BetterDatabase {
  exec(sql: string): void
  prepare(sql: string): BetterStatement
  pragma(sql: string): unknown
  close(): void
}

type BetterDatabaseCtor = new (path: string) => BetterDatabase

function openBetterDriver(filePath: string): SqliteDriver {
  const require = createRequire(import.meta.url)
  let Database: BetterDatabaseCtor
  try {
    Database = require('better-sqlite3') as BetterDatabaseCtor
  } catch (error) {
    throw new Error(
      `Storage engine "better" requested but "better-sqlite3" is not installed: ${(error as Error).message}`,
    )
  }
  const db = new Database(filePath)
  return makeTransactionalDriver({
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = db.prepare(sql)
      return {
        run: (...params) => {
          statement.run(...params)
        },
        get: <T = unknown>(...params: SqliteParam[]): T | undefined =>
          statement.get(...params) as T | undefined,
        all: <T = unknown>(...params: SqliteParam[]): T[] => statement.all(...params) as T[],
      }
    },
    close: () => db.close(),
    integrityCheck: () => {
      const result = db.pragma('integrity_check') as Array<{ integrity_check?: string }>
      return result[0]?.integrity_check ?? 'unknown'
    },
  })
}

/**
 * Opens a SQLite driver. Primary engine is Node's built-in `node:sqlite` (ADR-0008);
 * `better` is the fallback adapter (requires `better-sqlite3` to be installed).
 */
export function openSqlite(filePath: string, options: OpenSqliteOptions = {}): SqliteDriver {
  const engine = options.engine ?? 'node'
  const driver = engine === 'better' ? openBetterDriver(filePath) : openNodeDriver(filePath)
  applyPragmas(driver, options)
  return driver
}
