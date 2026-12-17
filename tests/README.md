# 测试目录

本目录存放跨包的集成、契约、端到端与性能测试；包内单元测试与包共置（`packages/*/src/**/*.test.ts`）。完整测试方案见 [docs/12-m1-acceptance.md](../docs/12-m1-acceptance.md)，运行环境与脚本见 [docs/14-m1-kickoff.md](../docs/14-m1-kickoff.md)。

| 目录 | 内容 | 首次落地增量 |
| --- | --- | --- |
| `integration/` | Host 核心 + 临时 SQLite / 对象存储 / 模拟访问层集成测试 | Inc 1 |
| `contract/` | ACP v1 契约测试 C-1 ~ C-10（`contract/acp/*`） | Inc 2 |
| `e2e/` | Playwright 端到端测试：Web 与 Electron（`*.web.spec.ts` / `*.electron.spec.ts`） | Inc 5 / Inc 6 |
| `perf/` | 交互体验探针与基准脚本 B-1 ~ B-10 | Inc 5 / Inc 7 |

Inc 0 仅建立目录与配置（`vitest.config.ts`、`playwright.config.ts`）；对应 `pnpm test:integration|contract|e2e` 脚本使用 `--passWithNoTests` 以便流水线骨架先运行。后续增量添加真实用例后移除该标志。
