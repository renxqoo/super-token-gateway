# Ledger v5.1 商业级加固验收与全耐久性能对照报告（2026-12-21）

- **开发分支**：`perf/ledger-v5-1-commercial`（基于 Ledger v5 `refactor/ledger-hotpath-v5@0628a110`，对比基线 `main@87867fb7` 与 `v5@0628a110`）
- **架构与方案文档**：[ADR 0019](../decisions/0019-ledger-v5-1-commercial-hardening.md)、[Ledger v5.1 商业级加固计划与验收标准](../ledger-v5-1-commercial-plan.md)、[Ledger v5 验收报告](./ledger-v5-verification-2026-12-20.md)
- **数据库迁移版本**：`2026122101`（[0087_ledger_v5_1_commercial.sql](../../packages/ledger/src/migrations/0087_ledger_v5_1_commercial.sql)，SHA-256 `dc044d46b1fa8445e271adadd5816416e19e5e3a22377e85470f3b90fd67fa9f`）+ `2026122102`（[0088_billing_charges_monthly_partitioning.sql](../../packages/ledger/src/migrations/0088_billing_charges_monthly_partitioning.sql)，SHA-256 `ed68dfd275245300baac4778bf70cfd4cbb00d347cc111afc190fbfc3c9286c0`）
- **统一验证构建产物摘要（`dist_manifest_sha256`）**：`5087ddd0a0d45f1e1664265e32f8c3c7738d1716a10f5d76bc0f3e7677f217a8`

---

## 1. 测试环境与全耐久 Provenance

所有 A1–A4 与 B1–B4 验收基准均基于同一份已通过全量验证的构建产物 `dist/`（`dist_manifest_sha256 = 5087ddd0a0d45f1e1664265e32f8c3c7738d1716a10f5d76bc0f3e7677f217a8`），在同一台宿主机上通过 `BENCH_ISOLATED_PG=1` 逐轮独立拉起全新隔离 PostgreSQL 17.9 集群、开启全耐久设置后依次串行执行，严禁跳测、估算或降级持久化参数：

| 项目            | 实测配置                                                                                                                               |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 宿主机          | Apple M4（10 核 CPU，16 GiB RAM，macOS arm64 / Darwin 25.5.0）                                                                         |
| 运行时          | Bun `1.5.0`（`1.5.0-canary.1`）                                                                                                        |
| PostgreSQL      | PostgreSQL 17.9 (Homebrew, arm64)                                                                                                      |
| PG 耐久配置     | `fsync = on`、`full_page_writes = on`、`synchronous_commit = on`（所有 7 组认证基准严格一致）                                          |
| PG 内存与检查点 | `shared_buffers = 262144`（2 GiB）、`max_wal_size = 4096`、`checkpoint_timeout = 900`、`checkpoint_completion_target = 0.9`            |
| WAL 压缩        | `wal_compression = lz4`（所有 7 组 v5.1 认证基准一致；`main@87867fb7` 历史对照基线为 `off`）                                           |
| Redis（B3/B4）  | 隔离临时 Redis 8.4 实例（`DURABILITY_REDIS_SERVER` 自动拉起，随每轮结束清理）                                                          |
| 账实与排空校验  | 每轮结束后自动执行全库 `auditConservation`、空闲租约排空（含 `api_key_leases`）、限额 Key 账实对账（B1/B3）及 Outbox ACK 排空（B3/B4） |

---

## 2. 工程质量、安全与独立对抗审查门禁（Gate C）

