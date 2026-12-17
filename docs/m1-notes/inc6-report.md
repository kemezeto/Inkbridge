# M1 Inc 6 报告：Electron 桌面端

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 6
- **相关决策**：[ADR-0002](../adr/0002-local-first-host-client-architecture.md)、[ADR-0007](../adr/0007-ui-stack.md)、[ADR-0009](../adr/0009-remote-crypto-transport.md)、[14 · 4.5 Electron 安全基线](../14-m1-kickoff.md)
- **环境**：Node.js 24.24.0 + pnpm 12.29.0；无新增第三方依赖（`electron` 类型来自已安装的 npm 包）
- **状态**：**代码、类型检查、监督器单元测试与 Host 守护进程集成测试已完成；Electron 二进制下载仍被网络阻断，因此 Electron 实际启动、桌面 E2E 与打包验证未执行**（详见第 3 节）

## 1. 本增量交付

### 1.1 `apps/server`：Host 守护进程与 `serve` 模式

| 模块 | 内容 |
| --- | --- |
| `daemon.ts` | `HostDaemon.start(options)`：打开 `HeadlessHost` → 启动 `AccessServer`（套接字/令牌）→ 可选启动回环 `WebGateway`（静态 Web 客户端）；返回 `HostDaemonInfo { pid, protocolVersion, dataDir, workspaceRoot, socketPath, authToken, web? }`；`close()` 统一释放；启动失败回滚；`defaultSocketPath(dataDir)`（POSIX `host.sock` / Windows 命名管道） |
| `main.ts`（`serve` 子命令） | 参数：`--data-dir`、`--workspace-root`、`--socket-path`、`--auth-token`、`--web-static`、`--web-port`、`--host`、`--agent-command`、`--agent-arg`（可重复）、`--agent-env K=V`；启动后向 stdout 输出单行 JSON（`{"ready":true,...daemon.info}`）；监听 SIGTERM/SIGINT 优雅关闭；`INKBRIDGE_EXIT_WITH_STDIN=1` 时监听 stdin `end/close` 自动退出（父进程死亡检测） |

### 1.2 `apps/desktop`：Electron 主进程、预加载与 Host 监督器

