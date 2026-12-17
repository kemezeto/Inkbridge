// Child process fixture for disk-full testing: appends large events until the OS file-size
// limit (RLIMIT_FSIZE) or disk error stops writes, then reports the error as JSON.
import { openSqlite, SqliteHostStore } from '../../../packages/storage/dist/index.js'

const dbPath = process.argv[2]
const sessionId = process.argv[3] ?? 's1'
const payloadBytes = Number(process.argv[4] ?? 32768)
let appended = 0
let store
try {
  store = new SqliteHostStore(openSqlite(dbPath))
  const payload = { text: 'x'.repeat(payloadBytes) }
  for (let index = 0; index < 500; index += 1) {
    try {
      await store.append(sessionId, [{ type: 'message.delta', payload }])
      appended += 1
    } catch (error) {
      console.log(
        JSON.stringify({
          failed: true,
          appended,
          name: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : String(error),
          code: /** @type {{ code?: string }} */ (error)?.code ?? null,
        }),
      )
      try {
        await store.close()
      } catch {
        // ignore close failures after disk error
      }
      process.exit(0)
    }
  }
  console.log(JSON.stringify({ failed: false, appended }))
  await store.close()
} catch (error) {
  console.log(
    JSON.stringify({
      failed: true,
      appended,
      phase: 'open',
      message: error instanceof Error ? error.message : String(error),
      code: /** @type {{ code?: string }} */ (error)?.code ?? null,
    }),
  )
  process.exit(0)
}
