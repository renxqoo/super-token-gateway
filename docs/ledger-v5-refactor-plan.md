# Ledger v5 热路径彻底重构方案与验收手册

- **隔离分支**：`refactor/ledger-hotpath-v5`（独立 git worktree），基于 `main@87867fb7`。
- **架构决策文档**：[ADR 0018](decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md)。
- **关联规范**：遵循仓库 `AGENTS.md`（禁止代码注释、严格无环模块边界、800 行后端文件上限、无 `any` / `@ts-ignore`、迁移校验和清单一致、方案与代码同变）。

---

## 1. 目标、现状基线与最终交付结果

### 1.1 实测现状基线（`main@87867fb7`，本地复测证据）

硬件与环境：Apple M4（10 核，16 GiB RAM，macOS arm64），Bun `1.5.0-canary.1`，PostgreSQL 17（`fsync=on, synchronous_commit=on, full_page_writes=on, wal_compression=off`），单网关 + 单 Worker + 双 Mock 上游。

| 基线场景（`main@87867fb7`）                   | 32c RPS / P50 / P99             | 512c RPS / P50 / P99                | 1024c RPS / P50 / P99                 |          WAL / 请求 | 资金守恒   |
| --------------------------------------------- | ------------------------------- | ----------------------------------- | ------------------------------------- | ------------------: | ---------- |
| 1,000 钱包（`bench-prod --limit --no-redis`） | 975.1 RPS / 32.70 ms / 86.96 ms | 3,422.5 RPS / 137.07 ms / 271.43 ms | 2,270.4 RPS / 363.55 ms / 1,497.67 ms | **10,429–12,107 B** | `ok: true` |
| 32 钱包（`bench-prod --limit --no-redis`）    | 940.8 RPS / 32.86 ms / 71.92 ms | 4,467.6 RPS / 111.18 ms / 203.29 ms | 4,195.4 RPS / 253.68 ms / 445.86 ms   |  **9,209–10,542 B** | `ok: true` |

此外，历史 10,000 并发 10 分钟验收（[ten-minute-2026-12-13.md](performance/ten-minute-2026-12-13.md)）中因请求全部携带 `Idempotency-Key`，100% 绕过租约回落 `wallets FOR UPDATE`，导致 2 个热点钱包出现 65 次 >1s 锁等待（最长 3.09 s）及结算 P99 退化至 5.69 s。

同时发现两项已有工程阻塞（纳入本次修复以保证基线/交付验证可复现）：

1. `scripts/build.ts` 在 Bun 1.5.0 下将 `process.env.NODE_ENV` 静态折叠为 `"production"`，导致 `dist/worker/main.js` 在本地 `verify-artifact` 与 `bench-prod` 强制触发 `assertServiceRole` 失败；需加 `define: { "process.env.NODE_ENV": "globalThis.process.env.NODE_ENV" }` 恢复运行时语义。
2. `scripts/bench-single.ts` 未对种子渠道执行验证激活流程（与 `bench-prod-catalog.ts` 漂移），导致基准全部 `503 no_route`。

### 1.2 完整实现内容与最终目标

本次彻底重构围绕 6 大支柱交付一套**向后兼容 `strict` 默认契约、同时提供可切换 `v5` 高效生产档位**的完整热路径架构：

1. **PG WAL 压缩、热表 `fillfactor=80` 与热表安全清理**
   - 自动探测并开启 `wal_compression`（`lz4` 优先，无支持则 `pglz`），纳入 `bench-prod.ts`、`native-services.ts`、`infra/docker-compose.yml` 与 `collectProvenance`。
   - 迁移 `0086_ledger_v5_hotpath.sql`（版本 `2026122001`）为 `wallet_leases`、`supplier_leases`、`wallets`、`wallet_lots`、`supplier_cells` 设置 `fillfactor = 80`，新增 `public.prune_ledger_hot_tables(...)` 安全清理函数及 `roles.sql` 权限。
2. **自适应零等待合批（`MicroBatchQueue` `"adaptive"` 模式）**
   - `inflight === 0` 时微任务立即提交（0 ms 空闲等待），仅在 `inflight > 0` 时自然聚合后续请求。
   - 预扣队列（`fastHoldQueues`、`retryBatches`、`wallet-batches`）与结算队列切换至 `"adaptive"`。
