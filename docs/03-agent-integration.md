# 03 · Agent 接入

Inkbridge 的核心价值之一是让不同 Agent 在同一工作台里获得一致体验。本文描述统一抽象、ACP 一等支持、针对非 ACP Agent 的适配器策略，以及内部事件模型。

## 1. 设计目标

- **不绑定任何 Agent**：Agent 是可替换的后端；Inkbridge 自带 ACP 客户端与少量官方适配器，第三方可贡献更多。
- **统一而不抹平差异**：用稳定的内部事件模型表达共性；Agent 特有能力（如子 Agent、计划模式、特定工具）通过能力声明与扩展字段暴露，界面按能力渐进增强。
- **以结构化协议优先**：优先使用 ACP、官方 SDK、结构化输出流；尽量不依赖解析终端 TUI 画面这类脆弱方式。
- **进程隔离与可监管**：每个会话的 Agent 运行在独立子进程中，便于取消、限额、审计与崩溃恢复。

## 2. 接入方式分类

| 类别 | 说明 | 示例 | 首选接入手段 |
| --- | --- | --- | --- |
| A · ACP 原生 | 直接实现 Agent Client Protocol | 任何 ACP 兼容 Agent | 内置 ACP 客户端直连 |
| B · 无头/结构化 CLI | CLI 提供非交互或结构化输出模式、SDK | Claude Code、Codex、OpenCode | 官方 SDK 或结构化输出模式，经适配器转换 |
| C · 仅交互式终端 | 只有 TUI 或普通 REPL | 长尾 CLI Agent | PTY 包装适配器（尽力而为，能力受限，明确标注） |

**优先顺序**：若一个 Agent 已支持 ACP 或可用的结构化接口，就绝不使用类别 C。Claude Code、Codex、OpenCode 都归入类别 B；它们是否/何时提供 ACP 入口或更合适的集成方式，需要在实现前逐一调研并记录为 ADR（见 [09](09-open-decisions.md) D7）。

## 3. ACP：一等协议

