# M1 Inc 1 报告：事件日志与存储核心

- **日期**：2026-12-16
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 1
- **相关决策**：[ADR-0008](../adr/0008-local-storage.md)（SQLite 事件库、内容寻址对象存储、独立密钥库；首选 `node:sqlite`）、[ADR-0006](../adr/0006-repository-structure.md)（core 定义接口，storage 实现）
- **环境**：Node.js 24.24.0（LTS，临时位于 `/tmp/node24`）+ pnpm 12.29.0；4 vCPU / 3.6 GB / SSD 虚拟机

## 1. 本增量交付

### 1.1 `packages/core`（纯领域逻辑，不依赖 Node 内置模块）

| 模块 | 内容 |
| --- | --- |
| `events.ts` | `EVENT_TYPES` 常量与全部 M1 事件载荷类型（`session.started/status_changed/ended`、`user.message`、`turn.*`、`message.*`、`thinking.*`、`tool_call.*`、`permission.requested/resolved`、`change_set.updated`、`terminal.*`、`plan.updated`、`usage.updated`）与 `EventDraft`（追加草稿） |
| `session-state.ts` | 会话状态机：全部 10 个状态、`canTransition` / `allowedTransitions` / `InvalidSessionTransitionError`（含 `failed` 从活动态可达以表达 Agent 崩溃隔离） |
| `projection.ts` | `buildSessionProjection(sessionId, events)` 纯函数：消息（用户/助手流式合并）、工具调用、待处理与已决权限、变更集摘要、用量、结束原因；`SessionProjection` 可序列化持久化 |
| `permission.ts` | 权限策略评估：词法路径规范化与工作区包含判断、敏感路径**硬拒绝**（不可被会话/Agent 放宽）、工作区外默认 `ask`、工作区内读默认允许/写默认 `ask`、命令规则（拒绝优先于允许、前缀/`*` 通配）、网络默认策略；返回 `decision/reason/hardDeny/normalizedPath/matchedRule` |
| `ports.ts` | 仓储与基础设施端口：`EventLog`、`SessionRepository`（`SessionRecord`）、`AuditLog`、`ProjectionStore`、`SessionStore`、`BlobStore`、`SecretStore` |
| `session-engine.ts` | `SessionEngine`：`createSession`（写入记录 + `session.started` 为 seq 1）、`transition`（校验状态机，追加 `session.status_changed`；进入 `ended` 时同批追加 `session.ended`，带 `expectedLastSeq` 并发保护）、`appendEvents`、`getProjection`、`rebuildProjection`、`SessionNotFoundError` |
| `index.ts` | 统一导出 |

### 1.2 `packages/storage`（实现层）

| 模块 | 内容 |
| --- | --- |
| `driver.ts` | `SqliteDriver` 统一接口（`exec/prepare/transaction/integrityCheck`）；**首选 Node 24 内置 `node:sqlite` 驱动**；`better` 引擎为备选适配（按需动态加载 `better-sqlite3`，当前未作为依赖安装）；统一设置 `journal_mode=WAL`、`synchronous=FULL`、`foreign_keys=ON`、`busy_timeout`、`wal_autocheckpoint=1000` |
| `migrations.ts` | 向前迁移 v1：`sessions`、`events`（`UNIQUE(session_id, seq)`、索引）、`session_projections`、`audit_records`、`blob_refs`、`schema_migrations`；事务内应用并记录版本 |
| `sqlite-store.ts` | `SqliteHostStore` 实现 `SessionStore`：单写者队列 + **组提交**（`setImmediate` 合批，默认最多 256 个请求/事务）；事务内分配会话内连续 `seq`、写事件、更新 `sessions.last_seq/updated_at`；**`COMMIT` 返回后才 resolve（ack）**；支持 `expectedLastSeq` 冲突拒绝、未知会话/空批量处理、整批回滚、`readAfter/readAll/lastSeq`、会话 CRUD/状态更新、审计追加/查询、投影保存/读取、`flush/close/integrityCheck` |
| `blob-store.ts` | `ContentAddressedBlobStore`：`objects/sha256/<前2位>/<hash>`；SHA-256 内容寻址与去重；临时文件 + `fsync` + 原子重命名（0600）；读取时校验哈希；`collectGarbage` 按引用集合与宽限期（默认 24 h）删除孤儿对象 |
| `secret-store.ts` | `InMemorySecretStore`（测试/开发）；`EncryptedFileSecretStore`：Argon2id（Node `crypto.argon2Sync`，默认 64 MiB / t=3 / p=1）+ AES-256-GCM、随机 nonce 与 AAD、原子写入（0600）、重开时解密校验（错误口令/篡改报错）、`lock()` 清零密钥 |
| `index.ts` | 统一导出 |

### 1.3 测试与基准