3. **热点钱包全链路隔离**
   - **幂等租约化**：`acquire_leased_holds` 与 `hold-acquisition.ts` / `transactional-holds.ts` 支持 `Idempotency-Key` 走 `wallet_leases` + `supplier_leases`（`ON CONFLICT DO NOTHING` 冲突回落事务重放/409），零 `wallets FOR UPDATE` 锁。`SERVICE_POINTS` 严格维持不发租约（遵循 ADR 0016）。
   - **双缓冲后台异步预续租**：`LeaseManager` 监测余额低水位（<= 35%）与 TTL 临界，后台单飞异步向 PG 申请替换租约并热切换，热钱包永不跌落直接锁。
   - **自适应租约块大小**：依据实时消耗速率动态扩展租约块（受 `available / 2` 与存储上界约束），减少 `wallets` 行锁频次。
   - **同钱包多租约快结算**：升级 `commit_leased_batch` 支持同批次内同一钱包多个租约直接快结算，消除慢路径悬崖。
   - **租户亲和反向代理模板**：更新 `infra/Caddyfile` 启用按 `Authorization` 请求头一致性路由。
4. **分级风险感知准入（`LEDGER_RESERVATION_MODE=strict|leased_fast`）与异常物化**
   - `leased_fast` 模式下，满足高水位安全余额（`freeInMemory >= customerAtoms * LEASED_FAST_MIN_HEADROOM_MULTIPLIER`，默认 10×）、无 `idempotency_key`、无企业/Key 限额、无 `confirm_delivery`、无活跃 `inference_risk_limits` 策略的请求，仅在 PG 已持久化的本地租约内做纯内存预占（0 PG 往返、0 `billing_holds` 写入）。
   - 正常终态调用 `public.commit_leased_fast_batch` 直接从租约结算并写入 `billing_charges` + 批汇总 `ledger_entries` + `outbox_events`（全程 0 `billing_holds` 写）。
   - 预派发前释放仅做 O(1) 内存归还；任何故障切换、未知终态、`delivery_review`、`async_task` 或超额结算均触发 **Materialize-on-Exception** 先在 PG 落盘 `billing_holds` 再推进状态。
   - `queries.ts`（含 `getRoutingCostReport`）与财务报表完整覆盖无 `billing_holds` 的 `billing_charges`。
5. **合并 Outbox 批次事件（`OUTBOX_COALESCING_MODE=per_event|batch`）与 Console 消费端同步升级**
   - `batch` 模式下 `commit_leased_batch` 与 `commit_leased_fast_batch` 按 Outbox 分片合并输出 `billing.settled_batch`（每分片 1 行而非 N 行），保留严格分片序。
   - `apps/console-api/src/outbox-consumer.ts` 原生解包 `billing.settled_batch`，产出与 `billing.settled` 逐字段一致的 `usage_events`、`usage_daily_rollups` 与告警。
6. **请求日志与诊断分层（`REQUEST_LOG_MODE=sync|async|errors_only`）**
   - `sync` 保持原行为；`async` 跳过前置 `start` 并异步批写终态日志；`errors_only` 在正常 200 实测请求上跳过 `inference_request_logs`、`inference_attempt_diagnostics` 与默认 `observed` 结算依据冗余写入，异常/估算/复核/切换路径完整落盘。

---

## 2. 服务端契约、数据归属与故障恢复矩阵

### 2.1 新增配置契约（环境变量与默认值）

| 环境变量                              | 允许值                             | 默认值      | 归属模块                          | 语义                                                         |
| ------------------------------------- | ---------------------------------- | ----------- | --------------------------------- | ------------------------------------------------------------ |
| `LEDGER_RESERVATION_MODE`             | `strict` \| `leased_fast`          | `strict`    | `apps/gateway`, `packages/ledger` | 控制高水位租约是否跳过前置 `billing_holds` 写入              |
| `LEASED_FAST_MIN_HEADROOM_MULTIPLIER` | 正整数（1–1000）                   | `10`        | `apps/gateway`, `packages/ledger` | `leased_fast` 准入最小余额水位倍数；不足自动降级 `strict`    |
| `OUTBOX_COALESCING_MODE`              | `per_event` \| `batch`             | `per_event` | `apps/gateway`, `packages/ledger` | 控制结算 Outbox 逐笔或按分片合批发布 `billing.settled_batch` |
| `REQUEST_LOG_MODE`                    | `sync` \| `async` \| `errors_only` | `sync`      | `apps/gateway`                    | 控制 `inference_request_logs` 与默认诊断写入时机与范围       |

