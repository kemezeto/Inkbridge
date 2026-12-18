import { EmptyState, SessionStateBadge } from './components'
import type { SessionSummaryView } from './types'

export function SessionList({
  sessions,
  activeSessionId,
  creating = false,
  onSelect,
  onCreate,
  agents = [],
  selectedAgentId,
  onSelectAgent,
}: {
  sessions: SessionSummaryView[]
  activeSessionId?: string | null
  creating?: boolean
  onSelect?: (sessionId: string) => void
  onCreate?: () => void
  /** Configured Host agent/adapter ids; selector is shown when more than one is available. */
  agents?: string[]
  selectedAgentId?: string | null
  onSelectAgent?: (agentId: string) => void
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
      {agents.length > 1 ? (
        <div className="ib-sidebar-agent">
          <label htmlFor="ib-agent-select">Agent</label>
          <select
            id="ib-agent-select"
            aria-label="选择 Agent"
            value={selectedAgentId ?? agents[0]}
            onChange={(event) => onSelectAgent?.(event.target.value)}
          >
            {agents.map((agentId) => (
              <option key={agentId} value={agentId}>
                {agentId}
              </option>
            ))}
          </select>
        </div>
      ) : null}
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
