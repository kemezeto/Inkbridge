# M1 Inc 3 报告：工作区服务最小集

- **日期**：2026-12-17
- **对应计划**：[14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md) 第 6 节 Inc 3
- **相关决策**：[ADR-0006](../adr/0006-repository-structure.md)（core 定义端口、storage 实现、workspace 服务）、[ADR-0008](../adr/0008-local-storage.md)（对象存储/迁移）
- **环境**：Node.js 24.24.0（LTS，临时位于 `/tmp/node24`）+ pnpm 12.29.0；新增依赖 `diff@9.0.0`（BSD-3-Clause）、`node-pty@1.1.0`（MIT，原生模块已在本地构建）；`pnpm-workspace.yaml` 的 `allowBuilds` 新增 `node-pty`

## 1. 本增量交付

### 1.1 `packages/core` / `packages/storage`

| 项 | 内容 |
| --- | --- |
| 变更集端口 (`ports.ts`) | `ChangeSetStore`、`ChangeSetRecord`、`ChangeSetFileRecord` 及类型（状态 open/committed/closed；文件变更 modified/added/deleted；审阅 pending/accepted/discarded） |
| 迁移 v2 (`migrations.ts`) | 新增 `change_sets` 与 `change_set_files` 表（会话索引、复合主键） |
| `SqliteHostStore` | 实现 `ChangeSetStore`：创建/读取/按会话查找变更集、更新状态、文件记录 upsert/删除/列表/审阅更新（与既有事件日志同一 SQLite 数据库） |

### 1.2 `packages/workspace`

| 模块 | 内容 |
| --- | --- |
| `paths.ts` | `resolveWorkspacePath`：词法解析 + 符号链接真实路径解析（缺失路径解析最近存在祖先），**先检查边界再报不存在**，阻止 `..`、绝对路径与符号链接逃逸出工作区；`resolveExternalPath`：不强制边界的外部路径解析（供权限代理评估后决定）；`assertSafeRelativePath`：Git 路径参数校验 |
| `file-service.ts` | `WorkspaceFileService`：目录列表（跳过 `.git`/`node_modules`/`dist`/`.turbo` 与符号链接）、文本/字节读取（文本大小上限 5 MB）、原子写入（临时文件+重命名）、删除、递归 `scanFiles` |
| `change-set.ts` | `ChangeSetService`：`begin` 将工作区基线快照存入内容寻址 BlobStore（清单 blob 引用写入 `baseline_ref`）；`refresh` 重扫并对比基线，跟踪新增/修改/删除、行数统计（`diff` 库）与二进制识别，更新文件记录并在无变化时移除记录；`getDiff` 生成统一 diff（二进制返回说明）；`acceptFile` 标记接受；`discardFile` 按基线 blob **逐字节还原**（新增文件删除）并校验还原后 SHA-256，标记已丢弃；`discardAll`；`getSummary`/`getChangeSet`/`findBySession`；`onUpdated` 回调用于发射 `change_set.updated` 事件 |
| `git-service.ts` | `WorkspaceGitService`：仅调用 `git` 可执行文件（`execFile`、无 shell、`GIT_TERMINAL_PROMPT=0`、不传凭据参数）；`isRepo`、`status`（porcelain 解析分支/索引/工作树状态）、`diff`（可选 staged/path）、`stage`、`unstage`（无 HEAD 回退 `rm --cached`）、`commit`（可附 `Inkbridge-Session: <sessionId>` 尾注，可选 `--allow-empty`）、`log`、`headHash`；路径参数经 `assertSafeRelativePath` 校验 |
| `shell-integration.ts` | `ShellIntegrationParser`：增量解析 OSC 133 语义标记（A 提示符开始、B 命令开始、C 命令已执行、D;exit 命令结束/退出码，支持 BEL/ST 终止符与跨 chunk 拆分）；`bashShellIntegrationSnippet()` 生成基础 bash/zsh 集成片段 |
| `terminal-service.ts` | `TerminalService`/`TerminalSession`：基于 `node-pty` 的 PTY 生命周期（创建/写入/调整尺寸/中断/销毁）、原始数据监听、回滚缓冲上限、退出等待与状态、Shell 集成事件监听（原始字节流适配 xterm.js）；`disposeAll` 先 SIGTERM 进程组再 SIGKILL 兜底 |
| `command-runner.ts` | `CommandRunner`：为 Agent 终端请求执行一次性命令（非 PTY），最小环境变量过滤 `buildCommandEnv`，收集输出（尾部截断与上限）、命令超时与**进程组终止**，记录 `CommandRunRecord`（命令、参数、cwd、起止时间、耗时、退出码/信号、输出字节数、是否截断） |

