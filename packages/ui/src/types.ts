import type { SessionState } from '@inkbridge/protocol'

export interface SessionSummaryView {
  id: string
  workspaceId: string
  agentId: string
  state: SessionState
  lastSeq: number
  title?: string
  createdAt: number
  updatedAt: number
}

export interface ChangeSetFileView {
  path: string
  change: 'added' | 'modified' | 'deleted' | string
  baselineHash: string | null
  currentHash: string | null
  review: 'pending' | 'accepted' | 'discarded' | string
  additions: number
  deletions: number
  binary: boolean
}

export interface ChangeSetSummaryView {
  changeSetId: string
  sessionId: string
  status: string
  fileCount: number
  additions: number
  deletions: number
  files: ChangeSetFileView[]
}

export interface FileEntryView {
  path: string
  type: 'file' | 'directory' | string
  size?: number
}

export interface TerminalInfoView {
  id: string
  pid: number
  command: string
  args: string[]
  cwd: string
  cols: number
  rows: number
  startedAt: number
  running: boolean
  title?: string
}

export interface GitStatusView {
  branch: string | null
  files: Array<{ index: string; worktree: string; path: string }>
  clean: boolean
}

export type PermissionDecisionValue =
  'allow_once' | 'allow_session' | 'reject_once' | 'reject_always' | 'cancelled'
