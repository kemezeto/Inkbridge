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
