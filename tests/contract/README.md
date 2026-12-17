# tests/contract

ACP 契约测试 C-1 ~ C-10（Inc 2 落地）：使用 `packages/testkit` 的确定性 ACP v1 测试代理（`dist/acp-test-agent.js`，需先 `pnpm build`），通过 `@inkbridge/server` 的 `HeadlessHost` 真实子进程端到端驱动。

| 文件 | 场景 |
| --- | --- |
| `acp/c1-c3-core.test.ts` | C-1 初始化/能力视图；C-2 会话创建与事件；C-3 流式更新、工具调用、计划、用量 |
| `acp/c4-permissions.test.ts` | C-4 权限请求：批准/拒绝/取消、等待状态、自动硬拒绝敏感路径、命令事实、审计 |
| `acp/c5-c8-resilience.test.ts` | C-5 取消；C-6 未知通知/扩展兼容；C-7 畸形输出与 JSON-RPC 错误；C-8 Agent 崩溃隔离 |
| `acp/c9-c10-client.test.ts` | C-9 客户端 fs/terminal 方法经权限代理；C-10 认证方法展示与触发 |

运行：`pnpm test:contract`（脚本会先构建各包）。ACP v2 契约测试在 M2 加入。
