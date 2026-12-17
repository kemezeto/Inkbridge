import { CodeView } from './CodeView'
import { EmptyState } from './components'
import type { FileEntryView } from './types'

export function FilePanel({
  currentDir,
  entries,
  selectedPath,
  content,
  loading = false,
  error,
  onOpenDir,
  onOpenFile,
  onUp,
}: {
  currentDir: string
  entries: FileEntryView[]
  selectedPath?: string | null
  content?: string
  loading?: boolean
  error?: string | null
  onOpenDir?: (dir: string) => void
  onOpenFile?: (path: string) => void
  onUp?: () => void
}) {
  return (
    <div className="ib-panel-body">
      <div className="ib-session-item-row">
        <span className="ib-file-path">{currentDir === '.' ? '工作区根目录' : currentDir}</span>
        {currentDir !== '.' && onUp ? (
          <button type="button" className="ib-button" onClick={onUp}>
            上一级
          </button>
        ) : null}
      </div>
      {error ? (
        <div className="ib-banner ib-banner-danger" role="alert">
          {error}
        </div>
      ) : null}
      {loading ? (
        <div className="ib-meta" aria-busy="true">
          加载中…
        </div>
      ) : entries.length === 0 ? (
        <EmptyState title="目录为空" />
      ) : (
        <ul className="ib-file-list" aria-label="文件列表">
          {entries.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className="ib-file-item"
                aria-current={selectedPath === entry.path}
                onClick={() =>
                  entry.type === 'directory' ? onOpenDir?.(entry.path) : onOpenFile?.(entry.path)
                }
              >
                <span className="ib-file-path">
                  {entry.type === 'directory' ? '📁 ' : '📄 '}
                  {entry.path.split('/').pop() ?? entry.path}
                </span>
                <span className="ib-file-stats">
                  {entry.type === 'directory'
                    ? '目录'
                    : entry.size !== undefined
                      ? `${entry.size} B`
                      : '文件'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selectedPath ? (
        <section className="ib-card" aria-label={`文件内容 ${selectedPath}`}>
          <div className="ib-card-header">
            <span className="ib-card-title ib-file-path">{selectedPath}</span>
            <span className="ib-meta">只读查看</span>
          </div>
          <CodeView value={content ?? ''} ariaLabel={`文件内容 ${selectedPath}`} />
        </section>
      ) : (
        <div className="ib-meta">选择文件查看内容</div>
      )}
    </div>
  )
}
