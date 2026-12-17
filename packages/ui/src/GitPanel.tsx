import { useEffect, useState } from 'react'
import { EmptyState } from './components'
import type { GitStatusView } from './types'

export function GitPanel({
  status,
  busy = false,
  error,
  onRefresh,
  onStage,
  onUnstage,
  onCommit,
}: {
  status: GitStatusView | null
  busy?: boolean
  error?: string | null
  onRefresh?: () => void
  onStage?: (paths?: string[]) => void
  onUnstage?: (paths?: string[]) => void
  onCommit?: (message: string) => void
}) {
  const [message, setMessage] = useState('')
  useEffect(() => {
    if (message.trim().length > 0) return
  }, [message])

  if (!status) {
    return (
      <div className="ib-panel-body">
        <EmptyState title="未读取 Git 状态" hint="点击刷新获取当前分支与文件状态。" />
        {onRefresh ? (
          <button type="button" className="ib-button" onClick={onRefresh} disabled={busy}>
            刷新
          </button>
        ) : null}
      </div>
    )
  }
  return (
    <div className="ib-panel-body">
      <div className="ib-session-item-row">
        <span>
          分支：<strong>{status.branch ?? '（无分支）'}</strong>
          {status.clean ? <span className="ib-meta"> · 工作区干净</span> : null}
        </span>
        {onRefresh ? (
          <button type="button" className="ib-button" onClick={onRefresh} disabled={busy}>
            刷新
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="ib-banner ib-banner-danger" role="alert">
          {error}
        </div>
      ) : null}
      {status.files.length === 0 ? (
        <EmptyState title="没有未提交的变更" />
      ) : (
        <ul className="ib-file-list" aria-label="Git 文件状态">
          {status.files.map((file) => (
            <li key={file.path} className="ib-file-item">
              <span className="ib-file-path">
                {file.path}
                <span className="ib-meta">
                  {' '}
                  [{file.index}
                  {file.worktree}]
                </span>
              </span>
              <span className="ib-actions" style={{ marginTop: 0 }}>
                {file.index === ' ' || file.index === '?' ? (
                  <button
                    type="button"
                    className="ib-button"
                    disabled={busy}
                    onClick={() => onStage?.([file.path])}
                  >
                    暂存
                  </button>
                ) : (
                  <button
                    type="button"
                    className="ib-button"
                    disabled={busy}
                    onClick={() => onUnstage?.([file.path])}
                  >
                    取消暂存
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="ib-actions">
        <button
          type="button"
          className="ib-button"
          disabled={busy || status.files.length === 0}
          onClick={() => onStage?.()}
        >
          全部暂存
        </button>
      </div>
      <div className="ib-field">
        <label htmlFor="ib-commit-message">提交信息</label>
        <textarea
          id="ib-commit-message"
          className="ib-textarea"
          rows={3}
          value={message}
          placeholder="描述本次提交（将附带当前会话标识）"
          onChange={(event) => setMessage(event.target.value)}
        />
        <button
          type="button"
          className="ib-button ib-button-primary"
          disabled={busy || message.trim().length === 0}
          onClick={() => {
            if (message.trim().length === 0) return
            onCommit?.(message)
            setMessage('')
          }}
        >
          提交
        </button>
      </div>
    </div>
  )
}
