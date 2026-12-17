export const WORKSPACE_PACKAGE = '@inkbridge/workspace'

export {
  type ChangeSetFileView,
  ChangeSetService,
  type ChangeSetServiceOptions,
  type ChangeSetSummary,
} from './change-set.js'
export {
  buildCommandEnv,
  type CommandRunHandle,
  type CommandRunInput,
  CommandRunner,
  type CommandRunnerOptions,
  type CommandRunRecord,
} from './command-runner.js'
export {
  DEFAULT_IGNORE_DIRS,
  type FileEntry,
  type ReadTextOptions,
  WorkspaceFileService,
  type WorkspaceFileServiceOptions,
} from './file-service.js'
export {
  type GitCommitResult,
  type GitFileStatus,
  type GitLogEntry,
  type GitStatusResult,
  WorkspaceGitService,
} from './git-service.js'
export {
  assertSafeRelativePath,
  type ResolvedWorkspacePath,
  resolveExternalPath,
  resolveWorkspacePath,
} from './paths.js'
export {
  bashShellIntegrationSnippet,
  type ShellIntegrationEvent,
  type ShellIntegrationEventType,
  ShellIntegrationParser,
} from './shell-integration.js'
export {
  type TerminalCreateOptions,
  type TerminalExitInfo,
  type TerminalInfo,
  TerminalService,
  type TerminalServiceOptions,
  TerminalSession,
} from './terminal-service.js'
