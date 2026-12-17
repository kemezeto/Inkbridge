# M1 Inc 0 报告：工程骨架与 CI

- **日期**：2026-12-16
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 0
- **状态**：Inc 0 骨架已完成并通过本地门禁；**M0 公开评审、治理占位项与仓库设置仍待完成**（本增量按用户指示先行落地工程骨架）；尚未创建首次提交

## 1. 本增量交付

### 1.1 仓库与工作区

- `git init -b main`（尚无提交；提交时须带 DCO 签署 `git commit -s`）。
- 根配置：`package.json`（private、`packageManager: pnpm@12.29.0`、`engines.node >=24 <25`）、`pnpm-workspace.yaml`、`.nvmrc`（24）、`tsconfig.base.json`、`turbo.json`、`biome.json`、`vitest.config.ts`、`playwright.config.ts`、`.gitignore`、`.editorconfig`、`pnpm-lock.yaml`。
- 依赖安装：124 个包；pnpm 12 使用 `allowBuilds` 批准 `esbuild` 构建脚本（`pnpm-workspace.yaml`）；安装环境设置 `ELECTRON_SKIP_BINARY_DOWNLOAD=1`（本环境 GitHub Releases 下载受限，见第 3 节）。

### 1.2 工作区包（13 个，按 ADR-0006 边界）

| 路径 | 包名 | 依赖（内部） | M1 Inc 0 内容 |
| --- | --- | --- | --- |
| `packages/protocol` | `@inkbridge/protocol` | 无 | `SCHEMA_VERSION`/`PROTOCOL_VERSION`、`SessionState`、`Actor`、`EventEnvelope`、访问层请求/响应/订阅帧类型 + 单元测试 |
| `packages/core` | `@inkbridge/core` | protocol | 包占位、`SessionSnapshot`、`initialSessionState()` + 单元测试 |
| `packages/storage` | `@inkbridge/storage` | protocol, core | 占位导出 |
| `packages/agent-runtime` | `@inkbridge/agent-runtime` | protocol, core | 占位导出（`AgentAdapterDescriptor`） |
| `packages/workspace` | `@inkbridge/workspace` | protocol, core | 占位导出 |
| `packages/access` | `@inkbridge/access` | protocol, core | 帧类型别名占位 |
| `packages/client-sdk` | `@inkbridge/client-sdk` | protocol | 占位导出（协议版本常量） |
| `packages/ui` | `@inkbridge/ui` | protocol, client-sdk | `UI_SKELETON_INFO` 占位 |
| `packages/adapters/acp` | `@inkbridge/adapter-acp` | protocol, core, agent-runtime | ACP 适配器描述符占位 |
| `packages/testkit` | `@inkbridge/testkit` | protocol, core | `MockAgent`（确定性事件生成、可注入时钟）、`assertSeqContiguous` + 单元测试 |
| `apps/server` | `@inkbridge/server` | 全部 Host 侧包 + adapter-acp | 可执行入口 `main.ts`：`--version`、`--info`、默认骨架提示 |
| `apps/web` | `@inkbridge/web` | protocol, client-sdk, ui | Vite + React 19 最小页面（显示骨架信息）；CSP 基础配置；`vite build` 通过 |
| `apps/desktop` | `@inkbridge/desktop` | protocol, client-sdk, ui | Electron 主进程/预加载最小骨架（安全基线 BrowserWindow 配置）；**未运行验证**（二进制下载受限） |

未创建 `workflow`、`plugin-host`、`plugin-sdk`、`apps/mobile` 与三个官方 Agent 适配器包（按 [ADR-0006](../adr/0006-repository-structure.md) 不预建）。

### 1.3 脚本与规则

- `scripts/check-boundaries.mjs`：强制内部依赖矩阵、禁止深层导入、禁止 `protocol/client-sdk/ui/web` 导入 Node 内置模块（等价于 dependency-cruiser 规则）；同时校验 `package.json` 声明的内部依赖。
- `scripts/check-licenses.mjs`：扫描 pnpm `.pnpm` 中全部第三方包许可证表达式，按白名单校验。
- `scripts/dco-check.mjs`：检查提交范围的 `Signed-off-by`（DCO 1.1）；无提交时安全通过。
- `scripts/not-implemented.mjs`：`test:perf` / `test:soak` / `test:chaos` 占位（输出明确提示，不静默通过）。
- `tests/`：`README.md` 与 `integration/`、`contract/`、`e2e/`、`perf/` 目录说明占位。
- `.github/workflows/`：`pr.yml`（dco、static、unit、integration-contract、web-smoke-e2e、build）、`main.yml`（三平台 verify + web E2E 骨架）、`nightly.yml`（占位任务）、`release.yml`（草案占位）。
- `.github/PULL_REQUEST_TEMPLATE.md`、`.github/ISSUE_TEMPLATE/{feedback,bug_report,feature_request}.md`、`.github/CODEOWNERS`（占位 owner，公开前需替换）。

### 1.4 许可证评审记录（新增白名单项）

`check:licenses` 首次运行发现两项不在 ADR-0011 原白名单的**开发/构建期传递依赖**，经人工复核后加入允许列表（见 `scripts/check-licenses.mjs`）：

| 包 | 许可证 | 引入来源 | 评审结论 |
| --- | --- | --- | --- |
| `graceful-fs@4.2.12` | `BlueOak-1.0.0` | `electron@45.7.0` → `@electron/get` → 桌面开发依赖 | BlueOak-1.0.0 为 OSI 认可的宽松许可证，与 AGPL-3.0 兼容；仅桌面工具链传递依赖 |
| `caniuse-lite@1.0.30001833` | `CC-BY-4.0` | `@vitejs/plugin-react` → `@babel/core` → `browserslist` → 构建期数据 | CC-BY-4.0 为数据许可，需保留署名；仅构建期使用，不进入产品二进制 |

