# tests/integration

跨包集成测试（Inc 1 起）：存储崩溃/截断恢复、组提交、投影重建、备份恢复等。使用独立临时数据目录，默认禁止访问外网。

已落地：

- `storage-recovery.test.ts`（+ `helpers/store-writer-child.mjs`）：对 `SqliteHostStore` 执行 40 轮写入中随机 `SIGKILL`，验证 `integrity_check`、`seq` 连续、已确认事件不丢、投影重建一致；并在打开前快照 db+WAL 截断尾部验证恢复。运行前需 `pnpm build`（`pnpm test:integration` 已包含）。
- `workspace.services.test.ts`：Agent 文件写入进入变更集并发出事件、接受/丢弃与哈希一致还原、Agent 命令经审批执行/拒绝、CommandRunner 记录与中断、TerminalService 双标签与 Ctrl+C 中断。
- `access.test.ts`：本地套接字权限与握手令牌、请求分发与幂等键、多客户端订阅一致性与取消订阅、断线期间 10,000 事件重连补齐（客户端 SDK 自动重连）、无 TCP 监听检查。
- `web-gateway.test.ts`：回环 Web 网关静态托管、CSP 与安全响应头、`/client-config.json`、路径穿越与非法 Host 校验、WebSocketTransport 经网关的握手/请求/订阅。
- `host-daemon.test.ts`：真实 `serve` 守护进程生命周期（Web/网关/会话、SIGKILL 后同目录重启保留数据、父 stdin 关闭触发优雅退出）。
- `terminal-access.test.ts`：终端访问方法（list/create/write/resize/close/output）与终端输出订阅流、退订与错误处理。
- `session-export.test.ts`：会话导出开放目录包（manifest 校验和、events JSONL、session/changeSet 元数据、对象）、独立解析校验、篡改检测与 CLI 导出。
- `storage-fault.test.ts`：故障注入驱动模拟 EIO/ENOSPC（INSERT/COMMIT 失败）→ 回滚、seq 不消耗、数据不变、解除后可恢复。
- `multi-agent.test.ts`：多 Agent Host 配置（按 agentId 启动/未知 id 校验/Access API `agent.list`/`session.start`、重启后按持久化 agentId 重附着）。
- `adapter-cli.test.ts`（POSIX）：`inkbridge-server adapters --json` 发现探测、`run-prompt --adapter` 启动测试代理与 `agentId` 记录、`--agent-command` 覆盖、缺失/未知适配器错误提示。
- `acp-transcript.test.ts`：经录制代理生成 ACP JSONL 转录，再用回放 Agent 离线重放（基础对话与 Agent 发起权限请求），校验事件序列/`seq`/最终消息一致。
- `storage-disk-fault.test.ts`：真实文件系统故障——`ulimit -f`（RLIMIT_FSIZE，忽略 SIGXFSZ）触发写入 EFBIG/ENOSPC 后的完整性与恢复；非 root 环境的只读目录测试。
- `storage-recovery.test.ts` 支持 `INKBRIDGE_CRASH_ROUNDS`（默认 40；200 轮示例 `INKBRIDGE_CRASH_ROUNDS=200 pnpm exec vitest run tests/integration/storage-recovery.test.ts`）。