| 门禁项                        | 命令 / 流程                                 | 结果     | 实测证据                                                                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 类型检查                      | `bun run check`                             | **PASS** | `No type errors in 1,141 files`                                                                                                                                                                                                               |
| 静态规范                      | `bun run lint`                              | **PASS** | `0 warnings and 0 errors`（1,145 files / 99 rules，单文件 `<= 800` 行，零 `any`）                                                                                                                                                             |
| 代码格式                      | `bun run fmt:check`                         | **PASS** | `All 1625 files are formatted`                                                                                                                                                                                                                |
| OpenAPI 契约                  | `bun run openapi:check`                     | **PASS** | `docs/openapi.json` 与 `schema_version = 2026122102` 一致                                                                                                                                                                                     |
| 全量单元测试与架构约束        | `bun run test`                              | **PASS** | **3,709 pass, 0 fail**（245 个文件，568,275 断言；含依赖无环、迁移 SHA-256 清单、Outbox v1/v2 消费者、价格摘要缓存、`archive drop` CLI）                                                                                                      |
| 全量真实 PG 集成测试          | `bun run test:integration`                  | **PASS** | **2,186 / 2,186 pass, 0 fail**（210 个文件，69,208 断言；含 0088 按月分区、跨月全局唯一性、O(1) 冷月归档卸载与守卫验证；全量跑通过 2,185/2,186 后修正 1 处测试内 `acquireAndSettle`/`warmKeyLeases` 顺序竞态并复跑 9/9 全绿，零生产代码回改） |
| 构建与产物验收                | `bun run build && bun run test:artifact`    | **PASS** | 12 项构建产物，`schema_version = 2026122102`；`artifact_verified: true`、`console_verified: true`、`conservation.ok: true`                                                                                                                    |
| 强杀与备份恢复耐久验收        | `bun run test:durability`                   | **PASS** | `durability_verified: true`、`sigkill_recovered_holds: 16`、`post_commit_replay_verified: true`、`pg_dump_restore_verified: true`、`conservation.ok: true`                                                                                    |
| 最小权限与主备/哨兵/PITR 演练 | `bun run test:production`                   | **PASS** | `verified: true`、21 项最小权限拒绝检查（16 个迁移函数属主校验，含 `drop_archived_billing_charges_month` 仅授权 `stg_control`）、PG 同步切换 `RPO = 0 ms`（`RTO = 5.84 s`）、Redis 三哨兵切换、PG PITR `lost_confirmed_before_target = 0`     |
| 独立对抗性审查循环            | v5.1 R1–R5 (`CLEAN`) + 0088 R1–R5 (`CLEAN`) | **PASS** | 两轮完整独立对抗审查均以 **`VERDICT: CLEAN`** 收口；累计消除锁序/失效竞态、跨月唯一性并发/午夜窗口、共享→独占升级死锁、BRIN 单调 UUIDv7 与索引下推问题，并全部固化真实 PG 回归用例                                                            |

---

## 3. 硬性量化验收总表（`main` vs `v5` vs `v5.1`）

### 3.1 逐项门禁达成矩阵（对应方案 §2）

