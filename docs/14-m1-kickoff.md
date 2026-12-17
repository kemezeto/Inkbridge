# 14 · M1 启动清单与工程骨架方案

本文把 [10 · M1](10-roadmap.md)、[12 · M1 验收与测试方案](12-m1-acceptance.md)、[ADR-0005~0008](adr/README.md) 与 [ADR-0011](adr/0011-governance-and-engineering.md) 落成可执行的开工清单：仓库与包布局、工程配置基线、CI 与仓库设置、M1 增量任务分解、早期技术验证与首个提交序列。**本文为规划文档，不包含产品代码**；代码在 M0 退出后、按此清单落地。

> 状态：M0 产出（2026-12-16 准备）。开工前须满足第 1 节的前置条件。

## 1. 开工前置条件（M0 → M1 门禁）

进入 M1 编码前逐项确认（对应 [10 · M0 完成标准](10-roadmap.md)）：

- [ ] 公开评审完成（≥ 7 天），所有反馈已处置、无未关闭 blocker，评审总结已发布。
- [ ] [09 · 待定决策](09-open-decisions.md) 中进入编码前所需项已决定；D4/D8/D9 最迟决策阶段已写明。
- [ ] 原型补做项：P-D5-3（Electron 运行时验证含 `node:sqlite` 可用性）、P-D6-1 浏览器侧、P-D6-4 浏览器环境矩阵（有环境时完成；未完成则记录为 M3 前阻塞项）。
- [ ] 治理占位项补齐：`SECURITY.md` 与 `CODE_OF_CONDUCT.md` 的真实联系渠道；代码托管平台已创建并启用分支保护、DCO 检查、私密漏洞报告；标签与 issue/PR 模板就绪。
- [ ] 开发与 CI 运行时升级到 **Node.js 24 LTS**（当前环境为已 EOL 的 Node 20.20.2）；pnpm 版本固定（`packageManager` 字段）。
- [ ] M1 范围与 [12 · 验收方案](12-m1-acceptance.md) 已冻结；M1 backlog 已从第 6 节拆分为 issue 并关联里程碑。
- [ ] 记录 M1 启动快照标签（如 `m1-start`）与提交哈希。

## 2. 启动顺序总览

```text
Inc 0 工程骨架与 CI
  └─▶ Inc 1 事件日志与存储核心
        └─▶ Inc 2 ACP 客户端 + 会话引擎闭环（无界面可验证）
              ├─▶ Inc 3 工作区服务最小集
              └─▶ Inc 4 访问层本地 IPC + 客户端 SDK
                    └─▶ Inc 5 共享界面层 + Web 客户端
                          └─▶ Inc 6 Electron 桌面端
                                └─▶ Inc 7 收尾、基线与 M1 退出评审
```

每个增量都要有**可演示的检查点**、对应自动化测试与文档更新，并满足 [10 · 4.1 通用完成标准](10-roadmap.md)。Inc 3 与 Inc 4 在 Inc 2 完成后可并行。

## 3. 仓库与包布局（M1 版）

按 [ADR-0006](adr/0006-repository-structure.md) 的边界建立 M1 所需包。**不预建 M2/M3 才需要的包**（`workflow`、`plugin-host`、`plugin-sdk`、`adapters/{claude-code,codex,opencode}`、`apps/mobile`），到时再添加。

