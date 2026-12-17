# Inkbridge 设计文档

本目录是 Inkbridge 的设计与阶段记录文档集合。项目已完成 M0 设计选型并推进到 **M1 收尾 + M2 启动（2026-12-17）**：M1 核心本地工作台、Web/Electron 客户端、CI 与 Linux/Windows 打包已落地（遗留验证项见 [M1 收尾报告](m1-notes/inc7-m1-exit-review.md)）；M2 多 Agent/工作流/插件按 [15 · M2 启动与增量计划](15-m2-kickoff.md) 开始。所有文档均为活文档，会随讨论与 ADR 持续修订。

## 建议阅读顺序

1. [01 · 愿景与范围](01-vision-and-scope.md) —— 我们解决什么问题，不解决什么问题。
2. [11 · 核心特色与体验准则](11-core-experience.md) —— 三大核心特色：多 Agent 统一视窗、操作流畅丝滑、界面简单清晰明了及其验收标准。
3. [02 · 总体架构](02-architecture.md) —— Host / 客户端分离、本地优先、核心组件与关键流程。
4. [03 · Agent 接入](03-agent-integration.md) —— 如何统一接入 ACP 与非 ACP Agent。
5. [04 · 会话与数据模型](04-sessions-and-data-model.md) —— 会话状态、事件日志、数据实体与存储。
6. [05 · 远程访问与安全](05-remote-access-and-security.md) —— 威胁模型、设备身份、端到端加密、授权。
7. [06 · 插件系统](06-plugin-system.md) —— 扩展点、权限与隔离。
8. [07 · 工作区工具](07-workspace-tools.md) —— 终端、文件、Git、工作流、远程主机。
9. [08 · 产品形态](08-product-forms.md) —— 桌面、Web、移动端、无头服务端与部署拓扑。

参考与过程文档：

- [09 · 待定决策清单](09-open-decisions.md) —— 尚未确定的技术选型及评估标准。
- [10 · 里程碑、范围与完成标准](10-roadmap.md) —— 各阶段交付与明确不做、完成顺序、完成标准及功能/稳定性/性能验证。
- [12 · M1 验收场景与测试方案](12-m1-acceptance.md) —— E2E-1~7 的自动化测试步骤、契约测试、可用性测试与交互体验探针方案。
- [13 · M0 可行性原型报告](13-m0-prototype-report.md) —— D5 存储与 D6 远程访问原型的实测结果、发现与建议（脚本归档于 `spikes/m0-feasibility/`）。
- [14 · M1 启动清单与工程骨架方案](14-m1-kickoff.md) —— 开工前置条件、仓库与包布局、工程配置、CI/仓库设置、M1 增量任务分解与早期技术验证。
- [M0 公开评审材料](review/m0/README.md) —— 评审指南与一页纸摘要、公告草稿、反馈模板、安全专项评审清单。
- [M1 Inc 0 报告](m1-notes/inc0-report.md) —— 工程骨架与 CI 落地记录、验证证据、许可证评审与受限项。
- [M1 Inc 1 报告](m1-notes/inc1-report.md) —— 事件日志、会话引擎、权限策略、对象存储与密钥库的交付记录与基准结果。
- [M1 Inc 2 报告](m1-notes/inc2-report.md) —— ACP v1 客户端、权限代理与审计、测试代理、契约测试 C-1~C-10 与无界面 CLI 交付记录。
- [M1 Inc 3 报告](m1-notes/inc3-report.md) —— 工作区文件服务、变更集与基线还原、Git、PTY 终端、Shell 集成解析与命令运行记录交付记录。
- [M1 Inc 4 报告](m1-notes/inc4-report.md) —— 本地 IPC 访问服务、握手与令牌、请求/幂等、事件订阅与游标补发、客户端 SDK 自动重连与增量缓存交付记录。
- [M1 Inc 5 报告](m1-notes/inc5-report.md) —— 共享界面层（令牌、时间线、审批、变更集、文件、Git）与 Web 客户端/回环网关交付记录（含未完成项清单）。
- [M1 Inc 6 报告](m1-notes/inc6-report.md) —— Host 守护进程、Electron 主进程/preload 安全基线、HostSupervisor 与守护进程集成测试交付记录（Electron 运行时验证受限）。
- [M1 收尾与退出评审准备报告](m1-notes/inc7-m1-exit-review.md) —— M1 完成标准逐项核对、会话导出/200 轮故障注入/浸泡冒烟证据、未解决阻塞项与退出建议。
- [15 · M2 启动与增量计划](15-m2-kickoff.md) —— M2（多 Agent、worktree、工作流、插件）的增量顺序、继承的 M1 遗留验证项与当前进展。
- [术语表](glossary.md)
- [架构决策记录（ADR）](adr/) —— 已作出的决定及其背景。

## 文档约定

- 标注「**待定**」的内容表示尚未形成决定，不应被视为既定方案；确定后应沉淀为 ADR。
- 标注「**提案**」的内容是当前推荐方案，等待评审或原型验证。
- 标注「**非目标**」的内容明确不在当前范围内，避免范围蔓延。
- 术语统一使用[术语表](glossary.md)中的定义。
- 文档语言目前为简体中文；面向国际社区时再补充英文版本。
