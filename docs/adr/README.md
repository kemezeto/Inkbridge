# 架构决策记录（ADR）

本目录记录 Inkbridge 已作出的重要架构与治理决定。每份 ADR 描述**背景、候选方案、决定与后果**，是理解"为什么是这样"的入口。

## 索引

| 编号 | 标题 | 状态 | 日期 |
| --- | --- | --- | --- |
| [0001](0001-use-agpl-3.0.md) | 采用 AGPL-3.0 许可证 | Accepted | 2026-12-16 |
| [0002](0002-local-first-host-client-architecture.md) | 本地优先的 Host/客户端架构 | Accepted | 2026-12-16 |
| [0003](0003-agent-abstraction-and-acp.md) | 统一 Agent 抽象，ACP 为一等协议 | Accepted | 2026-12-16 |
| [0004](0004-three-core-pillars.md) | 三大核心特色作为产品取舍与验收标准 | Accepted | 2026-12-16 |
| [0005](0005-core-language-and-runtime.md) | 核心语言与运行时：TypeScript + Node.js LTS（M1 起步） | Accepted | 2026-12-16 |
| [0006](0006-repository-structure.md) | 仓库与代码组织：单仓库 + 清晰包边界 | Accepted | 2026-12-16 |
| [0007](0007-ui-stack.md) | 界面技术栈：React + Vite + 面向流畅度的组件选型 | Accepted | 2026-12-16 |
| [0008](0008-local-storage.md) | 本地存储：SQLite 事件库 + 内容寻址对象存储 + 独立密钥库 | Accepted | 2026-12-16 |
| [0009](0009-remote-crypto-transport.md) | 远程访问：Noise 端到端加密 + WebSocket 承载 + 盲转发中继 | Accepted | 2026-12-16 |
| [0010](0010-agent-integration.md) | 首批 Agent 接入：统一经 ACP 客户端接入，同时支持 ACP v1 与 v2 | Accepted | 2026-12-16 |
| [0011](0011-governance-and-engineering.md) | 工程实践与治理：CI、测试分层、DCO、发布与安全报送 | Accepted | 2026-12-16 |

尚未决定的技术选型见 [../09-open-decisions.md](../09-open-decisions.md)。

## 何时需要 ADR

以下变更需要新增或更新 ADR：

- 架构风格、进程/部署模型、核心组件边界；
- 对外协议、数据格式、事件模型、存储引擎；
- 安全模型、加密与身份方案、权限模型；
- 插件接口与运行时；
- 许可证或治理方式；
- 任何推翻或显著修改既有决定的变更。

## 模板

复制 [0000-template.md](0000-template.md) 为新文件，文件名使用 `NNNN-短横线小写英文标题.md`，编号递增。合并后更新本文索引。

## 状态取值

- `Proposed`：提案，正在评审。
- `Accepted`：已接受并生效。
- `Superseded by ADR-NNNN`：被后续 ADR 取代（保留原文不删除）。
- `Deprecated`：不再适用但暂无替代。
