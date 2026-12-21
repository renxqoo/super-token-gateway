# Ledger v5.1 商业级加固实施计划与硬性量化验收标准

## 1. 目标与分支策略

- **目标**：在 Ledger v5（PR #17，`refactor/ledger-hotpath-v5@0628a110`）基础上，同步推进 **存储/WAL 与单机吞吐** 和 **热点钱包/限额 Key/风控覆盖与商业级高并发浸泡验证** 两大主轴，直至达到可全面商用标准。
- **分支与隔离**：独立 git worktree，分支 `perf/ledger-v5-1-commercial`（基于 `refactor/ledger-hotpath-v5`），完成后提交独立 PR（base: `refactor/ledger-hotpath-v5`）。

## 2. 确定性量化验收标准（硬门禁）

所有基准均在同一台机器、独立隔离 PostgreSQL 17.9（`fsync=on`、`full_page_writes=on`、`synchronous_commit=on`、`wal_compression=lz4`）、真实构建产物 `dist/` 下实测，禁止估算、跳测或降级持久化参数：

| 维度                                      | 验收场景                                                                                                                                                                                              |                                                    v5 基线（`0628a110`） |                                                                                                                                                                                          v5.1 硬性验收阈值 | 正确性硬约束                                                                                   |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------------------------------------------------------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | ---------------------------------------------------------------------------------------------- |
| **A1. 低并发零回退**                      | 32w @ 32c（`leased_fast + batch + errors_only`）                                                                                                                                                      |                        P50 `4.48 ms` / P99 `8.74 ms` / WAL `3,511 B/req` |                                                                                                                                       **P50 `<= 4.50 ms`**，**P99 `<= 9.00 ms`**，**WAL `<= 2,800 B/req`** | `errors=0`, `conservation.ok=true`, `active_leases=0`                                          |
| **A2. 核心高并发 WAL & 单机吞吐**         | 32w @ 1024c，1 节点（`leased_fast + batch + errors_only`）                                                                                                                                            |                   `12,821 RPS`（剖析跑 `11,356 RPS`），WAL `1,379 B/req` |                                                                                                         **WAL `<= 1,100 B/req`**（较 v5 再降 `>= 20%`，较 `main` 降 `>= 88%`），**单节点 `>= 14,500 RPS`** | `errors=0`, `duplicates=0`, `conservation.ok=true`                                             |
| **A3. 双节点多核吞吐**                    | 32w @ 1024c，2 节点租户亲和（`leased_fast + batch + errors_only`）                                                                                                                                    |                          `17,289 RPS`，P99 `90.06 ms`，WAL `1,375 B/req` |                                                                                                                            **双节点 `>= 19,000 RPS`**，**WAL `<= 1,100 B/req`**，**租约命中率 `>= 99.5%`** | `errors=0`, `conservation.ok=true`, `active_leases=0`                                          |
| **A4. 千钱包扩散 WAL**                    | 1,000w @ 1024c，1 节点（`leased_fast + batch + errors_only`）                                                                                                                                         |                                WAL `2,722–2,955 B/req`，P99 `123–261 ms` |                                                                                                              **WAL `<= 2,250 B/req`**（较 v5 降 `>= 17%`，较 `main` 降 `>= 78%`），**租约命中率 `>= 97%`** | `errors=0`, `conservation.ok=true`, `active_leases=0`                                          |
| **B1. 限额 Key 热点商业场景（核心突破）** | 100w 全配 `spend_limit_atoms`（`DAILY`），25% 流量集中 2 热点 Key @ 512c（`leased_fast + batch + errors_only`）                                                                                       | 租约命中率 **`0%`**，`4,940 RPS`，P99 `175.5 ms`，WAL **`10,125 B/req`** |                                                                           **租约命中率 `>= 98%`**，**吞吐 `>= 11,500 RPS`（`>= 2.3x`）**，**P99 `<= 65 ms`（`-63%`）**，**WAL `<= 1,350 B/req`（`-86%`）** | `errors=0`, `api_keys.spent_atoms` 精确等于实扣总额, `conservation.ok=true`, `active_leases=0` |
| **B2. 严格模式热点 + 幂等**               | 100w，25% 集中 2 热点，每请求唯一 `Idempotency-Key` @ 512c（`strict + batch + errors_only`）                                                                                                          |                           `6,395 RPS`，P99 `106.1 ms`，WAL `5,259 B/req` |                                                                                                                                 **吞吐 `>= 7,000 RPS`**，**WAL `<= 4,900 B/req`**，**租约命中率 `>= 99%`** | `errors=0`, `duplicates=0`, `conservation.ok=true`                                             |
| **B3. 商业高并发仿真浸泡（Soak）**        | 2× Gateway + Worker + Redis 8.4 + 2× Mock，**2,048 并发**，真实上游延迟（`150 ms`），100 账户全限额 Key + 25% 2 热点钱包 + 唯一 `Idempotency-Key`（或常规商业流量）+ Outbox ACK 实时消费，持续 `60 s` |                                             无基线（新增商业级验收门禁） | **`errors = 0`**，**`lock_timeouts = 0`**，**`deadlocks = 0`**，**`duplicates = 0`**，**后半段 P99 / 前半段 P99 `<= 1.25x`（无尾延迟退化）**，**`outbox_backlog = 0`**，**`active_leases_after_idle = 0`** | `conservation.ok=true`，全部限额 Key 账实 100% 一致，全部 Outbox 批次按 v2 正确展开并 ACK      |
| **B4. 混合插件全功能浸泡**                | `--mixed-soak`（Redis + WASM + Webhook + SSE + JSON + Outbox ACK）                                                                                                                                    |                               `3,000/3,000` ok，P99 `26 ms`，backlog `0` |                                                                                                      **`errors = 0`**，**`exact_balances` 全 `0`**，**`outbox_backlog = 0`**，**`conservation.ok = true`** | 精确账单、插件审计、Outbox ACK 全过                                                            |
| **C. 全量工程质量门禁**                   | `bun run verify` + `bun run test:production` + 独立对抗性审查                                                                                                                                         |                                 2,147 pass / 0 fail，R7 `VERDICT: CLEAN` |                                                                                                  **全量 `bun run verify` exit 0**，**`test:production` `verified: true`**，**对抗性复审 `VERDICT: CLEAN`** | 零注释、零 `any`、单文件 `<= 800` 行、`openapi:check` 通过                                     |