### 2.2 状态机与失败窗口核对

| 失败窗口                                 | `strict` 行为                                          | `leased_fast` 行为                                                                 | 守恒保证                                                               |
| ---------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 预派发前取消 / 拒绝                      | 释放 PG `billing_holds`                                | O(1) 内存退还 `wl.freeInMemory` / `sl.freeInMemory`                                | `auditConservation().ok === true`                                      |
| 派发中上游失败切换渠道                   | PG `switchSupplierAttempt`                             | 先物化 `billing_holds` 再执行 `switchSupplierAttempt`                              | 客户唯一预扣，双侧尝试完整追踪                                         |
| 流中断 / 用量未知 / 交付争议             | PG `markUnknown`                                       | 先物化 `billing_holds` 再置 `UNKNOWN` / `delivery_review`                          | 进入既有 Worker 核账与人工复核                                         |
| 实际费用 > 预扣或超租约余额              | 回落直接结算（补扣/记债）                              | 先物化 `billing_holds` 再回落直接结算                                              | 绝不跳过欠款、冻结或超支约束                                           |
| 存在活跃 `inference_risk_limits`         | PG 触发器 `check_inference_risk` 强拦截                | 探测到活跃风控规则时强制降级为 `strict`                                            | 绝不绕过平台/账户/供应商成本红线                                       |
| Gateway `kill -9` 强杀                   | Worker 清扫过期 `billing_holds` 与租约                 | Worker 按 TTL 回收已持久化 `wallet_leases` / `supplier_leases`，未使用额度全额归还 | 排空后 `open_holds = 0`、`active_leases = 0`、`conservation.ok = true` |
| 并发重放同 `Idempotency-Key`             | 租约 `ON CONFLICT DO NOTHING` → 回落事务返回重放或 409 | 携带 `Idempotency-Key` 固定走租约持久化 `billing_holds`                            | 严格幂等、跨重启一致、且不锁 `wallets`                                 |
| Console 重复投递 `billing.settled_batch` | `usage_events(event_id)` 唯一去重                      | 解包后每条子项按各自 `event_id` 唯一去重并累加日汇总                               | 精确一次投影，与 `per_event` 结果完全等价                              |

### 2.3 全局无环锁序（严格保持不变）

`billing_holds` → `api_keys` → `wallet_leases` → `supplier_leases` → `wallets` → `wallet_lots` → `upstream_accounts` → `supplier_root_balances` → `supplier_cells`。

所有新增或修改的 SQL 过程（`acquire_leased_holds`、`commit_leased_batch`、`commit_leased_fast_batch`、后台预续租、清理函数）必须严格遵守该锁序；后台预续租采用独立的 `SELECT ... FOR NO KEY UPDATE NOWAIT` 并捕获 `55P03`（锁冲突立即放弃并进入冷却重试），永不与前台事务死锁。

---

## 3. 迁移矩阵与受影响模块审计