### 1.3 `apps/server` 接线

- 新增 `workspace-bridge.ts`，移除 Inc 2 的 `simple-bridge.ts`：
  - `fs/read_text_file` / `fs/write_text_file`：先做符号链接解析（`resolveExternalPath`），再交 `PermissionBroker` 评估（敏感路径硬拒绝、工作区外 ask、工作区内读自动允许/写按策略）；获准的工作区内写入经 `WorkspaceFileService` 原子写入并 `changeSets.refresh` 更新变更集；显式获批的工作区外写入直接执行（不纳入基线变更集）；拒绝信息以 ACP `RequestError` 返回。
  - `terminal/*`：经命令审批后由 `CommandRunner` 执行；`waitForExit` 完成后刷新变更集（命令产生的文件变化进入变更集）；支持 output/wait_for_exit/kill/release。
- `HeadlessHost` 新增工作区服务与公开方法：`files`、`changeSets`、`commandRunner`、`terminals`、`git`；默认 bridgeFactory 在会话启动时 `changeSets.begin(sessionId)` 建立基线；`change_set.updated` 事件经 `onUpdated` 追加到会话事件日志；新增 `getChangeSetId/getChangeSetSummary/getChangeSetDiff/acceptChangeSetFile/discardChangeSetFile`；`close()` 同时释放终端与存储。
- `AcpSessionRunner` 的 `bridgeFactory` 支持异步返回（以便启动前建立变更集基线）。

### 1.4 测试

| 测试文件 | 内容 |
| --- | --- |
| `packages/workspace/src/file-service.test.ts` | 列出/读写/删除/扫描与忽略目录；`..`、绝对路径、指向外部的符号链接逃逸拒绝 |
| `packages/workspace/src/change-set.test.ts` | 基线/修改/新增/删除、行数统计、diff、接受、丢弃（新增删除、删除还原、修改逐字节哈希一致）、全部丢弃、二进制文件 |
| `packages/workspace/src/git-service.test.ts` | 真实临时 Git 仓库：status/diff/stage/unstage/commit（会话尾注）/log/head；非法路径与空消息拒绝；非仓库行为 |
| `packages/workspace/src/shell-integration.test.ts` | OSC 133 解析（跨 chunk、退出码、ST/BEL）与片段生成 |
| `packages/workspace/src/terminal-service.test.ts` | PTY 执行/退出状态；交互写读与 kill；调整尺寸；5 MB 输出无丢失与回滚上限 |
| `tests/integration/workspace.services.test.ts` | Agent `[fs:write]` 经审批写入 → 变更集出现 added 文件、发出 `change_set.updated` 事件、diff 可读、接受/丢弃生效；修改与删除的基线还原哈希一致；Agent `[terminal]` 拒绝不执行且返回权限错误；CommandRunner 记录与中断（SIGTERM 进程组）；TerminalService 双标签独立与 Ctrl+C 中断 |
| `tests/perf/terminal-bench.mjs` | 终端 PTY 基准（B-5 雏形）：`/bin/cat` 回环延迟 100 次 + 20 MB 流式输出吞吐与字节无损校验 |

## 2. 验证证据