## 3. 任务拆分与依赖图

```
T1 (Migration 0087 + SQL RPCs + Roles)
  ├──> T2 (api_key_leases 运行时生命周期 + 守恒 + 窗口/退款/崩溃测试)
  ├──> T3 (billing_charges primary_lot_id 还原 + Outbox v2 Console 消费者 + 归档/查询测试)
  └──> T4 (Gateway CPU 热点优化 + LEDGER_SETTLEMENT_LANES + bench-prod 商业限额/浸泡模式 + 文档同步)
         │
         ▼
R1..Rn (独立只读对抗性审查循环，直至 VERDICT: CLEAN)
         │
         ▼
Final Gate (bun run verify + bun run test:production + v5 vs v5.1 同机对照基准 + 商业浸泡报告 + 新 PR)
```

### T1：Migration `0087_ledger_v5_1_commercial.sql` 与数据库契约

- 新增 `public.api_key_leases` 表、约束与索引；为 `public.billing_holds` 新增 `api_key_lease_id` 及部分索引；为 `public.billing_charges` 新增 `primary_lot_id`（附互斥 CHECK 约束）与 `key_spend_counted`。
- 更新 `acquire_leased_holds`、`commit_leased_batch`、`commit_leased_fast_batch`、`open_settled_delivery_review`、`prune_ledger_hot_tables`：
  - 支持 `p_api_key_lease_ids` 参数（带默认 `NULL` 保持向后调用兼容），按严格锁序 `billing_holds row -> api_keys -> api_key_leases -> wallet_leases -> supplier_leases -> ... -> billing_holds RX` 校验与扣减。
  - `commit_leased_fast_batch` 对仅 `SHADOW` 风控规则放行，对任意 `ENFORCE` 规则在 `RX` 锁前后双重拒绝。
  - 单 lot 结算写 `primary_lot_id` + `lot_allocations = '[]'::jsonb`，按 `charge_id` 排序插入，批分录使用 `request_id = NULL`。
  - `p_coalesce_outbox = true` 时输出 `billing.settled_batch` version 2 字典压缩元组载荷。
- 同步 `packages/ledger/src/migrations/manifest.json`（含 SHA-256）、`packages/ledger/src/schema.ts`、`packages/ledger/src/database.ts`（`SCHEMA_VERSION = 2026122101`，后续由 `0088` 推进至 `2026122102`）、`infra/postgres/roles.sql`、`scripts/verify-production-checks.ts` 及迁移单测/集成测试。

### T2：`api_key_leases` 运行时管理、退款/窗口/重置协同与守恒审计

- 在 `packages/ledger/src/` 新增 `key-lease-closure.ts`（或拆分合理模块，严守单文件 `<= 800` 行）：
  - `ActiveApiKeyLease`、`LeaseManager` 集成（授予、内存预占、35% 阈值异步续租且不超过 `window_expires_at`、空闲/到期关闭、批量空闲关闭、`sweepExpiredLeases`、`releaseIdleLeases`）。
  - `transactional-holds.ts`：热限额 Key 授予 `api_key_leases`；高负载供应商（`hasSupplier`）下钱包首单即触发租约授予。
  - `hold-acquisition.ts`、`leased-fast.ts`、`settlement-dispatch.ts`、`settlement-leased.ts`、`settlement-leased-fast.ts`：完整接通 `api_key_lease_id`、`SHADOW`-only 风控检测、限额 Key 在 `leased_fast` 与 `strict` 租约中的无缝运行与回退。
  - `hold-transitions.ts`、`leases.ts`、`supplier-switch.ts`、`settlement-direct-state.ts`、`settlement-direct.ts`：支持从 `api_key_leases` 分离在途预扣并转入 `billing_holds.key_reserved_atoms`。
  - `key-spend.ts`、`catalog-admission.ts`、`wallet-operations.ts`：在 `upsertApiKey` / `resetApiKeySpend` / `moveApiKeySpendWindow` / `lockChargeContext` 遵循 `api_keys -> api_key_leases` 锁序刷写已用额并关闭/过期受影响租约；`getApiKeySpend` 实时纳入活跃 `api_key_leases` 已用额；`lockChargeContext` 与 `getApiKeySpend` 识别 `billing_charges.key_spend_counted`。
  - `conservation.ts`：增加 `api_key_leases` 全套资金守恒校验。
