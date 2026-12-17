# M1 Inc 2 报告：ACP 客户端 + 会话引擎闭环

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 2
- **相关决策**：[ADR-0010](../adr/0010-agent-integration.md)（三个首批 Agent 统一经 ACP 接入；M1 先实现 ACP v1）、[ADR-0003](../adr/0003-agent-abstraction-and-acp.md)、[ADR-0008](../adr/0008-local-storage.md)
- **环境**：Node.js 24.24.0（LTS，临时位于 `/tmp/node24`）+ pnpm 12.29.0；`@agentclientprotocol/sdk@2.15.0`（Apache-2.0，新增依赖已通过许可证白名单检查）

## 1. 本增量交付

### 1.1 `packages/core`

| 模块 | 内容 |
| --- | --- |
| `permission-broker.ts` | `PermissionBroker`：调用策略评估 → 自动允许/拒绝时同批追加 `permission.requested` + `permission.resolved` 并写审计；`ask` 时追加 `permission.requested`、进入待决状态并等待显式决定；`resolve` 校验决定、写 `permission.resolved` 与审计（主体、动作、目标、结果、策略依据、时间）、幂等（重复 `resolve` 不重复写事件/审计）、支持 `allow_once`/`allow_session`/`reject_once`/`reject_always`/`cancelled`；`listPending`；待决数量变化回调 `onPendingCountChange`；辅助 `createPendingPermissionTransitionHandler` 将会话状态在 `running ↔ awaiting_permission` 间同步（best-effort）。 |
| `events.ts` | `UsageUpdatedPayload` 扩展 `contextUsed`/`contextSize`/`costAmount`/`currency`（映射 ACP `usage_update`）。 |
| 导出 | `index.ts` 导出 permission broker 及辅助类型。 |

### 1.2 `packages/agent-runtime`（新增 `@agentclientprotocol/sdk` 依赖）

| 模块 | 内容 |
| --- | --- |
| `types.ts` | `AgentCapabilitiesView`、`AcpAuthMethodView`、`AcpPermissionInput/Result`、`AcpFsBridge`、`AcpTerminalBridge`、`AcpClientBridge`、`AcpAgentClientOptions` 等接口。 |
| `acp-mapping.ts` | `mapAcpSessionUpdate`：将 ACP v1 `session/update` 映射为宿主事件草稿（`agent_message_chunk`→`message.delta`、`agent_thought_chunk`→`thinking.delta`、`tool_call`/`tool_call_update`→`tool_call.started/updated/completed`（含状态映射 pending/in_progress→running/completed/failed 与内容提取）、`plan`→`plan.updated`、`usage_update`→`usage.updated`；未知更新忽略）；`mapAcpPermissionRequest`：从 `toolCall` 的 `kind`、`rawInput`（command/cwd/path）、`locations` 提取**结构化事实**（命令+cwd 或路径）并映射到核心 `PermissionRequest`/`PermissionSubject`；`selectPermissionOptionId`/`toAcpPermissionResponse`：按决定选择代理提供的 option，缺失对应 option 时返回 `cancelled` 而非误作批准。 |
| `acp-client.ts` | `AcpAgentClient`：以子进程启动 ACP Agent（过滤后的最小环境变量 `buildFilteredEnv`）、`ndJsonStream` + SDK `client()`；`initialize`（协商 `protocolVersion=1`，记录能力与 `authMethods`，生成 `AgentCapabilitiesView`）；`session/new`；`prompt`（串行化 `session/update` 写入、跟踪 messageId、`flushUpdates`）；`cancel`（`session/cancel` 通知）；`authenticate`（拒绝直接调用 terminal 类型认证方法）；`session/close`（能力支持时）；子进程崩溃/退出时关闭连接并回调 `onClosed`；处理客户端请求：`session/request_permission`（经权限回调并映射响应）、`fs/read_text_file`、`fs/write_text_file`、`terminal/create|output|wait_for_exit|kill|release`（存在 bridge 时在 `initialize` 中声明相应客户端能力；bridge 错误包装为 JSON-RPC `RequestError` 保留消息）。 |
| `session-runner.ts` | `AcpSessionRunner`：管理多个会话（M1 默认**一会话一 Agent 进程**）；`startSession`（创建宿主会话 → `starting` → 启动 ACP 客户端 → 初始化 → `session/new` → `idle`；失败转 `failed`）；`prompt`（校验 `idle` → `running` → 追加 `turn.started` + `user.message` → ACP prompt → 追加 `message.completed` + `turn.completed` → `idle`；异常转 `failed` 并清理）；`cancel`；`endSession`；`authenticate`；`getCapabilities`；代理权限查询/决定；`close`。Agent 进程崩溃时仅该会话失败、清理待决权限（取消）并不影响其他会话。 |
| `acp-mapping.test.ts` | 映射/环境过滤/权限选项选择单元测试（7 个）。 |

