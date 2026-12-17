# tests/e2e

Playwright 端到端测试。Web 用例以 `*.web.spec.ts` 结尾，Electron 用例以 `*.electron.spec.ts` 结尾（见根目录 `playwright.config.ts`），项目按 `web` / `electron` 过滤。

## M1 Web E2E（Inc 5/7）

- `m1/web.web.spec.ts`（5 项）：通过 `m1/helpers.ts` 启动真实 Host 守护进程（`serve` + 构建后的 Web 静态资源 + 确定性 ACP 测试代理 + 临时 Git 工作区），在 Chromium 中覆盖：
  - E2E-1 新建会话、流式回复、权限审批、回合完成
  - E2E-2 拒绝权限且工作区无副作用
  - E2E-3 Agent 文件写入进入变更集、diff 展示、接受变更、Git 暂存与提交
  - E2E-4 终端面板创建 PTY 并执行输入命令
  - E2E-5 两个浏览器客户端看到同一会话与同一审批决定
- 运行前需构建全部包并安装 Chromium：
  ```bash
  pnpm build
  pnpm exec playwright install --with-deps chromium
  pnpm test:e2e:web
  ```
- 本地环境未安装 Chromium（仅用 `playwright test --list` 校验发现）；GitHub Actions `main.yml` 的 `e2e-web` 作业已安装 Chromium 并实际执行，2026-12-17 运行 5/5 通过（约 9.2s）。

Electron E2E 规格尚待 Electron 二进制可运行后补充（`*.electron.spec.ts`）。

## M1 Electron E2E（Inc 7）

- `m1/electron-helpers.ts`：通过 Playwright `_electron` 启动构建后的桌面壳（隔离 `INKBRIDGE_DATA_DIR` / `XDG_CONFIG_HOME` 与临时 Git 工作区，默认测试代理）。
- `m1/electron.electron.spec.ts`（4 项）：E2E-1 安全基线与核心对话/权限审批、E2E-2 拒绝权限、E2E-6b Host `SIGKILL` 监督重启/重连/历史保留并在同一会话重附着继续对话、E2E-6 窗口重载持久化 + Agent 崩溃隔离与后续新会话。
- 本地（无 Electron 二进制）可用 `pnpm exec playwright test --project=electron --list` 校验发现；GitHub Actions `main.yml` 的 `e2e-electron` 作业通过 `pnpm install --allow-build electron` + `xvfb-run -a pnpm test:e2e:electron` 运行，2026-12-17 4/4 通过（9.8s）。Linux 无显示环境需要 `xvfb-run`；渲染进程 `preload` 必须是 CommonJS（`src/preload.cts` → `dist/preload.cjs`）。

## 打包产物冒烟（Linux unpacked）

- `m1/packaged.electron.spec.ts`：设置 `INKBRIDGE_PACKAGED_EXECUTABLE` 后通过 Playwright `_electron` 启动打包产物（不覆盖源码路径），验证核心会话/权限审批与内置 node-pty 终端；未设置环境变量时该用例标记为 skipped（源码 E2E 用 `electron.electron.spec.ts`）。
- 本地构建（需 Electron 二进制与系统编译工具）：
  ```bash
  pnpm package:desktop:linux
  xvfb-run -a env INKBRIDGE_PACKAGED_EXECUTABLE="$PWD/apps/desktop/release/linux-unpacked/inkbridge" \
    pnpm exec playwright test --project=electron tests/e2e/m1/packaged.electron.spec.ts
  ```
- GitHub Actions `main.yml` 的 `package-linux` 作业构建 AppImage + deb，并对未压缩目录与 AppImage 解包产物分别运行该冒烟（2026-12-17 均通过，2.2~4.4s），同时校验 deb/AppImage 内嵌 Host 的 `--info`。

- Windows 安装包由 `main.yml` 的 `package-windows`（windows-latest）构建为 NSIS 安装程序与 zip 免安装版，并上传 `inkbridge-windows-installers` 工件；CI 会执行 `ELECTRON_RUN_AS_NODE=1 win-unpacked/Inkbridge.exe resources/server/main.mjs --info` 校验内嵌 Host。GUI 终端/PTY 交互需在 Windows 本机手工验证。
