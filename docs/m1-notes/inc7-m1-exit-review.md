# M1 收尾与退出评审准备报告（Inc 7，进行中）

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 7、[10 · M1 完成标准](../10-roadmap.md)、[12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- **结论先行**：**M1 尚不能正式退出**。代码侧核心功能、无头/Web/存储自动化验证与部分基线已基本齐备，但验收方案中的**真实浏览器/Electron 运行时 E2E、体验探针、8 小时浸泡、正式可用性测试与设计走查**因环境（无 Chromium、Electron 二进制下载受阻）与部分遗留工作尚未完成。本报告汇总已完成证据、缺口清单与建议的退出处理方式。

## 1. 本次（Inc 7 收尾准备）新增完成项

| 项 | 内容 | 验证 |
| --- | --- | --- |
| **会话导出开放格式（E2E-7）** | `apps/server/src/export.ts`：`exportSessionBundle` 生成开放目录包（`manifest.json` 校验和清单、`session.json` 会话与变更集元数据、`events/<session>.jsonl` 事件流、`objects/<sha256>` 变更集引用对象；不含密钥/令牌）；`validateExportBundle` 可独立校验格式、SHA-256、大小、事件连续性与归属；新增 CLI `inkbridge-server export --data-dir <dir> --session-id <id> --out <dir>`；`HeadlessHost.exportSession()` | `tests/integration/session-export.test.ts`：导出包独立解析与在线事件一致、对象哈希校验、篡改检测、无令牌/机密导出、CLI 导出往返 ✅ |
| **200 轮故障注入** | 存储崩溃恢复集成测试支持 `INKBRIDGE_CRASH_ROUNDS`，本轮以 **200 轮**运行（写入中随机 `SIGKILL` + WAL 尾部截断抽检） | 200 轮 0 失败，耗时 13.5 s，`integrity_check=ok`、`seq` 连续、已确认事件不丢、投影一致 ✅ |
| **浸泡测试工具与冒烟** | `tests/soak/m1-soak.mjs`（`pnpm test:soak`，参数 `<秒数> [每N周期换会话]`）：循环驱动会话/提示/文件写入与权限/终端命令/PTY 终端；输出周期数、失败数、RSS 与堆漂移、完整性、未结束会话与待决权限。`tests/soak/README.md` 说明 8 小时用法 | 30 s：410 周期 0 失败；60 s（`--expose-gc`）：817 周期，堆 17.9→19.3 MB（+7.8%），RSS 102.5→173.0 MB；120 s：1,625 周期，堆 17.9→20.4 MB（+14.0%），RSS 101.9→177.6 MB（约在 175 MB 平台）；完整性均 `ok`，无未结束会话/待决权限 |
| **权限代理健壮性修复** | `PendingEntry` 增加可见性控制：待决权限仅在状态同步钩子（`running → awaiting_permission`）完成后才对 `listPending` 可见，消除外部先看到 pending 而会话仍未进入等待状态的竞态；`resolved` 幂等缓存上限 4096（LRU 淘汰） | 修复了契约测试 C-4 的偶发竞态；全部测试通过 |
| **Web 终端面板** | 见 [Inc 5 报告第 6 节](inc5-report.md)（xterm.js 面板、终端输出订阅与访问方法，已提交推送） | UI/集成测试通过 |

## 2. M1 完成标准逐项核对

### 2.1 验收场景（[10 · M1](../10-roadmap.md) / [12 · 第 3 节](../12-m1-acceptance.md)）

| 场景 | 实现与自动化证据 | 状态 |
| --- | --- | --- |
| E2E-1 核心会话闭环 | ACP 契约 C-1~C-3、集成/网关测试、UI 时间线组件测试、**Web Chromium E2E + Electron E2E（CI 通过）** | ✅ **完成**（Web 与桌面壳端到端均通过；含安全基线与权限审批） |
| E2E-2 权限拦截与审计 | 契约 C-4、权限矩阵/工作区集成测试、PermissionCard jsdom 交互测试、**Web + Electron E2E 拒绝/批准流程（CI 通过）** | ✅ **完成**（Web 与桌面壳端到端均通过） |
| E2E-3 变更集与 Git 提交 | 变更集单元测试、`workspace.services` 集成测试、ChangeSetPanel/GitPanel 组件测试、**Web Chromium E2E 含 diff/接受/Git 提交（CI 通过）** | **部分**：Web 端到端已通过；Electron 未单独覆盖 |
| E2E-4 终端与 Agent 命令 | TerminalService PTY 单元测试、`terminal-access` 集成测试、CommandRunner 审批/中断测试、TerminalPanel 组件测试、**Web Chromium E2E 终端输入输出（CI 通过）** | **部分**：Web 端到端已通过；Electron 未单独覆盖 |
| E2E-5 Web 客户端同 Host | WebGateway 集成测试、AccessClient 多客户端订阅一致性、Web 构建、**Web Chromium E2E 双客户端同步审批（CI 通过）** | ✅ **完成**（Web 双客户端端到端通过；桌面壳内嵌同一 Host/Web 网关） |
| E2E-6 崩溃与恢复 | 存储 200 轮 `SIGKILL` + 截断恢复；HostDaemon `SIGKILL` 后重启保留会话；Agent 崩溃隔离（C-8）；**Electron 窗口重载持久化、Agent 崩溃后新会话、Host `SIGKILL` 监督重启/重连/历史保留并同一会话重附着继续对话（CI 通过）**；打包产物冒烟通过 | ✅ **功能完成**（断线/恢复精确耗时 ≤1s/≤2s 留待体验探针测量） |
| E2E-7 导出开放格式 | 导出/独立校验/篡改检测/CLI 集成测试 | ✅ **完成**（开放目录包格式；与 [12](../12-m1-acceptance.md) 所述 manifest + events JSONL + objects 结构一致） |

### 2.2 其他完成标准

| 标准 | 状态 | 说明 |
| --- | --- | --- |
| ACP 契约 C-1~C-10 | ✅ 完成 | 19 项契约测试通过（ACP v1；v2 按 ADR-0010 在 M2） |
| 架构检查（界面不直接访问 FS/进程；无默认外部监听/遥测） | ✅ 自动检查通过（运行时 Electron 安全基线验证待环境） | 边界检查 13 包/88 源文件；`access.test.ts` Linux `/proc` 无 TCP 监听检查；网关回环绑定与 Host/Origin 校验 |
| 稳定性：200 轮故障注入 | ✅ 完成 | 见第 1 节（200 轮通过） |
| 稳定性：8 小时浸泡 | ❌ 未完成 | 仅有 30/60/120 s 冒烟：0 失败、数据完整性 ok；短时 RSS 增长约 74%（从预热 102 MB 至 177 MB 后趋平台），JS 堆漂移 +8~14%（与会话数相关），**需要 8 小时运行确认是否满足"预热后 RSS 增长 ≤ 10%"并排查潜在增长** |
| 稳定性：磁盘写满/只读 | ❌ 未实现 | 尚无自动化测试脚本 |
| 稳定性：界面/Electron 崩溃恢复（窗口重载 ≤2 s 等） | 🟡 部分 | Electron E2E 已验证窗口 reload 保留历史、Agent 崩溃隔离、Host `SIGKILL` 后监督重启与新端口重载重连、历史保留并新会话继续；精确 ≤2s 耗时测量与旧会话 Agent 重附着待补 |
| 性能基线：存储 | ✅ 完成（VM 基线） | 写入 1,000 事件/秒 ack p95 2.11 ms（目标 ≤20 ms）；10,000 事件投影重建 55.5 ms（目标 ≤2 s） |
| 性能基线：终端 | ✅ 完成（PTY 基线） | 回显 p95 0.16 ms（目标 ≤30 ms）；20 MB 输出无损 111.7 MB/s（目标 ≥5 MB/s） |
| 性能/体验探针 B-1~B-10 | ❌ 未运行 | 依赖浏览器/Electron 基准环境 |
| 可用性测试（≥5 人）/ 5 秒测试 / 设计走查记录 | ❌ 未完成 | 尚未招募测试者；界面基础可访问性已实现但未正式走查 |
| 通用 DoD（功能/测试/稳定/性能/安全/文档/可运维） | 部分 | 各增量均有报告与测试；Electron 二进制/浏览器相关验证缺失；打包、safeStorage、CodeMirror/虚拟化等遗留项见第 3 节 |

## 3. 未解决阻塞项（按优先级）

1. **环境二进制阻塞**：本地环境无 Electron 二进制（GitHub Releases 下载超时）与 Chromium；但 GitHub Actions 已通过 `e2e-web`（Chromium，5/5）与 **`e2e-electron`（xvfb + Electron 45，4/4）** 实际运行 Web 与桌面壳 E2E（含 Host SIGKILL 监督重启）。剩余阻断为 **打包产物启动验证**、旧会话 Agent 重附着、体验探针 B-1~B-10、可用性测试。
2. **8 小时浸泡与内存增长**：需在独立 Runner 运行 `node tests/soak/m1-soak.mjs 28800`；若 RSS/堆仍持续增长，需定位并修复后重测。补齐磁盘写满/只读、界面重载恢复测试。
3. **正式可用性/设计验证**：≥5 名目标用户任务测试（成功率 ≥80%）、5 秒测试（≥4/5）、逐条设计准则走查与手动流畅度走查。
4. **功能/体验遗留**：CodeMirror 6 文件/diff 查看、长列表虚拟化、Radix/Tailwind/Lucide 接入（ADR-0007 选型）；`safeStorage` 密钥库；Electron 托盘/菜单/自动更新；打包配置与服务器运行时依赖随包分发。
5. **参考基准机复测**：当前存储/终端数值来自 4 vCPU/3.6 GB 虚拟机，需在参考基准机（4 vCPU/8 GB/SSD）上用 60 s 写入与正式基准脚本复测并冻结基线。
6. **真实 Agent 冒烟与 ACP v2**：按 ADR-0010 属 M1 可选项/M2 范围，尚未执行。

## 4. 最终验证快照（本次 `pnpm verify`，exit 0）

- 类型检查 13 包；Biome 0 错误（10 条 CSS 顺序等警告）；边界检查 13 包 / 88 源文件；许可证检查 174 第三方包
- 单元测试：22 文件 / **76 测试**通过
- 集成测试：7 文件 / **15 测试**通过（存储恢复、工作区服务、本地访问、回环网关、守护进程、终端访问、会话导出）
- 契约测试：4 文件 / **19 测试**通过
- 额外运行：200 轮崩溃恢复（13.5 s，通过）、30/60/120 s 浸泡冒烟（0 失败、完整性 ok）
- Web 构建：JS 477.12 KB（gzip 138.29 KB）、CSS 15.43 KB（gzip 3.51 KB）

## 5. 退出建议

按 [10 · 里程碑规则](../10-roadmap.md)，M1 应在满足全部完成标准后再退出。当前建议：

- **暂不宣布 M1 退出**；在具备浏览器与 Electron 二进制下载能力的环境补做阻塞项 1–3，并完成 8 小时浸泡与磁盘异常测试。
- 若项目所有者希望提前进入 M2，可记录为**有条件通过**，明确豁免清单（上述阻塞项 1–5）与补测截止（不晚于 M2 中期），并将补测任务列为 M2 最高优先级；但需接受 M1 验收中的"浏览器/桌面端到端与可用性"尚未被实证覆盖的风险。

## 6. 相关文档

- [10 · 里程碑、范围与完成标准](../10-roadmap.md)、[12 · M1 验收场景与测试方案](../12-m1-acceptance.md)、[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [Inc 0](inc0-report.md) ~ [Inc 6](inc6-report.md) 报告与 [Inc 5 补记](inc5-report.md#6-后续补记终端面板接入2026-12-17)
- [13 · M0 可行性原型报告](../13-m0-prototype-report.md)


### 7.1 追加：CodeMirror 6 接入（2026-12-17）

- 已按 ADR-0007 接入 CodeMirror 6 只读查看器（文件内容与统一 diff 行着色），替换原 `<pre>` 展示；见 [Inc 5 报告第 7 节](inc5-report.md)。
- Web 构建 gzip 235.93 KB（仍低于 250 KB 预算，接近上限，后续应懒加载 CodeMirror）。
- 阻塞项 4 中的 CodeMirror 6 已消除；剩余虚拟化、Radix/Tailwind/Lucide、safeStorage、打包等不变。

### 7.2 追加：时间线虚拟化与 CodeMirror 懒加载（2026-12-17）

- 长列表虚拟化（TanStack Virtual，条目 ≥ 80 自动启用）与 CodeMirror 6 懒加载已实现；初始 Web JS gzip 降至 180.00 KB（异步加载 CodeMirror chunk 共约 84 KB）。详见 [Inc 5 报告第 8 节](inc5-report.md)。
- 阻塞项 4 中的"虚拟化"代码侧已消除（真实浏览器滚动性能与虚拟化交互仍待 Chromium 验证）；剩余 Radix/Tailwind/Lucide、safeStorage、打包等不变。


## 8. CI 修复与真实浏览器 E2E 通过（2026-12-17）

- 发现此前 GitHub Actions `Main` 工作流在 macOS/Windows 失败并在本次修复：
  - **Windows**：checkout 的 CRLF 导致 Biome 格式检查报 156 个行尾错误 → 增加 `.gitattributes`（`* text=auto eol=lf`）并把 Biome `formatter.lineEnding` 设为 `lf`；Windows 目前执行静态检查 + 单元测试（POSIX Unix socket/PTY 集成套件在 Linux/macOS 执行），并修复 secret-store 模式下 chmod 断言。Windows 作业已通过。
  - **macOS**：node-pty 预构建 `spawn-helper` 缺少可执行位导致 `posix_spawnp failed` → 仓库 `postinstall` 脚本自动为其补 `+x`；macOS 临时目录 `/var → /private/var` 与 `/home` 符号链接导致工作区/敏感路径比较不一致 → `HeadlessHost` 规范化 dataDir/workspaceRoot 并同时保留敏感路径的原始/规范形式；契约测试辅助改用规范路径并延长慢速 Runner 超时。macOS 作业已通过（22 文件/76 单元 + 8 文件/16 集成 + 19 契约全部通过）。
  - **崩溃竞态**：`AcpSessionRunner` 中 prompt 拒绝与进程退出回调可能并发 `markFailed` 导致同会话追加冲突并双双失败 → 进入失败处理前先标记 `closing`，并对 `markFailed` 增加读取重试。
- **真实浏览器 E2E 结果**：`Main` 工作流 `e2e-web` 作业在 `ubuntu-latest` 的 Chromium 中运行 `tests/e2e/m1/web.web.spec.ts`，**5/5 通过**（E2E-1 1.4s、E2E-2 1.2s、E2E-3 1.6s、E2E-4 3.0s、E2E-5 1.4s，总计约 9.2s；运行 `playwright test` 使用真实构建产物与 Host 守护进程）。同时修复了 CodeMirror 懒加载瞬间回退 `<pre>` 与编辑器 DOM 并存导致的文本重复/定位歧义。
- **最终 CI 状态**（提交 `902e731`，run `49965375940`）：`verify (ubuntu-latest)` ✅、`verify (macos-latest)` ✅、`verify (windows-latest)` ✅（静态检查+单元）、`e2e-web` ✅。
- 仍未完成：Electron 桌面 E2E/打包/安全基线运行时验证、8 小时浸泡、体验探针与可用性/设计走查、真实磁盘写满/只读测试、Windows 全量集成套件。


## 9. Electron 桌面端 E2E 接入 CI（2026-12-17）

- 新增 `tests/e2e/m1/electron-helpers.ts` 与 `electron.electron.spec.ts`（`@playwright/test` 的 `_electron`），以隔离 `INKBRIDGE_DATA_DIR`（main.ts 新增环境变量覆盖）、临时 Git 工作区、`XDG_CONFIG_HOME` 启动构建后的桌面壳；`Main` 工作流新增 `e2e-electron` 作业（`pnpm install --allow-build electron`、`xvfb-run -a pnpm test:e2e:electron`）。
- 3 个 Electron 用例在 CI 中 **3/3 通过**（总计 8.4s，run `49972941473`）：
  - E2E-1：安全基线（渲染进程无 `process`/`require`、仅暴露 `window.inkbridge.platform`、页面来自 `127.0.0.1` 网关）+ 流式对话 + 权限批准 + 回合完成（4.2s）。
  - E2E-2：拒绝权限写入且工作区无副作用（1.6s）。
  - E2E-6：窗口 reload 后历史保留；Agent 崩溃仅该会话失败，随后新建会话对话正常（2.0s）。
- **E2E 发现并修复的真实缺陷**：桌面 `preload` 原本以 ESM 输出（`preload.js`），在 `sandbox: true` 的 Electron 渲染进程中无法执行，导致 `window.inkbridge` 从未注入；改为 `src/preload.cts` 编译为 CommonJS `dist/preload.cjs`，main 进程加载该文件。同时修正 E2E 在崩溃会话后等待新会话空闲再发送提示的竞态。
- 最终 CI 状态（提交 `b9f5f6d`，run `49972941473`）：`verify (ubuntu-latest)` ✅、`verify (macos-latest)` ✅、`verify (windows-latest)` ✅、`e2e-web` ✅（5/5）、`e2e-electron` ✅（3/3）。
- 仍未完成：打包产物（electron-builder AppImage/deb/dmg/nsis）启动验证、Electron 内 Host `SIGKILL` 监督重启界面流程、体验探针与可用性/设计走查、8 小时浸泡、真实磁盘写满/只读测试。


### 9.1 追加：Electron 内 Host `SIGKILL` 监督重启 E2E（2026-12-17）

- 新增 Electron E2E 用例 `E2E-6b`：创建会话并完成对话后，通过测试驱动定位 Electron 主进程的 Host 子进程 PID 并 `SIGKILL`；等待 `HostSupervisor` 拉起新 Host（新回环端口），Electron 主窗口随 `onReady` 自动重载到新 URL，UI 重新连接（`已连接 Host`）并显示重启前历史消息；随后新建会话继续对话成功。
- 测试发现并修正 E2E 时序：必须等待窗口导航到新 Host origin 后再断言/操作；同时明确当前实现语义——Host 重启后旧会话历史可读，但 Agent 运行时不自动重新附着到旧会话（继续对话需新建会话），旧会话自动恢复（ACP `session/load` 重附着）列为后续待办。
- CI 结果（提交 `5c0fd37`，run `49984776347`）：`e2e-electron` **4/4 通过**（9.8s；E2E-6b 2.3s），`e2e-web` 5/5、ubuntu/macOS/windows `verify` 均通过。


## 10. 桌面端打包与产物冒烟（2026-12-17）

- **运行时打包方案**：`scripts/build-desktop-bundle.mjs` 用 esbuild 将 Host 服务端（含工作区/协议/存储等 workspace 包与 `node-pty` JS）打包为 `apps/desktop/build-resources/server/main.mjs`（ESM 输出，带 `createRequire`/`__dirname` banner 兼容 CJS 依赖动态 require），测试代理打包为 `testkit/acp-test-agent.mjs`；`node-pty` 源码先按 Electron ABI 用 `@electron/rebuild` 重新编译，再把 `build/Release/pty.node`（及 `spawn-helper`，若存在）放到 `server/build/Release`，加载器相对 `main.mjs` 解析。原因：electron-builder 的 `extraResources` 默认排除 `node_modules`，且打包后 Host 以 `ELECTRON_RUN_AS_NODE=1` 运行需要匹配 Electron ABI 的原生模块。
- **打包配置**：`apps/desktop/electron-builder.yml` 的 `extraResources` 指向 `build-resources/server`、`build-resources/testkit` 与 `web/dist`；Linux `executableName: inkbridge`；桌面 `main.ts` 在 `app.isPackaged` 时解析 `process.resourcesPath` 下的 server/web/testkit；移除了桌面未使用的 workspace 依赖。新增根脚本 `bundle:desktop` 与 `package:desktop:linux`。
- **打包产物冒烟**：`tests/e2e/m1/packaged.electron.spec.ts` 直接启动 `electron-builder --linux dir` 产物（不设置源码路径覆盖），验证：主窗口来自 `127.0.0.1` 网关、创建会话并流式对话、权限批准、以及内置 `node-pty` 的终端面板执行命令。CI 新增 `package-linux` 作业（安装 Electron、构建、打包、校验 `ELECTRON_RUN_AS_NODE=1 ... resources/server/main.mjs --info`、`xvfb-run` 运行产物冒烟）。
- **CI 结果**（提交 `99ff046`，run `49992104307`）：`package-linux` ✅（产物冒烟 1 passed，2.4s；`verify` ubuntu/macOS/Windows、`e2e-web`、`e2e-electron` 全部 ✅）。产物布局：`resources/{server/main.mjs, server/build/Release/pty.node, testkit/acp-test-agent.mjs, web/...}`。
- **许可证**：electron-builder 引入的仅开发期打包工具传递依赖（`argparse` Python-2.0、`sanitize-filename`/`truncate-utf8-bytes`/`utf8-byte-length` WTFPL 等）经评审加入 `scripts/check-licenses.mjs` 允许列表并注明“dev-only packaging tooling; not shipped”。
- **仍未完成**：AppImage/deb（以及 macOS dmg/zip、Windows nsis）安装包的实际构建、代码签名/校验和/SBOM 与安装后启动验证；目前仅验证 `--linux dir` 未压缩应用目录。

### 10.1 更新后的阻塞项摘要

- 已消除：Linux 未压缩打包产物启动验证、Web/Electron E2E 运行、macOS/Windows CI 基础校验、旧会话 Agent 重附着（见第 12 节）、Linux AppImage/deb 构建与解包冒烟。
- 仍余：安装包签名/校验和/SBOM 与 macOS/Windows 安装包、体验探针 B-1~B-10、正式可用性测试/设计走查、8 小时浸泡、真实磁盘写满/只读、Windows 全量集成、Radix/Tailwind/Lucide、`safeStorage`。


## 11. Linux 安装包构建与验证（2026-12-17）

- `package-linux` 作业改为构建 **AppImage + deb**（`electron-builder --linux`，`artifactName: Inkbridge-0.0.0.${ext}`，Linux `maintainer`/`homepage` 已配置），并在 CI 中验证：
  - 产物：`Inkbridge-0.0.0.AppImage`（约 121 MB，ELF x86-64）、`Inkbridge-0.0.0.deb`（约 98 MB，`Package: inkbridge`、`Version: 0.0.0`，包含 `/opt/Inkbridge/resources/server/main.mjs` 等）。
  - `dpkg-deb -x` 解包产物与 AppImage `--appimage-extract` 解包产物分别以 `ELECTRON_RUN_AS_NODE=1 .../resources/server/main.mjs --info` 启动成功（`protocolVersion: 1`）。
  - 未压缩目录产物冒烟 1 passed（4.8s）；**AppImage 解包后的桌面应用**同样通过打包冒烟（1 passed，2.5s；包含会话对话、权限审批、内置 `node-pty` 终端）。
- CI 结果（提交 `ae5321c`，run `49993999619`）：`package-linux` ✅，`verify` ubuntu/macOS/Windows ✅，`e2e-web` ✅，`e2e-electron` ✅。
- **仍未完成**：AppImage/deb 的安装后系统集成验证（桌面菜单/图标、卸载）、校验和/SBOM/Sigstore 签名、代码签名；macOS（dmg/zip）与 Windows（nsis）安装包构建与启动验证（需对应 Runner）；Windows 全量集成测试、旧会话 Agent 重附着、体验探针 B-1~B-10、可用性测试/设计走查、8 小时浸泡、真实磁盘写满/只读、Radix/Tailwind/Lucide、`safeStorage`。


## 12. Host 重启后旧会话重附着（ACP session/resume，2026-12-17）

- **元数据持久化**：`session.status_changed`（starting → idle）载荷增加可选的 `agentSessionId` 与 `cwd`；不新增事件类型、不改变既有事件数量/序列，导出与投影兼容。
- **客户端**：`AcpAgentClient` 新增 `resumeSession(sessionId, cwd)`（`session/resume`）与 `loadSession(sessionId, cwd)`（`session/load`，加载期间抑制回放历史通知以免重复写入 Host 事件日志）。
- **重附着流程**：`AcpSessionRunner.prompt` 在同一 Host 生命周期内无活跃条目时，读取会话事件恢复 `acpSessionId` 与 `cwd`，为新会话启动 Agent 进程，优先 `session/resume`，否则 `session/load`；恢复 `turnCounter`（由历史 `turn.started` 计数）；失败则显式将会话标记 failed 并返回错误（`acp_reattach_failed`），不影响其他会话。支持能力由测试代理声明（`loadSession: true`、`sessionCapabilities.resume: {}`）。
- **测试**：
  - 新增 `tests/integration/session-reattach.test.ts`：关闭并重开同一数据目录的 Host 后，旧会话保持 idle，`prompt` 触发重附着并成功完成；`seq` 连续、轮次 id 为 `turn-1`/`turn-2`、投影消息完整保留。
  - Electron E2E `E2E-6b` 改为 Host `SIGKILL` → 监督重启 → 重连后**在原会话直接继续对话**（不再新建会话）。
  - 契约 C-1 更新为测试代理新能力值。
- **CI 结果**（提交 `be6e125`，run `49998423182`）：全部作业通过（`e2e-electron`、`e2e-web`、`package-linux`、ubuntu/macOS/Windows `verify`；集成 9 文件/17 测试、单元 76、契约 19）。
- **限制**：仅支持持久化的 idle 会话自动重附着；failed/ended 会话不可继续；仅声明 resume/load 能力的 Agent 支持该流程（不支持时给出明确错误并标记失败）。


## 13. Windows 安装包构建（nsis + zip，2026-12-17）

- `scripts/build-desktop-bundle.mjs` 新增 Windows 分支：跳过 electron-rebuild，直接使用 node-pty 的 N-API `prebuilds/win32-x64`，并复制其运行时通过 `__dirname` 加载的辅助脚本（`worker/conoutSocketWorker.js`、`shared/conout.js`、`conpty_console_list_agent.js`、`utils.js`）；`server/main.mjs` 与 `testkit/acp-test-agent.mjs` 照常由 esbuild 打包。
- `apps/desktop/electron-builder.yml`：Windows 目标 `nsis` + `zip`（NSIS `oneClick: false`、允许选择安装目录）；根脚本 `package:desktop:win`；CI 新增 `package-windows`（windows-latest）作业，构建并校验 `ELECTRON_RUN_AS_NODE=1 win-unpacked/Inkbridge.exe resources/server/main.mjs --info`，上传 `inkbridge-windows-installers` 工件。
- CI 结果（提交 `f045bd6`，run `50001208342`）：`package-windows` ✅、`package-linux` ✅、`e2e-web` ✅、`e2e-electron` ✅、ubuntu/macOS/Windows `verify` ✅。Windows 产物（未签名）：
  - `Inkbridge-0.0.0.exe`（NSIS 安装程序，约 126.6 MB）
  - `Inkbridge-0.0.0.zip`（免安装解压版，约 160.8 MB）
  - 内嵌 `protocolVersion: 1` 的 Host 通过 `ELECTRON_RUN_AS_NODE` 检查。
- 说明：未配置代码签名（SmartScreen 可能提示）；Windows GUI 终端/PTY 实际交互由用户在本地安装测试；Linux AppImage 解包冒烟偶发失败已通过等待空闲状态后再发送下一条提示修复（E2E 流程稳定化）。


## 14. 真实磁盘异常验证（RLIMIT_FSIZE 与只读目录，2026-12-17）

- 新增 `tests/integration/storage-disk-fault.test.ts` 与子进程夹具 `tests/integration/fixtures/append-until-limit.mjs`：
  - **文件大小上限（类磁盘写满）**：通过 `bash` 设置 `ulimit -f 512`（256 KiB）并忽略 `SIGXFSZ`，让内核 `write(2)` 返回 `EFBIG`/`ENOSPC` 给 SQLite；子进程持续追加 32 KiB 事件，确认能在已写入若干事件后触发真实写入失败（非打开阶段）。父进程以正常限制重开数据库：`integrity_check=ok`、`seq` 连续、已确认事件完整、恢复空间后可继续追加。
  - **只读数据目录**：非 root Runner 上将数据目录/文件设为只读后尝试打开/写入，断言产生明确错误（readonly/unable to open 等），恢复权限后数据完整且可继续写入（root 环境自动跳过）。
- CI 结果（提交 `2484d34`，run `50004858230`）：全部作业通过（`verify` ubuntu/macOS/Windows、`e2e-web`、`e2e-electron`、`package-linux`、`package-windows`）。本地集成测试 10 文件 / 18 通过 + 1 跳过（root 跳过只读用例）。
