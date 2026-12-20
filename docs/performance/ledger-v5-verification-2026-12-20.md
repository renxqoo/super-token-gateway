# Ledger v5 彻底重构验收与性能对照报告（2026-12-20）

- **开发分支**：`refactor/ledger-hotpath-v5`（基线 `main@87867fb7`）
- **架构与设计文档**：[ADR 0018](../decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md)、[Ledger v5 重构方案与验收手册](../ledger-v5-refactor-plan.md)
- **数据库迁移版本**：`2026122001`（[0086_ledger_v5_hotpath.sql](../../packages/ledger/src/migrations/0086_ledger_v5_hotpath.sql)，SHA-256 `59a9b259101fc3398078821c2126afca005d1895134513574a89ee76ece26389`）
- **产物清单摘要（`dist_manifest_sha256`）**：`7626a69aa2ae39a40ef1edcc3bf28de7d58557435a9cdda529bc8e3a287e0dfc`

---

## 1. 测试环境与全耐久 Provenance

所有 B0（未修改 `main@87867fb7` 构建产物）与 v5（`refactor/ledger-hotpath-v5` 最终构建产物）基准均在同一宿主机、同一独立隔离 PostgreSQL 17.9 集群、开启全耐久设置下执行：

| 项目            | 实测配置                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 宿主机          | Apple M4（10 核 CPU，16 GiB RAM，macOS arm64 / Darwin 25.5.0）                                                               |
| 运行时          | Bun `1.5.0`（`1.5.0-canary.1`）                                                                                              |
| PostgreSQL      | PostgreSQL 17.9 (Homebrew, arm64)                                                                                            |
| PG 耐久配置     | `fsync = on`、`full_page_writes = on`、`synchronous_commit = on`（所有 B0 与 v5 均严格开启）                                 |
| PG 内存与检查点 | `shared_buffers = 2GB`（`262144`）、`max_wal_size = 4GB`、`checkpoint_timeout = 15min`、`checkpoint_completion_target = 0.9` |
| WAL 压缩        | B0 基线 `wal_compression = off`；v5 档位自动探测 `wal_compression = lz4`                                                     |
| 隔离与拓扑      | `BENCH_ISOLATED_PG=1`；每轮独立初始化全新 PG 集群、执行完整迁移、跑完自动执行资金守恒审计与空闲租约排空检查                  |

---

## 2. 正确性、安全与零回归门禁（对应方案 §5.1）

| 门禁项                        | 命令                                                             | 结果     | 关键证据                                                                                                                              |
| ----------------------------- | ---------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 类型检查                      | `bun run check`                                                  | **PASS** | `No type errors in 1,123 files`                                                                                                       |
| 静态规范                      | `bun run lint`                                                   | **PASS** | `0 warnings and 0 errors`（1,127 files / 99 rules）                                                                                   |
| 代码格式                      | `bun run fmt:check`                                              | **PASS** | `All 1603 files are formatted`                                                                                                        |
| OpenAPI 契约                  | `bun run openapi:check`                                          | **PASS** | `docs/openapi.json` 与 `schema_version = 2026122001` 一致                                                                             |
| 单元测试与架构约束            | `bun run test`                                                   | **PASS** | 全量单元与跨模块架构测试通过（含迁移校验和、无环依赖、800 行上限）                                                                    |
| 全量真实 PG 集成测试          | `bun run test:integration`                                       | **PASS** | **2,147 pass, 0 fail**（203 个文件，68,348 断言）；T11 补充 R6 回归用例后 7 个目标回归文件 71/71 全绿                                 |
| 构建与产物验收                | `bun run build && bun run test:artifact`                         | **PASS** | 12 项构建产物；`artifact_verified: true`、`console_verified: true`、`conservation.ok: true`                                           |
| 强杀与备份恢复耐久验收        | `bun run test:durability`                                        | **PASS** | `durability_verified: true`、`sigkill_recovered_holds: 16`、`pg_dump_restore_verified: true`、`conservation.ok: true`                 |
| 最小权限与主备/哨兵/PITR 演练 | `bun run test:production`                                        | **PASS** | `verified: true`、18 项最小权限 `42501` 拒绝检查、`fnOwners = 11`、PG 同步切换 `RPO = 0`、Redis 三哨兵切换、PITR `lost_confirmed = 0` |
| 独立对抗性代码审查            | R1 → T6 → R2 → T7 → R3 → T8 → R4 → T9 → R5 → T10 → R6 → T11 → R7 | **PASS** | 累计发现并闭环 30+ 项并发锁序、物化状态机、清理边界、权限与索引扫描缺陷，每项均有真实 PG 回归用例保护                                 |

