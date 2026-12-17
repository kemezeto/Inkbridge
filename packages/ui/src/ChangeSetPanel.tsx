import { EmptyState, StatusBadge } from './components'
import { changeKindLabel, reviewLabel, reviewTone } from './labels'
import type { ChangeSetSummaryView } from './types'

function DiffLine({ line }: { line: string }) {
  let className = 'ib-diff-line'
  if (line.startsWith('+') && !line.startsWith('+++')) className += ' ib-diff-add'
  else if (line.startsWith('-') && !line.startsWith('---')) className += ' ib-diff-del'
  else if (line.startsWith('@@')) className += ' ib-diff-hunk'
  return <span className={className}>{line}</span>
}

export function DiffView({ patch, path }: { patch: string; path?: string }) {
  if (!patch) return <div className="ib-meta">无差异内容</div>
  const lines = patch.replace(/\n$/, '').split('\n')
  let offset = 0
  const keyedLines = lines.map((line) => {
    const key = `line-${offset}`
    offset += line.length + 1
    return { key, line }
  })
  return (
    <section aria-label={path ? `${path} 差异` : '差异'}>
      <pre className="ib-diff">
        {keyedLines.map(({ key, line }) => (
          <DiffLine key={key} line={line} />
        ))}
      </pre>
    </section>
  )
}

export function ChangeSetPanel({
  summary,
  selectedPath,
  diff,
  busy = false,
  loadingDiff = false,
  onSelect,
  onAccept,
  onDiscard,
  onRefresh,
}: {
  summary: ChangeSetSummaryView | null
  selectedPath?: string | null
  diff?: string
  busy?: boolean
  loadingDiff?: boolean
  onSelect?: (path: string) => void
  onAccept?: (path: string) => void
  onDiscard?: (path: string) => void
  onRefresh?: () => void
}) {
  if (!summary || summary.files.length === 0) {
    return (
      <div className="ib-panel-body">
        <EmptyState title="暂无变更" hint="Agent 修改工作区文件后会出现在这里。" />
        {onRefresh ? (
          <button type="button" className="ib-button" onClick={onRefresh} disabled={busy}>
            刷新
          </button>
        ) : null}
      </div>
    )
  }
  const selected = summary.files.find((file) => file.path === selectedPath)
  return (
    <div className="ib-panel-body">
      <div className="ib-session-item-row">
        <span className="ib-meta">
          共 {summary.fileCount} 个文件 · +{summary.additions} / -{summary.deletions}
        </span>
        {onRefresh ? (
          <button type="button" className="ib-button" onClick={onRefresh} disabled={busy}>
            刷新
          </button>
        ) : null}
      </div>
      <ul className="ib-file-list" aria-label="变更文件列表">
        {summary.files.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              className="ib-file-item"
              aria-current={selectedPath === file.path}
              onClick={() => onSelect?.(file.path)}
            >
              <span className="ib-file-path">{file.path}</span>
              <span className="ib-file-stats">
                {changeKindLabel(file.change)} · +{file.additions} -{file.deletions}
              </span>
              <StatusBadge tone={reviewTone(file.review)}>{reviewLabel(file.review)}</StatusBadge>
            </button>
          </li>
        ))}
      </ul>
      {selected ? (
        <section className="ib-card" aria-label={`${selected.path} 变更详情`}>
          <div className="ib-card-header">
            <span className="ib-card-title ib-file-path">{selected.path}</span>
            <span className="ib-meta">
              {changeKindLabel(selected.change)} · {reviewLabel(selected.review)}
            </span>
          </div>
          {loadingDiff ? (
            <div className="ib-meta">正在加载差异…</div>
          ) : (
            <DiffView patch={diff ?? ''} path={selected.path} />
          )}
          <div className="ib-actions">
            <button
              type="button"
              className="ib-button ib-button-primary"
              disabled={busy || selected.review === 'accepted'}
              onClick={() => onAccept?.(selected.path)}
            >
              接受变更
            </button>
            <button
              type="button"
              className="ib-button ib-button-danger"
              disabled={busy || selected.review === 'discarded'}
              onClick={() => onDiscard?.(selected.path)}
            >
              丢弃变更
            </button>
          </div>
        </section>
      ) : (
        <div className="ib-meta">选择一个文件查看差异</div>
      )}
    </div>
  )
}