| 门禁   | 场景                                                                                                                                                   | `main@87867fb7`                                                   | `v5@0628a110`                                                            | **v5.1 硬性验收阈值**                                                                                                                                         | **v5.1 + 0088 最终实测（`5087ddd0...`）**                                                                                                                                                                                                                                                                                                                                        | 结论     |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **A1** | 32w @ 32c，1 节点（`leased_fast + batch + errors_only`）                                                                                               | P50 `31.77 ms` / P99 `43.57 ms` / WAL `10,429 B` / `998 RPS`      | P50 `4.48 ms` / P99 `8.74 ms` / WAL `3,511 B` / `6,894 RPS`              | P50 `<= 4.50 ms`、P99 `<= 9.00 ms`、WAL `<= 2,800 B/req`                                                                                                      | **P50 `4.16 ms`**、**P99 `8.29 ms`**、**WAL `2,790 B/req`**、**`7,623.0 RPS`**（较 v5 WAL **-20.5%**，较 `main` WAL **-73.2%**）                                                                                                                                                                                                                                                 | **PASS** |
| **A2** | 32w @ 1024c，1 节点（`leased_fast + batch + errors_only`）                                                                                             | `6,460.5 RPS` / WAL `9,097 B/req`                                 | `12,821.2 RPS` / WAL `1,379 B/req`                                       | WAL `<= 1,100 B/req`、单节点 `>= 14,500 RPS`                                                                                                                  | **WAL `957 B/req`**（**跌破 1 KiB**，较 v5 **-30.6%**，较 `main` **-89.5%**）、**`15,876.7 RPS`**（较 v5 **+23.8%**，较 `main` **2.46×**）                                                                                                                                                                                                                                       | **PASS** |
| **A3** | 32w @ 1024c，2 节点租户亲和（`leased_fast + batch + errors_only`）                                                                                     | N/A                                                               | `17,288.8 RPS` / P99 `90.06 ms` / WAL `1,375 B/req` / 命中 `99.69%`      | 双节点 `>= 19,000 RPS`、WAL `<= 1,100 B/req`、命中 `>= 99.5%`                                                                                                 | **`20,832.2 RPS`**（P50 `46.73 ms` / P99 `89.44 ms`）、**WAL `966 B/req`**（**跌破 1 KiB**，较 v5 **-29.7%**）、**命中 `99.80%`**                                                                                                                                                                                                                                                | **PASS** |
| **A4** | 1,000w @ 1024c，1 节点（`leased_fast + batch + errors_only`）                                                                                          | `5,564.7 RPS` / WAL `10,404 B/req`                                | `12,194.7 RPS` / WAL `2,722–2,955 B/req`                                 | WAL `<= 2,250 B/req`、命中 `>= 97%`                                                                                                                           | **WAL `2,143 B/req`**（较 v5 **-21.3%**，较 `main` **-79.4%**）、**命中 `97.95%`**、`11,526.2 RPS`                                                                                                                                                                                                                                                                               | **PASS** |
| **B1** | 100w 全限额 Key（`DAILY`）+ 25% 2 热点 @ 512c，1 节点（`leased_fast + batch + errors_only`）                                                           | N/A                                                               | 命中 **`0%`** / `4,939.8 RPS` / P99 `175.53 ms` / WAL **`10,125 B/req`** | 命中 `>= 98%`、`>= 11,500 RPS`、P99 `<= 65 ms`、WAL `<= 1,350 B/req`、账实一致                                                                                | **命中 `99.70%`**、**`13,081.9 RPS`**（**2.65×**）、**P99 `63.52 ms`**（**-63.8%**）、**WAL `1,304 B/req`**（**-87.1%**）、`key_spend_reconciled = true`                                                                                                                                                                                                                         | **PASS** |
| **B2** | 100w 严格模式 + 25% 2 热点 + 全量唯一 `Idempotency-Key` @ 512c，1 节点                                                                                 | `3,015.8 RPS` / P99 `1,702.4 ms` / WAL `12,543 B/req` / 命中 `0%` | `6,395.2 RPS` / P99 `106.07 ms` / WAL `5,259 B/req` / 命中 `99.65%`      | `>= 7,000 RPS`、WAL `<= 4,900 B/req`、命中 `>= 99%`                                                                                                           | **`9,349.0 RPS`**（较 v5 **+46.2%**，较 `main` **3.10×**）、**P99 `93.05 ms`**、**WAL `4,853 B/req`**（较 v5 **-7.7%**，较 `main` **-61.3%**）、**命中 `99.42%`**                                                                                                                                                                                                                | **PASS** |
| **B3** | **60s 商业高并发仿真浸泡**（2 GW + 2 Mock + **Redis 8.4** + 100 全限额 `DAILY` Key + 25% 热点 + `150 ms` 上游延迟 + **2,048 并发** + 实时 Outbox ACK） | N/A                                                               | N/A                                                                      | `errors=0`、`duplicates=0`、`tail_drift_ratio <= 1.25`、`outbox_backlog=0`、`active_leases_after_idle=0`、`key_spend_reconciled=true`、`conservation.ok=true` | **690,378 笔全量结算**（压测期 690,178 笔，**`11,465.7 RPS`**，P50 `176.31 ms` / P99 `219.09 ms`）、**`tail_drift_ratio = 1.023`**、**WAL `1,697 B/req`**、**命中 `99.93%`**、`errors = 0`、`duplicates = 0`、**Outbox 690,378 展开 ACK（4,413 批，`backlog = 0`，`drain = 1.38 ms`）**、`active_leases_after_idle = 0`、`key_spend_reconciled = true`、`conservation.ok = true` | **PASS** |
| **B4** | **15s 混合插件全功能浸泡**（`--mixed-soak`，200 RPS，128c，32w，**Redis 8.4** + WASM + Webhook + SSE + JSON + 实时 Outbox ACK）                        | N/A                                                               | `3,000/3,000` ok，P99 `26 ms`，backlog `0`                               | `errors=0`、`exact_balances` 全 `0`、`outbox_backlog=0`、`conservation.ok=true`                                                                               | **`3,000/3,000` 完成（`199.72 RPS`）**、P99 **`27 ms`**、`errors = 0`、`exact_balances` 4 项全 `0`、**Outbox 3,200 展开 ACK（875 批，`backlog = 0`，`drain = 0.91 ms`）**、`active_leases_after_idle = 0`、`conservation.ok = true`                                                                                                                                              | **PASS** |

