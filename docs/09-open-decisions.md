# 09 · 待定决策清单

用户已明确：**第一阶段只产出设计与文档**。本文集中记录尚未决定的技术与产品选型、评估标准与建议的决策方式。任何一项形成结论后，都应撰写对应的 ADR（见 [adr/](adr/)）并标记为已决定。

状态说明：`已决定` = 已形成 Accepted ADR；`待定` = 尚无倾向；`调研中` = 已有候选待验证；`提案` = 有推荐方案待确认。

## 已确定事项（非待定）

| 事项 | 结论 | 记录 |
| --- | --- | --- |
| 许可证 | AGPL-3.0 | [ADR-0001](adr/0001-use-agpl-3.0.md) |
| 架构风格 | 本地优先的 Host + 客户端分离 | [ADR-0002](adr/0002-local-first-host-client-architecture.md) |
| Agent 接入策略 | 统一抽象，ACP 为一等协议，适配器接入其余 Agent | [ADR-0003](adr/0003-agent-abstraction-and-acp.md) |
| 桌面端外壳 | Electron（用户指定） | — |
| 支持的首批 Agent | Claude Code、Codex、OpenCode 及 ACP 兼容 Agent | — |
| 产品形态 | 桌面端、Web、移动端、无头服务端 | — |
| 核心特色 | 多 Agent 统一视窗、操作流畅丝滑、界面简单清晰明了 | [ADR-0004](adr/0004-three-core-pillars.md)、[11](11-core-experience.md) |
| D1 核心语言与运行时 | TypeScript + Node.js 24 LTS（M1 起步，预留原生加速接缝） | [ADR-0005](adr/0005-core-language-and-runtime.md) |
| D2 仓库与代码组织 | 单仓库 pnpm workspaces + 按架构边界划分包，依赖方向强制 | [ADR-0006](adr/0006-repository-structure.md) |
| D3 界面技术栈 | React + Vite + Radix/Tailwind + xterm.js + CodeMirror 6 + TanStack Virtual 等 | [ADR-0007](adr/0007-ui-stack.md) |
| D5 本地存储 | SQLite WAL 事件库（首选 `node:sqlite`，better-sqlite3 备选）+ 内容寻址对象存储 + 独立密钥库 + FTS5 搜索（分片并行） | [ADR-0008](adr/0008-local-storage.md)、[13](13-m0-prototype-report.md) |
| D6 远程加密与传输 | Noise（XXpsk0 配对、IK 会话，≤55 KB 分片，2^20 条/4 GiB 会话重建）+ WebSocket + 盲转发中继 | [ADR-0009](adr/0009-remote-crypto-transport.md)、[13](13-m0-prototype-report.md) |
| D7 Agent 接入实现 | 三个首批 Agent 统一经 ACP 接入（claude-agent-acp / codex-acp / 原生 opencode acp），ACP v1/v2 双版本支持 | [ADR-0010](adr/0010-agent-integration.md) |
| D10 工程实践与治理 | GitHub Actions 分层 CI、测试分层门禁、DCO 1.1（无 CLA）、私密漏洞报告、Sigstore+SBOM+校验和发布、文案外化与默认零遥测 | [ADR-0011](adr/0011-governance-and-engineering.md) |

## 待定决策

### D1 · 核心语言与运行时

**问题**：Host 核心（会话引擎、Agent 运行时、工作区服务、访问层）使用何种语言与运行时？

| 候选 | 优点 | 缺点 / 风险 |
| --- | --- | --- |
| TypeScript / Node.js 为主 | 与 Electron/Web 共享类型与代码；生态丰富；上手门槛低 | 长驻进程与并发密集场景（多 PTY、大仓库、加密服务）需关注性能与内存；单二进制分发需额外打包 |
| TypeScript 为主 + 少量 Rust 原生模块（混合） | 高频路径（PTY、加密、文件监听、diff）用 Rust 提速 | 构建链复杂；跨语言接口维护成本 |
| Rust 核心 + TypeScript 界面 | 性能、内存安全、单二进制无头服务端友好 | 开发速度与贡献者门槛；团队需同时掌握两套栈；当前环境未安装 Rust 工具链 |

