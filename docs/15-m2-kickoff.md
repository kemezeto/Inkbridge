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
| M2 Inc 0b | ACP 录制/回放工具（录制真实交互 JSONL、离线回放驱动契约测试） | 待开始 |
| M2 Inc 1 | Claude Code 适配器（`@agentclientprotocol/claude-agent-acp`）：发现/认证引导/能力降级/契约回放 + 真实 Agent 冒烟 | 待开始 |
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

## 4. 后续验证关注点

- 真实 Agent 冒烟需在具备对应 CLI 与登录态的环境运行；CI 默认不访问外网与真实模型。
- 录制回放工具落地后，将真实 Agent 交互固化为可离线回放的契约夹具，避免上游版本变化导致契约静默漂移。