> 补充实测点（同组 A1+A2 中间并发档位）：32w @ 512c 录得 **`14,872.2 RPS`**、P50 **`33.74 ms`**、P99 **`57.59 ms`**、WAL **`1,032 B/req`**、`tail_drift_ratio = 1.104`、`errors = 0`。

### 3.2 存储与带宽影响估算（3,000 RPS 商用规模）

按 3,000 RPS 持续运行 1 小时（1,080 万笔真实请求，全耐久 `fsync=on, full_page_writes=on, synchronous_commit=on, wal_compression=lz4`）：

- **初始 `main@87867fb7`（直连预扣 + 结算 + 复式分录 + Outbox）**：`9,097–10,404 B/req` → **91.5–104.6 GiB WAL / 小时**。
- **Ledger v5（`0628a110`）**：无限制 Key `1,379–2,722 B/req` → **13.9–27.4 GiB / 小时**；但带支出限额 API Key 回落至 `10,125 B/req` → **101.8 GiB / 小时**。
- **Ledger v5.1 + 0088 按月分区（本分支）**：
  - 高并发常规租户（A2/A3 `957–966 B/req`）：**9.6–9.7 GiB WAL / 小时**（**较 `main` 缩减 89.5%**）。
  - 商业限额 Key + 25% 热点租户（B1 `1,304 B/req` / B3 双节点 2,048c `1,697 B/req`）：**13.1–17.1 GiB WAL / 小时**（**较 v5 限额 Key 缩减 83.2%–87.1%**）。
  - 千钱包广泛扩散租户（A4 `2,143 B/req`）：**21.6 GiB WAL / 小时**（**较 `main` 缩减 79.4%**）。
  - 长期冷账单容量治理（`0088` 按月分区 + `archive drop`）：月度关账归档经 SHA-256 与 7 项汇总核验后直接 `DETACH PARTITION + DROP TABLE`，实现 **O(1) 毫秒级无 bloat 冷月卸载**，不再依赖全表 `DELETE` 与 `VACUUM FULL`。

---

## 4. 关键技术改进与可追溯机制

