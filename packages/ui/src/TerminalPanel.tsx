import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { useCallback, useEffect, useRef, useState } from 'react'
import { EmptyState } from './components'
import type { TerminalInfoView } from './types'

export interface TerminalPanelProps {
  onList?: () => Promise<TerminalInfoView[]>
  onCreate?: (
    cols: number,
    rows: number,
  ) => Promise<{ terminal: TerminalInfoView; lastSeq: number }>
  onWrite?: (terminalId: string, data: string) => Promise<unknown> | void
  onResize?: (terminalId: string, cols: number, rows: number) => Promise<unknown> | void
  onClose?: (terminalId: string) => Promise<unknown> | void
  onSubscribe?: (
    terminalId: string,
    options: { fromSeq?: number; onOutput: (chunk: { seq: number; data: string }) => void },
  ) => Promise<{ unsubscribe(): void }>
}

export function TerminalPanel({
  onList,
  onCreate,
  onWrite,
  onResize,
  onClose,
  onSubscribe,
}: TerminalPanelProps) {
  const [terminals, setTerminals] = useState<TerminalInfoView[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const refresh = useCallback(async () => {
    if (!onList) return
    try {
      const list = await onList()
      setTerminals(list)
      setActiveId((current) => {
        if (current && list.some((item) => item.id === current)) return current
        return list[0]?.id ?? null
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [onList])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const createTerminal = async () => {
    if (!onCreate) return
    setCreating(true)
    setError(null)
    try {
      const created = await onCreate(100, 30)
      setTerminals((previous) => [...previous, created.terminal])
      setActiveId(created.terminal.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCreating(false)
    }
  }

  const closeTerminal = async (terminalId: string) => {
    setError(null)
    try {
      await onClose?.(terminalId)
      setTerminals((previous) => previous.filter((item) => item.id !== terminalId))
      setActiveId((current) => (current === terminalId ? null : current))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    if (!activeId || !onSubscribe) return
    const container = containerRef.current
    if (!container) return
    let disposed = false
    let unsubscribe: (() => void) | null = null
    const terminal = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      scrollback: 5000,
      convertEol: false,
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.open(container)
    try {
      fitAddon.fit()
    } catch {
      // layout may not be measurable in jsdom/headless environments
    }
    const inputDisposable = terminal.onData((data) => {
      void onWrite?.(activeId, data)
    })
    const reportResize = (): void => {
      try {
        fitAddon.fit()
      } catch {
        // ignore fit failures
      }
      if (terminal.cols > 0 && terminal.rows > 0) {
        void onResize?.(activeId, terminal.cols, terminal.rows)
      }
    }
    window.addEventListener('resize', reportResize)
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => reportResize())
      observer.observe(container)
    }
    void onSubscribe(activeId, {
      fromSeq: 0,
      onOutput: (chunk) => {
        if (!disposed) terminal.write(chunk.data)
      },
    })
      .then((subscription) => {
        if (disposed) {
          subscription.unsubscribe()
        } else {
          unsubscribe = () => subscription.unsubscribe()
        }
      })
      .catch((err: unknown) => {
        if (!disposed) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      disposed = true
      window.removeEventListener('resize', reportResize)
      observer?.disconnect()
      unsubscribe?.()
      inputDisposable.dispose()
      terminal.dispose()
    }
  }, [activeId, onSubscribe, onResize, onWrite])

  return (
    <div className="ib-panel-body">
      <div className="ib-terminal-tabs" role="tablist" aria-label="终端列表">
        {terminals.map((terminal) => (
          <div key={terminal.id} className="ib-terminal-tab-wrap">
            <button
              type="button"
              role="tab"
              className="ib-tab"
              aria-selected={activeId === terminal.id}
              onClick={() => setActiveId(terminal.id)}
            >
              {terminal.title ?? terminal.id}
              {terminal.running ? ' ●' : ' ○'}
            </button>
            <button
              type="button"
              className="ib-button"
              aria-label={`关闭终端 ${terminal.id}`}
              onClick={() => void closeTerminal(terminal.id)}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="ib-button ib-button-primary"
          disabled={creating}
          onClick={() => void createTerminal()}
        >
          {creating ? '创建中…' : '新建终端'}
        </button>
      </div>
      {error ? (
        <div className="ib-banner ib-banner-danger" role="alert">
          {error}
        </div>
      ) : null}
      {terminals.length === 0 ? (
        <EmptyState title="暂无终端" hint="点击“新建终端”打开一个交互式 Shell。" />
      ) : (
        <section
          className="ib-terminal-container"
          ref={containerRef}
          aria-label="终端"
          data-active-terminal={activeId ?? ''}
        />
      )}
    </div>
  )
}