| 检查 | 结果 |
| --- | --- |
| `pnpm verify` | **exit 0**：typecheck 13 包、Biome 0 问题、边界检查（13 包/60 源文件）、许可证检查（129 第三方包）、单元、集成、契约、构建全部通过 |
| 单元测试 | 17 文件 / **58 测试**通过（新增 workspace 12 项） |
| 集成测试 | 2 文件 / **6 测试**通过（新增 workspace 服务集成 5 项） |
| 契约测试 | 4 文件 / **19 测试**通过（已改走工作区服务桥） |
| 终端基准（`node tests/perf/terminal-bench.mjs 20 100`） | 回显延迟 p50 **0.09 ms** / p95 **0.16 ms** / p99 1.42 ms（目标 p95 ≤ 30 ms）；20 MB PTY 输出 **20,971,520/20,971,520 字节无损**，耗时 188 ms（**111.7 MB/s**，目标 ≥ 5 MB/s）；退出码 0 |

## 3. 已知限制与后续

1. **文件监视未接入常驻监听**：Inc 3 通过按需 `scanFiles`/`refresh` 检测变化（Agent 文件写入/命令完成后显式刷新）；未实现 fs 监听器（`fs.watch`/轮询）以自动响应外部编辑器或后台进程修改；将在 UI/桌面端阶段补充，或通过定期刷新兜底。
2. **变更集范围**：基线仅包含工作区内未被忽略（`.git`、`node_modules`、`dist`、`.turbo`）且非符号链接的普通文件；显式获批的工作区外写入不进入变更集；二进制文件不提供文本 diff，仅记录变更与哈希；按文件/整组接受/丢弃，hunk 级部分接受按计划在 M2 之后。
3. **Agent 终端命令为非 PTY 管道执行**（`CommandRunner`）：用户终端标签使用 PTY（`TerminalService`）；ACP `terminal/*` 请求目前走 `CommandRunner` 以便稳定捕获输出与退出码，后续可按需统一为 PTY 会话。
4. **Shell 集成**：提供 OSC 133 增量解析器与 bash/zsh 集成片段，但尚未自动注入用户 shell 配置；命令运行记录目前由 `CommandRunner` 直接产生（结构化 `CommandRunRecord` 保存在内存，尚未持久化为事件/对象存储；UI 接入时补充）。
5. **Git 范围**：仅实现状态/差异/暂存/取消暂存/提交/日志/HEAD；分支管理界面、冲突辅助、worktree 隔离、pull/push 在 M2 或后续增量；提交使用用户 Git 身份配置，不覆盖签名设置。
6. **路径处理基于 POSIX 语义**（Linux/macOS）；Windows 路径/盘符支持需在跨平台测试阶段补充。
7. **真实 ACP Agent 冒烟与 ACP v2** 仍按计划待后续；Electron 运行时（V-1）仍待有网络环境验证。
8. **`node-pty` 为原生依赖**：`pnpm approve-builds` 已允许构建（本机 gcc/make 编译成功）；Electron 打包与跨平台预编译需在 Inc 6/CI 三平台矩阵验证。

## 4. 下一步

- **Inc 4 · 访问层本地 IPC + 客户端 SDK**（与 Inc 3 并行计划项）：`packages/access` 本地 IPC 服务器（Unix 套接字/命名管道、权限、本地握手机制）、协议分发（请求/响应/订阅/错误码/幂等键）、订阅游标补发；`packages/client-sdk` 连接/订阅/重连/缓存；集成测试。
- 有网络环境时补做 V-1/V-2（Electron 运行时）与真实 ACP Agent 最小互通冒烟（V-4）。

## 5. 相关文档

- [14 · M1 启动清单与工程骨架方案](../14-m1-kickoff.md)
- [12 · M1 验收场景与测试方案](../12-m1-acceptance.md)
- [ADR-0006 仓库与代码组织](../adr/0006-repository-structure.md)、[ADR-0008 本地存储](../adr/0008-local-storage.md)
- [M1 Inc 2 报告](inc2-report.md)、[M1 Inc 1 报告](inc1-report.md)