### 1.3 `packages/testkit`

- `acp-test-agent.ts`（构建产物 `dist/acp-test-agent.js`）：基于 SDK `agent()` 的确定性 ACP v1 测试代理；声明 `loadSession:false`、prompt 能力 image/embeddedContext、一个 agent 类型 authMethod(`test-login`)；支持按 prompt 指令执行场景：默认 echo（文本分片、思考、计划、用量）、`[tool]`、`[permission:write|outside|sensitive|command]`（发送 `tool_call`/`tool_call_update` 并请求权限，按返回 option 生成允许/拒绝/取消结果）、`[slow]`/`[cancel]`、`[crash]`、`[error]`、`[unknown]`（未知通知 + 扩展 `_meta`）、`[fs:read]`、`[fs:write]`、`[fs:write-sensitive]`、`[terminal]`。新增 `@agentclientprotocol/sdk` 依赖。

### 1.4 `packages/adapters/acp`

- 更新为启动预设配置包：`ACP_LAUNCH_PRESETS`（generic ACP、OpenCode `opencode acp`、`claude-agent-acp`、`codex-acp`）与 `resolveAcpPreset`；说明不执行隐式下载，命令名待 M2 接线时再次核实。

### 1.5 `apps/server`（无界面组合根 + 最小 CLI）

| 模块 | 内容 |
| --- | --- |
| `simple-bridge.ts` | `createSimpleBridge`：Inc 2 的最小客户端 fs/terminal 实现——**所有读写与命令先经 `PermissionBroker`**；读/写文件使用真实路径解析（解析符号链接/父目录），命令用 `spawn` 执行并收集输出/退出状态、支持 kill/release 与输出上限截断。文件写入/命令运行尚无变更集记录（Inc 3 替换为完整工作区服务）。 |
| `host.ts` | `HeadlessHost`：`HeadlessHost.open({ dataDir, workspaceRoot, agent, policy?, sensitivePaths?, autoDecideAsk?, bridgeFactory? })` 组合 `SqliteHostStore` + `SessionEngine` + `PermissionBroker`（含待决→`awaiting_permission` 状态同步钩子）+ `AcpSessionRunner` + 默认 simple bridge；提供 `startSession/prompt/cancel/endSession/authenticate/capabilities/listPendingPermissions/decidePermission/waitForPendingPermission/getProjection/store/close`。 |
| `main.ts` | CLI：`--version` / `--info` / `--help`；新增 `run-prompt --cwd <dir> --agent-command <cmd> [--agent-arg ...] [--agent-env K=V] --prompt <text> [--data-dir <dir>] [--allow-asks]`，输出会话状态、停止原因与事件列表；未传 `--allow-asks` 时需人工审批的权限请求默认自动拒绝（安全默认）。 |
| `index.ts` | 导出 `HeadlessHost` 与 `createSimpleBridge`。 |

### 1.6 契约测试 `tests/contract/acp/`（4 个文件、19 个测试）

| 场景 | 覆盖内容 |
| --- | --- |
| C-1（初始化/版本协商） | `protocolVersion=1`、能力视图、未支持能力标志（list/resume/close 为 false）、authMethods 展示 |
| C-2（会话创建） | `session/new` 返回 ACP 会话 ID；事件 `session.started` → `status_changed(starting)` → `status_changed(idle)`，seq 连续，会话列表可见 |
| C-3（流式更新） | 文本分片、思考、计划、用量、工具调用生命周期（started/updated/completed + 输出）、`message.completed`、`turn.completed` 与投影文本 `Echo: …` |
| C-4（权限请求） | 工作区写入 `ask` → `awaiting_permission` → 批准：事件+投影+审计（主体/目标/依据/requestId）；拒绝；取消（不视为批准）；敏感路径**自动硬拒绝**（无待决、basis=sensitive_path、target 为解析路径）；命令请求包含 command+cwd 结构化事实 |
| C-5（回合取消） | `[slow]` 中 `session/cancel` → `stopReason=cancelled`、无后续输出、投影标记完成、会话可继续下一次提示 |
| C-6（未知兼容） | 未知通知 + 扩展 `_meta` 不崩溃，流式输出完整，后续提示可用 |
| C-7（错误/畸形） | 非 JSON-RPC 输出的 Agent：初始化失败、会话标记 failed、存储仍健康；Agent 返回 JSON-RPC 错误：提示被拒绝、会话 failed、无待决权限 |
| C-8（崩溃隔离） | 回合中 Agent 进程退出：该会话 failed，同 Host 上新建会话（新进程）正常工作 |
| C-9（客户端方法经权限代理） | `fs/read_text_file` 工作区内自动允许并审计；`fs/write_text_file` 需批准、批准后落盘、拒绝后不落盘、敏感路径自动拒绝；`terminal/create` 经命令审批后执行并返回输出/退出码 |
| C-10（认证） | 展示 `test-login` 认证方法并成功触发 agent 类型认证；未知方法报错；会话仍可用 |