| 行为 / 模块                  | 当前状态（`87867fb7`）                                 | 目标状态（`refactor/ledger-hotpath-v5`）                                                       | 差异分类                              | 主要受影响文件                                                                                                                                                                                         |
| ---------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 构建脚本 `NODE_ENV`          | Bun 1.5.0 静态折叠为 `"production"`                    | `define` 保留运行时 `globalThis.process.env.NODE_ENV`                                          | 缺陷修复                              | `scripts/build.ts`                                                                                                                                                                                     |
| PG WAL 压缩与热表 fillfactor | `wal_compression` 未配置；默认 fillfactor=100          | 自动 `lz4`/`pglz`；热表 `fillfactor=80`；新增清理函数                                          | 性能优化                              | `0086_ledger_v5_hotpath.sql`, `manifest.json`, `infra/postgres/roles.sql`, `infra/docker-compose.yml`, `scripts/bench-prod.ts`, `scripts/native-services.ts`, `scripts/bench-http.ts`                  |
| 微批调度 `MicroBatchQueue`   | 预扣队列用 `"collect-bursts"` 导致空闲等待             | 新增 `"adaptive"` 模式，热路径切换 `"adaptive"`；保留原模式兼容                                | 性能优化                              | `packages/ledger/src/micro-batch.ts`, `hold-acquisition.ts`, `wallet-batches.ts`, `settlement-dispatch.ts`                                                                                             |
| 幂等预扣路径                 | `idempotency_key !== null` 绕过租约锁 `wallets`        | `acquire_leased_holds` 原生支持 `idempotency_key` 租约化 + 冲突回落                            | 性能优化（行为等价）                  | `0086_ledger_v5_hotpath.sql`, `hold-acquisition.ts`, `transactional-holds.ts`, `leases.ts`                                                                                                             |
| 租约续租与扩容               | 耗尽即淘汰跌落直接锁；固定块倍率                       | 低水位双缓冲异步预续租 + 自适应块扩容 + 多租约同批快结算                                       | 性能优化（行为等价）                  | `lease-manager.ts`, `leases.ts`, `transactional-holds.ts`, `settlement-leased.ts`, `0086_ledger_v5_hotpath.sql`                                                                                        |
| 分级预扣准入                 | 全部请求同步写 `billing_holds`                         | 新增 `LEDGER_RESERVATION_MODE=leased_fast` + 异常物化 + `commit_leased_fast_batch`             | 新增可选模式（默认 `strict` 等价）    | `hold-acquisition.ts`, `lease-manager.ts`, `hold-transitions.ts`, `settlement-dispatch.ts`, `settlement-leased.ts`, `engine.ts`, `queries.ts`, `apps/gateway/src/config.ts`, `apps/gateway/src/app.ts` |
| Outbox 发布与消费            | 逐笔大 JSON `billing.settled`                          | 新增 `OUTBOX_COALESCING_MODE=batch` 输出 `billing.settled_batch`；Console 解包                 | 新增可选模式（默认 `per_event` 等价） | `0086_ledger_v5_hotpath.sql`, `settlement-leased.ts`, `apps/console-api/src/outbox-consumer.ts`, `scripts/bench-prod.ts`                                                                               |
| 请求日志与诊断               | 每次请求前/后两次同步写 PG                             | 新增 `REQUEST_LOG_MODE=sync\|async\|errors_only`；`errors_only` 跳过正常请求冗余写             | 新增可选模式（默认 `sync` 等价）      | `apps/gateway/src/inference-request-log.ts`, `apps/gateway/src/config.ts`, `apps/gateway/src/app.ts`, `packages/ledger/src/settlement-leased.ts`, `charge-settlement-basis.ts`                         |
| 入口反向代理与压测脚本       | `Caddyfile` 仅 `least_conn`；`bench-single` 渠道未验证 | `Caddyfile` 租户亲和路由；`bench-single` 修复渠道验证；`bench-prod` 支持 v5 档位与热点幂等场景 | 运维与装置完善                        | `infra/Caddyfile`, `scripts/bench-single.ts`, `scripts/bench-prod.ts`, `scripts/bench-prod-load.ts`, 文档                                                                                              |

---

## 4. 全新上下文子代理任务编排图（Task Orchestrator）

所有实现任务均在独立 `refactor/ledger-hotpath-v5` 工作树中按依赖串行派发全新上下文子代理（无父会话历史继承），每步完成后由协调者核查 diff 与实跑测试后再推进下游。

