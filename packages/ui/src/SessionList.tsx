import { EmptyState, SessionStateBadge } from './components'
import type { SessionSummaryView } from './types'

export function SessionList({
  sessions,
  activeSessionId,
  creating = false,
  onSelect,
  onCreate,
}: {
  sessions: SessionSummaryView[]
  activeSessionId?: string | null
  creating?: boolean
  onSelect?: (sessionId: string) => void
  onCreate?: () => void
}) {
  return (
    <nav className="ib-sidebar" aria-label="会话列表">
      <div className="ib-sidebar-header">
        <span>会话</span>
        {onCreate ? (
          <button
            type="button"
            className="ib-button ib-button-primary"
            onClick={onCreate}
            disabled={creating}
          >
            {creating ? '创建中…' : '新建会话'}
          </button>
        ) : null}
      </div>
      {sessions.length === 0 ? (
        <EmptyState title="还没有会话" hint="点击“新建会话”开始。" />
      ) : (
        <div className="ib-sessions">
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              className="ib-session-item"
              aria-current={activeSessionId === session.id}
              onClick={() => onSelect?.(session.id)}
            >
              <span className="ib-session-item-row">
                <span className="ib-session-item-name">{session.title ?? session.id}</span>
                <SessionStateBadge state={session.state} />
              </span>
              <span className="ib-session-item-sub">
                {session.agentId} · {session.id.slice(0, 8)}
              </span>
            </button>
          ))}
        </div>
      )}
    </nav>
  )
}