```text
/
├── .github/
│   ├── workflows/          pr.yml · main.yml · nightly.yml · release.yml（草案）
│   ├── ISSUE_TEMPLATE/     反馈、缺陷、功能请求模板
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── CODEOWNERS
├── .editorconfig · .gitignore · .nvmrc · LICENSE · README.md 等
├── package.json            根工作区脚本（pnpm workspaces）
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── biome.json
├── dependency-cruiser.config  （包边界与导入方向规则）
├── apps/
│   ├── desktop/            Electron 主进程、预加载脚本、内嵌 Host 子进程管理与打包
│   ├── web/                Web 客户端入口（Vite + React，复用 packages/ui）
│   └── server/             无头 Host 入口与 CLI（组合根：装配 storage/access/workspace 等）
├── packages/
│   ├── protocol/           访问层协议、事件信封类型、错误码、能力描述、版本协商（零内部依赖，跨端可用）
│   ├── core/               Host 核心：会话引擎、事件模型与投影、权限策略、审计接口、仓储接口
│   ├── storage/            本地存储实现：SQLite 事件库、对象存储、密钥库适配、迁移
│   ├── agent-runtime/      Agent 适配器接口、ACP v1 客户端、进程监管、环境过滤
│   ├── adapters/acp/       ACP 官方配置包（M1 仅 ACP 测试代理/真实 ACP Agent 的启动配置与映射）
│   ├── workspace/          文件与变更集、终端 PTY、Git、Shell 集成、命令运行记录
│   ├── access/             本地 IPC、应用层协议分发、订阅与游标补发（M1 仅本地；远程在 M3）
│   ├── client-sdk/         客户端连接、订阅、增量缓存、重连（浏览器与桌面共用）
│   ├── ui/                 设计令牌、共享组件、核心视图（仅依赖 client-sdk 与 protocol）
│   └── testkit/            确定性 Mock Agent、ACP v1 测试代理、夹具、断言辅助、交互探针、基准脚本
├── tests/
│   ├── e2e/m1/             Playwright：E2E-1 ~ E2E-7（Web 与 Electron）
│   ├── contract/acp/       ACP 契约测试 C-1 ~ C-10
│   └── perf/               交互体验探针与基准脚本 B-1 ~ B-10
├── scripts/                仓库脚本（许可证检查、基准门禁、语料生成、发布打包）
├── docs/                   设计文档与 ADR（含 review/）
└── spikes/                 一次性原型（不参与构建；m0-feasibility 已归档）
```

### 3.1 包职责与 M1 边界

| 包 / 应用 | M1 负责 | M1 不负责（后续阶段） | 关键测试重点 |
| --- | --- | --- | --- |
| `protocol` | 事件信封、访问层请求/响应/通知/订阅帧、错误码、游标与幂等键、版本协商类型 | 远程配对/加密帧（M3 在 `access` 增加，不污染 protocol 基础帧） | 类型与 schema 版本测试；跨端无 Node 依赖检查 |
| `core` | 会话状态机、事件追加/顺序不变式、投影与重建、权限策略评估、审计记录、仓储接口 | 具体 SQLite/文件实现；ACP 细节 | 单元测试（状态机/策略/投影）+ 属性测试雏形 |
| `storage` | `node:sqlite` 适配（首选）、better-sqlite3 备选适配、单写者组提交、WAL/FULL、迁移、对象存储、密钥库接口与本地实现 | 远程备份；搜索分片索引（M2 再建 `search.db`） | 崩溃/截断恢复、组提交延迟、备份恢复、迁移事务 |
| `agent-runtime` | `AgentAdapter` 接口、ACP v1 客户端（基于 `@agentclientprotocol/sdk`）、能力声明、子进程监管、取消/超时/回收、环境过滤 | ACP v2（M2）、三个官方适配器（M2）、PTY 兜底适配器 | 契约测试 C-1~C-10、进程崩溃/挂起隔离 |
| `adapters/acp` | ACP 测试代理与真实 ACP Agent 的启动配置、工具名/权限归一化映射 | 其他 Agent 适配器 | 契约测试与真实 Agent 冒烟（按需） |
| `workspace` | 文件读写与监视、基线快照、变更集、diff、终端 PTY 与 Shell 集成基础、Git 状态/差异/暂存/提交、命令运行记录 | worktree 隔离、分支管理界面、冲突辅助（M2）；远程主机（M3） | 变更集哈希/回滚、终端回显与吞吐、权限代理集成 |
| `access` | 本地 IPC 服务器、协议分发、订阅管理、断线重连补发（按 `seq`） | 远程加密通道、配对、中继（M3） | 协议集成测试（请求/订阅/补发/幂等） |
| `client-sdk` | 连接管理、订阅、事件归一化缓存、游标、重连、错误模型 | 远程连接方式（复用同一接口） | 模拟传输层测试、重连补发一致性 |
| `ui` | 设计令牌、共享组件、工作区/会话/时间线/审批/变更集/终端/文件/Git 提交视图、错误与空状态 | 工作流/插件/审计视图（M2）、移动端布局优化（M3） | 组件测试、可访问性基元、设计走查 |
| `apps/web` | Web 客户端入口、响应式布局、本地/回环连接 | PWA、远程连接流程（M3） | Playwright Web E2E（E2E-5） |
| `apps/desktop` | Electron 主进程/预加载、安全基线、内嵌 Host 子进程生命周期、本地 IPC、打包 | 自动更新（后续）、托盘增强 | Electron E2E（E2E-1~4、6）、安全配置检查 |
| `apps/server` | 无头 Host 入口、CLI（启动/健康检查/工作区/会话/导出雏形）、组合根 | 完整 CLI 管理、系统服务/容器打包（M3） | 启动与协议集成测试、导出 |
| `testkit` | ACP 测试代理 v1、Mock Agent、夹具仓库、事件/审计断言辅助、可配置延迟与故障注入、探针采集库 | v2 测试代理（M2）、模糊/属性工具扩展 | 自身单元测试；被 E2E/契约/性能使用 |