## 2. 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**：typecheck 13 包、Biome 0 问题、边界检查（13 包/48 源文件）、许可证检查（126 第三方包）、单元、集成、契约、构建全部通过 |
| 单元测试 | 12 文件 / **46 测试**通过（含 `permission-broker.test.ts` 5 项、`acp-mapping.test.ts` 7 项） |
| 集成测试 | 1 文件 / 1 测试通过（存储崩溃恢复） |
| 契约测试 | 4 文件 / **19 测试**通过（约 3.3 s） |
| CLI 无界面闭环（测试代理 echo） | `run-prompt` 输出 state=idle、stopReason=end_turn、14 条事件（含 thinking/message/plan/usage/完成） |
| CLI 权限默认拒绝 | `[permission:write]`（无 `--allow-asks`）：`permission.resolved=reject_once`，最终消息 `write-rejected` |
| CLI 权限自动允许（演示） | `[permission:write] --allow-asks`：`permission.resolved=allow_once`，最终消息 `write-allowed` |

## 3. 已知限制与后续

1. **仅 ACP v1**：按 [ADR-0010](../adr/0010-agent-integration.md) 计划，ACP v2（`experimental/v2` 双版本处理链路）在 M2 加入；当前客户端仅协商 v1，Agent 返回非 1 版本时明确报错。
2. **真实 Agent 冒烟未执行**：本环境未安装/登录 OpenCode、Claude Agent、Codex 等真实 ACP Agent；契约测试全部使用确定性 ACP 测试代理。按 [14](../14-m1-kickoff.md) 的 V-4 要求，在具备 Agent 的环境按需运行最小互通冒烟并记录兼容性矩阵。
3. **客户端 fs/terminal 方法为 Inc 2 简化桥**：`simple-bridge` 使用普通子进程而非 PTY、无 Shell 集成、无变更集/Git 记录；将在 Inc 3 由 `packages/workspace` 完整服务替换（权限代理入口不变）。
4. **会话恢复/列表/加载**：测试代理声明 `loadSession:false` 且未实现 `session/list`/`session/resume`；客户端已按能力视图暴露降级（C-1/C-2 验证）。恢复流程在 M2 适配器阶段按实际 Agent 能力完善。
5. **终端类认证方法**：客户端记录并展示 `terminal` 类型 authMethod，但直接调用 `authenticate` 会被拒绝并提示以独立登录进程运行；完整终端登录流程待后续。
6. **事件/状态同步细节**：`AcpSessionRunner` 的 `turn.started`/`user.message` 在提示调用前写入；Agent 崩溃时未完成回合没有 `turn.completed`，以 `session.status_changed → failed`（reason 含 `agent_error:`/`agent_process_exited:`）表达失败；M1 的 E2E-6 将按此断言。
7. **测试代理的 `[permission:outside]` 等场景**：已实现于测试代理，但 `simple-bridge` 的路径解析仍基于词法/真实路径；工作区外路径审批在 C-4 已由核心策略覆盖，文件/终端桥的边界测试将在 Inc 3 与工作区服务一并扩展。
8. **Inc 2 尚未完成的计划外事项**：真实 Agent 冒烟、ACP v2、完整认证流程、变更集写入记录，均按计划在 M2/Inc 3 完成。

## 4. 下一步

- **Inc 3 · 工作区服务最小集**：文件服务与路径边界、基线快照与变更集（按文件接受/丢弃）、终端 PTY 与 Shell 集成、命令运行记录、Git 状态/差异/暂存/提交、`packages/workspace` 替换 `simple-bridge`、权限代理接入 Agent 文件/终端调用；详见 [14 · 第 6 节](../14-m1-kickoff.md)。
- 有网络环境时补做 V-1/V-2（Electron 运行时）与真实 ACP Agent 最小互通冒烟（V-4）。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [ADR-0010 首批 Agent 接入](../adr/0010-agent-integration.md)、[ADR-0003 统一 Agent 抽象](../adr/0003-agent-abstraction-and-acp.md)
- [M1 Inc 1 报告](inc1-report.md)、[M1 Inc 0 报告](inc0-report.md)