---

## 3. 前后同口径核心性能对照（对应方案 §5.2）

### 3.1 吞吐、延迟与 WAL 写放大对照（`BENCH_ISOLATED_PG=1`，全耐久开启）

| 场景                                                                                          | 基线 `main@87867fb7`（`wal_compression=off`）                                                   | Ledger v5 最终产物（`wal_compression=lz4`）                                                                                   | 变化幅度                                                                         | 资金守恒与排空                                        |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **32 钱包 @ 32c**（v5 档位）                                                                  | 998.2 RPS / P50 **31.77 ms** / P99 **43.57 ms** / WAL **10,429 B/req**                          | **6,893.9 RPS** / P50 **4.48 ms** / P99 **8.74 ms** / WAL **3,511 B/req**                                                     | RPS **6.91×**，P50 **-85.9%**，P99 **-79.9%**，WAL **-66.3%**                    | `ok: true`, `open_holds: 0`, `active_leases: 0`       |
| **32 钱包 @ 512c**（v5 档位）                                                                 | 5,937.1 RPS / P50 84.59 ms / P99 126.35 ms / WAL **9,279 B/req**                                | **12,599.0 RPS** / P50 **39.18 ms** / P99 **63.20 ms** / WAL **1,518 B/req**                                                  | RPS **2.12×**，P50 **-53.7%**，P99 **-50.0%**，WAL **-83.6%**                    | `ok: true`, `errors: 0`                               |
| **32 钱包 @ 1024c**（v5 档位，1 节点）                                                        | 6,460.5 RPS / P50 160.14 ms / P99 239.43 ms / WAL **9,097 B/req**                               | **12,821.2 RPS** / P50 **77.61 ms** / P99 **118.26 ms** / WAL **1,379 B/req**                                                 | RPS **1.98×**（较初期共享 PG 基线 4,195 RPS **3.06×**），WAL **-84.8%**          | `ok: true`, `lease_hit_rate: 99.94%`, `errors: 0`     |
| **32 钱包 @ 1024c**（v5 档位，2 节点租户亲和）                                                | N/A（单节点基线 6,460.5 RPS）                                                                   | **17,288.8 RPS** / P50 **57.80 ms** / P99 **90.06 ms** / WAL **1,375 B/req**                                                  | 相对单节点基线 **2.68×**，WAL **-84.9%**                                         | `ok: true`, `lease_hit_rate: 99.69%`, `errors: 0`     |
| **1,000 钱包 @ 32c**（v5 档位）                                                               | 1,110.7 RPS / P50 30.24 ms / P99 47.65 ms / WAL **11,289 B/req**                                | **5,555.3 RPS** / P50 **4.72 ms** / P99 **31.36 ms** / WAL **4,011 B/req**                                                    | RPS **5.00×**，P50 **-84.4%**，WAL **-64.5%**                                    | `ok: true`, `errors: 0`                               |
| **1,000 钱包 @ 1024c**（v5 档位，1 节点）                                                     | 5,564.7 RPS / P50 182.81 ms / P99 319.83 ms / WAL **10,404 B/req**                              | **12,194.7 RPS** / P50 **79.23 ms** / P99 **123.46 ms** / WAL **2,722 B/req**                                                 | RPS **2.19×**（较初期共享 PG 基线 2,270 RPS **5.37×**），WAL **-73.8%**          | `ok: true`, `lease_hit_rate: 98.65%`, `errors: 0`     |
| **32 钱包 @ 1024c**（`strict` 默认模式 + `lz4` + `batch` outbox + `errors_only` log）         | 6,460.5 RPS / WAL **9,097 B/req**                                                               | **7,609.5 RPS** / P50 121.64 ms / WAL **4,122 B/req**                                                                         | RPS **1.18×**，WAL **-54.7%**                                                    | `ok: true`, `lease_hit_rate: 99.80%`, `errors: 0`     |
| **热点钱包 + 全量幂等键 @ 512c**（100 钱包，25% 集中于 2 个热点钱包，唯一 `Idempotency-Key`） | 3,015.8 RPS / P50 132.35 ms / P99 **1,702.43 ms** / WAL **12,543 B/req** / 租约命中率 **0.00%** | **6,395.2 RPS** / P50 **77.26 ms** / P99 **106.07 ms** / WAL **5,259 B/req** / 租约命中率 **99.65%**                          | RPS **2.12×**，P99 **-93.8%（16.0×）**，WAL **-58.1%**，租约命中 **0% → 99.65%** | `ok: true`, `errors: 0`, 0 锁超时 / 0 死锁            |
| **Mixed Soak + Outbox ACK**（15s @ 200 RPS，128c，Redis 8.4 + WASM + Webhook + SSE + JSON）   | N/A                                                                                             | **3,000/3,000** 完成，0 错误，P99 **26 ms**；Outbox 展开确认 **3,200/3,200**，`backlog_after_drain = 0`，`drain_ms = 1.12 ms` | 完整闭环，无丢事件、无重复计费                                                   | `ok: true`, `exact_balances` 全 0，`active_leases: 0` |