### 3.2 依赖方向（必须由 `dependency-cruiser` 或等价规则在 CI 强制）

```text
protocol             （无内部依赖；不导入 node:* 或 Node 专属模块）
   ▲
core ─────────────▶ protocol
   ▲                    ▲
storage ────────────────┤（实现 core 定义的仓储/密钥接口）
agent-runtime ──────────┤
workspace ──────────────┤
access ─────────────────┤
client-sdk ─────────────┘
   ▲
ui                   （仅依赖 client-sdk、protocol；禁止 node:* 与 Host 侧包）

apps/server  → core, storage, agent-runtime, adapters/acp, workspace, access
apps/desktop → ui, client-sdk, protocol（主进程另可依赖 Node/Electron；渲染进程不得）
apps/web     → ui, client-sdk, protocol
testkit      → 仅被测试与基准引用（不进入产品运行时依赖）
```

禁止跨包深层路径导入（仅通过 `package.json#exports` 公开入口）；新增或改变依赖方向须评审并更新规则。

## 4. 工程配置基线（规格说明）

### 4.1 运行时与包管理

- **Node.js 24 LTS**（`.nvmrc` 固定主版本；`engines.node` 约束 `>=24 <25`）；当前环境需先升级。
- **pnpm**：根 `package.json` 设置 `packageManager` 固定版本；`pnpm-workspace.yaml` 列出 `apps/*`、`packages/*`、`packages/adapters/*`（`spikes/` 不纳入工作区）。
- **TypeScript**：strict；建议开启 `noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`noFallthroughCasesInSwitch`、`verbatimModuleSyntax`；Node 侧包 `module: NodeNext` + ESM，`ui`/`apps/web` 使用 `bundler` 解析；项目引用（project references）增量构建。
- **任务编排**：Turborepo（`dev`、`build`、`typecheck`、`lint`、`test:*`、`test`）。

### 4.2 根脚本清单（提案）

| 脚本 | 作用 |
| --- | --- |
| `pnpm dev` | 启动所需开发进程（Host + Web 客户端；桌面端单独 `dev:desktop`） |
| `pnpm build` | 构建全部包与应用（按依赖拓扑） |
| `pnpm typecheck` / `pnpm lint` / `pnpm format:check` | TypeScript 检查、Biome 检查与格式校验 |
| `pnpm check:boundaries` | 依赖方向与禁止导入规则（UI 不得导入 Node 模块等） |
| `pnpm check:licenses` | 依赖许可证白名单扫描（允许 MIT/BSD/Apache-2.0/ISC/0BSD/CC0；其余需人工复核） |
| `pnpm test:unit` / `pnpm test:integration` / `pnpm test:contract` | 单元 / 集成 / 契约测试（Vitest） |
| `pnpm test:e2e` / `pnpm test:e2e:web` / `pnpm test:e2e:electron` | Playwright 全量或分形态 |
| `pnpm test:perf` | 交互探针与基准脚本（默认子集；`--full` 运行全量） |
| `pnpm test:soak` / `pnpm test:chaos` | 夜间/阶段退出前的浸泡（8 小时）与故障注入 |
| `pnpm verify` | 本地/PR 快速门禁聚合：typecheck + lint + boundaries + licenses + unit + integration + contract + web smoke E2E |

### 4.3 工具与约定

- **Lint/格式**：Biome（单工具、根配置）；需要类型感知的 React 规则时再补 ESLint。
- **测试**：Vitest（Node 与 jsdom 环境）+ Playwright（Web 与 Electron）；禁止默认测试访问外网或真实 Agent（真实 ACP Agent 冒烟通过环境变量/标签按需触发）。
- **版本与变更说明**：Changesets；采用 Conventional Commits；提交必须 `git commit -s`（DCO 1.1）。
- **目录与命名**：包名 `@inkbridge/<name>`；公开入口只经 `exports`；内部包 `private: true`。
- **许可证**：仓库根保留 AGPL-3.0 `LICENSE`；新增依赖在 PR 模板中声明许可证与理由。

### 4.4 本地数据与进程约定（M1）

- **数据目录**（按 OS 标准用户数据目录）：`<userData>/inkbridge/{data/inkbridge.db, objects/, secrets/, logs/, config.toml}`；目录权限仅当前用户；测试使用独立临时目录。
- **SQLite**：`journal_mode=WAL`、`synchronous=FULL`、`foreign_keys=ON`、`wal_autocheckpoint=1000`；迁移表记录 schema 版本；迁移前自动备份。存储适配层以接口隔离 `node:sqlite`（首选）与 better-sqlite3（备选）。
- **本地 IPC**（M1）：Unix 域套接字（macOS/Linux，位于仅当前用户可访问的运行时目录，权限 0600）或 Windows 命名管道；连接首帧完成本地客户端握手（含启动期随机令牌或等价校验，防同机其他用户/进程误连）；不监听 TCP 公网接口；Web 客户端仅在回环地址由 Host 提供。
- **Host 子进程**：桌面端由主进程启动独立 Host 入口（按验证结果使用 Electron 自带 Node 或独立 Node 运行时）；退出码与 stderr 尾部记录并展示；崩溃后由主进程按策略重启并恢复 IPC 连接；退出时干净回收 Agent/终端子进程。
- **日志**：本地结构化日志（级别可配），默认不记录提示词/文件内容/凭据；诊断包导出前脱敏并展示内容清单；**零遥测、无自动上传**。

### 4.5 Electron 安全基线（进入 E2E 前必须满足）

- `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`；禁用 `remote` 模块。
- 预加载脚本仅通过 `contextBridge` 暴露最小接口；所有业务操作走 Host 协议，渲染进程不直接访问文件系统或子进程。
- 严格 CSP（禁止内联脚本与非必要外部资源）、禁止任意导航与新窗口创建（外链交系统浏览器）；校验 IPC 消息来源。
- 默认拒绝权限请求（摄像头、麦克风、通知等按需显式允许；M1 基本不需要）。
- 打包产物启用 ASAR；对发布构建禁用测试探针接口。

## 5. CI/CD 与仓库设置清单

对应 [ADR-0011](adr/0011-governance-and-engineering.md)，落地时按以下规格配置。

### 5.1 仓库设置

- [ ] 分支保护 `main`：禁止直接推送；要求 PR、必需检查通过、至少 1 名维护者批准（安全敏感路径经 `CODEOWNERS`，条件允许时 2 人）；禁止强推与删除。
- [ ] DCO 检查（GitHub DCO App 或提交检查脚本）；合并方式 squash 或 merge 均保留 `Signed-off-by`。
- [ ] 启用 Private Vulnerability Reporting；确认 `SECURITY.md` 联系渠道已填；启用 Secret Scanning 与 Dependabot/Renovate 安全更新。
- [ ] Actions 默认令牌权限最小（read-only）；不触发 `pull_request_target`；PR 不使用仓库机密。
- [ ] 标签：`area/*`（protocol/core/storage/agent/workspace/access/ui/desktop/web/server/testkit/docs）、`kind/*`、`priority/*`、`review/*`；里程碑 M1/M2/M3/M4；issue 模板（缺陷、功能请求、M0 评审反馈）。
- [ ] `CODEOWNERS` 草案：`packages/agent-runtime`、`packages/core`（权限策略/审计）、`packages/storage`（迁移）、`packages/access`、`.github/workflows`、`SECURITY.md` 等安全敏感路径。

### 5.2 流水线规格

| 流水线 | 触发 | 作业（全部 Node 24 + pnpm 缓存 + 并发取消旧运行） | 目标时长 |
| --- | --- | --- | --- |
| `pr.yml` | `pull_request` | `typecheck`、`lint`、`check:boundaries`、`check:licenses`、`unit`、`integration`、`contract`、`web-smoke-e2e`、DCO 检查 | ≤ 15 分钟 |
| `main.yml` | push `main` | 上述全部 + 三平台矩阵（ubuntu/macos/windows）单测与集成 + 完整 Web E2E + Electron E2E + 覆盖率汇总 + 构建与打包冒烟 | 主分支守护 |
| `nightly.yml` | 定时（夜间） | 基准套件全量 + 交互体验探针 B-1~B-10（固定规格 Runner，记录环境指纹）、8 小时浸泡、故障注入 200 轮、磁盘异常、模糊/属性测试（M2 起）、Linux 夜间完整 E2E | 夜间 |
| `release.yml` | 标签 `v0.y.z*` | 从标签源码构建全部制品；生成校验和、SBOM、Sigstore/cosign 签名与来源证明（先草案，M2 起正式启用）；执行发布门禁清单；创建预发布/正式发布 | 发布时 |

要点：

- 必需检查固定为 `pr.yml` 的作业名，便于分支保护配置；基准回归脚本发现较基线退化 > 10% 时以非零退出阻断。
- 基准与夜间任务使用独立 Runner（与参考基准机同规格或记录环境指纹）；结果作为构建工件归档。
- 缓存 key 包含锁文件哈希与 Node 版本；不缓存测试结果与数据目录。
- 真实 ACP Agent 冒烟不进入默认 CI（按需手动工作流或本地 `pnpm test:smoke:real`）。

## 6. M1 增量计划与任务分解

与 [10 · 第 6 节](10-roadmap.md) 的完成顺序一致。规模为粗略相对估计（S/M/L），用于排序而非承诺工期。每个增量的退出检查通过后才进入下一增量。

### Inc 0 · 工程骨架与 CI（约 S–M）

> **状态：已完成（2026-12-16）** —— 见 [M1 Inc 0 报告](m1-notes/inc0-report.md)（含验证证据与受限项）。M0 公开评审与仓库设置仍待完成；Electron 运行时验证（V-1/V-2）受本环境下载限制待补。

- **任务**：初始化仓库与工作区（第 3 节布局中的 Inc 0 最小集合：根配置、空壳包与入口、`protocol` 类型骨架）；配置 TS/Biome/Turborepo/dependency-cruiser/许可证脚本；搭建 `pr.yml` 与 `main.yml` 骨架；建立 `testkit` 最小 Mock Agent 与断言辅助雏形；PR/issue 模板、CODEOWNERS、DCO 检查；升级并固定 Node 24；完成早期技术验证 V-1/V-2（见第 7 节）。
- **退出检查**：`pnpm verify` 在本地与 CI 通过；空壳构建与打包冒烟通过；边界规则能拦截故意违规导入；DCO 检查生效。

### Inc 1 · 事件日志与存储核心（约 M–L）

> **状态：已完成（2026-12-16）** —— 见 [M1 Inc 1 报告](m1-notes/inc1-report.md)（含验证证据与已知限制）。

- **任务**：定义事件信封/schema 版本（`protocol`）与核心事件类型（`session.started`、`turn.*`、`message.*`、`tool_call.*`、`permission.*`、`change_set.updated`、`session.status_changed` 等）；`core` 会话状态机、事件追加接口、投影接口与权限策略评估（纯逻辑）；`storage` 实现 `node:sqlite` 适配 + 组提交单写者 + WAL/FULL + 迁移 + 投影持久化 + 对象存储（写入/读取/GC 雏形）+ 密钥库接口（M1 桌面用系统保护、无头开发用文件回退或测试实现）；崩溃/截断恢复测试、组提交基准、投影重建测试。
- **退出检查**：对应 [12 · 第 8 节](12-m1-acceptance.md) 中与存储相关的故障注入（截断、重启）通过；存储基准达到 [10](10-roadmap.md) M1 指标（落盘确认 p95 ≤ 20 ms、1,000 事件/秒、10k 投影重建 ≤ 2 s）；`node:sqlite` 在 Electron 运行时可用性已在 V-1 确认或按结论切换运行时/备选驱动。

### Inc 2 · ACP 客户端 + 会话引擎闭环（约 L）

> **状态：已完成（2026-12-17）** —— 见 [M1 Inc 2 报告](m1-notes/inc2-report.md)（ACP v1 客户端、权限代理与审计、测试代理、契约测试 C-1~C-10、无界面 CLI；真实 Agent 冒烟与 ACP v2 按计划待后续）。

- **任务**：`agent-runtime` 接入 `@agentclientprotocol/sdk` 实现 ACP v1 客户端（初始化/认证方法展示/会话创建/提示/流式更新/权限请求/取消/会话恢复或列表按能力）；`testkit` ACP 测试代理 v1 与脚本场景；`core` 权限代理（路径规范化、工作区边界、敏感路径硬拒绝、命令审批、审批幂等与审计）；`adapters/acp` 启动配置；`apps/server` 组合根提供无界面端到端运行与最小 CLI；契约测试 C-1~C-10；真实 ACP Agent 最小互通冒烟（按需）。
- **退出检查**：契约测试全部通过；无界面下用测试代理跑通"提示 → 流式事件 → 权限审批/拒绝 → 回合完成 → 取消 → 崩溃隔离"；[12 · 第 5 节](12-m1-acceptance.md) 场景全部可测；权限矩阵逻辑测试通过。

### Inc 3 · 工作区服务最小集（约 M–L，可与 Inc 4 并行）

> **状态：已完成（2026-12-17）** —— 见 [M1 Inc 3 报告](m1-notes/inc3-report.md)（文件服务、变更集与基线还原、Git、PTY 终端与 Shell 集成解析、命令运行记录、工作区桥接与终端基准；文件常驻监听待 UI 阶段补充）。

- **任务**：文件服务（树/读写/监视、路径边界校验、基线快照）；变更集（修改/新增/删除记录、按文件接受/丢弃、哈希还原、与核心事件关联）；终端（PTY 生命周期、xterm 适配接口、Shell 集成基础、命令运行记录：命令文本/cwd/退出码/耗时、中断与进程回收）；Git 服务（状态/差异/暂存/提交、提交会话标识尾注、仅调用 Git 可执行文件、凭据不落日志）；权限代理接入 Agent 的文件/终端调用；集成测试。
- **退出检查**：变更集接受/丢弃（哈希一致）、Agent 命令经审批执行/拒绝、终端标签与中断均通过集成/E2E 前置测试；终端回显与 5 MB/s 输出基准达标（B-5）。

### Inc 4 · 访问层本地 IPC + 客户端 SDK（约 M）

> **状态：已完成（2026-12-17）** —— 见 [M1 Inc 4 报告](m1-notes/inc4-report.md)（本地套接字访问服务、握手与令牌、请求分发与幂等、事件订阅/游标补发、客户端 SDK 自动重连与增量缓存、HeadlessHost 方法接入与 10,000 事件重连补齐集成测试）。

- **任务**：`access` 本地 IPC 服务器（Unix 套接字/命名管道、权限 0600、本地握手机制）、协议分发（请求/响应/订阅/错误码/幂等键）、订阅管理与游标补发；`client-sdk` 连接/订阅/重连/增量缓存/错误模型；集成测试（重连补发无丢失无重复、多客户端订阅一致、无外部端口监听检查）。
- **退出检查**：协议集成测试通过；模拟断线 10,000 事件补齐正确；启动后无外部网络监听与出站遥测（自动化检查）；桌面与 Web 所需客户端 API 稳定。

### Inc 5 · 共享界面层 + Web 客户端（约 L）

> **状态：部分完成（2026-12-17，含终端/CodeMirror（懒加载）/虚拟化补记）** —— 见 [M1 Inc 5 报告](m1-notes/inc5-report.md)（已交付设计令牌、共享组件、时间线/审批/变更集/文件/Git/终端 xterm 视图、CodeMirror 6 只读文件/diff 查看器（懒加载）、TanStack Virtual 时间线虚拟化、Web 客户端与回环 Web 网关；**未完成**：真实浏览器 E2E 与体验探针、正式设计走查与可用性测试、Radix/Tailwind/Lucide 接入）。

- **任务**：`ui` 设计令牌（颜色语义、间距、字号、动效、暗色模式基础）、共享组件（按钮/对话框/通知/错误/空状态/骨架屏）、核心视图（工作区侧栏与会话列表、会话时间线虚拟化、消息/思考/工具调用卡片、审批卡片（结构化事实）、变更集与 diff（CodeMirror 6）、终端面板（xterm.js）、文件树/查看/轻量编辑、Git 提交界面、连接状态提示）；`apps/web` 入口与响应式布局、回环连接；Web 端 E2E 与交互探针雏形（B-1、B-4、B-6、B-7、B-9）。
- **退出检查**：Web 端通过 E2E-1~E2E-5、E2E-7 的浏览器部分；核心视图对照 [11 · 4.2](11-core-experience.md) 设计走查问题清零；Web 体验探针子集达标。

### Inc 6 · Electron 桌面端（约 M–L）

> **状态：部分完成（2026-12-17）** —— 见 [M1 Inc 6 报告](m1-notes/inc6-report.md)（已交付 Host 守护进程 `serve` 模式、Electron 主进程/preload 安全基线、HostSupervisor 生命周期与自动重启、单元与守护进程集成测试；**未完成**：Electron 二进制仍不可下载导致桌面运行时/E2E/打包验证未执行，打包配置为草案，safeStorage 未接入）。

- **任务**：`apps/desktop` 主进程/预加载、安全基线（4.5 节）、内嵌 Host 子进程启动与健康检查/退出处理/重启策略、本地 IPC 连接、窗口与最小菜单、原生安全存储适配（`safeStorage`）、打包（electron-builder 或等价方案，三平台配置草案）；Electron E2E 驱动基础设施（获取 Host PID、重载窗口、测试探针开关）。
- **退出检查**：桌面端通过 E2E-1~E2E-4、E2E-6（含 kill -9 Host、Agent 崩溃、界面重载）；Electron 安全基线自动化检查通过；打包产物可启动并连接内嵌 Host。

### Inc 7 · 收尾、基线与 M1 退出评审（约 M）

> **状态：进行中（2026-12-17）** —— 见 [M1 收尾与退出评审准备报告](m1-notes/inc7-m1-exit-review.md)（已补会话导出开放格式与 CLI、200 轮故障注入、浸泡工具与冒烟、权限代理竞态修复、存储故障注入测试、Playwright Web E2E、Electron 桌面 E2E（含 Host `SIGKILL` 监督重启与同会话重附着）、桌面运行时打包、Linux AppImage/deb 与 Windows nsis/zip 安装包构建、夜间流水线，并修复 CI：Linux/macOS 全量 `verify`、Windows 静态+单元、Web E2E 5/5、Electron E2E 4/4、package-linux、package-windows 均通过；**尚未满足退出条件**：macOS 安装包与三平台签名/校验和/SBOM、体验探针、8 小时浸泡、真实磁盘异常（已补 RLIMIT_FSIZE/只读目录自动化测试）、可用性测试与设计走查、Windows 全量集成、Radix/Tailwind/Lucide、`safeStorage` 等仍未完成）。

- **任务**：开放导出格式 v0 与离线解析校验（E2E-7）；错误与空状态打磨、首次启动 ≤ 3 步引导；完整交互探针 B-1~B-10 与手动流畅度走查；8 小时浸泡与 200 轮故障注入；≥ 5 名用户可用性测试与 5 秒测试；记录正式 M1 性能基线（供 M2 回归对比）；修复缺陷；归档证据并执行 M1 退出评审。
- **退出检查**：[10 · M1 完成标准](10-roadmap.md) 与 [12 · 第 4 节追溯表](12-m1-acceptance.md) 全部满足；发布内部预览构建。

## 7. 早期技术验证清单（在 Inc 0–2 完成，避免后期返工）

| 编号 | 验证项 | 关联决策/风险 | 完成点 |
| --- | --- | --- | --- |
| V-1 | Electron 自带 Node 运行时版本与 `node:sqlite` 可用性；不可用时的回退（独立 Node 运行时 / better-sqlite3 重建） | ADR-0005/0008；P-D5-3 未完成 | Inc 0 |
| V-2 | 打包形态下启动 Host 子进程 + 本地 IPC（三平台至少 Linux/macOS 或 CI 矩阵验证） | ADR-0002/0006 | Inc 0 |
| V-3 | xterm.js WebGL 渲染在 Electron/浏览器中输出 5 MB/s、CodeMirror 6 打开 10 MB diff、TanStack Virtual 10,000 条事件（一次性验证，结论写入 M1 记录） | ADR-0007 后续行动 | Inc 0 或 Inc 5 前 |
| V-4 | `@agentclientprotocol/sdk` v1 客户端 API 与最小测试代理握手互通；首个验收用 ACP Agent 选定 | ADR-0010 后续行动 | Inc 2 初 |
| V-5 | `node-pty`（或选定 PTY 方案）与 Shell 集成在目标平台可用、打包可加载 | ADR-0005/0007 | Inc 3 初 |
| V-6 | 桌面安全存储（`safeStorage`）与无头口令加密文件的最小实现验证 | ADR-0008 | Inc 1/6 |

每项验证结果（通过/失败、环境、数据）记入 `docs/` 的 M1 工程记录（可在 M1 期间新增 `docs/m1-notes/` 或 issue 链接），失败则按备选路径调整并更新 ADR。

## 8. 建议的首批提交序列

1. `chore: bootstrap pnpm workspace, Node 24 pinning, root tooling`
2. `chore(ci): add PR fast pipeline and boundary/license checks`
3. `docs: add M1 kickoff plan and repo structure links`
4. `feat(protocol): event envelope, session states and access frame types`
5. `feat(core): session engine state machine and permission policy`
6. `feat(storage): node:sqlite event log with group commit and crash recovery tests`
7. `feat(agent-runtime): ACP v1 client and test agent contract harness`
8. `feat(workspace): file/change-set, terminal and git services`
9. `feat(access): local IPC transport with subscription cursors`
10. `feat(ui): design tokens and core session views` + `feat(web): web client entry`
11. `feat(desktop): Electron shell with embedded host and security baseline`

每个提交须可独立通过 CI、带 DCO 签署并关联 issue；具体拆分以 issue 为准。

## 9. 风险与决策点（M1 期间）

| 风险 | 触发信号 | 应对/决策点 |
| --- | --- | --- |
| Electron 对 `node:sqlite` 不可用 | V-1 失败 | 采用独立 Node 运行时运行 Host，或回退 better-sqlite3 并配置 Electron 重建；更新 ADR-0008 实现说明 |
| Electron E2E 不稳定或过慢 | PR 流水线超时/抖动 | 冒烟子集进 PR，全量放主分支/夜间；只用确定性测试代理；失败保留 trace |
| 性能预算在真实基准机不达标 | B-3/B-4/B-5 失败 | 先性能剖析（渲染合批、虚拟化、主线程任务拆分），不得以豁免代替优化；确需调整走书面记录 |
| ACP SDK/真实 Agent 行为差异 | V-4 冒烟失败或契约测试暴露差异 | 以测试代理保证确定性验收；真实 Agent 差异记为兼容性矩阵与 M2 适配器工作项 |
| 范围蔓延（新想法不断进入 M1） | 增量无法按时退出 | 严格执行 [10 · 第 3 节](10-roadmap.md) 范围管理规则：默认进入后续里程碑 |

## 10. 相关文档

- [10 · 里程碑、范围与完成标准](10-roadmap.md)
- [11 · 核心特色与体验准则](11-core-experience.md)
- [12 · M1 验收场景与测试方案](12-m1-acceptance.md)
- [13 · M0 可行性原型报告](13-m0-prototype-report.md)
- [14 · M1 启动清单与工程骨架方案](14-m1-kickoff.md)（本文）
- [M0 公开评审材料](review/m0/README.md)