- 新增真实 PG 集成测试 `tests/integration/ledger-v5-1-key-leases.test.ts`：覆盖 `DAILY`/`MONTHLY`/`LIFETIME` 租约命中、限额耗尽精确 402、跨窗口滚动与崩溃回收、运行中 `upsertApiKey` 修改/取消限额、`resetApiKeySpend`、热租约期间退款/调账、`SHADOW` vs `ENFORCE` 风控切换、并发无死锁与守恒审计。

### T3：`primary_lot_id` 全链路还原与 Outbox v2 消费者

- 新增公共辅助函数还原 `billing_charges` 单 lot 分配，接入 `wallet-operations.ts`（退款展开并清零 `primary_lot_id`）、`conversation-delivery.ts`、`database.ts`（`exportLedgerArchive` 保持原 JSON 契约）、`queries.ts`（`getRequestBilling` / `listCharges`）及 `settlement-leased.ts` / `settlement-leased-fast.ts`。
- 升级 `apps/console-api/src/outbox-batch.ts` 同时支持 `billing.settled_batch` v1 与 v2 无损展开与严格校验；更新 `scripts/bench-prod-runtime.ts` `countAckedOutboxItems` 统计 v2 行数。
- 更新受影响的 v5 迁移测试并新增 `tests/integration/ledger-v5-1-compact-storage.test.ts` 与 `apps/console-api/src/__test__/outbox-batch-consumer.test.ts` v2 用例（含 v1/v2 等价性、畸形 v2 拒绝、部分退款与二次退款、归档导出验证、无预扣行交付复核）。

### T4：Gateway JS 热路径优化、可调 Lane、压测套件与文档同步

- `packages/ledger/src/settlement-pricing.ts` + `catalog-pricing.ts` + `apps/gateway/src/pricing.ts`：冻结价格 `rates` 并对 `priceDigest` 做 `WeakMap` 缓存。
- `apps/gateway/src/inference/provider-binding.ts`：`adaptiveRouteProfile` 增加 `WeakMap` 缓存。
- `packages/ledger/src/funds.ts`：`pgTextArray` 无正则快路径；模式感知默认 Lane（`strict` 默认 `4`、`leased_fast` 默认 `2`），支持通过 `LEDGER_SETTLEMENT_LANES=1|2|4` 显式覆盖。
- `apps/gateway/src/inference/telemetry.ts` + `ai.ts` + `failover-guards.ts`：只读字段访问避免 `structuredClone`。
- `scripts/bench-prod.ts` / `bench-prod-catalog.ts` / `bench-prod-runtime.ts` / `bench-prod-load.ts`：支持 `BENCH_KEY_SPEND_LIMIT_ATOMS`、`BENCH_KEY_SPEND_WINDOW`、商业浸泡前半段/后半段尾延迟稳定性统计，以及 `active_leases_after_idle` 纳入 `api_key_leases`。
- 同步 `docs/openapi.json`、`README.md`、`docs/architecture.md`、`docs/database.md`、`docs/funds-and-billing.md`、`docs/reliability-and-operations.md`。

### T5（追加）：`0088_billing_charges_monthly_partitioning.sql` — `billing_charges` 按月时间分区与 O(1) 冷月归档卸载

- 新增迁移 `0088_billing_charges_monthly_partitioning.sql`（`SCHEMA_VERSION = 2026122102`）：将 `public.billing_charges` 转换为 `PARTITION BY RANGE (created_at)` 按月分区表（各子分区本地维护 `PRIMARY KEY (id)` 与 `UNIQUE (request_id)`，每分区保持 5 个索引零冗余），解耦 `async_tasks_charge_id_fkey` 与 `billing_charge_settlement_bases_charge_id_fkey`，回填 `funding_operations.payload` 并重编译 `book_inference_risk()`，新增 `billing_charges_archived_months`，以 `enforce_billing_charges_uniqueness()` 共享/独占咨询锁与 `READ COMMITTED` 守卫保障零竞态跨月唯一性与热分区裁剪。
- 升级 `prepare_ledger_month(DATE)` 统一按父先子后与 `billing_charges -> ledger_entries` 顺序准备双表当月/下月分区；新增 `drop_archived_billing_charges_month(...)`（仅授权 `stg_control`）、`dropArchivedBillingChargesMonth(db, manifestPath)` 与 `stg-gateway archive drop <manifest.json>` CLI，支持经 SHA-256、数据库标识、服务端关账快照时间、7 项金额/行数汇总及全套业务守卫核验后的 O(1) 冷月分区卸载，并保持全部既有 v5.1 硬性验收阈值（A1–A4、B1–B4、C）零回退。
