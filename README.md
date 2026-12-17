# Inkbridge

> 本地优先的开源 AI 编程 Agent 工作台 —— 把 Claude Code、Codex、OpenCode 等 Agent 会话、终端、Git、工作流、插件、文件与远程主机整合到一个统一界面。

**项目状态：设计阶段。** 当前仓库仅包含设计文档与治理文件，尚无实现代码；技术选型逐步确定中（已确定 D1/D2/D3/D5/D6/D7/D10：TypeScript + Node.js 24 LTS、pnpm 单仓库、React + Vite、SQLite 事件库 + 内容寻址对象存储、Noise 端到端加密 + WebSocket 中继、首批 Agent 统一经 ACP 接入、GitHub Actions 分层 CI + DCO 1.1 + Sigstore 发布签名；其余见 [docs/09-open-decisions.md](docs/09-open-decisions.md)）。

---

## 核心特色

Inkbridge 的产品取舍与验收以三条核心特色为第一标准（详见 [docs/11-core-experience.md](docs/11-core-experience.md)）：

1. **多 Agent 统一视窗** —— 所有 Agent 在同一个窗口、同一套信息结构与操作习惯里工作：一处看清全部会话状态，同一套时间线、审批卡片与变更集审阅；新增 Agent 接入不改动核心界面。
2. **操作流畅丝滑** —— 点击、按键、滚动、切换、流式输出与终端交互始终即时响应；重活留在 Host，界面只做增量渲染；流畅度预算（反馈延迟、主线程长任务、帧率、启动与切换）是硬性发布门槛。
3. **界面简单清晰明了** —— 默认只呈现当前任务需要的信息与操作；渐进披露、结构化事实、术语统一、零文档上手；"简单"不等于功能少，而是主路径零干扰。

**为什么是 Inkbridge**

今天的 AI 编程 Agent 各自为战：每个 Agent 有自己的 CLI、会话记录、权限模型和交互方式；开发者在终端、编辑器、Git 客户端、远程 SSH 会话之间来回切换，上下文支离破碎，而且越来越多的代码与会话被锁定在别人的云端。

Inkbridge 想做的事：

