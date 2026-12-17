import type { SessionState } from '@inkbridge/protocol'

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

export interface StateLabel {
  label: string
  tone: BadgeTone
  /** True when the session is waiting for a human decision. */
  waiting: boolean
}

const SESSION_STATE_LABELS: Record<SessionState, StateLabel> = {
  created: { label: '已创建', tone: 'neutral', waiting: false },
  starting: { label: '启动中', tone: 'info', waiting: false },
  idle: { label: '空闲', tone: 'neutral', waiting: false },
  running: { label: '运行中', tone: 'info', waiting: false },
  awaiting_permission: { label: '等待你审批', tone: 'warning', waiting: true },
  awaiting_input: { label: '等待你输入', tone: 'warning', waiting: true },
  paused: { label: '已暂停', tone: 'warning', waiting: false },
  failed: { label: '失败', tone: 'danger', waiting: false },
  ended: { label: '已结束', tone: 'neutral', waiting: false },
  archived: { label: '已归档', tone: 'neutral', waiting: false },
}

export function sessionStateInfo(state: SessionState): StateLabel {
  return SESSION_STATE_LABELS[state] ?? { label: state, tone: 'neutral', waiting: false }
}

export function toolStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return '等待中'
    case 'running':
      return '运行中'
    case 'completed':
      return '已完成'
    case 'failed':
      return '失败'
    case 'cancelled':
      return '已取消'
    default:
      return status
  }
}

export function toolStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'running':
      return 'info'
    case 'completed':
      return 'success'
    case 'failed':
      return 'danger'
    case 'cancelled':
      return 'warning'
    default:
      return 'neutral'
  }
}

export function changeKindLabel(change: string): string {
  switch (change) {
    case 'added':
      return '新增'
    case 'modified':
      return '修改'
    case 'deleted':
      return '删除'
    default:
      return change
  }
}

export function reviewLabel(review: string): string {
  switch (review) {
    case 'pending':
      return '待审阅'
    case 'accepted':
      return '已接受'
    case 'discarded':
      return '已丢弃'
    default:
      return review
  }
}

export function reviewTone(review: string): BadgeTone {
  switch (review) {
    case 'accepted':
      return 'success'
    case 'discarded':
      return 'neutral'
    default:
      return 'warning'
  }
}

export function permissionDecisionLabel(decision: string): string {
  switch (decision) {
    case 'allow_once':
      return '已批准（一次）'
    case 'allow_session':
      return '已批准（本会话）'
    case 'reject_once':
      return '已拒绝'
    case 'reject_always':
      return '已拒绝（始终）'
    case 'cancelled':
      return '已取消'
    default:
      return decision
  }
}

export function connectionStateLabel(state: string): string {
  switch (state) {
    case 'connected':
      return '已连接 Host'
    case 'connecting':
      return '正在连接…'
    case 'reconnecting':
      return '连接中断，正在重连…'
    case 'disconnected':
      return '未连接'
    case 'closed':
      return '连接已关闭'
    default:
      return state
  }
}