其余依赖（MIT/Apache-2.0/ISC/BSD 等）全部命中白名单。若后续引入运行时依赖且许可证不在原白名单，仍按逐项评审流程处理。

## 2. 验证证据

本地环境：Node.js **24.24.0**（LTS，按 ADR-0005 目标版本，临时安装于 `/tmp/node24`）+ pnpm 12.29.0；系统默认 Node 仍为 20.20.2（需升级，见第 3 节）。

| 验证项 | 命令 | 结果 |
| --- | --- | --- |
| 聚合门禁 | `pnpm verify` | **exit 0**：typecheck（13 包）、Biome lint（63 文件 0 错误）、boundaries、licenses、unit、integration、contract、build 全部通过 |
| 单元测试 | `pnpm test:unit` | 3 个测试文件 / 4 个测试通过（protocol、core、testkit） |
| 构建 | `pnpm build` | 13/13 任务成功；`apps/web/dist` 产出（index.html + JS 223 KB / gzip 69.6 KB + CSS）；各包 `dist` 与 `server` 入口生成 |
| 服务端骨架 | `node apps/server/dist/main.js --version` / `--info` | `inkbridge-server 0.0.0 (protocol v1)`；`--info` 输出包含全部已装配包名 |
| 边界规则（正例） | `pnpm check:boundaries` | 通过（13 个工作区包、19 个源文件） |
| 边界规则（负例） | 在 `packages/ui/src` 临时加入导入 `node:fs` 与 `@inkbridge/core` 的文件 | **按预期失败**并报告 2 条违规（禁止 Node 内置模块、禁止依赖 core）；删除后恢复通过 |
| DCO 检查（正/负例） | 临时 git 仓库中分别创建未签署与 `-s` 签署提交后运行 `scripts/dco-check.mjs` | 未签署：失败（列出缺失提交并提示 `git commit -s`）；已签署：通过 |
| 无提交时 DCO | 当前仓库（尚无 HEAD） | 输出“no commits to check”，exit 0 |

## 3. 受限项、偏差与待办

1. **Node 24 尚未安装为系统默认**：本环境默认仍为 Node 20.20.2（已 EOL）。本增量验证使用下载的 Node 24.24.0；正式开发/CI（`setup-node` 24）已按目标配置。建议在继续编码前将开发机 Node 升级为 24 LTS。
2. **Electron 运行时与二进制未验证（V-1 部分、V-2）**：`electron@45.7.0` npm 包已装入（类型检查通过），但二进制经 GitHub Releases 下载超时，`ELECTRON_SKIP_BINARY_DOWNLOAD=1` 跳过；`apps/desktop` 目前只能通过 `tsc` 构建，无法启动。因此：
   - Electron 自带 Node 运行时是否支持 `node:sqlite`（V-1，决定 Inc 1 存储驱动回退路径）**待有网络环境时优先验证**；
   - 内嵌 Host 子进程 + 本地 IPC（V-2）待 Electron 可运行后验证；
   - Electron E2E 基础设施在 Inc 6 落地。
3. **Playwright 浏览器未安装**：本环境未下载 Chromium（此前按决定跳过），本地未实际执行 `web-smoke-e2e`；配置与脚本已就绪，CI 中 `pnpm exec playwright install --with-deps chromium` 后运行（当前无 E2E 用例，`--pass-with-no-tests`）。
4. **占位测试脚本**：`test:integration` / `test:contract` 目前无测试（`--passWithNoTests`）；`test:e2e*` 无测试；`test:perf` / `test:soak` / `test:chaos` 为占位输出。均在后续增量替换为真实测试并在 [12 · M1 验收方案](../12-m1-acceptance.md) 对应处移除临时标志。
5. **治理占位项**：`.github/CODEOWNERS` 的 owner 为占位；`SECURITY.md` / `CODE_OF_CONDUCT.md` 联系方式仍待补齐；GitHub 分支保护、DCO App、私密漏洞报告等仓库设置尚未在托管平台配置。
6. **pnpm 12 行为**：`pnpm-workspace.yaml` 由 pnpm 自动写入 `minimumReleaseAgeExclude`（对 turbo 相关新发布包放宽最小发布年龄检查）与 `allowBuilds: { esbuild: true }`（批准 esbuild 构建脚本）；`onlyBuiltDependencies` 旧键已被 pnpm 12 迁移为 `allowBuilds`。
7. **首次提交尚未创建**：按约定等待用户指令后使用 DCO 签署提交（建议按 [14 · 第 8 节](../14-m1-kickoff.md) 的首批提交序列拆分）。

## 4. 下一步

- 有网络环境时：安装系统 Node 24 LTS；补做 V-1（Electron 中 `node:sqlite` 可用性）与 V-2（内嵌 Host 子进程 + 本地 IPC），结果记入本目录。
- 进入 **Inc 1 · 事件日志与存储核心**：`storage` 的 `node:sqlite` 适配/组提交/迁移/对象存储、`core` 会话状态机与投影、集成与故障注入测试（[14 · 第 6 节](../14-m1-kickoff.md)、[12 · 第 8 节](../12-m1-acceptance.md)）。
- 补齐公开评审与仓库设置（M0 剩余项）。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [ADR-0006 仓库与代码组织](../adr/0006-repository-structure.md)、[ADR-0011 工程实践与治理](../adr/0011-governance-and-engineering.md)、[ADR-0008 本地存储](../adr/0008-local-storage.md)
