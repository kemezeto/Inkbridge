import type { SessionState } from '@inkbridge/protocol'
import type { ReactNode } from 'react'
import { type BadgeTone, sessionStateInfo } from './labels'

export function StatusBadge({
  tone = 'neutral',
  children,
}: {
  tone?: BadgeTone
  children: ReactNode
}) {
  const toneClass = tone === 'neutral' ? '' : ` ib-badge-${tone}`
  return <span className={`ib-badge${toneClass}`}>{children}</span>
}

export function SessionStateBadge({ state }: { state: SessionState }) {
  const info = sessionStateInfo(state)
  return <StatusBadge tone={info.tone}>{info.label}</StatusBadge>
}

export function Banner({
  tone = 'info',
  children,
  action,
}: {
  tone?: 'info' | 'warning' | 'danger'
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <div className={`ib-banner ib-banner-${tone}`} role="status">
      <div>{children}</div>
      {action}
    </div>
  )
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="ib-empty">
      <div className="ib-empty-title">{title}</div>
      {hint ? <div>{hint}</div> : null}
    </div>
  )
}

export function LoadingBlock({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="ib-empty" aria-busy="true">
      {label}
    </div>
  )
}
