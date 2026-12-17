// Chaos runner: 200-round crash consistency (SIGKILL during writes + WAL tail truncation).
// Requires built packages (run via `pnpm test:chaos`, which builds first).
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const vitestEntry = path.join(repoRoot, 'node_modules/vitest/vitest.mjs')
const result = spawnSync(
  process.execPath,
  [vitestEntry, 'run', 'tests/integration/storage-recovery.test.ts'],
  {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env, INKBRIDGE_CRASH_ROUNDS: process.env.INKBRIDGE_CRASH_ROUNDS ?? '200' },
  },
)
process.exit(result.status ?? 1)
