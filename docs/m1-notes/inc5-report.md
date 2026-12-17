# M1 Inc 5 报告：共享界面层 + Web 客户端

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 5
- **相关决策**：[ADR-0007](../adr/0007-ui-stack.md)（React + Vite + 设计令牌；xterm.js / CodeMirror 6 / 虚拟化等选型）、[ADR-0002](../adr/0002-local-first-host-client-architecture.md)、[ADR-0006](../adr/0006-repository-structure.md)（`ui` 仅依赖 `protocol` 与 `client-sdk`，保持无 Node 内置模块）、[11 · 核心特色与体验准则](../11-core-experience.md)
- **环境**：Node.js 24.24.0 + pnpm 12.29.0；新增依赖：ui `react`/`react-dom`（运行时）、`@types/react`/`@types/react-dom`/`jsdom`/`@testing-library/react`/`@testing-library/dom`（测试）；server `ws`（MIT）与 `@types/ws`；client-sdk 无新增依赖

## 1. 本增量交付

### 1.1 `packages/client-sdk`

- `WebSocketTransport`：浏览器可用的 `AccessTransport` 实现（使用全局 `WebSocket` 或注入工厂；文本帧传递；错误/关闭事件透传）。

### 1.2 `apps/server`（M1 本地回环 Web 网关）

- `WebGateway`（`web-gateway.ts`）：
  - 仅绑定 **127.0.0.1** 回环地址（默认端口 0 自动分配），HTTP 静态托管构建后的 Web 客户端；
  - `GET /client-config.json` 返回 `{ protocolVersion, authToken, wsPath: '/access' }`（`Cache-Control: no-store`）；令牌仍由 AccessServer 的 hello 握手校验；
  - 静态文件：MIME 映射、`assets/` 长缓存、HTML 严格 CSP（`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*`）、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`；路径穿越拒绝；
  - **Host 头校验（防 DNS 重绑定）** 与 WebSocket **Origin 校验**；
  - `/access` WebSocket ↔ 本地 AccessServer Unix 套接字透明桥接（UTF-8 解码、双向关闭与错误清理），复用同一 NDJSON 访问协议与令牌握手；
  - `HeadlessHost.startWebGateway({ port?, host?, staticDir? })` 返回 `{ host, port, url, wsUrl }`；`close()` 一并释放；新增访问方法 `git.unstage`。
- 说明：这是 M1 的**本地可信回环**接入方式；远程访问将按 [ADR-0009](../adr/0009-remote-crypto-transport.md) 使用端到端加密传输替换该路径。

### 1.3 `packages/ui`（共享界面层）

| 模块 | 内容 |
| --- | --- |
| 设计令牌 `styles/tokens.css` | 语义色（bg/surface/border/text/accent/success/warning/danger/info/diff 等）、亮/暗色（`prefers-color-scheme`）、字号/间距/圆角/阴影、动效时长（120/180 ms）与 `prefers-reduced-motion` 支持 |
| 共享样式 `styles/ui.css` | 工作台三栏布局（窄屏响应式网格）、侧栏会话项、时间线卡片、权限/工具/计划卡片、状态徽标、Banner、差异高亮、文件列表、表单与焦点可见样式 |
| `labels.ts` | 会话状态、工具状态、变更类型、审阅状态、权限决定、连接状态的中文文案与语义色调（状态均带文字，不单靠颜色） |
| `components.tsx` | `StatusBadge`、`SessionStateBadge`、`Banner`、`EmptyState`、`LoadingBlock` |
| `timeline.ts` | `buildTimeline(events)` 纯投影（合并流式助手消息与思考、工具调用生命周期、计划、权限请求/决定、变更集通知；忽略未知事件）；`deriveSessionState`、`pendingPermissionItems` |
| `SessionTimeline.tsx` | 时间线渲染（用户/Agent 消息与流式光标、可折叠思考、工具卡片含输入/输出/错误、计划清单、权限卡片、通知） |
| `PermissionCard.tsx` | 展示**结构化事实**（命令 + 目录 或 路径；无结构化信息时明确提示谨慎决定），提供"批准一次 / 本会话允许 / 拒绝"；已决状态显示决定、决定者与依据 |
| `ChangeSetPanel.tsx` + `DiffView` | 变更文件列表（变更类型、+/- 行数、审阅状态徽标）、统一 diff 着色展示、接受/丢弃/刷新 |
| `FilePanel.tsx` | 目录导航（进入目录/上一级）、文件只读查看 |
| `GitPanel.tsx` | 分支与工作区状态、逐文件暂存/取消暂存、全部暂存、提交信息与提交（错误展示） |
| `SessionList.tsx` | 会话列表（标题、状态徽标、Agent、短 ID）、新建会话、选中态 |
| `index.ts` | 导出全部组件、类型与工具函数 |

### 1.4 `apps/web`（Web 客户端）

- `api.ts`：读取 `/client-config.json` → 创建 `AccessClient`（`WebSocketTransport`，自动重连，clientInfo `inkbridge-web`）。
- `App.tsx`：
  - 启动引导（连接配置加载/连接/失败提示）、连接状态 Banner（重连中/断线/错误）；
  - 会话侧栏：加载 `session.list`、新建（`session.start`）、切换会话；
  - 会话主视图：`session.get` + `session.events` 历史回放 + 从 `lastSeq` 订阅增量事件并追加；`buildTimeline` 渲染；状态徽标；提示输入框（Enter 发送、Shift+Enter 换行，仅 `idle` 可发送）；权限审批调用 `permission.resolve`；提示完成/状态变化时刷新会话列表与详情；
  - 上下文面板三个标签页：变更集（摘要/diff/接受/丢弃，监听 `change_set.updated` 自动刷新）、文件（目录列表/只读查看）、Git（状态/暂存/取消暂存/提交并附带当前会话标识）；
  - 响应式布局（≤980 px 单列堆叠）；错误 Banner 展示客户端/服务端错误。
- 构建产物（`vite build`）：`index.html` 0.62 KB，CSS 11.46 KB（gzip 2.61 KB），JS 260.61 KB（**gzip 80.30 KB**，低于 ADR-0007 初始壳 ≤250 KB gzip 预算）。

### 1.5 工程脚本

- `scripts/check-boundaries.mjs`：允许包 `package.json#exports` 中显式导出的子路径（如 `@inkbridge/ui/tokens.css`），仍禁止未声明深层路径；继续强制 `ui`/`client-sdk` 不导入 Node 内置模块。