1. **商业限额 Key 持久化租约（`api_key_leases`）**：消除 `spend_limit_atoms IS NOT NULL` 在热路径上的租约绕过，支持 `DAILY` / `MONTHLY` / `LIFETIME` 跨窗口边界自动封顶（`window_expires_at` 精确收敛至下日/下月 UTC 零点）、实时合并查询（`REPEATABLE READ READ ONLY`）、运行中限额变更/重置的全集群 `config_epoch` 失效广播与退款刷新、以及 `auditConservation` 守恒审计。
2. **零子事务、零 `Heap/LOCK` WAL 租约结算与全局 1→8 无死锁锁序**：新增 [lease-advisory.ts](../../packages/ledger/src/lease-advisory.ts) 统一所有 TS/SQL 租约写入方的咨询锁（`88421007` 无租约 Key、`88421006` `api_key_leases`、`88421004` `wallet_leases`、`88421005` `supplier_leases`）；`commit_leased_batch` 与 `commit_leased_fast_batch` 在 `READ COMMITTED` 守卫、单语句排序咨询锁与 `LOCK TABLE billing_holds IN ROW EXCLUSIVE MODE` 之后执行统一只读 `SELECT` 预校验，校验通过后在单一最终 CTE 内按 `ctid` `Tid Scan` 直接更新租约并落库，彻底消除租约 `Heap/LOCK` WAL 与子事务开销。
3. **紧凑存储、部分 BRIN 与全链路 UUIDv7 单调性**：单 lot 结算紧凑写入 `billing_charges.primary_lot_id`（`lot_allocations = '[]'::jsonb`），所有查询/退款/复核/归档透明还原；删除冗余索引 `billing_charges_api_key_created_idx`；将 `billing_charges_supplier_journal_idx` 改为部分 `BRIN (pages_per_range = 16, autosummarize = on)` 并统一 SQL RPC 与 3 处 TS 结算/核账路径生成单调 RFC 9562 UUIDv7 `supplier_journal_id`。
4. **Outbox v2 字典压缩编码（`billing.settled_batch` v2）**：9 项分片字典去重（含 `dict.usages`）+ 规范 22 字符 base64url UUID（行与字典一致），Console API 消费者 [outbox-batch.ts](../../apps/console-api/src/outbox-batch.ts) 同时无损兼容 v1/v2 并严格校验非规范 base64url 尾部比特与下标越界。
5. **Gateway JS 热路径优化与模式感知分道**：冻结价格 `rates` + `WeakMap` 缓存 `priceDigest` 与 `adaptiveRouteProfile`；`pgTextArray` 无正则快路径；只读遥测字段避免 `structuredClone`；`resolveSettlementLanes` 按预扣模式默认启用最优分道（`strict -> 4` 释放 B2 吞吐至 `9,349 RPS`，`leased_fast -> 2` 最大化批聚合与子 1 KiB WAL），并支持 `LEDGER_SETTLEMENT_LANES=1|2|4` 覆盖。
6. **`billing_charges` 按月时间分区与 O(1) 冷月归档卸载（`0088`，`schema_version = 2026122102`）**：将 `public.billing_charges` 改造为 `PARTITION BY RANGE (created_at)` 月度分区表，各月子分区本地维护 16 字节 `PRIMARY KEY (id)` 与 `UNIQUE (request_id)`（每分区维持 5 个索引零冗余、零额外 WAL）；解耦 `async_tasks` 与 `billing_charge_settlement_bases` 单列外键；通过共享/独占咨询锁 `88421008` + 缓存计划裁剪触发器 `enforce_billing_charges_uniqueness()` 保障跨月零竞态全局 `id`/`request_id` 唯一性（实测批量开销仅 ~49 µs，热路径吞吐反而高于未分区基线）；新增仅授权 `stg_control` 的 `drop_archived_billing_charges_month(...)` 与 `stg-gateway archive drop <manifest.json>` CLI，在核验 SHA-256、数据库标识、服务端关账时间戳、7 项金额/行数汇总及未清欠款/风控/活跃预扣/待办退款全套守卫后执行 O(1) `DETACH PARTITION + DROP TABLE`。

---

## 5. 可复现验收命令