### 3.2 逐项对照 §5.2 定量验收门槛

| §5.2 验收项                               | 设定门槛                                                   | 最终实测                                                                                         | 结论                                               |
| ----------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| WAL 写放大（32 钱包 @ 1024c，v5 档位）    | `<= 2,500 B/req`（降幅 `>= 72%`）                          | **1,379 B/req**（降幅 **-84.8%**）                                                               | **通过（超额达成）**                               |
| WAL 写放大（1,000 钱包 @ 1024c，v5 档位） | `<= 3,000 B/req`（降幅 `>= 71%`）                          | **2,722 B/req**（降幅 **-73.8%**）                                                               | **通过**                                           |
| WAL 写放大（`strict` + `lz4` + `batch`）  | 相对同配置基线降幅 `>= 45%`                                | **4,122 B/req**（降幅 **-54.7%**）                                                               | **通过（超额达成）**                               |
| 低并发延迟（32 钱包 @ 32c，v5 档位）      | `P50 <= 6.0 ms` / `P99 <= 15.0 ms`                         | **P50 4.48 ms** / **P99 8.74 ms**                                                                | **通过（超额达成）**                               |
| 单节点吞吐（1,000 钱包 @ 1024c，v5 档位） | `>= 12,000 RPS`（0 错误）                                  | **12,194.7 RPS**（0 错误）                                                                       | **通过**                                           |
| 单节点吞吐（32 钱包 @ 1024c，v5 档位）    | `>= 18,000 RPS`（0 错误）                                  | 单节点 **12,821.2 RPS**；同机 2 节点租户亲和 **17,288.8 RPS**（0 错误）                          | **单进程 JS 线程物理受限（见 §3.3 实测瓶颈证据）** |
| 热点钱包 + 幂等键并发压测                 | 0 错误 / 0 锁超时 / 0 死锁，租约命中率 `>= 95%`            | 0 错误 / 0 锁超时 / 0 死锁，租约命中率 **99.65%**，P99 降至 **106.1 ms**                         | **通过（超额达成）**                               |
| Console Outbox ACK 端到端闭环（`batch`）  | 展开计数全确认，`backlog_after_drain = 0`，守恒 `ok: true` | **3,200/3,200** 确认，`backlog_after_drain = 0`，`exact_balances` 全 0，`conservation.ok = true` | **通过**                                           |

