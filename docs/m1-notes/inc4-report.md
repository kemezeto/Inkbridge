# M1 Inc 4 报告：访问层本地 IPC + 客户端 SDK

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 4
- **相关决策**：[ADR-0002](../adr/0002-local-first-host-client-architecture.md)（Host/客户端与统一访问协议）、[ADR-0006](../adr/0006-repository-structure.md)（包边界：core 定义端口、`ui` 仅依赖 client-sdk/protocol、`client-sdk` 保持浏览器可用）、[ADR-0009](../adr/0009-remote-crypto-transport.md)（远程加密传输在 M3 复用同一应用层协议）
- **环境**：Node.js 24.24.0（LTS，临时位于 `/tmp/node24`）+ pnpm 12.29.0；无新增第三方依赖

## 1. 本增量交付

### 1.1 `packages/protocol`

| 项 | 内容 |
| --- | --- |
| 握手帧 | `AccessHello`（`kind:'hello'`、`protocolVersion`、可选 `token`、`clientInfo`）与 `AccessWelcome`（`kind:'welcome'`、`protocolVersion`、`serverInfo`） |
| 订阅消息 | `AccessSubscribeMessage`（`subscriptionId`、`sessionId`、可选 `fromSeq`） |
| 响应判别 | `AccessSuccess`/`AccessFailure` 增加可选 `kind?: 'response'` 便于 TypeScript 判别（线上格式保持兼容，服务端不发送该字段） |
| 传输抽象 | `AccessTransport` / `AccessTransportConnection`（`send/close/onData/onClose/onError`），供 Node 本地套接字与浏览器/远程传输实现 |

### 1.2 `packages/core`

- `SessionEngineOptions` 新增 `onEvents(sessionId, events)` 回调：在 `createSession`、`transition`、`appendEvents` 成功追加（已落盘）后触发；监听器异常不影响事件持久化。

### 1.3 `packages/access`（Node 侧）

| 模块 | 内容 |
| --- | --- |
| `access-server.ts` | `AccessServer`：仅监听本地 IPC（Unix 域套接字；Windows 命名管道分支），创建父目录 0700、套接字文件 `chmod 0600`、启动前清理陈旧套接字、关闭时删除套接字；**hello/token 握手**（协议版本校验、`timingSafeEqual` 令牌比较、未认证仅允许 hello、失败返回 `protocol_error` 后优雅关闭）；`LineDecoder` 解析 NDJSON（最大行 8 MB，超限拒绝）；**方法注册/分发**（`AccessMethodError` code/message/details；未知方法 `method_not_found`；未预期异常 `internal_error`）；**每连接幂等键缓存**（最多 256 条，相同 `method:idempotencyKey` 的并发/重复请求共享同一执行结果，失败时移除键以便重试）；`ping/pong`；协议错误与连接清理 |
| 订阅与游标补发 | `subscribe`：校验参数与会话存在（可注入 `hasSession`）；`fromSeq` 缺省时从当前末尾开始（仅未来事件），提供时先回放 `seq > fromSeq` 的事件再发送 `subscribed`（携带 `lastSeq`），随后持续推送；以事件日志为事实来源的 **pump** 按批（500）从 `readAfter(lastSentSeq)` 读取并去重发送，保证无遗漏、无重复、顺序稳定；`unsubscribe` 移除订阅；`notifyEvents` 仅触发受影响订阅的 pump；订阅相关 `protocol_error` 在 `details.subscriptionId` 中携带订阅 ID 以便客户端关联 |
| `errors.ts` / `line-decoder.ts` | `AccessMethodError`、`toAccessError`；带 `StringDecoder` 的增量行解码器 |
| `local-socket-transport.ts` | `LocalSocketTransport`：基于 `net.createConnection` 的 `AccessTransport` 实现（UTF-8 字符串块、noDelay、错误监听防止未处理异常） |

### 1.4 `packages/client-sdk`（可移植，无 Node 内置模块；通过注入 transport 连接）

| 模块 | 内容 |
| --- | --- |
| `client.ts` | `AccessClient`：状态机 `disconnected → connecting → connected → reconnecting → closed`；连接握手（协议版本/令牌/超时）；`request<T>(method, params, { idempotencyKey?, timeoutMs? })` 复用连接多路复用请求与超时；`ping()`；`subscribe(sessionId, { fromSeq?, subscriptionId?, onEvent?, onSubscribed? })` 等待 `subscribed` 确认并返回 `AccessSubscription`（`lastSeq/active/unsubscribe()`）；**自动重连**（指数退避 + 上限；重连成功后对所有活动订阅以 `fromSeq = lastSeq` 重新订阅）；`dropConnection()`（模拟传输中断以验证补发）；`getSessionCache(sessionId)`；`onStateChange`/`onError` 监听；`AccessClientError`（`code/message/details`） |
| `cache.ts` | `IncrementalSessionCache`：按 `seq` 去重、排序、记录缺口（`missingSequences/hasGap`）、乱序补齐、`reset()`；客户端收到事件时自动写入对应会话缓存 |
| `index.ts` | 导出 SDK 与版本常量 |

### 1.5 `apps/server`（HeadlessHost 接入访问层）