### 1.6 测试

| 测试 | 内容 |
| --- | --- |
| `packages/ui/src/timeline.test.ts`（2 项） | 流式消息/思考合并、工具生命周期、计划、权限请求→决定、变更集通知、状态推导；待决权限与结束状态 |
| `packages/ui/src/components.test.tsx`（8 项，jsdom + Testing Library） | 权限卡片结构化事实与三种决定回调、已决状态无按钮；消息/工具/计划/空状态；变更集列表/diff 行/选择/接受/丢弃/空状态；文件面板导航与查看；Git 暂存与提交；会话列表选中与新建 |
| `tests/integration/web-gateway.test.ts`（1 项） | 回环网关：`/client-config.json`、静态资源与 CSP/安全响应头、路径穿越拒绝、缺失 404、非法 Host 头 403；通过 `WebSocketTransport` 经网关完成握手、`host.info`、订阅回放与实时事件；错误令牌经 WebSocket 被拒绝 |

## 2. 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**：typecheck 13 包、Biome 0 错误（5 条 CSS 顺序警告）、边界检查（13 包/82 源文件）、许可证检查（172 第三方包）、单元、集成、契约、构建全部通过 |
| 单元测试 | 20 文件 / **71 测试**通过（新增 UI 10 项） |
| 集成测试 | 4 文件 / **12 测试**通过（新增 Web 网关 1 项） |
| 契约测试 | 4 文件 / **19 测试**通过 |
| Web 构建 | 通过；总 gzip JS 80.30 KB、CSS 2.61 KB |
| 无外部端口与回环约束 | 网关默认绑定 127.0.0.1；Host/Origin 校验通过集成测试 |

## 3. 已知限制与未完成项（按 11 / 12 / ADR-0007 对照）

