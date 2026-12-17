# ADR-0010 · 首批 Agent 接入：统一经 ACP 客户端接入，同时支持 ACP v1 与 v2

- **状态**：Accepted
- **日期**：2026-12-16
- **对应决策**：[09-open-decisions.md](../09-open-decisions.md) D7
- **相关文档**：[03-agent-integration.md](../03-agent-integration.md)、[ADR-0003](0003-agent-abstraction-and-acp.md)、[ADR-0005](0005-core-language-and-runtime.md)

## 背景

[ADR-0003](0003-agent-abstraction-and-acp.md) 已确定"统一 Agent 抽象，ACP 为一等协议，其余 Agent 通过适配器接入"。M1 需要选定一个真实可用的 ACP Agent 跑通闭环；M2 需要交付 Claude Code、Codex、OpenCode 三个官方适配器并统一能力与权限语义。原设计文档中的适配器思路是"优先使用官方 SDK 或无头 CLI 适配"，但技术生态已发生变化，需要基于最新公开资料重新核实。

**调研时间：2026-12-16**（信息来源见文末"参考资料"；所有版本号、能力与许可证在实现前须再次核实）。

### 调研发现摘要

1. **ACP 已演进到 v2（Preview）**：协议站点同时提供 v1 与 v2 规范；官方迁移指南明确建议实现方**同时支持 v1 与 v2**，按连接在 `initialize` 中协商版本（v1-only Agent 仍很常见；v2 稳定基线已可构建，但整体仍为 Preview、尚未冻结）。TypeScript 官方 SDK `@agentclientprotocol/sdk`（调研时 2.15.0，Apache-2.0）提供 client/agent 两端实现，v2 入口为 `@agentclientprotocol/sdk/experimental/v2`（含 v1/v2 双版本路由）。
2. **三个首批 Agent 现在都有 ACP 入口**：
   - **Claude Code**：官方 ACP 适配器 `@agentclientprotocol/claude-agent-acp`（调研时 0.118.0，Apache-2.0，仓库活跃），基于官方 **Claude Agent SDK** 实现 ACP Agent，支持工具调用与权限请求、终端、TODO、子 Agent 记录、Slash 命令、MCP、图片等。
   - **Codex**：ACP 适配器 `@agentclientprotocol/codex-acp`（调研时 2.16.0；LICENSE 文件为 Apache-2.0，GitHub 元数据未识别 SPDX），启动 Codex App Server 并在 ACP 与 Codex 事件之间转换；支持认证方式、会话选项（模型、推理强度、审批/沙箱模式等）、权限请求、命令/文件变更、MCP 工具、终端输出、计划、用量、子 Agent 会话、会话游标/分叉/回退等。
   - **OpenCode**：原生内置 ACP：`opencode acp` 以 stdio 方式作为 ACP Agent 运行（文档标注使用 ACP 协议版本 1；MIT 许可；一个进程可服务多个 ACP 会话；支持会话列表/恢复/分叉/删除/附加目录、取消、配置项、MCP、权限、提问、压缩、用量、子会话等）。另有 `@opencode/sdk`（可内嵌 OpenCode 主机）与客户端 SDK，可作为 ACP 能力不足时的备选。
   - 此外官方 ACP Registry 与 Agents 列表还列出了大量第三方 Agent，可作为后续长尾接入来源。
3. **ACP v2 的关键变化（对架构有影响）**：
   - 生命周期：`session/prompt` 响应仅表示"消息已插入"，回合状态由 `state_update`（`running` / `idle` / `requires_action` / `unknown` + 停止原因）表达；提示生命周期与后台活动解耦；新增 `session/resume`/`session/close`，`session/load` 取消。
   - 权限请求：`session/request_permission` 拆分为 `title`/`description` 与结构化 `subject`（`tool_call` 或含 `command`、`cwd` 的 `command` 类型），便于展示结构化事实。
   - **移除客户端提供的文件系统与终端方法**（v1 的 `fs/read_text_file`、`fs/write_text_file`、`terminal/*` 及对应客户端能力）；Agent 自行执行文件与命令，通过 diff 内容、Agent 自有终端流与权限请求与客户端交互；如客户端要提供文件/命令能力，建议以 MCP 服务器形式提供。
   - 其余：能力声明由布尔变为对象支持标记、工具调用更新改为 upsert/补丁语义、消息需要 ID、支持子 Agent 会话、扩展与未知值前向兼容等。

