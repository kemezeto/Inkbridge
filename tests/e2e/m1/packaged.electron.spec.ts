import { expect, type Page, test } from '@playwright/test'
import { launchPackagedElectron, type TestElectronApp } from './electron-helpers'

const executablePath = process.env.INKBRIDGE_PACKAGED_EXECUTABLE

let env: TestElectronApp | undefined

test.afterEach(async () => {
  if (env) {
    await env.stop()
    env = undefined
  }
})

async function waitReady(page: Page): Promise<void> {
  await expect(page.getByRole('navigation', { name: '会话列表' })).toBeVisible({ timeout: 30_000 })
}

test.describe('Packaged desktop smoke (Linux unpacked)', () => {
  test.skip(!executablePath, 'set INKBRIDGE_PACKAGED_EXECUTABLE to run packaged smoke')

  test('launches packaged app, runs session, permission approval and PTY terminal', async () => {
    test.setTimeout(180_000)
    env = await launchPackagedElectron(executablePath ?? '')
    const { page } = env
    await waitReady(page)
    expect(page.url()).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//)

    await page.getByRole('button', { name: '新建会话' }).click()
    await expect(page.getByLabel('输入提示')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })

    const composer = page.getByLabel('输入提示')
    const sendButton = page.getByRole('button', { name: '发送' })
    await composer.fill('packaged hello')
    await sendButton.click()
    await expect(page.getByText('Echo: packaged hello')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })

    await composer.fill('[permission:write]')
    await sendButton.click()
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await card.getByRole('button', { name: '批准一次' }).click()
    await expect(page.getByText('write-allowed')).toBeVisible({ timeout: 20_000 })

    await page.getByRole('tab', { name: '终端' }).click()
    await page.getByRole('button', { name: '新建终端' }).click()
    const terminal = page.getByRole('region', { name: '终端' })
    await expect(terminal).toBeVisible({ timeout: 20_000 })
    await terminal.click()
    await page.keyboard.type('echo packaged-terminal-ok')
    await page.keyboard.press('Enter')
    await expect(terminal).toContainText('packaged-terminal-ok', { timeout: 20_000 })
  })
})
