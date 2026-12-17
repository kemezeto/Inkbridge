// Minimal fake Host daemon used by apps/desktop supervisor tests (no Electron needed).
// Modes: ok | crash-after-ready | fail-before-ready | hang
const mode = process.argv[2] ?? 'ok'
const port = 41000 + Math.floor(Math.random() * 1000)

function emitReady() {
  process.stdout.write(
    `${JSON.stringify({
      ready: true,
      pid: process.pid,
      protocolVersion: 1,
      dataDir: '/tmp/fake-data',
      workspaceRoot: '/tmp/fake-workspace',
      socketPath: '/tmp/fake.sock',
      authToken: 'fake-token',
      web: {
        host: '127.0.0.1',
        port,
        url: `http://127.0.0.1:${port}/`,
        wsUrl: `ws://127.0.0.1:${port}/access`,
      },
    })}\n`,
  )
}

if (mode === 'fail-before-ready') {
  process.stderr.write('fake host failed to start\n')
  process.exit(3)
} else if (mode === 'hang') {
  // never prints ready; keep the event loop alive
  process.stdin.resume()
  setInterval(() => {}, 1000)
} else {
  emitReady()
  if (mode === 'crash-after-ready') {
    setTimeout(() => process.exit(2), 30)
  }
  process.on('SIGTERM', () => process.exit(0))
  process.on('SIGINT', () => process.exit(0))
  process.stdin.resume()
  process.stdin.on('end', () => process.exit(0))
}