## 决策驱动因素

1. **契约统一**：三个目标 Agent 若都经 ACP 接入，Host 只需一套客户端实现、一个统一事件归一化层与一套权限桥接，界面与适配器成本最低，最符合"多 Agent 统一视窗"。
2. **受支持与可维护**：优先使用官方组织维护、持续更新、许可证兼容（Apache-2.0/MIT）的适配器与 SDK，而非自行解析各 CLI 输出或逆向接口。
3. **版本兼容**：ACP v1 仍广泛存在、v2 为 Preview；需按协议指南做双版本支持与逐连接协商，不能只押注单一版本。
4. **权限与安全语义**：v1 可由 Host 代理文件/终端调用；v2 由 Agent 自行执行，需要依赖工作区隔离（worktree）、权限请求展示与策略，不能假设一定能在 Host 层拦截所有文件写入。
5. **供应链与分发**：适配器作为独立可执行/npm 包运行，版本锁定、许可证与来源审计需明确策略。
6. **渐进增强与备选**：若某 Agent 的 ACP 入口缺失关键能力，保留以其官方 SDK 编写专用适配器的路径，但不作为首选。

## 候选方案

### 方案 A · 全部经 ACP 客户端接入（推荐）
- 描述：Host 内置 ACP 客户端（基于官方 TypeScript SDK，双版本路由）；Claude Code / Codex / OpenCode 分别通过 `claude-agent-acp`、`codex-acp` 与原生 `opencode acp` 三个 ACP 入口接入；M1 用一个 ACP Agent（含 ACP 测试代理）跑通闭环；`AgentAdapter` 接口保留给非 ACP Agent 与插件贡献。
- 优点：单一契约与事件模型；复用官方维护的适配器；ACP Registry 可扩展长尾；权限请求有标准语义；v1/v2 协商由协议统一处理。
- 缺点 / 风险：依赖外部适配器的质量与更新节奏（如 codex-acp 有较多开放 issue）；ACP v2 仍在 Preview，接口可能变化；v2 下 Agent 自带文件/终端执行，Host 的拦截面变小，需要隔离与策略补位；适配器本身也是需要用户信任的进程（与所有 Agent 相同的威胁边界）。

### 方案 B · 各自使用官方 SDK / 无头 CLI 编写专用适配器
- 描述：Host 直接嵌入 Claude Agent SDK、OpenCode SDK、Codex SDK/App Server 协议，各自适配到统一事件模型。
- 优点：可直达各 Agent 全部特性；不依赖中间适配器。
- 缺点 / 风险：三套协议持续维护、变更频繁；与 ACP 生态脱节；权限/文件/终端语义需各自映射；恰好是 ACP 适配器已经在做的工作，重复建设且更难统一。

### 方案 C · 混合：OpenCode 用原生 ACP，Claude/Codex 用官方 SDK 自建适配器
- 优点：对 Claude/Codex 的控制更直接。
- 缺点：同时维护 ACP 与两套私有协议；长期维护成本接近方案 B。

## 决定

采用 **方案 A：三个首批 Agent 统一经 ACP 客户端接入**，并保留通过 `AgentAdapter` 接口接入非 ACP Agent 的通用能力与后续替换空间。

### 1. 首批接入路径

| Agent | 接入入口（提案） | 许可（调研时） | 说明 |
| --- | --- | --- | --- |
| 任意 ACP Agent / 测试代理 | Host 内置 ACP 客户端直连 | — | M1 交付 |
| Claude Code | `@agentclientprotocol/claude-agent-acp`（封装 Claude Agent SDK） | Apache-2.0 | M2 官方适配器配置包 |
| Codex | `@agentclientprotocol/codex-acp`（封装 Codex App Server） | Apache-2.0（以仓库 LICENSE 为准） | M2 官方适配器配置包 |
| OpenCode | 原生 `opencode acp` 子命令 | MIT | M2 官方适配器配置包；`@opencode/sdk` 作为备选 |

