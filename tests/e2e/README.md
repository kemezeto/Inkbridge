# tests/e2e

Playwright 端到端测试（Inc 5/6 起）：Web 用例以 `*.web.spec.ts` 结尾，Electron 用例以 `*.electron.spec.ts` 结尾（见根目录 `playwright.config.ts`）。验收场景与步骤见 `docs/12-m1-acceptance.md`（E2E-1 ~ E2E-7）。

Inc 0 尚无测试；`pnpm test:e2e:web|electron` 使用 `--pass-with-no-tests` 直到 Inc 2/5 加入首批用例。
