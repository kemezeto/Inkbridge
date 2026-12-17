import type { SqliteDriver } from './driver.js'

export interface Migration {
  version: number
  name: string
  sql: string
}

/** Forward-only migrations. Never edit an applied migration; add a new one. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_event_log',
    sql: `
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        state TEXT NOT NULL,
        last_seq INTEGER NOT NULL DEFAULT 0,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE events (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        type TEXT NOT NULL,
        schema_version INTEGER NOT NULL,
        payload TEXT NOT NULL,
        raw TEXT,
        refs TEXT,
        redacted TEXT,
        UNIQUE (session_id, seq)
      );

      CREATE INDEX idx_events_session_seq ON events (session_id, seq);

      CREATE TABLE session_projections (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        last_seq INTEGER NOT NULL,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE audit_records (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        actor_kind TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT,
        outcome TEXT NOT NULL,
        basis TEXT,
        session_id TEXT,
        request_id TEXT,
        details TEXT
      );

      CREATE INDEX idx_audit_session_ts ON audit_records (session_id, ts);

      CREATE TABLE blob_refs (
        hash TEXT PRIMARY KEY,
        refcount INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'change_sets',
    sql: `
      CREATE TABLE change_sets (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        baseline_ref TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX idx_change_sets_session ON change_sets (session_id, created_at DESC);

      CREATE TABLE change_set_files (
        change_set_id TEXT NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        change TEXT NOT NULL,
        baseline_hash TEXT,
        current_hash TEXT,
        review TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (change_set_id, path)
      );
    `,
  },
]

export interface MigrationResult {
  applied: number[]
  currentVersion: number
}

export function applyMigrations(
  driver: SqliteDriver,
  options: { now?: () => number; migrations?: readonly Migration[] } = {},
): MigrationResult {
  const migrations = options.migrations ?? MIGRATIONS
  const now = options.now ?? Date.now

  driver.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    )
  `)

  const appliedRows = driver
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all<{ version: number }>()
  const appliedSet = new Set(appliedRows.map((row) => row.version))
  const applied: number[] = []
  let currentVersion = appliedRows[appliedRows.length - 1]?.version ?? 0

  const sorted = [...migrations].sort((a, b) => a.version - b.version)
  for (const migration of sorted) {
    if (appliedSet.has(migration.version)) continue
    driver.transaction(() => {
      driver.exec(migration.sql)
      driver
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, now())
    })
    applied.push(migration.version)
    appliedSet.add(migration.version)
    currentVersion = Math.max(currentVersion, migration.version)
  }

  return { applied, currentVersion }
}
