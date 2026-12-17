# M0 可行性原型（一次性脚本）

本目录是 M0 阶段为验证 [ADR-0008](../../docs/adr/0008-local-storage.md)（D5 存储）与 [ADR-0009](../../docs/adr/0009-remote-crypto-transport.md)（D6 远程访问）关键假设编写的一次性原型，**不属于产品代码**，不进入产品构建；脚本为验证方便将数据写在 `/tmp/inkbridge-spikes` 下。

结果汇总与结论见 [docs/13-m0-prototype-report.md](../../docs/13-m0-prototype-report.md)，原始结果 JSON 在 [`results/`](results/)。

## 运行环境

- Node.js **24.24.0**（LTS；原型验证所用运行时，符合 ADR-0005 目标版本）
- 4 vCPU / 3.6 GB 内存 / SSD（虚拟机，非最终参考基准机）
- 依赖见 `package.json`（`better-sqlite3`、`ws`、`noise-handshake`、`libsodium-wrappers-sumo`）
- 浏览器/Electron 二进制下载在本环境受限（GitHub Releases 超时、跳过 Chromium 下载），相关原型未执行

## 脚本清单

| 脚本 | 原型 | 说明 |
| --- | --- | --- |
| `p5_1_bench.mjs` | P-D5-1 | 单写者 + 组提交 + WAL + `synchronous=FULL`；`node p5_1_bench.mjs better|nodesqlite 1000 60 sustained` |
| `p5_2_child.mjs` / `p5_2_crash.mjs` | P-D5-2 | 随机 `kill -9` 轮次 + WAL 尾部截断恢复；`node p5_2_crash.mjs better 200` |
| `p5_4_search_obj.mjs` | P-D5-4 | FTS5 trigram 索引/查询 + 内容寻址对象存储并发与 GC；`node p5_4_search_obj.mjs 50000 2500` |
| `p5_5_backup.mjs` | P-D5-5 | 写入压力下在线备份、校验、恢复续写 |
| `p6_1_noise.mjs` | P-D6-1（Node 侧） | Noise IK / XXpsk0 握手、加解密开销、篡改/重放/错误密钥拒绝 |
| `p6_2_relay.mjs` | P-D6-2 | 盲转发中继 + 出站 Host + Noise 隧道；100 并发隧道、吞吐、明文泄露扫描 |
| `p6_3_weak.mjs` | P-D6-3 | 50 ms RTT / 10 Mbps 整形下的提示延迟、2 MB/s 终端流、断线重连与 10,000 事件补齐 |

## 未执行项

- **P-D5-3 Electron ABI**：Electron 二进制下载超时未完成（npm 包已可安装）。M1 启动前在正常网络环境补做。
- **P-D6-1 浏览器侧互通** 与 **P-D6-4 浏览器环境矩阵**：按决定跳过，待在具备浏览器下载/安装能力的环境补做。