**评估标准**：桌面端与无头服务端分发体验；并发与长会话稳定性；共享协议类型能力；社区贡献门槛；团队熟悉度。
**状态**：已决定（[ADR-0005](adr/0005-core-language-and-runtime.md)：纯 TypeScript + Node.js 24 LTS 起步，预留原生加速接缝）。

### D2 · 仓库与代码组织

**问题**：单仓库（monorepo）还是多仓库？如何划分包边界？

**候选**：pnpm/npm workspaces 或 Cargo workspace 的单仓库；按 `core`、`protocol`、`agent-adapters`、`server`、`desktop`、`web`、`mobile`、`plugin-sdk`、`cli` 等包划分。
**评估标准**：原子化变更（协议 + 客户端 + 服务端同步演进）；CI 复杂度；是否引入多语言构建工具。
**状态**：已决定（[ADR-0006](adr/0006-repository-structure.md)：单仓库 pnpm workspaces + 按架构边界划分包 + 依赖方向强制）。

### D3 · 界面技术栈

**问题**：Electron 渲染层与 Web 客户端使用什么框架与状态管理？是否共享同一套 UI 代码？

**候选**：React / Vue / Svelte / Solid 等；终端模拟组件、编辑器组件、diff 组件的选型（优先成熟开源组件，注意许可证兼容 AGPL-3.0 分发）。
**评估标准**：复杂交互（终端、虚拟化长列表、diff）生态；包体积与内存；可访问性；可测试性；团队熟悉度；满足 [11 · 核心特色与体验准则](11-core-experience.md) 的交互体验预算与设计准则的能力（包括交互探针、长任务监控与帧率测量的可落地性）。
**状态**：已决定（[ADR-0007](adr/0007-ui-stack.md)：React + Vite + Radix/Tailwind + xterm.js + CodeMirror 6 + TanStack Virtual）。

### D4 · 移动端形态

**问题**：移动端是响应式 PWA 优先，还是独立原生/跨平台应用？

**候选**：PWA 优先（后续可选原生打包壳）；React Native / Expo 类跨平台应用；先 PWA 后评估。
**评估标准**：推送到达可靠性、后台连接与审批时效、代码复用、维护成本、应用商店分发需求。
**状态**：待定。
**建议**：先做响应式 Web/PWA 验证伴侣场景，待推送与后台连接成为痛点再评估原生方案。

### D5 · 本地存储

**问题**：结构化数据、事件日志、全文搜索、大对象存储分别用什么？

**候选**：SQLite 系（含多语言绑定）存储元数据与事件；JSONL 分段日志作为事件补充/导出格式；对象以文件系统内容寻址存储；全文搜索使用 SQLite FTS 或独立引擎；迁移管理工具。
**评估标准**：事务与并发、崩溃安全、跨平台一致性、备份与导出、无原生依赖或打包难度、事件日志写入吞吐。
**状态**：已决定（[ADR-0008](adr/0008-local-storage.md)：SQLite WAL 事件库 + 文件系统内容寻址对象存储 + 独立密钥库 + SQLite FTS5 搜索；可行性原型 P-D5-1~5 待执行验证）。

### D6 · 远程访问：加密与传输

**问题**：设备间端到端加密采用什么协议？连接承载与 NAT 穿透怎么做？中继的形态与自托管方式？

**候选**：加密 —— Noise 协议框架 / TLS 1.3 端到端 + 应用层认证与通道绑定 / WebRTC DataChannel（DTLS）；承载 —— WebSocket、QUIC、WebRTC、按场景组合；路由 —— 局域网直连 + mDNS 发现、中继出站长连接、TURN 类转发；浏览器端密钥存储与加密库（WASM）可行性。
**评估标准**：浏览器（含移动浏览器）可实现性；移动端后台连接表现；前向保密与身份绑定；中继最少可见元数据；实现与审计成本；成熟库可用性。
**状态**：已决定（[ADR-0009](adr/0009-remote-crypto-transport.md)：Noise 端到端加密（XX+PSK 配对、IK 会话）+ WebSocket 承载 + 盲转发中继；可行性原型 P-D6-1~4 待执行验证）。

### D7 · Agent 适配实现细节

**问题**：三个首批 Agent 各自通过何种受支持接口接入？ACP 客户端采用现成 SDK 还是自行实现？适配器的权限语义如何映射？