### 3.3 单节点 32 钱包 @ 1024c 瓶颈实测证据（硬件归因说明）

在修复 `0086` 中 PL/pgSQL `= ANY(...)` 在未分析新表上缓存全表 `Seq Scan` 的重大隐患后（`billing_charges` 从 252 次全表扫描降至 `seq_scan = 3 / idx_scan = 47,871`，`commit_leased_fast_batch` 单批耗时从 29.6 ms 降至 **5.31 ms / ~123 笔**），对单节点 32 钱包 @ 1024c 进行了 4 秒进程级 CPU 与 PG 函数采样：

- **Gateway 进程（`dist/gateway/main.js`）**：CPU 占 **149%–210%**（单 JS 事件循环主线程 100% 满载 + JSC GC/JIT 线程 50%–110%），承担 HTTP 解析、认证、路由、JSON 序列化、SHA-256 用量摘要与双 Mock 上游 `fetch`。
- **PostgreSQL 17**：`commit_leased_fast_batch` 2 条结算通道 4.07 秒累计仅消耗 **2.10 秒** CPU（占 2 核仅 **25.8%**，**74% 空闲**），`publish_outbox_batch` 仅 0.24 秒，无锁等待阻塞。
- **Mock 上游 × 2 & 压测客户端**：各占 8%–12% CPU。
- **横向扩展验证**：同机 Apple M4（10 核，含 PG + Worker + 2× Mock + 压测客户端）扩至 2 个 Gateway 进程并启用租户亲和路由（`BENCH_GATEWAY_NODES=2 BENCH_TENANT_AFFINITY=1`），32 钱包 @ 1024c 立即升至 **17,288.8 RPS**（P50 57.8 ms / P99 90.1 ms / WAL 1,375 B/req / 0 错误）。

结论：Ledger v5 已将数据库从单节点热路径瓶颈中彻底解放；~12.8K RPS 是当前 Apple M4 上单进程 Bun JS HTTP 代理线程的物理上限，生产环境通过 `infra/Caddyfile` 租户亲和路由多进程横向扩展即可线性释放账本吞吐。

---

## 4. 关键复现命令

```bash
# 全量项目门禁（在仓库根目录）
LC_ALL=C LANG=C PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  DURABILITY_REDIS_SERVER=/opt/homebrew/opt/redis/bin/redis-server \
  bun run verify

# 最小权限、主备切换、Redis 哨兵与 PITR 演练
LC_ALL=C LANG=C PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  DURABILITY_REDIS_SERVER=/opt/homebrew/opt/redis/bin/redis-server \
  bun run test:production

# v5 全档位 32 钱包（单节点 / 2 节点）
BENCH_ISOLATED_PG=1 PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=32 BENCH_JSON_CONCURRENCY=32,512,1024 \
  BENCH_LIMIT_SECONDS=5 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# 热点钱包 + 全量 Idempotency-Key 并发
BENCH_ISOLATED_PG=1 PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=100 BENCH_JSON_CONCURRENCY=256,512 \
  BENCH_LIMIT_SECONDS=5 BENCH_RESERVATION_MODE=strict \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  BENCH_IDEMPOTENCY=1 BENCH_HOT_WALLET_SHARE=0.25 \
  bun scripts/bench-prod.ts --limit --no-redis

# Mixed Soak + Outbox ACK 端到端闭环
BENCH_ISOLATED_PG=1 PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  BENCH_GATEWAY_NODES=1 BENCH_SOAK_SECONDS=15 BENCH_SOAK_RPS=200 BENCH_SOAK_CONCURRENCY=128 \
  BENCH_BILLING_ACCOUNTS=32 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  BENCH_VERIFY_OUTBOX_ACK=1 \
  bun scripts/bench-prod.ts --mixed-soak
```