| 编号   | 任务内容                                                                                                                                                                                                                                                                                                                                                                                             | 依赖            | 允许写入范围                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 验收命令与通过条件                                                                                                                                                            |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T1** | 修复 `scripts/build.ts` Bun 1.5 `NODE_ENV` 折叠、`scripts/bench-single.ts` 渠道验证、启用 PG `wal_compression`（`lz4`/`pglz` 自动探测）与 `provenance` 采集、升级 `MicroBatchQueue` `"adaptive"` 模式及测试                                                                                                                                                                                          | 基线完成        | `scripts/build.ts`, `scripts/bench-single.ts`, `scripts/bench-prod.ts`, `scripts/bench-http.ts`, `scripts/native-services.ts`, `infra/docker-compose.yml`, `packages/ledger/src/micro-batch.ts`, `packages/ledger/src/hold-acquisition.ts`, `packages/ledger/src/wallet-batches.ts`, `packages/ledger/src/settlement-dispatch.ts`, `packages/ledger/src/__test__/ledger-core.test.ts`                                                                                                                                                                                               | `bun run check && bun run lint && bun test packages/ledger/src/__test__/ledger-core.test.ts && bun run build && bun run test:artifact` 全绿                                   |
| **T2** | 数据库迁移 `0086_ledger_v5_hotpath.sql`（热表 `fillfactor=80`、新版 `acquire_leased_holds` 支持幂等键、新版 `commit_leased_batch` 支持同钱包多租约与 `p_coalesce_outbox`、新建 `commit_leased_fast_batch`、新建 `prune_ledger_hot_tables`）、更新 `manifest.json` 与 `infra/postgres/roles.sql`                                                                                                      | T1              | `packages/ledger/src/migrations/0086_ledger_v5_hotpath.sql`, `packages/ledger/src/migrations/manifest.json`, `infra/postgres/roles.sql`, `packages/ledger/src/database.ts`（如需）                                                                                                                                                                                                                                                                                                                                                                                                  | `bun test tests/unit/architecture.test.ts` + 迁移升级与角色权限集成测试全绿                                                                                                   |
| **T3** | 热点钱包隔离：幂等租约化（`hold-acquisition.ts`、`transactional-holds.ts`）、双缓冲异步预续租 + 自适应租约额度（`lease-manager.ts`、`leases.ts`）、同步 `settlement-leased.ts` 适配新版存储过程与多租约快结算 + 真实 PG 并发回归测试                                                                                                                                                                 | T2              | `packages/ledger/src/hold-acquisition.ts`, `packages/ledger/src/transactional-holds.ts`, `packages/ledger/src/lease-manager.ts`, `packages/ledger/src/leases.ts`, `packages/ledger/src/settlement-leased.ts`, `packages/ledger/src/types.ts`, `tests/integration/ledger-v5-hot-wallet.test.ts`                                                                                                                                                                                                                                                                                      | 新增热点幂等并发与预续租集成测试 + 既有 `ledger-v4.test.ts` / `ledger-wallet-isolation.test.ts` 全绿，零 `wallets` 阻塞退化                                                   |
| **T4** | 分级准入 `leased_fast` + 异常物化（`Materialize-on-Exception`）+ `inference_risk_limits` 安全降级 + `OUTBOX_COALESCING_MODE=batch` + `REQUEST_LOG_MODE`（`sync`/`async`/`errors_only`）+ `queries.ts` 兼容 + Gateway 配置与路由装配                                                                                                                                                                  | T3              | `packages/ledger/src/hold-acquisition.ts`, `packages/ledger/src/hold-transitions.ts`, `packages/ledger/src/settlement-dispatch.ts`, `packages/ledger/src/settlement-leased.ts`, `packages/ledger/src/lease-manager.ts`, `packages/ledger/src/engine.ts`, `packages/ledger/src/queries.ts`, `packages/ledger/src/charge-settlement-basis.ts`, `packages/ledger/src/types.ts`, `apps/gateway/src/config.ts`, `apps/gateway/src/app.ts`, `apps/gateway/src/inference-request-log.ts`, `apps/gateway/src/inference/accounting.ts`, `tests/integration/ledger-v5-tiered-netting.test.ts` | 新增 `leased_fast` 正常结算/释放/切换物化/`markUnknown` 物化/超额物化/风控规则自动降级/低水位降级/强杀租约回收/`getRoutingCostReport` 与 `billing.settled_batch` 集成测试全绿 |
| **T5** | Console API Outbox 消费者支持 `billing.settled_batch` 展开与幂等投影、Worker 清理接线与 `infra/Caddyfile` 租户亲和配置、基准脚本 `bench-prod.ts` 支持 v5 档位与热点幂等压测、同步更新项目核心文档（`README.md`、`funds-and-billing.md`、`architecture.md`、`database.md`、`reliability-and-operations.md`、`docs/decisions/0011-production-operations.md`、`docs/performance/capacity-contract.md`） | T4              | `apps/console-api/src/outbox-consumer.ts`, `apps/console-api/src/__test__/*`, `apps/worker/src/runner.ts`, `infra/Caddyfile`, `scripts/bench-prod.ts`, `scripts/bench-prod-load.ts`, 文档文件                                                                                                                                                                                                                                                                                                                                                                                       | Console 单测/集成测试 + `bun run openapi:check` + `bun run check && bun run lint && bun run fmt:check` 全绿                                                                   |
| **R1** | 独立只读对抗性代码审查子代理：逐项核查锁序、守恒不变量、`inference_risk_limits` 绕过风险、`SERVICE_POINTS` 边界、强杀恢复、SQL 注入与角色最小权限、无注释/800 行规则、测试有效性                                                                                                                                                                                                                     | T5              | 只读（不修改任何代码）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 输出按严重度分级的审查发现；所有 High/Medium 问题派发全新修复代理 **T6** 解决并复核                                                                                           |
| **V1** | 最终全量门禁与同口径前后对比基准验收                                                                                                                                                                                                                                                                                                                                                                 | R1（及必要 T6） | 仅写入性能验收报告 `docs/performance/ledger-v5-verification-2026-12-20.md`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `bun run verify` 退出码 0 + 下节全部定量验收标准达标                                                                                                                          |

