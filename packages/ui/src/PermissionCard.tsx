import { permissionDecisionLabel } from './labels'
import type { TimelinePermissionItem } from './timeline'
import type { PermissionDecisionValue } from './types'

function structuredFacts(item: TimelinePermissionItem): string[] {
  const facts: string[] = []
  const subject = item.subject
  if (subject?.command) {
    facts.push(`命令：${subject.command}`)
    if (subject.cwd) facts.push(`目录：${subject.cwd}`)
  } else if (subject?.path) {
    facts.push(`路径：${subject.path}`)
  } else if (subject?.description) {
    facts.push(subject.description)
  }
  if (facts.length === 0 && item.description) facts.push(item.description)
  return facts
}

export function PermissionCard({
  item,
  busy = false,
  onResolve,
}: {
  item: TimelinePermissionItem
  busy?: boolean
  onResolve?: (requestId: string, decision: PermissionDecisionValue) => void
}) {
  const facts = structuredFacts(item)
  return (
    <section className="ib-card" aria-label="权限请求" data-request-id={item.requestId}>
      <div className="ib-card-header">
        <span className="ib-card-title">需要授权：{item.title}</span>
        {item.status === 'resolved' && item.decision ? (
          <span className="ib-badge">{permissionDecisionLabel(item.decision)}</span>
        ) : (
          <span className="ib-badge ib-badge-warning">等待审批</span>
        )}
      </div>
      {facts.length > 0 ? (
        <div className="ib-facts">{facts.join('\n')}</div>
      ) : (
        <div className="ib-meta">未提供结构化详情，请谨慎决定</div>
      )}
      {item.status === 'resolved' ? (
        <div className="ib-meta">
          {item.decision ? permissionDecisionLabel(item.decision) : '已处理'}
          {item.decidedBy?.kind ? ` · 决定者：${item.decidedBy.kind}` : ''}
          {item.policyBasis ? ` · 依据：${item.policyBasis}` : ''}
        </div>
      ) : (
        <div className="ib-actions">
          <button
            type="button"
            className="ib-button ib-button-primary"
            disabled={busy}
            onClick={() => onResolve?.(item.requestId, 'allow_once')}
          >
            批准一次
          </button>
          <button
            type="button"
            className="ib-button"
            disabled={busy}
            onClick={() => onResolve?.(item.requestId, 'allow_session')}
          >
            本会话允许
          </button>
          <button
            type="button"
            className="ib-button ib-button-danger"
            disabled={busy}
            onClick={() => onResolve?.(item.requestId, 'reject_once')}
          >
            拒绝
          </button>
        </div>
      )}
    </section>
  )
}
