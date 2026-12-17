import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildHostLaunchPlan,
  type HostLaunchPlan,
  type HostReadyInfo,
  HostSupervisor,
} from './supervisor'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixturePath = path.resolve(here, '../../../tests/fixtures/fake-host-daemon.mjs')

function fakeLaunch(mode: string): HostLaunchPlan {
  return {
    command: process.execPath,
    args: [fixturePath, mode],
    env: { ...process.env } as Record<string, string>,
    cwd: process.cwd(),
  }
}

describe('buildHostLaunchPlan', () => {
  it('builds Electron-as-Node daemon flags, agent args/env and stdin lifecycle env', () => {
    const plan = buildHostLaunchPlan({
      executable: '/opt/Inkbridge/inkbridge',
      baseArgs: [],
      electronRunAsNode: true,
      serverEntry: '/app/server/dist/main.js',
      dataDir: '/data',
      workspaceRoot: '/work',
      socketPath: '/data/host.sock',
      webStaticDir: '/app/web/dist',
      webPort: 43123,
      webHost: '127.0.0.1',
      agent: {
        command: '/opt/Inkbridge/inkbridge',
        args: ['/app/test-agent.js'],
        env: { ELECTRON_RUN_AS_NODE: '1', FOO: 'bar' },
      },
      extraEnv: { EXTRA: '1' },
      env: { PATH: '/usr/bin', SECRET_TOKEN: 'hidden', EMPTY: undefined },
    })
    expect(plan.command).toBe('/opt/Inkbridge/inkbridge')
    expect(plan.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(plan.env.INKBRIDGE_EXIT_WITH_STDIN).toBe('1')
    expect(plan.env.PATH).toBe('/usr/bin')
    expect(plan.env.EXTRA).toBe('1')
    expect(plan.env.SECRET_TOKEN).toBe('hidden')
    expect(plan.env.EMPTY).toBeUndefined()
    expect(plan.args.slice(0, 4)).toEqual([
      '/app/server/dist/main.js',
      'serve',
      '--data-dir',
      '/data',
    ])
    expect(plan.args).toContain('--web-static')
    expect(plan.args).toContain('/app/web/dist')
    expect(plan.args).toContain('--web-port')
    expect(plan.args).toContain('43123')
    expect(plan.args.slice(-6)).toEqual([
      '--agent-arg',
      '/app/test-agent.js',
      '--agent-env',
      'ELECTRON_RUN_AS_NODE=1',
      '--agent-env',
      'FOO=bar',
    ])
    expect(plan.cwd).toBe('/work')
  })
})

describe('HostSupervisor', () => {
  it('starts a daemon, parses the ready line and stops it gracefully', async () => {
    const supervisor = new HostSupervisor({ launch: fakeLaunch('ok'), stopTimeoutMs: 1000 })
    const info: HostReadyInfo = await supervisor.start()
    expect(info.ready).toBe(true)
    expect(info.protocolVersion).toBe(1)
    expect(info.web?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(supervisor.running).toBe(true)
    expect(supervisor.info?.pid).toBe(info.pid)
    await supervisor.stop()
    expect(supervisor.running).toBe(false)
    expect(supervisor.info).toBeNull()
  })

  it('restarts after an unexpected exit up to maxRestarts', async () => {
    const readyPids: number[] = []
    const exits: Array<{ code: number | null; willRestart: boolean }> = []
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    const supervisor = new HostSupervisor({
      launch: fakeLaunch('crash-after-ready'),
      autoRestart: true,
      maxRestarts: 1,
      restartBaseDelayMs: 20,
      restartMaxDelayMs: 50,
      onReady: (info) => readyPids.push(info.pid ?? -1),
      onExit: (event) => {
        exits.push({ code: event.code, willRestart: event.willRestart })
        if (!event.willRestart) resolveDone()
      },
    })
    const first = await supervisor.start()
    expect(first.ready).toBe(true)
    await done
    expect(supervisor.restarts).toBe(1)
    expect(readyPids).toHaveLength(2)
    expect(readyPids[0]).not.toBe(readyPids[1])
    expect(exits).toEqual([
      { code: 2, willRestart: true },
      { code: 2, willRestart: false },
    ])
    await supervisor.stop()
    expect(supervisor.running).toBe(false)
  }, 10_000)

  it('rejects when the Host exits before ready or never emits ready', async () => {
    const failed = new HostSupervisor({ launch: fakeLaunch('fail-before-ready') })
    await expect(failed.start()).rejects.toThrow(/exited before ready.*fake host failed to start/s)
    await failed.stop()

    const hanging = new HostSupervisor({
      launch: fakeLaunch('hang'),
      readyTimeoutMs: 100,
    })
    await expect(hanging.start()).rejects.toThrow(/did not become ready/)
    await hanging.stop()
  }, 10_000)
})