---

## 5. 确定的可验证验收标准（Acceptance Criteria）

### 5.1 正确性与零回归门禁（必须全部通过）

1. **全量项目门禁通过**：在仓库根目录执行 `bun run verify`（含 `check`、`lint`、`fmt:check`、`openapi:check`、`test`、`test:integration`、`build`、`test:artifact`、`test:durability`），退出码必须为 `0`，零 skip、零弱化既有断言。
2. **账务守恒绝对成立**：所有新旧集成测试、故障切换/强杀恢复及所有基准压测结束后，`auditConservation()` 必须满足：`ok === true`、`unbalanced_journals === 0`、`broken_lots === 0`、`wallet_mismatches === 0`、`reservation_mismatches === 0`、`customer_ledger_mismatches === 0`、`supplier_ledger_mismatches === 0`、`open_holds === 0`、`unknown_holds === 0`、`duplicate_request_charges === 0`、`active_leases_after_idle === 0`。
3. **关键业务边界回归证明**（独立真实 PG 集成测试覆盖）：
   - `leased_fast` 正常结算全程不产生 `billing_holds` 行，且 `billing_charges`、`ledger_entries`、`outbox_events` 与 `getRoutingCostReport` 精确一致；
   - `leased_fast` 余额低于 `LEASED_FAST_MIN_HEADROOM_MULTIPLIER` 时自动降级 `strict` 预扣，零超支；
   - 配置任意 `ENFORCE` 级别 `inference_risk_limits` 时，`leased_fast` 自动降级 `strict` 并触发 `503 risk_budget_exhausted`，绝不绕过；
   - `leased_fast` 触发 `switchSupplierAttempt` / `markUnknown` / `delivery_review` / 超额扣款时准确物化 `billing_holds` 并按原状态机收敛；
   - `leased_fast` 模拟网关崩溃未结算时，过期租约被 Worker 回收，余额守恒归零；
   - 携带 `Idempotency-Key` 的高并发请求通过 `wallet_leases` 正常执行，重复同指纹重放返回原结果、异指纹返回 `409 idempotency_conflict`，且不触发 `wallets` 排他锁阻塞；
   - `SERVICE_POINTS` 钱包仍不发放新租约，新入账 `GRANT` 积分立即优先消费；
   - `OUTBOX_COALESCING_MODE=batch` 产生的 `billing.settled_batch` 经 Console `ingestOutboxEvents` 消费与重复投递后，生成的 `usage_events` 与 `usage_daily_rollups` 与 `per_event` 模式完全一致；
   - `prune_ledger_hot_tables` 仅删除超过保留期且无未决核账/无未确认消费者的行，绝不删仍在使用的幂等记录、未决尝试或未 ACK 的 Outbox 事件。

