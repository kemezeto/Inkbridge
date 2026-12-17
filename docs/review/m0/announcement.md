# 评审公告草稿（M0 设计公开评审）

> 使用说明：本文件是发布到讨论区/社区渠道的公告草稿，可按渠道裁剪长度。发布前请填入实际日期、仓库链接与反馈入口。

---

## 中文版

**标题：Inkbridge M0 设计公开评审 —— 一个本地优先的开源 AI 编程 Agent 工作台，邀请你的意见**

你好！我们正在设计 **Inkbridge**：一个本地优先、Agent 无关、端到端加密的 AI 编程 Agent 工作台。它把 Claude Code、Codex、OpenCode 等 Agent 的会话、终端、Git、工作流、插件、文件与远程主机整合到统一界面；用 Electron 构建桌面端，并提供 Web/PWA、移动伴侣与无头服务端形态。核心代码、Agent 进程和会话数据都在你自己的设备上运行，可通过加密连接从其他设备访问。项目采用 AGPL-3.0 许可证。

我们确定了三条核心特色作为第一取舍标准：

- **多 Agent 统一视窗**：所有 Agent 在同一个窗口、同一套信息结构与操作习惯里工作；
- **操作流畅丝滑**：交互体验预算（延迟、帧率、长任务、启动）是硬性发布门槛；
- **界面简单清晰明了**：默认只呈现当前任务需要的信息，零文档上手。

目前项目处于**纯设计阶段，没有产品代码**。我们已经完成设计文档、11 份架构决策记录（ADR）、M1 验收与测试方案，并执行了存储与远程访问的可行性原型。在进入 M1 编码之前，我们希望公开征求评审意见，尤其是：

- **安全与隐私**：配对与端到端加密（Noise）、不可信中继、ACP v2 下 Agent 自行执行命令的信任边界、插件权限隔离、浏览器密钥存储；
- **Agent 接入**：三个首批 Agent 统一经 ACP 接入 + 同时支持 ACP v1/v2 是否可行；
- **体验与技术栈**：React/Electron、交互体验预算与 M1 验收标准是否现实；
- **范围与里程碑**：M1 核心闭环的范围、完成标准与性能目标是否合理；
- **存储原型结论**：SQLite `node:sqlite` 首选、FTS5 分片搜索、Noise 分片与重连补齐实测。

**如何参与**：
1. 阅读[评审指南](README.md)与[一页纸摘要](README.md#1-给评审者的一页纸摘要)，按角色选择阅读路径；
2. 按[反馈模板](feedback-template.md)提交 issue（标题建议 `[M0 评审] <领域>: <一句话问题>`）；
3. 安全背景的评审者欢迎填写[安全专项评审清单](security-review.md)；
4. 涉及未来实现中可利用漏洞的细节请走私密报告流程（见 `SECURITY.md`）。

**评审期**：D0（<发布日期>）至 D7（<结束日期>），不少于 7 天；所有反馈都会被分类、回应并记录处置。

**仓库**：<仓库链接> · **设计文档索引**：`docs/README.md` · **评审材料**：`docs/review/m0/`

无论你是每天使用编程 Agent 的开发者、关注本地优先与自托管的用户，还是安全、协议、前端或分布式系统方面的评审者，都非常欢迎你的批评与挑战。谢谢！

---

## English version (short)

**Title: Inkbridge M0 design public review — a local-first, open-source AI coding agent workbench**

Inkbridge is a local-first, agent-agnostic workbench for AI coding agents (Claude Code, Codex, OpenCode, and any ACP-compatible agent). It unifies agent sessions, terminals, Git, workflows, plugins, files and remote hosts in one window, ships as an Electron desktop app plus Web/PWA, mobile companion and headless server, and keeps code, sessions and keys on your own devices with end-to-end encrypted remote access. Licensed under AGPL-3.0.

Three pillars guide every trade-off: a **unified multi-agent viewport**, **fluid interaction** (with measurable interaction budgets as hard release gates), and a **simple, clear interface**.

We are still in the **design phase — there is no product code yet**. We have finished the design docs, 11 accepted ADRs, an M1 acceptance/test plan, and feasibility prototypes for storage and remote access. Before starting M1 implementation, we invite public review on scope, architecture, security and privacy, agent integration (ACP v1/v2 via official adapters), UX budgets, storage/remote prototypes, and engineering governance.

- Start with the [review guide](README.md) and the [one-page summary](README.md#1-给评审者的一页纸摘要).
- Submit feedback using the [feedback template](feedback-template.md) (English is welcome).
- Security reviewers: please use the [security review checklist](security-review.md).
- Review window: **<start date> – <end date> (≥ 7 days)**.

Repository: <repo link> · Docs: `docs/README.md` · Review kit: `docs/review/m0/`

Thank you for helping us find the flaws early!