**需调研事项**：
- Claude Code：官方 SDK / 无头模式的可用接口、许可证条款、会话恢复与权限模式能力；
- Codex：官方 CLI 结构化输出或 SDK 的稳定接口与审批/沙箱语义；
- OpenCode：本地服务端 API 或 SDK 的可用性、会话事件模型；
- ACP：规范当前版本、可用客户端/服务端库、认证与会话恢复能力、终端与文件系统方法的语义细节；
- 各 Agent 的可执行文件发现、版本探测、登录/认证流程与再分发限制。
**评估标准**：结构化程度（权限、工具调用、取消、恢复）、稳定性承诺、许可证兼容、实现工作量。
**状态**：已决定（[ADR-0010](adr/0010-agent-integration.md)：三个首批 Agent 均经 ACP 客户端接入——`claude-agent-acp`、`codex-acp`、原生 `opencode acp`；基于官方 TypeScript SDK 同时支持 ACP v1/v2 并逐连接协商；2026-12-16 调研）。

### D8 · 插件运行时与隔离技术

**问题**：插件以什么形式运行与隔离？是否提供 JS/TS SDK、WASM 沙箱、自定义前端代码支持？工具类插件是否采用 MCP 作为标准接入？

**候选**：统一 stdio JSON-RPC 外部进程为主 + 可选进程内 worker 运行时；WebAssembly 沙箱；声明式 UI 优先、自定义前端运行于沙箱 iframe/webview。
**评估标准**：安全隔离强度与跨平台一致性、插件作者开发体验、与权限模型的契合度、性能开销。
**状态**：待定。

### D9 · 无头服务端打包与分发

**问题**：无头服务端如何交付？容器镜像、系统包、单文件二进制、npm 全局包，或多种并行？自动更新机制？

**评估标准**：目标用户（自托管爱好者、团队服务器）安装体验；多平台覆盖；与 D1 选型的匹配度；安全更新通道。
**状态**：待定。

### D10 · 工程实践与治理细节

**问题**：测试框架与分层策略、CI 平台、发布与签名流程、国际化方案与语言范围、遥测（默认关闭）政策、贡献者协议（DCO 或 CLA，建议 DCO）、行为准则执行联系方式、安全报告渠道。

**状态**：已决定（[ADR-0011](adr/0011-governance-and-engineering.md)：GitHub Actions 分层 CI/测试分层、DCO 1.1 无 CLA、私密漏洞报告与协调披露、Sigstore + SBOM + 校验和发布签名、文案外化与默认零遥测）。公开前仍需补齐真实安全与行为准则联系方式占位项。

### D11 · 品牌与对外信息

**问题**：Logo、官网/文档站、英文文档、包名/命令行名称、代码托管平台与镜像策略、社区沟通渠道。

**状态**：待定。

## 决策流程

1. 任何影响架构、协议、数据格式、安全或许可证的变更，先在 issue/讨论中形成提案。
2. 提案模板包含：背景与问题、候选方案与权衡、评估标准与验证结果（原型/基准/调研）、决定、影响与迁移。
3. 达成共识后合并为 `docs/adr/NNNN-<slug>.md`，状态初始为 `Accepted`（或 `Proposed` 后再更新），并同步更新本清单与受影响的文档。
4. 被推翻的决定不删除，ADR 状态改为 `Superseded by ADR-NNNN`，保留历史。

## 当前最优先的待定项

D1/D2/D3/D5/D6/D7/D10 已确定（见 [ADR-0005](adr/0005-core-language-and-runtime.md)–[ADR-0011](adr/0011-governance-and-engineering.md)）。进入编码前还需依次完成：

1. **执行可行性原型**：D5 的原型 P-D5-1~5 与 D6 的原型 P-D6-1~4，验证关键假设与性能可行性；
2. **M1 验收场景细化与范围冻结**，完成公开评审（≥ 7 天），处理所有意见；
3. **公开前治理占位项**：补齐安全报告与行为准则的真实联系渠道；在托管平台创建仓库并启用分支保护、DCO 检查、私密漏洞报告；
4. **D8、D4、D9** 可在对应里程碑前确定（不晚于 M2/M3）；D11（品牌与对外信息）另行确定。