- "官方适配器"在实现上主要是**预置的启动配置与能力/权限语义映射**（可执行文件发现、默认参数、认证引导、工具名称归一化、能力声明校验），而不是为每个 Agent 重写通信协议。
- 用户可覆盖可执行文件路径与参数；提供"由用户安装"与"由 Inkbridge 管理的固定版本安装（带校验）"两种方式（具体分发策略随 D9/供应链方案细化）。不默认使用会隐式拉取最新版本的命令，避免不可复现。
- 如某 Agent 的 ACP 入口确实缺少必要能力，再单独评估以其官方 SDK 编写专用适配器（需新 ADR），不改动已有 ACP 路径。

### 2. ACP 版本策略：v1 与 v2 并存、逐连接协商

- 客户端请求其支持的最高协议版本（M1 先实现完整 **ACP v1**；M2 增加 **ACP v2** 处理链路）；Agent 返回所选版本后，客户端按该版本分派后续处理器。v2 在 Preview 期间通过配置项/实验开关启用，默认行为在 M2 评审后确定。
- 复用 `@agentclientprotocol/sdk` 的类型、连接与版本路由能力；不手写 JSON-RPC 传输层。遇到 SDK 仍标记为实验性的部分，封装在内部协议层之后，便于随 SDK 更新。
- **v1 路径**：Host 作为客户端实现 ACP v1 的客户端能力（经权限代理与工作区服务提供文件读取/写入与终端方法），并对未知字段/通知保持前向兼容；事件归一化至统一事件模型（[03 · 第 5 节](../03-agent-integration.md)）。
- **v2 路径**：支持 `state_update` 驱动的回合/会话状态、结构化 `session/request_permission`（`tool_call` / `command` subject）、diff 内容与 Agent 自有终端展示；不再依赖客户端 fs/terminal 方法。Agent 直接在隔离 worktree/工作区中执行，文件变化以 diff 更新 + 基线比对形成变更集；权限审批仍经 Host 权限代理，并向用户展示结构化事实（命令、cwd、工具调用等）。
- **版本差异归一化**：会话状态（运行/等待审批/等待输入/空闲/失败）、权限请求、工具调用、终端展示、文件变更等映射到统一事件模型；无法映射的版本特有信息进入 `ext.acp.*` 扩展事件，不新建专属界面。

### 3. 认证与会话配置

- 遵循各 Agent 通过 ACP 声明的 `authMethods`：若声明为 Agent 处理的方法（如 OpenCode 的 `opencode-login` 使用已有 provider 凭据），则展示登录状态并通过 ACP `auth/login` 处理；若为终端认证方法（客户端声明支持终端认证时），则经工作区终端运行其登录命令并在完成后重新连接。
- 不在 Inkbridge 内存储各 Agent 的模型提供商凭据（由各 Agent 自行管理）；未来若支持客户端提供的网关/凭证，单独设计并遵循 D6 密钥库。
- 会话配置项（模型、推理强度、审批/沙箱模式等，v1 会话模式或 v2 配置选项）统一呈现为会话设置控件；默认采用安全默认值（不自动选择"绕过审批/全权限"类配置），并对映射到宿主权限策略的选项保持策略优先（工作区策略不得被 Agent 配置放宽）。

### 4. 进程模型与环境

- 每个会话的 ACP Agent 由 Host 以子进程方式启动（stdio JSON-RPC），受控工作目录、过滤后的环境变量、独立进程组；M1/M2 默认"一会话一进程"以隔离崩溃与取消；若实测启动开销显著，再评估同一 Agent 共享连接多会话（需新评估，不改变协议层）。
- 子进程退出、stderr 尾部与初始化失败原因记录并展示；崩溃仅影响所属会话。
- 能力声明以实际 `initialize` 握手结果为准，不硬编码；预置配置仅提供已知默认值用于展示与降级标注，并通过契约测试校验"声明与行为一致"。