- `HeadlessHost.startAccessServer({ socketPath?, authToken? })`：默认 `dataDir/host.sock`，未提供令牌时随机生成 24 字节 hex；将 `SessionEngine.onEvents` 转发到 `AccessServer.notifyEvents`；`close()` 时关闭访问服务并清理套接字；`host.access` 返回 `{ socketPath, authToken }`。
- 注册方法：
  - `host.info`
  - `session.list`、`session.get`（会话+投影+变更集摘要）、`session.events`（`afterSeq`/`limit`）、`session.start`、`session.prompt`、`session.cancel`、`session.end`
  - `permission.list`、`permission.resolve`（参数与 actor 校验）
  - `changeSet.summary`、`changeSet.diff`、`changeSet.accept`、`changeSet.discard`
  - `git.status`、`git.diff`、`git.stage`、`git.commit`
  - `workspace.files.list`、`workspace.files.read`
- 参数校验失败统一返回 `invalid_params`。

### 1.6 测试

| 测试 | 内容 |
| --- | --- |
| `packages/client-sdk/src/cache.test.ts`（3 项） | 顺序应用/去重/排序；缺口检测与乱序补齐；重置 |
| `tests/integration/access.test.ts`（5 项） | ① 套接字权限 0600、错误令牌拒绝、非 hello 首帧 `handshake_required` 并断开、正确握手、`ping`、`host.info`、未知方法与非法参数错误；② 请求与幂等键（重复 `session.start` 仅创建一会话）、提示进行中通过 IPC 查询并批准权限、`session.get`/`session.events` 结果正确；③ 双客户端订阅回放一致、实时事件一致、取消订阅生效、缺省 `fromSeq` 仅收未来事件、不存在会话订阅被拒绝；④ 断线（`dropConnection`）期间追加 **10,000 条事件**，自动重连并补齐：序列 1..10003 连续无重复、缓存无缺口、`subscribed` 再次确认、状态经历 `reconnecting → connected`；⑤ Linux `/proc` 检查：访问服务运行与请求期间本进程无任何 TCP 监听套接字 |

## 2. 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**：typecheck 13 包、Biome 0 问题、边界检查（13 包/67 源文件）、许可证检查（129 第三方包）、单元、集成、契约、构建全部通过 |
| 单元测试 | 18 文件 / **61 测试**通过（新增 client-sdk 缓存 3 项） |
| 集成测试 | 3 文件 / **11 测试**通过（新增本地访问层 5 项；含 10,000 事件重连补齐） |
| 契约测试 | 4 文件 / **19 测试**通过（回归） |
| 无外部端口检查 | 集成测试 ⑤ 通过：仅本地套接字，无 TCP 监听 |

## 3. 已知限制与后续

1. **仅本地 IPC 传输**：本增量只落地 Unix 域套接字/命名管道与 `LocalSocketTransport`；浏览器/远程客户端所需 WebSocket/Noise 端到端加密传输按 [ADR-0009](../adr/0009-remote-crypto-transport.md) 在 M3 实现（届时实现同一 `AccessTransport` 并在其上复用本应用层协议）。
2. **令牌分发**：`startAccessServer` 返回 `{ socketPath, authToken }`，桌面端由主进程经最小 preload 接口交给渲染进程、Web/CLI 读取方式将在 Inc 5/6 对接；当前不落盘令牌文件。
3. **幂等缓存范围**：按连接、内存中、容量 256；连接断开后丢失。跨重连重试依赖领域级幂等（如 `PermissionBroker.resolve` 幂等）或后续持久化幂等记录；断线期间未完成的普通请求不会自动重放（以 `connection_closed` 拒绝），仅订阅在重连后自动恢复并补齐。
4. **请求/事件大小**：入站单行上限 8 MB、客户端入站缓冲上限 32 MB；服务端出站未做分片/背压控制（本地套接字缓冲）；大对象应通过对象引用而非内联事件载荷传递。
5. **方法集为 M1 无界面所需子集**：未暴露工作区文件写入/终端标签管理/工作流/插件等方法（后续增量按需注册）；`session.start` 目前每个 Host 同一 workspaceRoot。
6. **Windows 命名管道**尚未在实机验证（本环境为 Linux）；订阅 pump 以存储读为事实来源，未做高频事件基准（10k 事件断线补齐已在集成测试中验证）。
7. **Electron 运行时（V-1）**、真实 ACP Agent 冒烟与 ACP v2 仍按计划待后续增量；本增量未改 UI/Web 客户端。

## 4. 下一步

- **Inc 5 · 共享界面层 + Web 客户端**：设计令牌与共享组件、核心视图（工作区/会话时间线虚拟化、消息/工具调用/审批卡片、变更集与 diff、终端、文件、Git 提交、连接状态）、`apps/web` 回环/本地连接与响应式布局、Web 端 E2E 与体验探针雏形。
- 有网络环境时补做 V-1/V-2（Electron 运行时）与真实 ACP Agent 最小互通冒烟（V-4）。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [ADR-0002 本地优先 Host/客户端架构](../adr/0002-local-first-host-client-architecture.md)、[ADR-0006 仓库与代码组织](../adr/0006-repository-structure.md)、[ADR-0009 远程访问加密与传输](../adr/0009-remote-crypto-transport.md)
- [M1 Inc 3 报告](inc3-report.md)、[M1 Inc 2 报告](inc2-report.md)