1. **浏览器驱动的 E2E 未执行**：本环境未安装 Chromium（此前按决定跳过 Playwright 浏览器下载），因此 E2E-1~E2E-5、E2E-7 的"真实浏览器"部分未运行；当前由 jsdom 组件交互测试 + 网关/AccessClient 集成测试覆盖逻辑路径。需在具备浏览器的环境执行 Playwright Web E2E 并补跑体验探针。
2. **终端面板（xterm.js）未接入 UI**：`TerminalService`（Inc 3）已具备 PTY，但访问层尚未暴露终端创建/输入/尺寸/关闭与输出流式订阅；Web 端暂无终端标签页。计划与桌面端/访问层扩展一起落地。
3. **代码/diff 查看未采用 CodeMirror 6**：文件查看与差异当前使用带设计令牌的只读 `<pre>` 渲染（差异行着色、懒加载 diff 请求）；CodeMirror 6、TanStack Virtual 虚拟化、Radix Primitives、Tailwind、Lucide 按 ADR-0007 的组件选型**尚未接入**（当前为自建 CSS 令牌与语义化组件，以保证零额外样式运行时与最小依赖）。长列表 10,000 事件渲染性能（B-4/B-6/B-7）未测量，虚拟化为后续 UI 硬化优先项。
4. **体验探针 B-1/B-4/B-6/B-7/B-9 未运行**（依赖浏览器/Electron 基准环境）；Web 构建体积已满足初始壳预算。
5. **设计走查/可用性测试未正式记录**：界面已实现中文文案、语义化标签、键盘可达按钮、`:focus-visible`、错误/空/加载状态、`prefers-reduced-motion` 等基础；对照 [11 · 4.2](../11-core-experience.md) 的逐项设计走查与 ≥5 人可用性测试待 M1 收尾（Inc 7）执行。
6. **回环网关信任边界**：`/client-config.json` 向同机访问者提供本地访问令牌；当前依赖仅回环绑定 + Host/Origin 校验 + 令牌握手，适用于单机可信回环场景；不要暴露到非回环网络（远程访问在 M3 以配对 + E2EE 替换）。Web 客户端尚无手动输入连接地址/配对的界面。
7. **功能范围**：Web UI 支持会话查看/新建/提示/权限审批、变更集审阅、文件只读查看、Git 暂存与提交；不支持文件编辑、工作流、插件、终端、会话删除/重命名；`App.tsx` 为单组件实现，后续拆分 hooks/面板。会话事件历史一次最多加载 10,000 条。
8. **样式**：仅提供亮/暗色令牌基础与 980px 断点；无动画库；未做 200% 缩放/屏幕阅读器审计。

## 4. 下一步

- **Inc 6 · Electron 桌面端**：主进程/预加载安全基线、内嵌 Host 子进程、本地 IPC 连接、打包配置、Electron E2E 驱动基础设施（若 Electron 二进制仍不可下载，则先落代码与类型检查，并记录运行验证阻塞）。
- 补做项：浏览器 E2E（E2E-1~5/7）与体验探针、终端面板/Codemirror/虚拟化接入、V-1/V-2/V-4 环境相关验证。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [11 · 核心特色与体验准则](../11-core-experience.md)
- [ADR-0007 界面技术栈](../adr/0007-ui-stack.md)
- [M1 Inc 4 报告](inc4-report.md)

## 6. 后续补记：终端面板接入（2026-12-17）

为补齐 Inc 5 的主要功能缺口，已追加实现 **xterm.js 终端面板与终端输出流式订阅**：