- 单元测试（Vitest，11 个文件 / **35 个测试**）：新增 `session-state.test.ts`、`permission.test.ts`、`projection.test.ts`、`session-engine.test.ts`、`sqlite-store.test.ts`、`blob-store.test.ts`、`secret-store.test.ts`（并更新 `core/index.test.ts`）。
- 集成测试 `tests/integration/storage-recovery.test.ts`（含子进程 `helpers/store-writer-child.mjs`）：**40 轮**持续写入中随机 `SIGKILL`，每轮后验证 `integrity_check=ok`、`seq` 1..N 连续、已 ACK 事件不丢、投影 lastSeq 一致；每 8 轮在打开前快照 db+WAL 并随机截断 WAL 尾部 17–80 字节验证恢复一致性（实测触发截断测试并通过）。
- 基线基准 `tests/perf/storage-bench.mjs`（`pnpm test:perf:storage`），本次运行参数：10 s、1,000 事件/秒（事件载荷约 240 B）。

## 2. 验证证据

### 2.1 测试结果

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**（typecheck 13 包、Biome lint 0 问题、boundaries、licenses、unit、integration、contract、build） |
| 单元测试 | 11 文件 / 35 测试全部通过（含 Argon2id 文件密钥库持久化/错误口令/篡改测试） |
| 集成测试 | `tests/integration/storage-recovery.test.ts` 1/1 通过（约 2.6 s） |
| 边界检查 | 通过（core 未引入任何 Node 内置模块；storage 按允许方向依赖 core/protocol） |

### 2.2 存储基准结果（4 vCPU / 3.6 GB / SSD 虚拟机，非最终参考基准机）

| 指标 | 目标（[10](../10-roadmap.md) M1 / [12](../12-m1-acceptance.md)） | 实测 | 结论 |
| --- | --- | --- | --- |
| 写入确认延迟（1,000 事件/秒持续 10 s） | ack p95 ≤ 20 ms；无丢失 | 10,000/10,000 条；`seq` 连续；ack p50 **0.66 ms** / p95 **2.11 ms** / p99 4.83 ms / max 32 ms | ✅ 通过（远超目标） |
| 投影重建（10,000 事件：读取事件 + 构建投影 + 保存） | ≤ 2 s | **55.5 ms**（1 条合并消息，lastSeq 10,000） | ✅ 通过 |
| 数据库完整性 | `integrity_check=ok` | `ok` | ✅ 通过 |

说明：基准仅运行 10 s（非 60 s），且为虚拟机环境；正式 M1 基线在参考基准机上以 60 s 与 `B-8` 脚本复测。

## 3. 设计说明与已知限制

1. **驱动范围**：`node:sqlite`（Node 24 内置）为已实现并通过全部测试的主驱动；`better-sqlite3` 仅实现适配封装且未加入依赖（不安装原生模块），其路径未在本环境执行——若 Electron 运行时（V-1）不支持 `node:sqlite` 或需要回退，再安装并验证该备选路径。
2. **V-1（Electron 中 `node:sqlite` 可用性）仍未验证**：Electron 二进制下载受网络限制，见 [Inc 0 报告](inc0-report.md)。这决定 M1 桌面端内嵌 Host 的运行时选择（独立 Node 运行时或 better-sqlite3 回退）；建议在有网络环境优先补做。
3. **会话状态与事件的原子性**：`SqliteHostStore.append` 在同一事务内写事件并更新 `sessions.last_seq/updated_at`；`SessionEngine.transition` 随后单独调用 `updateSessionState` 写入 `state`。若在两次写入之间崩溃，事件日志完整且可重建正确状态（事件是事实来源），但 `sessions.state` 可能短暂滞后；后续可在 store 增加"带状态变更的原子追加"或启动时从事件修复会话状态。
4. **对象引用**：schema 已建 `blob_refs` 表，但引用登记/释放接口尚未接入事件或变更集（GC 当前按调用方传入的 `referenced` 集合工作）；将在 Inc 3 变更集/文件快照落地时接入。
5. **搜索**：FTS5 分片并行索引按计划在 M2 落地（[ADR-0008](../adr/0008-local-storage.md) 修订后规划），本增量未涉及。
6. **密钥库**：无头/文件口令加密实现已完成并测试；桌面端 OS 密钥链 / `safeStorage` 适配在 Inc 6 完成；文件库默认参数（64 MiB、t=3）在测试中使用降低参数（4 MiB、t=2）以控制耗时。
7. **故障注入规模**：PR/verify 集成测试运行 40 轮 `SIGKILL` + WAL 截断（约 2.6 s）；200 轮/更长时间浸泡按 [12 · 第 8 节](../12-m1-acceptance.md) 在夜间/阶段退出前执行。
8. **会话引擎事件类型**：已定义全部 M1 事件类型与载荷，但 ACP 事件归一化与权限审批流程接线在 Inc 2 完成；变更集/Git/终端事件产生在 Inc 3。

## 4. 下一步

- **Inc 2 · ACP 客户端 + 会话引擎闭环**：接入 `@agentclientprotocol/sdk` 实现 ACP v1 客户端、`testkit` ACP 测试代理与契约测试 C-1~C-10、权限代理与审批/审计接线、`apps/server` 无界面闭环；详见 [14 · 第 6 节](../14-m1-kickoff.md)。
- 有网络环境时补做 V-1/V-2（Electron 运行时）与 P-D5-3。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [ADR-0008 本地存储](../adr/0008-local-storage.md)、[ADR-0006 仓库与代码组织](../adr/0006-repository-structure.md)
- [M1 Inc 0 报告](inc0-report.md)