| 模块 | 内容 |
| --- | --- |
| `supervisor.ts` | `buildHostLaunchPlan(input)`：生成启动 Host 守护进程的命令/参数/环境（`ELECTRON_RUN_AS_NODE=1`、`INKBRIDGE_EXIT_WITH_STDIN=1`、`serve` 全部参数、Agent 参数/环境传递，环境变量过滤 `undefined`）；`HostSupervisor`：spawn 子进程（stdin 管道保持打开）、解析 stdout 就绪 JSON、stderr 尾部日志、就绪超时、`stop()` 优雅退出（SIGTERM → 超时后 SIGKILL）、异常退出自动重启（指数退避、`maxRestarts` 上限、`onReady`/`onExit`/`onLog` 回调），暴露 `info/pid/running/restarts` |
| `main.ts` | Electron 主进程：单实例锁（`requestSingleInstanceLock`，第二实例聚焦已有窗口）；资源路径解析（`INKBRIDGE_SERVER_ENTRY` / `INKBRIDGE_WEB_DIST` / `INKBRIDGE_TEST_AGENT` 覆盖，开发默认 `../../server/dist/main.js`、`../../web/dist`、testkit 测试代理）；数据目录 `userData/host-data`（0700），工作区 `INKBRIDGE_WORKSPACE_ROOT` 或 `~/InkbridgeWorkspace`；默认 Agent：`INKBRIDGE_AGENT_COMMAND`（可选 `INKBRIDGE_AGENT_ARGS` JSON 数组）/ M1 开发默认 testkit 测试代理（Electron 二进制以 `ELECTRON_RUN_AS_NODE=1` 运行）；以 `process.execPath + ELECTRON_RUN_AS_NODE` 启动守护进程（`webPort: 0`、仅 `127.0.0.1`）；`HostSupervisor` 自动重启并在 `onReady` 新端口时重载窗口；`createWindow` **安全基线**：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`、最小 preload、禁止 `<webview>` 挂载、`setWindowOpenHandler` 拒绝新窗口（https 外链交系统浏览器）、`will-navigate` 仅允许当前 Host origin、`ready-to-show` 后显示；`before-quit` 先优雅停止守护进程再退出；启动失败弹出错误对话框 |
| `preload.ts` | 仅通过 `contextBridge` 暴露 `window.inkbridge = { platform }`；不向渲染进程暴露任何 Node/IPC API；渲染进程全部业务经回环 Web 网关走共享 `client-sdk` |
| `electron-builder.yml` | 三平台打包配置草案（appId/productName、files、extraResources 拷贝 web/server/testkit 产物、Linux AppImage/deb、macOS dmg/zip、Windows nsis）；**未安装 electron-builder、未验证** |
| `supervisor.test.ts` | 4 项单元测试：LaunchPlan 参数与环境（Electron-as-Node、stdin 生命周期、Agent 参数/环境、环境过滤）；正常启动/就绪解析/优雅停止；异常退出自动重启至 `maxRestarts`（新 PID、两次 `onExit` 语义）；提前退出与就绪超时拒绝（fixture `tests/fixtures/fake-host-daemon.mjs`） |

### 1.3 集成测试

| 测试 | 内容 |
| --- | --- |
| `tests/integration/host-daemon.test.ts`（1 项） | 以真实子进程启动 `apps/server/dist/main.js serve`（带构建后的 Web 产物）：就绪行解析、套接字权限 0600、回环网关提供 Web 页面与 `/client-config.json`（令牌一致）；经 `WebSocketTransport` 完成 `session.start` → `session.prompt`（echo）→ `session.get` 投影校验；**`SIGKILL` 杀死守护进程**后套接字残留，**以同一数据目录重启**：旧套接字被清理、旧会话及消息完整保留、新会话可继续运行；关闭父 stdin 管道触发优雅退出（exit 0）并删除套接字文件 |

## 2. 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**：typecheck 13 包（含 desktop 主进程/preload 对 Electron 类型检查）、Biome 0 错误（5 条 CSS 顺序警告）、边界检查（13 包/85 源文件）、许可证检查（172 第三方包）、单元、集成、契约、构建全部通过 |
| 单元测试 | 21 文件 / **75 测试**通过（新增 desktop supervisor 4 项） |
| 集成测试 | 5 文件 / **13 测试**通过（新增 HostDaemon 生命周期 1 项） |
| 契约测试 | 4 文件 / **19 测试**通过 |
| 桌面构建 | `apps/desktop/dist` 生成（main/preload 通过 `tsc`） |
| Electron 二进制 | **未安装**（下载被网络阻断，与 Inc 0 相同） |

## 3. 已知限制与未完成项

1. **Electron 运行时未验证**：`electron@45.7.0` 仅有 npm 包与类型，GitHub Releases 二进制下载超时导致无法启动 Electron。因此：
   - **E2E-1~E2E-4、E2E-6 的桌面端部分未执行**；
   - 安全基线（BrowserWindow 配置、导航/新窗口拦截）仅通过类型检查与代码审查，未在运行时验证；
   - 打包产物可启动并连接内嵌 Host（Inc 6 退出条件）**未验证**；
   - Electron E2E 驱动基础设施（通过 Playwright 获取 Host PID、重载窗口、测试探针开关）未落地。
   - 替代验证：Host 守护进程 + 回环网关 + `HostSupervisor` 已用真实 Node 子进程测试（启动/就绪/优雅停止/SIGKILL 重启/数据保留），但不等同于 Electron 运行时验证。
2. **打包配置为草案**：`electron-builder.yml` 未安装 electron-builder 未运行；`extraResources` 仅复制 `dist` 产物，Host 服务端运行时依赖（如 `ws`、`node-pty` 等 `node_modules` 与原生模块预编译）如何随包分发尚未完成，需在打包增量中解决并在三平台验证。
3. **原生安全存储适配未接入**：Electron `safeStorage` 密钥库适配未实现（Host 仍使用 Inc 1 的文件/内存密钥库占位，尚未在桌面端接线）。
4. **默认 Agent 为测试代理**：M1 开发默认使用 testkit 的确定性 ACP 测试代理；真实 Agent（OpenCode / Claude Agent / Codex）配置界面与安装引导在 M2 适配器阶段补齐。
5. **桌面端特有体验未做**：系统托盘、最小化到托盘保持 Host 运行、自动更新、原生菜单/快捷键、多窗口弹出、崩溃恢复提示对话框。
6. **Inc 5 遗留项仍在**：真实浏览器 E2E、终端 xterm 面板、CodeMirror 6/虚拟化接入、体验探针、正式设计走查与可用性测试未完成（见 [Inc 5 报告](inc5-report.md)）。

## 4. 下一步

- **Inc 7 · M1 收尾、基线与退出评审**：补齐可执行的验收与体验验证（在具备浏览器/Electron 二进制的环境运行 Playwright Web/Electron E2E、体验探针 B-1~B-10、可用性测试与设计走查），完成 8 小时浸泡/200 轮故障注入，记录 M1 正式基线并执行退出评审；同时优先补齐 Inc 5/6 遗留项（终端面板、CodeMirror/虚拟化、安全存储、打包）。
- 环境受限项清单：V-1/V-2（Electron 运行时）、V-3（xterm/CodeMirror/Virtual 浏览器验证）、V-4（真实 ACP Agent 冒烟）、Electron 二进制与 Playwright Chromium 下载。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)（含 4.5 Electron 安全基线）
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [M1 Inc 5 报告](inc5-report.md)、[M1 Inc 4 报告](inc4-report.md)
