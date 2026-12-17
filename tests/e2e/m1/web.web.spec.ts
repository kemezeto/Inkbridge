import fs from 'node:fs'
import path from 'node:path'
import { expect, type Page, test } from '@playwright/test'
import { startTestHost, type TestHost } from './helpers'

let host: TestHost

test.beforeEach(async () => {
  host = await startTestHost({ withGit: true })
})

test.afterEach(async () => {
  await host.stop()
})

async function openApp(page: Page): Promise<void> {
  await page.goto(host.url)
  await expect(page.getByRole('navigation', { name: '会话列表' })).toBeVisible({ timeout: 20_000 })
}

async function createSession(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新建会话' }).click()
  await expect(page.getByLabel('输入提示')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: '发送' })).toBeVisible()
}

async function sendPrompt(page: Page, text: string): Promise<void> {
  const composer = page.getByLabel('输入提示')
  await composer.fill(text)
  await composer.press('Enter')
}

test.describe('M1 Web E2E (Chromium)', () => {
  test('E2E-1: create session, stream reply, approve permission, complete turn', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await openApp(page)
    await createSession(page)
    await expect(page.getByText('暂无消息')).toBeVisible()

    await sendPrompt(page, 'e2e hello')
    await expect(page.getByText('Echo: e2e hello')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })

    await sendPrompt(page, '[permission:write]')
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(card.getByText('需要授权：Write file src/new.txt')).toBeVisible()
    await expect(card.getByText('路径：src/new.txt')).toBeVisible()
    await card.getByRole('button', { name: '批准一次' }).click()
    await expect(page.getByText('write-allowed')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.ib-session-header').getByText('空闲')).toBeVisible({
      timeout: 20_000,
    })
  })

  test('E2E-2: deny a permission request leaves the workspace untouched', async ({ page }) => {
    test.setTimeout(90_000)
    await openApp(page)
    await createSession(page)
    await sendPrompt(page, '[permission:write]')
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await card.getByRole('button', { name: '拒绝' }).click()
    await expect(page.getByText('write-rejected')).toBeVisible({ timeout: 20_000 })
    const target = path.join(host.workspaceRoot, 'src', 'new.txt')
    expect(fs.existsSync(target)).toBe(false)
  })

  test('E2E-3: Agent file write enters change set, diff is shown, accept and commit via Git', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await openApp(page)
    await createSession(page)

    await sendPrompt(page, '[fs:write]')
    const card = page.getByRole('region', { name: '权限请求' })
    await expect(card).toBeVisible({ timeout: 20_000 })
    await expect(
      card.getByText(`路径：${path.join(host.workspaceRoot, 'src', 'written.txt')}`),
    ).toBeVisible()
    await card.getByRole('button', { name: '批准一次' }).click()
    await expect(page.getByText('fs-write-ok')).toBeVisible({ timeout: 20_000 })

    await page.getByRole('tab', { name: '变更集' }).click()
    const fileButton = page.getByRole('button', { name: /src\/written\.txt/ })
    await expect(fileButton).toBeVisible({ timeout: 20_000 })
    await fileButton.click()
    await expect(page.locator('.ib-code-view[data-codemirror="ready"]')).toContainText(
      '+written by agent',
      { timeout: 20_000 },
    )
    await page.getByRole('button', { name: '接受变更' }).click()
    await expect(page.getByText('已接受').first()).toBeVisible({ timeout: 20_000 })

    await page.getByRole('tab', { name: 'Git' }).click()
    await expect(page.getByText('分支：')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText('main').first()).toBeVisible()
    await page.getByRole('button', { name: '全部暂存' }).click()
    await page.getByLabel('提交信息').fill('feat: e2e commit from web')
    await page.getByRole('button', { name: '提交' }).click()
    await expect(page.getByText('工作区干净')).toBeVisible({ timeout: 20_000 })
  })

  test('E2E-4: terminal tab creates a PTY terminal and runs typed commands', async ({ page }) => {
    test.setTimeout(90_000)
    await openApp(page)
    await createSession(page)
    await page.getByRole('tab', { name: '终端' }).click()
    await page.getByRole('button', { name: '新建终端' }).click()
    const terminal = page.getByRole('region', { name: '终端' })
    await expect(terminal).toBeVisible({ timeout: 20_000 })
    await terminal.click()
    await page.keyboard.type('echo e2e-terminal-ok')
    await page.keyboard.press('Enter')
    await expect(terminal).toContainText('e2e-terminal-ok', { timeout: 20_000 })
  })

  test('E2E-5: two browser clients see the same session and approval decision', async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000)
    await openApp(page)
    await createSession(page)
    await sendPrompt(page, 'first client message')
    await expect(page.getByText('Echo: first client message')).toBeVisible({ timeout: 20_000 })

    const page2 = await context.newPage()
    await page2.goto(host.url)
    await expect(page2.getByText('Echo: first client message')).toBeVisible({ timeout: 20_000 })

    await sendPrompt(page, '[permission:write]')
    const card1 = page.getByRole('region', { name: '权限请求' })
    const card2 = page2.getByRole('region', { name: '权限请求' })
    await expect(card1).toBeVisible({ timeout: 20_000 })
    await expect(card2).toBeVisible({ timeout: 20_000 })

    await card2.getByRole('button', { name: '批准一次' }).click()
    await expect(page.getByText('write-allowed')).toBeVisible({ timeout: 20_000 })
    await expect(page2.getByText('write-allowed')).toBeVisible({ timeout: 20_000 })
  })
})