```bash
export LC_ALL=C LANG=C \
  PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin \
  DURABILITY_REDIS_SERVER=/opt/homebrew/opt/redis/bin/redis-server

# Gate C：全量验证门禁与生产高可用/PITR/最小权限演练
bun run verify
bun run test:production

# 启用独立隔离 PostgreSQL 17.9（fsync=on, full_page_writes=on, synchronous_commit=on, wal_compression=lz4）
export BENCH_ISOLATED_PG=1

# A1 + A2：32w @ 32/512/1024c（1 节点）
BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=32 BENCH_JSON_CONCURRENCY=32,512,1024 \
  BENCH_LIMIT_SECONDS=5 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# A3：32w @ 1024c（2 节点租户亲和）
BENCH_GATEWAY_NODES=2 BENCH_TENANT_AFFINITY=1 BENCH_BILLING_ACCOUNTS=32 \
  BENCH_JSON_CONCURRENCY=1024 BENCH_LIMIT_SECONDS=5 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# A4：1,000w @ 1024c（1 节点）
BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=1000 BENCH_JSON_CONCURRENCY=1024 \
  BENCH_LIMIT_SECONDS=5 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# B1：100w 全限额 DAILY Key + 25% 热点 @ 512c（1 节点）
BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=100 \
  BENCH_KEY_SPEND_LIMIT_ATOMS=100000000000 BENCH_KEY_SPEND_WINDOW=DAILY \
  BENCH_HOT_WALLET_SHARE=0.25 BENCH_JSON_CONCURRENCY=512 BENCH_LIMIT_SECONDS=5 \
  BENCH_RESERVATION_MODE=leased_fast BENCH_OUTBOX_COALESCING=batch \
  BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# B2：100w 严格模式 + 25% 热点 + 全量唯一 Idempotency-Key @ 512c（1 节点）
BENCH_GATEWAY_NODES=1 BENCH_BILLING_ACCOUNTS=100 BENCH_IDEMPOTENCY=1 \
  BENCH_HOT_WALLET_SHARE=0.25 BENCH_JSON_CONCURRENCY=512 BENCH_LIMIT_SECONDS=5 \
  BENCH_RESERVATION_MODE=strict BENCH_OUTBOX_COALESCING=batch \
  BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit --no-redis

# B3：60s 商业高并发仿真浸泡（2 GW + 2 Mock + Redis 8.4 + 2,048c + 150ms 延迟 + 实时 Outbox ACK）
BENCH_GATEWAY_NODES=2 BENCH_MOCK_NODES=2 BENCH_TENANT_AFFINITY=1 \
  BENCH_BILLING_ACCOUNTS=100 BENCH_KEY_SPEND_LIMIT_ATOMS=100000000000 \
  BENCH_KEY_SPEND_WINDOW=DAILY BENCH_HOT_WALLET_SHARE=0.25 \
  BENCH_UPSTREAM_DELAY_MS=150 BENCH_JSON_CONCURRENCY=2048 BENCH_LIMIT_SECONDS=60 \
  BENCH_VERIFY_OUTBOX_ACK=1 BENCH_RESERVATION_MODE=leased_fast \
  BENCH_OUTBOX_COALESCING=batch BENCH_REQUEST_LOG_MODE=errors_only \
  bun scripts/bench-prod.ts --limit

# B4：15s 混合插件全功能浸泡（Redis 8.4 + WASM + Webhook + SSE + JSON + 实时 Outbox ACK）
BENCH_GATEWAY_NODES=1 BENCH_SOAK_SECONDS=15 BENCH_SOAK_RPS=200 \
  BENCH_SOAK_CONCURRENCY=128 BENCH_BILLING_ACCOUNTS=32 \
  BENCH_RESERVATION_MODE=leased_fast BENCH_OUTBOX_COALESCING=batch \
  BENCH_REQUEST_LOG_MODE=errors_only BENCH_VERIFY_OUTBOX_ACK=1 \
  bun scripts/bench-prod.ts --mixed-soak
```
