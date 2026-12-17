// Child process used by tests/integration/storage-recovery.test.ts.
// Continuously appends events to a SqliteHostStore and prints "ACK <seq>" after each commit.
import { openSqlite, SqliteHostStore } from '../../../packages/storage/dist/index.js'

const [dbPath, sessionId = 's1'] = process.argv.slice(2)
if (!dbPath) {
  console.error('usage: store-writer-child.mjs <dbPath> [sessionId]')
  process.exit(2)
}

const store = new SqliteHostStore(openSqlite(dbPath))
const existing = await store.getSession(sessionId)
if (!existing) {
  const now = Date.now()
  await store.createSession({
    id: sessionId,
    workspaceId: 'w1',
    agentId: 'crash-test-agent',
    state: 'created',
    lastSeq: 0,
    createdAt: now,
    updatedAt: now,
  })
}

const payloadText = 'x'.repeat(120)
let counter = 0

for (;;) {
  const events = await store.append(sessionId, [
    {
      type: 'message.delta',
      payload: { text: payloadText, n: counter },
      actor: { kind: 'agent', id: 'crash-test-agent' },
    },
  ])
  counter += 1
  const seq = events[0]?.seq
  await new Promise((resolve) => {
    process.stdout.write(`ACK ${seq}\n`, resolve)
  })
  if (counter % 13 === 0) {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 3))
  }
}
