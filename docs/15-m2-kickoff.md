# 15 · M2 启动与增量计划（多 Agent、工作流与插件）

- **启动日期**：2026-12-17（由项目所有者决定在 M1 遗留验证项并行补测的前提下提前启动 M2；M1 尚未正式退出，遗留清单见 [M1 收尾报告](m1-notes/inc7-m1-exit-review.md)）
- **范围与完成标准**：以 [10 · M2](10-roadmap.md#7-m2--多-agent工作流与插件) 为准，本文只记录执行顺序、增量拆解与当前进展。
- **范围冻结**：交付三个首批 Agent 适配器（Claude Code / Codex / OpenCode，均经 ACP 入口）、多 Agent worktree 隔离与变更集合并、工作流引擎 v1、插件系统 v1，发布 Beta；明确不做项见 [10 · 7 节](10-roadmap.md#7-m2--多-agent工作流与插件)。

## 1. 继承的 M1 遗留验证项（并行推进，不阻塞 M2 Inc 0/1）

- 体验探针 B-1~B-10（启动、内存、长任务、帧率、10k 事件会话、10 MB diff、500 文件变更集、提示回显、取消等）
- 8 小时浸泡（需专用 Runner 或自托管；GitHub 托管单作业上限 6h）
- 正式可用性测试（≥5 人）、5 秒测试、设计走查与手动流畅度走查
- macOS dmg/zip 安装包、三平台代码签名/校验和/SBOM、Windows 全量集成套件
- 参考基准机（4 vCPU / 8 GB / SSD）复测与基线冻结
- 其余选型/体验遗留：Radix/Tailwind/Lucide、`safeStorage`

## 2. 增量顺序

| 增量 | 内容 | 状态 |
| --- | --- | --- |
| **M2 Inc 0** | 适配器接口固化：预设描述扩展（回退命令名、认证提示）、PATH/PATHEXT 只读探测、工具名称归一化；通用 Agent 适配器契约冒烟测试（可对 `INKBRIDGE_ADAPTER_AGENT` 指定的真实适配器运行） | **进行中（本日落地首批）** |
| M2 Inc 0b | ACP 录制/回放工具（录制真实交互 JSONL、离线回放驱动契约测试） | **已完成（2026-12-18，首批）** |
| M2 Inc 1 | Claude Code 适配器（`@agentclientprotocol/claude-agent-acp`）：发现/认证引导/能力降级/契约回放 + 真实 Agent 冒烟 | **进行中（2026-12-18：配置/能力摘要/CLI 接入已落地；真实 Agent 冒烟待环境）** |
| M2 Inc 2 | Codex 适配器（`@agentclientprotocol/codex-acp`） | 待开始 |
| M2 Inc 3 | OpenCode 适配器（原生 `opencode acp`） | 待开始 |
| M2 Inc 4 | worktree 隔离、独立变更集审阅/合并、丢弃回滚、Git 分支/日志/冲突呈现 | 待开始 |
| M2 Inc 5 | 会话分叉/复制、提示模板与上下文引用、策略编辑器与审计查看界面 | 待开始 |
| M2 Inc 6 | 工作流引擎 v1（agent/command/approval/condition/parallel/loop/plugin/subworkflow、检查点与恢复、示例模板） | 待开始 |
| M2 Inc 7 | 插件系统 v1（清单/权限/能力代理、T0 与至少一种代码隔离层级、生命周期管理、SDK 与示例插件） | 待开始 |
| M2 Inc 8 | 终端多客户端共享/单写者租约、结构化命令记录、全文搜索 | 待开始 |
| M2 Inc 9 | Beta 收尾：24h 浸泡、随机化状态机压测、故障注入扩展、Beta 构建与文档 | 待开始 |

## 3. M2 Inc 0 首批交付（2026-12-17）

- **适配器预设与探测**（`packages/adapters/acp`）：
  - `AcpLaunchPreset` 增加 `fallbackCommands`（如 Claude 的 `claude-code-acp`）与 `authHint`；
  - `findExecutableOnPath`：POSIX 可执行位与 Windows `PATHEXT` 解析（只读、不执行）；
  - `detectAcpAdapters`：检测 generic / OpenCode / Claude Agent / Codex 是否已安装并返回解析路径；
  - `resolveAdapterLaunch`：支持显式可执行路径或 PATH 发现，缺失时给出包含安装/登录提示的明确错误。
- **工具名称归一化**：`normalizeToolName` 将 Claude Code / Codex / OpenCode / MCP 前缀工具名映射到规范工具名（`read_file`、`write_file`、`edit_file`、`run_command`、`list_files`、`search_files`、`web_fetch`、`web_search`、`todo`、`subagent`、`question`、`other`），保留原始名称。
- **通用适配器契约冒烟**（`tests/contract/adapters/adapter-contract.test.ts`）：两轮提示 + 事件/投影/能力不变量；默认对确定性测试代理运行；设置 `INKBRIDGE_ADAPTER_AGENT`（可选 `INKBRIDGE_ADAPTER_ARGS` JSON 数组、`INKBRIDGE_ADAPTER_ENV` JSON 对象、`INKBRIDGE_ADAPTER_LABEL`）即可对真实适配器运行同一契约。
- **验证**：`pnpm verify` exit 0；新增适配器单元测试 6 项、适配器契约测试 1 项（外部适配器用例未设置环境变量时跳过）。

## 4. M2 Inc 0b 交付：ACP 录制/回放工具（2026-12-18）

- **转录格式**（`packages/testkit/src/acp-transcript.ts`，从 `@inkbridge/testkit` 导出）：
  - JSONL：首行 `meta`（`format: inkbridge.acp-transcript`、`version: 1`、`recordedAt`、`agent`、可选 `note`），后续每行 `frame`（`dir: client->agent | agent->client`、`ts`、`message` 为原始 JSON-RPC 帧）；
  - `parseAcpTranscript` / `serializeAcpTranscript` / `summarizeAcpTranscript`（统计请求/通知/响应与调用方法序列），带格式/版本/字段校验。
- **录制代理**（`packages/testkit/src/acp-record-proxy.ts` → `dist/acp-record-proxy.js`）：透明 stdio 代理，原样转发客户端与 Agent 流量并同步把双向 JSON-RPC 帧写入转录文件：
  ```bash
  node packages/testkit/dist/acp-record-proxy.js --out transcript.jsonl --agent claude -- <agent 命令> [参数...]
  ```
- **回放 Agent**（`packages/testkit/src/acp-replay-agent.ts` → `dist/acp-replay-agent.js`）：按转录重放 Agent 侧消息（通知、响应），对 Agent 发起的请求（权限/文件/终端）实时发往当前客户端并等待回复后继续：
  ```bash
  node packages/testkit/dist/acp-replay-agent.js transcript.jsonl
  # 或通过 INKBRIDGE_REPLAY_TRANSCRIPT 指定；Host 可将其作为 --agent-command / agent command 使用
  ```
  限制：按转录顺序与单会话回放；忽略客户端通知（如 `session/cancel`），不适用于取消时序测试；Agent 发起请求的后续记录内容不会根据实时决定改变（用于成功/拒绝流程的契约回归）。
- **测试**：
  - 单元 `packages/testkit/src/acp-transcript.test.ts`：往返序列化、错误校验、摘要统计。
  - 集成 `tests/integration/acp-transcript.test.ts`：先经录制代理真实运行测试代理并生成转录，再仅用回放 Agent 重放同一提示——规范化事件类型序列与录制一致、`seq` 连续、最终消息一致；并覆盖 Agent 发起权限请求（`permission.requested/resolved`）在实时客户端批准后继续完成的回放。

## 5. M2 Inc 1 首批交付：Claude Code 适配器接入与 CLI（2026-12-18）

- **能力摘要与降级**（`packages/adapters/acp`）：`summarizeAdapterCapabilities(capabilities, {adapterId})` 输出来自协商结果的特性支持列表（resume/load/session list/session close/图片/音频/嵌入上下文）、缺失时的用户可读降级说明、认证方法列表与预设 `authHint`（Claude：`claude /login` 或 `ANTHROPIC_API_KEY`）。
- **Host CLI 适配器接入**（`apps/server/src/main.ts`）：
  - 新命令 `inkbridge-server adapters [--json]`：基于 PATH/PATHEXT 只读探测列出 `claude-agent-acp`、`codex-acp`、`opencode`、`acp` 的可用状态、解析路径与认证提示；
  - `run-prompt` / `serve` 新增 `--adapter <id>`（与 `--agent-command` 二选一；同时提供时把 `--agent-command` 作为可执行路径覆盖并保留预设参数）；`--agent-arg` 追加在预设参数之后；使用适配器时会把 `agentId` 记录为适配器 id；
  - 适配器缺失或未知时返回明确错误（含安装命令与登录提示），不会抛出堆栈。
- **测试**：`packages/adapters/acp/src/index.test.ts` 新增能力摘要/降级用例；新增 `tests/integration/adapter-cli.test.ts`（POSIX）用 PATH 中包装测试代理的 `claude-agent-acp` 可执行文件验证 `adapters --json`、`run-prompt --adapter` 启动与 `agentId` 记录、`--agent-command` 路径覆盖，以及缺失/未知适配器的错误信息。
- **真实 Claude Agent 冒烟方式**（需本机安装并登录，CI 默认不访问真实 Agent/外网）：
  ```bash
  pnpm build
  node apps/server/dist/main.js adapters
  node apps/server/dist/main.js run-prompt --cwd <workspace> --adapter claude-agent-acp --prompt "Reply with hello"
  # 记录转录供离线回放契约：
  node packages/testkit/dist/acp-record-proxy.js --out claude.jsonl --agent claude-agent-acp -- claude-agent-acp
  ```
- **多 Agent Host 基础（同日补充）**：
  - `HeadlessHostOptions.agents` 支持命名 Agent 配置；`session.start` 接受可选 `agentId`（未知 id 返回 `invalid_params`）；`session.started` 记录对应 agentId；重附着按持久化的 `session.agentId` 解析同一个 Agent 启动配置。
  - 新增访问方法 `agent.list` 返回 `{agents, defaultAgentId}`；`host.info` 也附带当前 agents/defaultAgentId。
  - CLI `serve` / `run-prompt` 支持重复 `--adapter <id>` 配置多个 Agent（多个时禁止混用 `--agent-command/--agent-arg/--agent-env`）。
  - Web 侧：会话侧栏在配置了多个 Agent 时显示 Agent 选择器，新建会话按所选 `agentId` 启动；单 Agent Host 不显示选择器，保持现有流程。
  - 测试：`tests/integration/multi-agent.test.ts` 覆盖按 agentId 启动默认/指定 Agent、未知 id 校验、Access API `agent.list`/`session.start`、Host 重启后按 agentId 重附着；UI 组件测试覆盖多 Agent 选择器。
- **仍待 Inc 1 后续**：真实 Claude Agent 冒烟执行与录制夹具入库；认证流程 UI 与多 Agent 并排对比视图；Codex/OpenCode 适配器真实冒烟（Inc 2/3）；worktree 隔离（Inc 4）。

## 6. 后续验证关注点

- 真实 Agent 冒烟需在具备对应 CLI 与登录态的环境运行；CI 默认不访问外网与真实模型。
- 录制回放工具落地后，将真实 Agent 交互固化为可离线回放的契约夹具，避免上游版本变化导致契约静默漂移。