### 5. 契约测试与兼容性管理

- 提供确定性 ACP 测试代理（v1，M1；v2，M2）与录制回放工具，覆盖：流式更新、工具调用、权限请求（允许/拒绝/取消）、取消回合、会话恢复/列表/分叉、未知字段与未知通知、初始化版本协商与回退、错误与畸形消息。
- 三个真实 Agent 的冒烟测试在具备凭据与安装的环境中按需运行（不阻塞默认 CI）；预置适配器的版本范围与已知问题记录在兼容性矩阵中，适配器升级需通过契约测试。
- 工具名称与权限语义归一化表随适配器维护，新增映射走评审。

> 本 ADR 已确认（2026-12-16），状态为 `Accepted`；对应 [09-open-decisions.md](../09-open-decisions.md) D7 已标记为已决定。

## 后果

### 正面
- 三个首批 Agent 与长尾 ACP Agent 共用同一接入路径，"新增 Agent 不改核心界面"的约束更容易成立。
- 直接受益于 ACP 官方 SDK、适配器与 Registry 的演进，减少自研协议维护。
- v2 的结构化权限主体与状态更新有利于"审批展示结构化事实"和统一状态显示。

### 负面 / 代价
- 依赖外部适配器的质量与发布节奏；需固定版本、监控上游变化与运行冒烟测试。
- ACP v2 仍为 Preview，双版本支持增加协议层与测试成本；部分适配器可能长期停留在 v1。
- v2 下 Agent 自行执行文件与命令，Host 只能通过工作区隔离、权限请求与事后 diff 观测约束，不能保证拦截所有写入（与 [05 · 威胁模型](../05-remote-access-and-security.md) 一致，需在界面与文档中如实说明）。
- 初始启动可能因适配器进程/依赖安装（如 Node 适配器）引入额外延迟，需纳入性能测量与体验优化。

### 后续行动
- [x] 确认提案并更新状态与 D7。
- [ ] M1 启动前：验证 `@agentclientprotocol/sdk` 的 v1 客户端 API 与测试代理示例；确认首个验收用 ACP Agent。
- [ ] M1：实现 ACP v1 客户端 + 测试代理 + 契约测试；对 OpenCode `opencode acp`、`claude-agent-acp`、`codex-acp` 各做一次最小互通冒烟并记录实际能力与问题。
- [ ] M2：按迁移指南加入 ACP v2 双版本处理链路（含 v2 状态/权限/终端/diff 映射），并完成三个官方适配器配置包、能力矩阵与契约测试。
- [ ] 关注 ACP v2 转正与 SDK 实验接口变化；变更需更新本 ADR 或新增 ADR。

## 参考资料（访问日期 2026-12-16）

- ACP 文档索引：<https://agentclientprotocol.com/llms.txt>
- ACP v2 Overview：<https://agentclientprotocol.com/protocol/v2/overview>
- ACP v1 → v2 迁移指南（含双版本共存、状态、权限、文件系统/终端移除）：<https://agentclientprotocol.com/protocol/v2/migration>
- ACP TypeScript 库：<https://agentclientprotocol.com/libraries/typescript>
- ACP Agents 列表：<https://agentclientprotocol.com/get-started/agents>
- ACP Registry：<https://agentclientprotocol.com/get-started/registry>
- Claude Agent SDK 概览与无头模式：<https://code.claude.com/docs/en/agent-sdk/overview>、<https://code.claude.com/docs/en/headless>
- `@agentclientprotocol/claude-agent-acp`：<https://github.com/agentclientprotocol/claude-agent-acp>
- `@agentclientprotocol/codex-acp`：<https://github.com/agentclientprotocol/codex-acp>
- OpenCode ACP 文档：<https://opencode.ai/docs/cli/acp/>；OpenCode SDK 概览：<https://opencode.ai/docs/build/sdk/>
- npm 包信息：`@agentclientprotocol/sdk`、`@agentclientprotocol/claude-agent-acp`、`@agentclientprotocol/codex-acp`
