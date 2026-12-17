export const AGENT_RUNTIME_PACKAGE = '@inkbridge/agent-runtime'

export { AcpAgentClient, buildFilteredEnv } from './acp-client.js'
export type { AcpUpdateTracker } from './acp-mapping.js'
export {
  createUpdateTracker,
  mapAcpPermissionRequest,
  mapAcpSessionUpdate,
  mapAcpToolStatus,
  selectPermissionOptionId,
  toAcpPermissionResponse,
} from './acp-mapping.js'
export type { AcpSessionRunnerOptions, PromptResult, StartedSession } from './session-runner.js'
export { AcpSessionRunner } from './session-runner.js'
export type {
  AcpAgentClientOptions,
  AcpAuthMethodView,
  AcpClientBridge,
  AcpFsBridge,
  AcpPermissionInput,
  AcpPermissionResult,
  AcpTerminalBridge,
  AcpTerminalCreateInput,
  AcpTerminalExitStatus,
  AcpTerminalOutput,
  AgentCapabilitiesView,
} from './types.js'
