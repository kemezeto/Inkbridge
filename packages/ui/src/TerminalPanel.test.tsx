// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalPanel } from './TerminalPanel'
import type { TerminalInfoView } from './types'

vi.mock('@xterm/xterm', () => ({
  Terminal: class MockTerminal {
    cols = 80
    rows = 24
    loadAddon(): void {}
    open(): void {}
    write(): void {}
    dispose(): void {}
    onData(): { dispose(): void } {
      return { dispose(): void {} }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class MockFitAddon {
    fit(): void {}
  },
}))

afterEach(() => cleanup())

const terminal: TerminalInfoView = {
  id: 'term-1',
  pid: 123,
  command: '/bin/sh',
  args: [],
  cwd: '/work',
  cols: 100,
  rows: 30,
  startedAt: 1,
  running: true,
}

describe('TerminalPanel', () => {
  it('creates a terminal, subscribes to output and closes it', async () => {
    const onList = vi.fn(async () => [])
    const onCreate = vi.fn(async () => ({ terminal, lastSeq: 0 }))
    const onSubscribe = vi.fn(async () => ({ unsubscribe: vi.fn() }))
    const onWrite = vi.fn()
    const onClose = vi.fn(async () => ({}))
    render(
      <TerminalPanel
        onList={onList}
        onCreate={onCreate}
        onSubscribe={onSubscribe}
        onWrite={onWrite}
        onClose={onClose}
      />,
    )
    expect(await screen.findByText('暂无终端')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '新建终端' }))
    await waitFor(() => expect(onCreate).toHaveBeenCalled())
    await waitFor(() =>
      expect(onSubscribe).toHaveBeenCalledWith('term-1', expect.objectContaining({ fromSeq: 0 })),
    )
    expect(await screen.findByRole('tab', { name: /term-1/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '关闭终端 term-1' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('term-1'))
    expect(await screen.findByText('暂无终端')).toBeTruthy()
  })
})
