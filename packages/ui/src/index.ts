import { CLIENT_SDK_PACKAGE, SUPPORTED_PROTOCOL_VERSION } from '@inkbridge/client-sdk'
import { PROTOCOL_VERSION } from '@inkbridge/protocol'

export const UI_PACKAGE = '@inkbridge/ui'

/** Skeleton status descriptor used by the placeholder web app in Inc 0. */
export const UI_SKELETON_INFO = {
  uiPackage: UI_PACKAGE,
  clientSdkPackage: CLIENT_SDK_PACKAGE,
  protocolVersion: PROTOCOL_VERSION,
  supportedProtocolVersion: SUPPORTED_PROTOCOL_VERSION,
} as const

export { ChangeSetPanel, DiffView } from './ChangeSetPanel.js'
export type { CodeViewProps } from './CodeView.js'
export { CodeView } from './CodeView.js'
export { Banner, EmptyState, LoadingBlock, SessionStateBadge, StatusBadge } from './components.js'
export { FilePanel } from './FilePanel.js'
export { GitPanel } from './GitPanel.js'
export type { BadgeTone, StateLabel } from './labels.js'
export {
  changeKindLabel,
  connectionStateLabel,
  permissionDecisionLabel,
  reviewLabel,
  reviewTone,
  sessionStateInfo,
  toolStatusLabel,
  toolStatusTone,
} from './labels.js'
export { PermissionCard } from './PermissionCard.js'
export { SessionList } from './SessionList.js'
export { SessionTimeline } from './SessionTimeline.js'
export { TerminalPanel } from './TerminalPanel.js'
export type {
  TimelineAssistantItem,
  TimelineItem,
  TimelineNoticeItem,
  TimelinePermissionItem,
  TimelinePermissionSubject,
  TimelinePlanItem,
  TimelinePlanStep,
  TimelineThinkingItem,
  TimelineToolItem,
  TimelineUserItem,
} from './timeline.js'
export {
  buildTimeline,
  deriveSessionState,
  pendingPermissionItems,
} from './timeline.js'
export type {
  ChangeSetFileView,
  ChangeSetSummaryView,
  FileEntryView,
  GitStatusView,
  PermissionDecisionValue,
  SessionSummaryView,
  TerminalInfoView,
} from './types.js'