- **协议** (`packages/protocol`)：新增 `terminal_subscribe` 客户端消息与 `terminal_output` / `terminal_subscribed` 服务端消息。
- **工作区** (`packages/workspace`)：`TerminalSession` 增加递增输出块日志（`outputCursor`、`readOutputAfter(afterSeq)`，保留最近 1,000 块并标记截断）；`TerminalService` 支持 `onTerminalData` 唤醒与 `remove(id)`。
- **访问层** (`packages/access`)：`AccessServer` 支持终端流订阅（`terminals` 源注入、按 `lastSeq` 批量 pump、无重复、`terminal_subscribed` 确认、`unsubscribe` 同时清理会话/终端订阅、连接清理）与 `notifyTerminalOutput`。
- **客户端 SDK** (`packages/client-sdk`)：新增 `subscribeTerminal(terminalId, { fromSeq?, onOutput, onSubscribed })`，支持断线重连后按 `lastSeq` 重新订阅并补齐；`unsubscribe` 通用。
- **Host** (`apps/server`)：注册 `terminal.list/create/write/resize/close/output` 访问方法；`TerminalService.onTerminalData` 转发到 `AccessServer.notifyTerminalOutput`；`terminal.create` 校验列/行数与工作区 cwd。
- **界面** (`packages/ui` / `apps/web`)：新增 `TerminalPanel`（xterm.js + FitAddon、终端标签、新建/关闭、订阅输出写入、输入转发、尺寸同步、ResizeObserver/窗口 resize 自适应），Web 上下文面板新增「终端」标签并与客户端回调接线；安装 `@xterm/xterm`、`@xterm/addon-fit`（MIT）。
- **测试**：`terminal-service.test.ts` 校验输出游标/回放/截断；`tests/integration/terminal-access.test.ts` 覆盖终端创建、流式输出、写入输入、resize、退订、关闭与不存在终端拒绝；`TerminalPanel.test.tsx`（jsdom + mock xterm）覆盖新建/订阅/关闭流程。
- **结果**：`pnpm verify` exit 0；单元 22 文件/76 测试、集成 6 文件/14 测试、契约 19 测试通过；Web 构建产物 JS 477.12 KB（**gzip 138.29 KB**，仍低于 250 KB gzip 预算）、CSS 15.43 KB（gzip 3.51 KB）。
- **仍未完成**（Inc 5 其余缺口不变）：真实浏览器 E2E 与体验探针、CodeMirror 6 文件/diff 查看、列表虚拟化、Radix/Tailwind/Lucide 接入、正式设计走查与可用性测试。

## 7. 后续补记：CodeMirror 6 只读查看器（2026-12-17）

- 按 [ADR-0007](../adr/0007-ui-stack.md) 选型接入 **CodeMirror 6**（`@codemirror/state`、`@codemirror/view`，MIT）：新增 `CodeView` 只读组件（行号、自动换行、设计令牌主题、按行装饰类支持统一 diff 高亮；不暴露编辑面），替换 `DiffView` 的 `<pre>` 与 `FilePanel` 的文件内容 `<pre>`。
- `ChangeSetPanel`/`FilePanel` 现有 jsdom 测试继续通过（CodeMirror 在 jsdom 下渲染文本与装饰）；`pnpm verify` exit 0（单元 22 文件/76 测试、集成 8 文件/16 测试、契约 19 测试；许可证 180 包）。
- Web 构建：JS 812.28 KB（**gzip 235.93 KB**，仍低于 250 KB gzip 预算，但已接近上限；后续应将 CodeMirror 按需懒加载以释放初始壳预算）、CSS 15.64 KB（gzip 3.54 KB）。
- **仍未完成**：长列表虚拟化（TanStack Virtual）、Radix Primitives/Tailwind/Lucide 接入、真实浏览器 E2E 执行与体验探针、正式设计走查与可用性测试。

## 8. 后续补记：CodeMirror 懒加载与时间线虚拟化（2026-12-17）

- **CodeMirror 6 懒加载**：`CodeView` 改为动态 `import('@codemirror/state' | '@codemirror/view')`；加载前用 `<pre>` 回退呈现（保证首屏与无 JS 布局时不空白，也保持 jsdom 组件测试同步可读），加载后替换为 CodeMirror 只读视图；Vite 将 CodeMirror 拆为独立异步 chunk。
- **长列表虚拟化**：按 ADR-0007 接入 `@tanstack/react-virtual`（MIT）。`SessionTimeline` 在条目数 ≥ `TIMELINE_VIRTUALIZE_THRESHOLD`（80）时自动启用虚拟滚动（动态测量行高、`overscan: 6`、绝对定位行），短列表保持普通渲染；新增 `virtualize` 属性可强制开关；样式调整为块级滚动容器 + 行间距。
- **验证**：`pnpm verify` exit 0（单元 22 文件/76 测试、集成 8 文件/16 测试、契约 19 测试；许可证 182 包；边界 13 包/89 文件）。Web 构建：初始 JS gzip **180.00 KB**（较接入 CodeMirror 时的 235.93 KB 降低 55.9 KB，低于 250 KB 预算），CodeMirror 异步 chunk 分别为 gzip 67.49 KB / 16.68 KB；CSS gzip 3.57 KB。
- **说明**：虚拟化在 jsdom 中无法获得真实布局（尝试 mock 尺寸的单测未能驱动 virtualizer 渲染窗口，已移除该测试），真实滚动/10,000 条会话性能仍须在浏览器环境用 Playwright/体验探针验证；CodeMirror 懒加载与虚拟化的浏览器端真实交互同样待 Chromium/Electron 环境确认。
