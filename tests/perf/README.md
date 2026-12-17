# tests/perf

交互体验探针与基准脚本 B-1 ~ B-10（`docs/12-m1-acceptance.md` 第 7 节、`docs/11-core-experience.md` 3.2）将在 Inc 5/7 落地。Inc 0 的 `pnpm test:perf` 为占位脚本。

已落地：

- `storage-bench.mjs`（`pnpm test:perf:storage [durationSeconds] [eventsPerSecond]`，需先 `pnpm build`）：验证事件写入确认延迟与投影重建时间（Inc 1，对应 B-8 雏形）。
- `terminal-bench.mjs`（`pnpm test:perf:terminal [throughputMB] [echoSamples]`，需先 `pnpm build`）：PTY 回显延迟与流式输出吞吐/无损校验（Inc 3，对应 B-5 雏形）。
