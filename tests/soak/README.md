# tests/soak

M1 soak harness (`m1-soak.mjs`): drives sessions, Agent prompts, file writes/change sets and PTY terminals in a loop; reports cycles, failures, RSS drift, DB integrity, unfinished sessions and pending permissions. Run after `pnpm build`:

- Quick run: `pnpm test:soak` (default 60 s) or `node tests/soak/m1-soak.mjs <seconds> [newSessionEveryN]`
- Full M1 soak: `node tests/soak/m1-soak.mjs 28800` (8 hours, nightly/CI dedicated runner)