- **一个工作台，所有 Agent** —— 通过 [ACP](https://agentclientprotocol.com/) 等协议接入已有 Agent，用统一模型表达消息、工具调用、权限请求与文件变更；不绑定任何一家模型或 Agent。
- **本地优先** —— 核心逻辑、Agent 进程、会话记录与密钥都留在用户自己的设备上。没有云端也能完整使用。
- **随处可达** —— 同一个 Host 可以被桌面端、浏览器、移动端和安全连接的远程设备访问，全程端到端加密。
- **面向真实工程流程** —— 会话不再孤立：终端、文件、Git 分支与 worktree、可编排工作流、插件和远程主机都围绕同一次会话协同。

## 核心能力（规划）

| 领域 | 内容 |
| --- | --- |
| Agent 会话 | 统一会话视图、流式输出、工具调用时间线、权限审批、断线恢复、会话历史与回放 |
| Agent 接入 | ACP 一等支持；为 Claude Code、Codex、OpenCode 等提供适配器；能力声明与优雅降级 |
| 终端 | 多标签 PTY、持久会话、Shell 集成、与 Agent 共享终端上下文 |
| 文件 | 工作区文件树、查看/编辑、变更集（change set）与差异审阅 |
| Git | 状态、差异、暂存、提交、分支与 worktree 隔离、会话与提交关联 |
| 工作流 | 声明式多步骤编排（Agent / 命令 / 人工确认 / 条件 / 并行），模板与可恢复执行 |
| 插件 | 扩展 Agent 适配器、工作流节点、工具、UI 面板与自动化；声明式权限与隔离 |
| 远程主机 | SSH 连接远程开发机，远程工作区与本地工作区统一抽象 |
| 多端形态 | Electron 桌面端、Web（PWA）、移动端（伴侣形态）、无头服务端 |
| 加密远程访问 | 设备配对、端到端加密通道、可选中继（仅转发密文）、局域网直连、细粒度授权 |

## 架构速览

```mermaid
flowchart TB
    subgraph Clients["客户端（视图层）"]
        D["桌面端<br/>(Electron)"]
        W["Web / PWA"]
        M["移动端"]
        C["CLI / 自动化"]
    end

    subgraph Host["Inkbridge Host（位于用户设备）"]
        Access["访问层<br/>本地 IPC · 加密远程通道 · 配对与授权"]
        Session["会话引擎<br/>事件日志 · 状态机 · 回放"]
        AgentRT["Agent 运行时<br/>ACP 客户端 · 适配器 · 进程监管"]
        WS["工作区服务<br/>终端 · 文件 · Git · 远程主机"]
        WF["工作流引擎"]
        PH["插件宿主"]
        Store["本地存储<br/>会话库 · 内容寻址对象 · 密钥库"]
    end

    subgraph External["外部组件"]
        A1["ACP Agent"]
        A2["Claude Code"]
        A3["Codex"]
        A4["OpenCode"]
        R["可选中继<br/>(仅密文)"]
    end

    Clients <--> Access
    Access --> Session
    Access --> WS
    Access --> WF
    Session --> AgentRT
    AgentRT --> A1
    AgentRT --> A2
    AgentRT --> A3
    AgentRT --> A4
    Session --> Store
    WS --> Store
    WF --> Session
    PH --> Session
    Access <-.-> R
```

- **Host** 是唯一持有真实状态的地方：它管理 Agent 进程、工作区、会话事件日志与插件。
- **客户端** 是 Host 的视图：桌面端默认内嵌一个本地 Host；Web 与移动端通过加密通道连接任意 Host（本机、家中服务器、远程开发机）。
- 完整设计见 [docs/02-architecture.md](docs/02-architecture.md)。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [docs/README.md](docs/README.md) | 文档导航与阅读顺序 |
| [docs/01-vision-and-scope.md](docs/01-vision-and-scope.md) | 愿景、目标用户、核心场景、非目标 |
| [docs/11-core-experience.md](docs/11-core-experience.md) | 三大核心特色：多 Agent 统一视窗、操作流畅丝滑、界面简单清晰明了及验收标准 |
| [docs/02-architecture.md](docs/02-architecture.md) | 总体架构、组件职责、关键流程、原则 |
| [docs/03-agent-integration.md](docs/03-agent-integration.md) | Agent 接入模型、ACP、适配器、统一事件模型 |
| [docs/04-sessions-and-data-model.md](docs/04-sessions-and-data-model.md) | 会话生命周期、事件日志、数据模型与存储 |
| [docs/05-remote-access-and-security.md](docs/05-remote-access-and-security.md) | 威胁模型、设备身份、端到端加密、授权、密钥 |
| [docs/06-plugin-system.md](docs/06-plugin-system.md) | 插件类型、清单、权限、隔离与生命周期 |
| [docs/07-workspace-tools.md](docs/07-workspace-tools.md) | 终端、文件、Git、工作流、远程主机设计 |
| [docs/08-product-forms.md](docs/08-product-forms.md) | 桌面、Web、移动端、无头服务端及部署拓扑 |
| [docs/09-open-decisions.md](docs/09-open-decisions.md) | 待定技术选型清单与评估标准 |
| [docs/10-roadmap.md](docs/10-roadmap.md) | 里程碑、范围、完成标准与验证方法 |
| [docs/12-m1-acceptance.md](docs/12-m1-acceptance.md) | M1 验收场景自动化测试步骤、契约测试、可用性测试与交互体验探针方案 |
| [docs/13-m0-prototype-report.md](docs/13-m0-prototype-report.md) | M0 可行性原型（D5 存储、D6 远程访问）实测报告与建议 |
| [docs/14-m1-kickoff.md](docs/14-m1-kickoff.md) | M1 启动清单与工程骨架方案（包布局、配置、CI、增量任务、早期验证） |
| [docs/review/m0/](docs/review/m0/README.md) | M0 公开评审材料：评审指南、公告草稿、反馈模板、安全专项评审清单 |
| [docs/glossary.md](docs/glossary.md) | 术语表 |
| [docs/adr/](docs/adr/) | 架构决策记录（ADR） |

## 参与贡献

设计阶段非常欢迎对文档、协议设计、威胁模型和产品形态提出意见。请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请遵循 [SECURITY.md](SECURITY.md)。

## 许可证

Inkbridge 以 [GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0）发布。

注意：AGPL-3.0 第 13 条要求，如果你修改本程序并通过网络向用户提供其功能，必须向这些用户提供对应源代码。对于以服务端 / 远程访问形态部署的 Inkbridge，这一点尤其需要留意。
