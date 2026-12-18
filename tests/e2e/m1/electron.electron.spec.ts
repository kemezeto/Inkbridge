import { expect, type Page, test } from '@playwright/test'
import { findHostPid, launchTestElectron, type TestElectronApp } from './electron-helpers'

let env: TestElectronApp

test.beforeEach(async () => {
  env = await launchTestElectron()
})

test.afterEach(async () => {
  await env.stop()
})

async function waitReady(page: Page): Promise<void> {
  await expect(page.getByRole('navigation', { name: '会话列表' })).toBeVisible({ timeout: 30_000 })
}

async function createSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新建会话' }).click()
  await expect(page.getByLabel('输入提示')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByText('暂无消息')).toBeVisible({ timeout: 20_000 })
}

async function sendPrompt(page: Page, text: string): Promise<void> {
  const composer = page.getByLabel('输入提示')
  await composer.fill(text)
  // Clicking the send button auto-waits until the session is idle and the input is ready.
  await page.getByRole('button', { name: '发送' }).click()
}

test.describe('M1 Electron E2E', () => {
  test('E2E-1 Electron: secure shell loads Web UI, streams reply and approves permission', async () => {
    test.setTimeout(120_000)
    const { page } = env
    await waitReady(page)
    expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)
    const rendererGlobals = await page.evaluate(() => {
      const scope = globalThis as unknown as {
        process?: unknown
        require?: unknown
        inkbridge?: { platform?: string }
      }
      return {
        nodeProcess: typeof scope.process,
        nodeRequire: typeof scope.require,
        bridgePlatform: scope.inkbridge?.platform,
      }
    })
    expect(rendererGlobals.nodeProcess).toBe('undefined')
    expect(rendererGlobals.nodeRequire).toBe('undefined')
    expect(typeof rendererGlobals.bridgePlatform).toBe('string')

    await createSession(page)
    await sendPrompt(page, 'electron hello')
    await expect(page.getByText('Echo: electron hello')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })
    await sendPrompt(page, '[permission:write]')
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await card.getByRole('button', { name: '批准一次' }).click()
    await expect(page.getByText('write-allowed')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })
  })

  test('E2E-2 Electron: denied write leaves workspace untouched', async () => {
    test.setTimeout(120_000)
    const { page } = env
    await waitReady(page)
    await createSession(page)
    await sendPrompt(page, '[permission:write]')
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await card.getByRole('button', { name: '拒绝' }).click()
    await expect(page.getByText('write-rejected')).toBeVisible({ timeout: 20_000 })
  })

  test('E2E-6b Electron: Host SIGKILL is supervised; UI reconnects and history persists', async () => {
    test.setTimeout(150_000)
    const { page } = env
    await waitReady(page)
    await createSession(page)
    await sendPrompt(page, 'before host kill')
    await expect(page.getByText('Echo: before host kill')).toBeVisible({ timeout: 20_000 })

    const mainPid = env.app.process()?.pid
    expect(mainPid).toBeDefined()
    const hostPid = findHostPid(mainPid ?? 0)
    expect(hostPid).not.toBeNull()
    const beforeOrigin = new URL(page.url()).origin
    const navigated = page.waitForURL((url) => url.origin !== beforeOrigin, { timeout: 30_000 })
    process.kill(hostPid ?? 0, 'SIGKILL')

    await expect.poll(() => findHostPid(mainPid ?? 0), { timeout: 30_000 }).not.toBe(hostPid)
    await navigated
    await waitReady(page)
    await expect(page.getByText('已连接 Host')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByText('Echo: before host kill')).toBeVisible({ timeout: 30_000 })
    // The persisted idle session is reattached to a fresh agent process (ACP session/resume).
    await sendPrompt(page, 'after host restart')
    await expect(page.getByText('Echo: after host restart')).toBeVisible({ timeout: 30_000 })
  })

  test('E2E-6 Electron: Agent crash fails only that session; window reload keeps history', async () => {
    test.setTimeout(150_000)
    const { page } = env
    await waitReady(page)
    await createSession(page)
    await sendPrompt(page, 'persist before reload')
    await expect(page.getByText('Echo: persist before reload')).toBeVisible({ timeout: 20_000 })

    await page.reload()
    await waitReady(page)
    await expect(page.getByText('Echo: persist before reload')).toBeVisible({ timeout: 20_000 })

    await sendPrompt(page, '[crash]')
    await expect(page.locator('.ib-session-header').getByText('失败')).toBeVisible({
      timeout: 20_000,
    })

    await createSession(page)
    await sendPrompt(page, 'after crash')
    await expect(page.getByText('Echo: after crash')).toBeVisible({ timeout: 20_000 })
  })
})
