import { EmptyState, StatusBadge } from './components'
import { toolStatusLabel, toolStatusTone } from './labels'
import { PermissionCard } from './PermissionCard'
import type { TimelineItem } from './timeline'
import type { PermissionDecisionValue } from './types'

function ToolCard({ item }: { item: Extract<TimelineItem, { kind: 'tool' }> }) {
  return (
    <article className="ib-card ib-tool" aria-label={`工具调用 ${item.name}`}>
      <div className="ib-card-header">
        <span className="ib-card-title">
          {item.title ?? item.name}
          <span className="ib-meta"> · {item.name}</span>
        </span>
        <StatusBadge tone={toolStatusTone(item.status)}>{toolStatusLabel(item.status)}</StatusBadge>
      </div>
      {item.input !== undefined ? (
        <details>
          <summary>输入参数</summary>
          <pre className="ib-pre">{JSON.stringify(item.input, null, 2)}</pre>
        </details>
      ) : null}
      {item.output !== undefined ? (
        <details open>
          <summary>输出</summary>
          <pre className="ib-pre">{item.output}</pre>
        </details>
      ) : null}
      {item.error !== undefined ? (
        <pre className="ib-pre ib-diff-del" role="alert">
          {item.error}
        </pre>
      ) : null}
    </article>
  )
}

export function SessionTimeline({
  items,
  resolvingRequestId,
  onResolvePermission,
}: {
  items: readonly TimelineItem[]
  resolvingRequestId?: string | null
  onResolvePermission?: (requestId: string, decision: PermissionDecisionValue) => void
}) {
  if (items.length === 0) {
    return <EmptyState title="暂无消息" hint="在下方输入提示，开始与 Agent 协作。" />
  }
  return (
    <div className="ib-timeline" role="log" aria-live="polite" aria-label="会话时间线">
      {items.map((item) => {
        switch (item.kind) {
          case 'user':
            return (
              <article key={item.id} className="ib-card ib-message-user" aria-label="你的消息">
                <div className="ib-message-role">你</div>
                <div>{item.text}</div>
              </article>
            )
          case 'assistant':
            return (
              <article
                key={item.id}
                className="ib-card ib-message-assistant"
                aria-label="Agent 消息"
              >
                <div className="ib-message-role">Agent</div>
                <div className={item.completed ? undefined : 'ib-streaming-cursor'}>
                  {item.text}
                </div>
              </article>
            )
          case 'thinking':
            return (
              <details key={item.id} className="ib-card ib-thinking">
                <summary>{item.completed ? '思考过程' : '正在思考…'}</summary>
                <div className="ib-thinking-body">{item.text}</div>
              </details>
            )
          case 'tool':
            return <ToolCard key={item.id} item={item} />
          case 'plan':
            return (
              <section key={item.id} className="ib-card" aria-label="计划">
                <div className="ib-card-header">
                  <span className="ib-card-title">执行计划</span>
                </div>
                <ol className="ib-plan-list">
                  {item.steps.map((step, index) => (
                    <li key={step.id ?? index} data-status={step.status}>
                      {step.title}（{step.status}）
                    </li>
                  ))}
                </ol>
              </section>
            )
          case 'permission':
            return (
              <PermissionCard
                key={item.id}
                item={item}
                busy={resolvingRequestId === item.requestId}
                {...(onResolvePermission ? { onResolve: onResolvePermission } : {})}
              />
            )
          case 'notice':
            return (
              <div key={item.id} className="ib-meta" role="note">
                {item.text}
              </div>
            )
          default:
            return null
        }
      })}
    </div>
  )
}
