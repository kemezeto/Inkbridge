import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TerminalService } from './terminal-service'

const tempDirs: string[] = []

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbridge-term-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('TerminalService (PTY)', () => {
  it('spawns a PTY process, streams output and reports exit status', async () => {
    const dir = makeDir()
    const service = new TerminalService({ defaultCwd: dir })
    const terminal = service.create({
      command: '/bin/sh',
      args: ['-c', 'printf hello-pty'],
      cols: 80,
      rows: 24,
    })
    let output = ''
    terminal.onData((data) => {
      output += data
    })
    const exit = await terminal.waitForExit()
    expect(exit.exitCode).toBe(0)
    expect(output).toContain('hello-pty')
    expect(terminal.running).toBe(false)
    expect(terminal.outputCursor).toBeGreaterThan(0)
    const replay = terminal.readOutputAfter(0)
    expect(replay.chunks.map((chunk) => chunk.data).join('')).toContain('hello-pty')
    expect(replay.chunks.map((chunk) => chunk.seq)).toEqual(
      replay.chunks.map((_, index) => index + 1),
    )
    expect(terminal.readOutputAfter(terminal.outputCursor).chunks).toEqual([])
    expect(service.list()).toHaveLength(1)
    expect(service.list()[0]).toMatchObject({ id: terminal.id, running: false })
    await service.disposeAll()
  })

  it('supports interactive write/echo and kill', async () => {
    const dir = makeDir()
    const service = new TerminalService({ defaultCwd: dir })
    const terminal = service.create({ command: '/bin/cat', args: [], cols: 80, rows: 24 })
    const received = await new Promise<string>((resolve) => {
      let buffer = ''
      const off = terminal.onData((data) => {
        buffer += data
        if (buffer.includes('ping-echo')) {
          off()
          resolve(buffer)
        }
      })
      terminal.write('ping-echo\n')
    })
    expect(received).toContain('ping-echo')
    terminal.kill()
    const exit = await terminal.waitForExit()
    expect(exit.exitCode !== null || exit.signal !== 0).toBe(true)
    await service.disposeAll()
  })

  it('resizes terminals and streams multi-megabyte output without loss', async () => {
    const dir = makeDir()
    const service = new TerminalService({ defaultCwd: dir })
    const size = 5 * 1024 * 1024
    const terminal = service.create({
      command: '/bin/sh',
      args: ['-c', `head -c ${size} /dev/zero | tr '\\0' 'x'`],
      cols: 120,
      rows: 30,
      scrollbackLimitBytes: 1024,
    })
    terminal.resize(100, 40)
    expect(terminal.cols).toBe(100)
    expect(terminal.rows).toBe(40)
    let bytes = 0
    const started = performance.now()
    terminal.onData((data) => {
      bytes += Buffer.byteLength(data)
    })
    const exit = await terminal.waitForExit()
    const elapsedMs = performance.now() - started
    expect(exit.exitCode).toBe(0)
    expect(bytes).toBeGreaterThanOrEqual(size)
    expect(elapsedMs).toBeLessThan(10_000)
    expect(terminal.getScrollback().length).toBeLessThanOrEqual(1024)
    await service.disposeAll()
  })
})