### 5.2 性能定量验收门槛（同机、同 PG 17 全耐久 `fsync/full_page_writes/sync_commit=on`、同 `bench-prod` 对比基线 `87867fb7`）

| 验收维度                                                        | `main@87867fb7` 实测基线        | v5 验收门槛（必须达到）                                                               | 测量命令口径                                                                                               |
| --------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **WAL 写放大（32 钱包 @ 1024c，v5 档位）**                      | **9,209 B/req**                 | **<= 2,500 B/req**（降幅 **>= 72%**）                                                 | `bench-prod --limit --no-redis`（`wal_compression=lz4`, `leased_fast`, `batch` outbox, `errors_only` log） |
| **WAL 写放大（1,000 钱包 @ 1024c，v5 档位）**                   | **10,429 B/req**                | **<= 3,000 B/req**（降幅 **>= 71%**）                                                 | 同上，1,000 钱包                                                                                           |
| **WAL 写放大（`strict` 默认模式 + WAL 压缩 + `batch` outbox）** | **9,209–12,107 B/req**          | 相对同配置基线降幅 **>= 45%**                                                         | 同上，`strict` 模式下对照                                                                                  |
| **低并发延迟（32 钱包 @ 32c，v5 档位）**                        | **P50 32.86 ms / P99 71.92 ms** | **P50 <= 6.0 ms / P99 <= 15.0 ms**（降幅 **>= 75%**）                                 | `bench-prod --limit --no-redis`，32c                                                                       |
| **单节点吞吐（32 钱包 @ 1024c，v5 档位）**                      | **4,195.4 RPS**                 | **>= 18,000 RPS**（提升 **>= 4.2×**，0 错误）                                         | `bench-prod --limit --no-redis`，1024c                                                                     |
| **单节点吞吐（1,000 钱包 @ 1024c，v5 档位）**                   | **2,270.4 RPS**                 | **>= 12,000 RPS**（提升 **>= 5.2×**，0 错误）                                         | `bench-prod --limit --no-redis`，1024c                                                                     |
| **热点钱包 + 幂等键并发压测（2 个热点钱包承接高频并发）**       | 基线 100% 绕过租约锁 `wallets`  | **0 错误、0 锁超时、0 死锁**，租约快路径命中率 **>= 95%**，资金守恒 `ok: true`        | 专用热点幂等压测验证                                                                                       |
| **Console Outbox ACK 端到端闭环（`batch` 模式）**               | N/A                             | 全部结算事件（展开后计数）被确认，`backlog_after_drain = 0`，`conservation.ok = true` | `bench-prod --mixed-soak` + `BENCH_VERIFY_OUTBOX_ACK=1`                                                    |

---

## 6. 零上下文工单交接草稿（Local Issue Draft，未对外发布）

> 说明：本次未获对外发布 GitHub Issue 授权，以下为可直接交接的标准 Issue 草稿，未执行外部创建操作。

- **标题**：`[Architecture/Perf] Ledger v5: Tiered Risk-Aware Admission, WAL Compression, Coalesced Outbox & Hot-Wallet Lease Isolation`
- **类型**：`tech-debt` / `feature`
- **证据档位**：档 2（已在 `main@87867fb7` 本机复现并采集完整数据）
- **问题描述**：当前热路径每笔推理同步写 7 张表（含 `inference_request_logs` 双次同步写、`billing_holds` 13 索引双写、逐笔重复 JSONB Outbox），未开启 `wal_compression`，产生 9.2–12.1 KiB WAL/请求；携带 `Idempotency-Key` 的请求完全绕过 `wallet_leases` 导致热点钱包严重锁竞争；`MicroBatchQueue` `"collect-bursts"` 导致 32c P50 高达 32.8 ms。
- **验收标准**：见本文 §5.1 与 §5.2，交付结果见 `refactor/ledger-hotpath-v5` 分支与 `docs/performance/ledger-v5-verification-2026-12-20.md`。