[Agent Client Protocol（ACP）](https://agentclientprotocol.com/) 是一个面向代码编辑器的开放协议，定义了客户端（编辑器/IDE/工作台）与 Agent 之间的结构化通信，通常基于 JSON-RPC 通过 stdio 传输。它的方向与 Inkbridge 的需求高度一致：

- **会话与提示**：初始化握手与能力协商、创建/加载会话、发送提示、取消。
- **流式更新**：Agent 以通知形式推送消息片段、思考片段、工具调用状态、计划更新等。
- **权限请求**：Agent 在执行敏感操作前向客户端请求许可；客户端可允许或拒绝，并可记住选择。
- **客户端提供的能力**：文件读写、终端创建与输出等由客户端作为对端提供给 Agent，使 Host 能统一实施权限策略、记录变更集与审计。
- **认证与配置**：Agent 可能要求认证方法或会话配置项（模型、模式等），由客户端呈现给用户。

> 具体方法名、字段与能力集合以对应版本的 ACP 规范为准。本文不复制规范细节，只描述 Inkbridge 如何扮演 ACP 客户端角色。

### 3.1 Inkbridge 作为 ACP 客户端的职责

1. **发现与启动**：根据适配器/用户配置找到 Agent 可执行文件与启动参数，在受控环境（工作目录、过滤后的环境变量）中启动。
2. **握手与能力协商**：记录 Agent 声明的能力与认证要求；若需要认证，通过 Host 的凭证流程完成。
3. **会话生命周期**：把 Inkbridge 会话与 ACP 会话对应；支持恢复已有 ACP 会话（若 Agent 支持）。
4. **事件归一化**：把 ACP 更新通知转换为内部事件（见第 5 节），保留必要的原始载荷用于诊断与回放。
5. **文件与终端回调**：客户端侧的文件系统与终端方法不直接裸奔到磁盘/PTY，而是经由工作区服务与权限代理执行；所有写入记入变更集。
6. **权限桥接**：把 ACP 权限请求映射为统一审批流程（可能自动策略放行或转人工），把用户决定返回给 Agent。
7. **终止与清理**：取消、超时与进程回收；记录结束原因。

> **ACP v1 与 v2 说明（2026-12-16 调研，详见 [ADR-0010](adr/0010-agent-integration.md)）**：ACP 目前 v1 与 v2（Preview）并存，官方建议实现方同时支持并按连接在 `initialize` 中协商版本。v2 将回合状态改为 `state_update`（running/idle/requires_action/unknown + 停止原因）、权限请求拆分为 `title`/`description` 与结构化 `subject`（tool_call / command）、**移除了客户端提供的文件系统与终端方法**（Agent 自行执行并通过 diff 内容与 Agent 自有终端流上报，客户端能力改由 MCP 提供）。因此：v1 路径由 Host 通过权限代理与工作区服务提供文件/终端方法；v2 路径依赖隔离 worktree、结构化权限请求与 diff 观测形成变更集。

### 3.2 版本兼容

- 启动握手时记录 ACP 协议版本；Host 内部按能力标志而非版本号分支，按协商版本分派 v1/v2 处理器（基于 `@agentclientprotocol/sdk`）。
- 对未知通知/字段保持前向兼容（忽略并可记录），对必需方法缺失则降级并在界面提示。
- 适配器与 ACP 客户端实现应可独立升级；协议契约测试使用录制交互回放。

## 4. 非 ACP Agent 的适配器

适配器（Agent Adapter）负责把某类 Agent 的交互翻译为统一的内部接口。每个适配器声明：

- **标识与版本**、兼容的 Agent 版本探测方式；
- **能力清单**（见第 6 节）；
- **启动与认证方式**（可执行文件发现、参数、环境变量、登录流程）；
- **会话创建/恢复/取消/结束**的具体实现；
- **事件映射**与 **工具名称归一化**；
- **权限语义**：该 Agent 的审批请求如何映射到统一模型，哪些操作无法拦截（需如实标注）。

### 4.1 官方适配器（规划）

| 适配器 | 接入路径（2026-12-16 调研确定，见 [ADR-0010](adr/0010-agent-integration.md)） |
| --- | --- |
| Claude Code | 经 ACP 适配器 `@agentclientprotocol/claude-agent-acp`（封装 Claude Agent SDK，Apache-2.0）接入；支持工具调用与权限请求、终端、TODO、子 Agent 记录、Slash 命令、MCP、图片等。 |
| Codex | 经 ACP 适配器 `@agentclientprotocol/codex-acp`（封装 Codex App Server，Apache-2.0 以仓库 LICENSE 为准）接入；支持会话选项（模型、推理强度、审批/沙箱模式）、权限请求、命令/文件变更、MCP、终端输出、计划、用量、子 Agent 会话等。 |
| OpenCode | 使用原生 `opencode acp` 子命令（MIT）接入；支持会话列表/恢复/分叉/删除、取消、配置项、MCP、权限、提问、压缩、用量、子会话等；`@opencode/sdk` 作为备选。 |

> 以上为已确定的接入路径（[ADR-0010](adr/0010-agent-integration.md)）。三个首批 Agent 均以 ACP 入口为首选，官方适配器配置包主要提供可执行文件发现、默认参数、认证引导、工具名称归一化与能力校验；许可证、版本与能力在实现前须再次核实，仅通过公开、受支持的方式集成。

### 4.2 通用适配器形态

- **进程内/子进程 SDK 适配器**：把 SDK 调用包装为适配器；适用于提供官方 SDK 的 Agent。
- **结构化 CLI 适配器**：启动 Agent CLI 并解析其 JSON/NDJSON 事件流；适用于提供无头模式的工具。
- **PTY 包装适配器（兜底）**：在伪终端中运行交互式 Agent，输出以终端流呈现，输入以文本注入；能力显著受限（无法结构化权限、难以可靠判断回合结束）。仅作为实验性支持，界面需明确提示。

### 4.3 适配器接口草案（概念层，非最终 API）

```
interface AgentAdapter {
  readonly id: string
  readonly capabilities: AgentCapabilities
  detect(): Promise<DetectedAgent | null>
  authenticate?(ctx): Promise<void>
  startSession(opts: StartSessionOptions): Promise<AgentSessionHandle>
  resumeSession?(handle: StoredSessionRef, opts): Promise<AgentSessionHandle>
}

interface AgentSessionHandle {
  prompt(input: PromptInput): Promise<void>
  cancel(): Promise<void>
  respondToPermission(requestId, decision): Promise<void>
  updateConfig?(config: SessionConfigPatch): Promise<void>
  dispose(): Promise<void>
  // 事件通过异步流/回调输出：message、thinking、toolCall、permission、plan、usage、ended ...
}
```

接口的最终形态取决于技术栈选型（[09](09-open-decisions.md) D1/D7），此处只固定语义。

## 5. 统一事件模型

会话事件是 Inkbridge 的内部事实来源（见 [04](04-sessions-and-data-model.md)）。与 Agent 交互相关的事件类型：

| 事件 | 含义 |
| --- | --- |
| `session.started` | 会话开始，含 Agent 标识、能力、工作目录 |
| `turn.started` / `turn.completed` | 一次提示-响应回合的边界；完成时附带停止原因 |
| `message.delta` / `message.completed` | Agent 文本输出的增量与最终内容 |
| `thinking.delta` / `thinking.completed` | 可选的思考/推理摘要（若 Agent 暴露） |
| `tool_call.started` / `tool_call.updated` / `tool_call.completed` | 工具调用生命周期：名称（归一化+原名）、参数、进度、结果、错误 |
| `permission.requested` / `permission.resolved` | 权限审批请求与决定（允许/拒绝、是否记住、决策者） |
| `change_set.updated` | 文件变更集更新（文件列表、增删行数，详见 [07](07-workspace-tools.md)） |
| `plan.updated` | Agent 计划/待办列表更新 |
| `terminal.output` / `terminal.exit` | 与 Agent 关联的终端输出与退出 |
| `usage.updated` | token/费用等用量信息 |
| `session.status_changed` | 空闲、运行中、等待审批、等待输入、已暂停等 |
| `session.ended` | 会话结束及原因 |

约定：

- 每个事件带单调递增的会话内序号 `seq`、时间戳、来源（Agent/终端/用户/插件）与 schema 版本。
- 事件载荷以归一化字段为主，附带可选的 `raw` 原始数据用于诊断与回放；`raw` 不参与 UI 逻辑。
- 同一回合内事件顺序必须确定；并行工具调用的结果以 `toolCallId` 关联，不依赖到达顺序。
- 未识别的 Agent 特有事件映射为 `ext.<adapterId>.<type>` 扩展事件，UI 可忽略或由对应插件渲染。

## 6. 能力声明与降级

```ts
interface AgentCapabilities {
  streaming: boolean
  sessionResume: boolean
  sessionList: boolean
  toolApproval: "structured" | "none"
  fileChangeTracking: "native" | "observed" | "none"
  imageInput: boolean
  planMode: boolean
  subagents: boolean
  mcpServers: boolean
  usageReporting: boolean
  configurableModels: boolean
  worktreeIsolation: boolean   // 能否在隔离工作区中作业
  // 以及扩展能力键
}
```

UI 根据能力显示或隐藏功能（例如不支持 `sessionResume` 的 Agent 不显示"恢复会话"），而不是假装支持。适配器必须如实声明，测试套件校验声明与行为一致。

## 7. 进程与环境管理

- **启动环境**：为 Agent 子进程构造最小化且可配置的环境变量集；默认不继承与 Agent 无关的密钥变量；可由用户显式追加。
- **工作目录**：绑定到会话所在工作区/隔离 worktree；禁止越界写入由权限代理保证。
- **终端工具**：Agent 请求的终端命令经权限代理决定是否放行，并在会话时间线中可见；命令在 PTY 中执行时，用户可实时观察并可中断。
- **资源与超时**：可配置单会话并发数、后台进程数上限、空闲超时；关闭会话时回收整个进程组。
- **崩溃处理**：捕获退出码与 stderr 尾部；保留已产生事件；根据策略提示用户重启或恢复。

## 8. 与工具协议的关系（MCP）

MCP（Model Context Protocol）解决的是 Agent 与工具/数据源之间的连接；ACP 解决的是客户端与 Agent 之间的连接。二者互补而非竞争：Inkbridge 可以管理并注入 MCP 服务器配置给支持该能力的 Agent，也可以在未来把 Inkbridge 的某些工作区能力以 MCP 形式暴露给 Agent。1.0 中 MCP 配置管理为可选增强，不属于会话核心路径。

## 9. 相关文档

- 会话与事件存储：[04-sessions-and-data-model.md](04-sessions-and-data-model.md)
- 工作区工具与权限：[07-workspace-tools.md](07-workspace-tools.md)
- 待定选型（D1/D7）：[09-open-decisions.md](09-open-decisions.md)
- [ADR-0003](adr/0003-agent-abstraction-and-acp.md)
