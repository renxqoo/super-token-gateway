# 0018 Ledger v5：分级准入、热路径写放大治理与热点钱包隔离

2026-12-20，在保持复式账本精确守恒与零越权超支底线的前提下，针对实测暴露的三大生产瓶颈升级 Gateway 与 Ledger 热路径。

## 背景与实测基线

在基线提交 `87867fb7`（Apple M6 12 核 / PostgreSQL 17 `fsync=on, synchronous_commit=on, full_page_writes=on` / 单节点无 Redis）实测暴露三个核心瓶颈：

1. **存储与 WAL 写放大严重**：1,000 钱包下每请求产生 **10,429–12,107 B WAL**，32 钱包下产生 **9,209–10,542 B WAL**。单笔正常推理同步写 7 张表（`inference_request_logs` 启动+终态两次同步落库、`billing_holds` 插入+更新及 13 个活跃索引、`billing_charges`、`billing_charge_settlement_bases`、`inference_attempt_diagnostics`、`ledger_entries`、逐笔重复 JSONB 的 `outbox_events`），且 PostgreSQL 未开启 `wal_compression`。
2. **极端热点钱包锁竞争**：`hold-acquisition.ts` 与 `transactional-holds.ts` 禁止携带 `Idempotency-Key` 的请求走租约快路径，导致所有幂等流量回落到 `wallets FOR UPDATE`；`lease-manager.ts` 缺少低水位后台预续租（双缓冲），租约耗尽瞬间产生惊群回落；`commit_leased_batch` 对同批内同钱包多租约强制回落慢路径。
3. **低并发延迟偏高**：32 并发下 P50 为 **32.70–32.86 ms**、P99 为 **71.92–86.96 ms**，源于 `MicroBatchQueue` 的 `"collect-bursts"` 模式在 `inflight === 0` 时仍等待 `waitMs`，叠加 `inference_request_logs` 前置同步写入与 `billing_holds` 同步预扣。

## 决定

### 1. PostgreSQL WAL 压缩与热表存储治理

- 本地服务、压测环境与生产部署模板启用 `wal_compression`（支持 `lz4` 时默认 `lz4`，无 `--with-lz4` 的源码构建自动回退 `pglz`），并在基准溯源中显式记录 `wal_compression`。
- 迁移 `0086_ledger_v5_hotpath.sql` 为高频原地更新表（`wallet_leases`、`supplier_leases`、`wallets`、`wallet_lots`、`supplier_cells`）设置 `fillfactor = 80` 以提高 HOT 更新比例；新增 `public.prune_ledger_hot_tables` 供 Worker/运维安全清理超出保留期的已终态 `billing_holds`（非复核、非未决供应商、非活跃幂等窗口）、所有消费者均已确认的 `outbox_events` 及过期请求日志。

### 2. 自适应零等待合批（Adaptive Group Commit）

- `MicroBatchQueue` 新增 `"adaptive"` 模式：当 `inflight === 0`（执行槽空闲）时通过微任务零等待立即派发；仅在 `inflight > 0`（上一批正在提交数据库）期间自然聚合后续到达的请求，并在前一批结束时立即派发新批次。保留既有 `"immediate"` 与 `"collect-bursts"` 语义供显式调用方使用。
- 预扣与结算热路径队列切换为 `"adaptive"`，消除低并发场景下的空闲定时器空等。

### 3. 热点钱包隔离：幂等租约化、双缓冲预续租、自适应租约额度与多租约快结算

- **幂等请求走租约快路径**：升级 `acquire_leased_holds` 接受 `p_idempotency_keys text[]`，利用 `billing_holds_idempotency_idx` 唯一索引以 `ON CONFLICT DO NOTHING` 写入；未冲突的新请求走租约免锁 `wallets FOR UPDATE`，冲突或重放键未入选返回后回落到既有事务重放/冲突路径，保持 100% 严格幂等语义。
- **积分钱包边界维持不变**：严格遵循 [ADR 0016](0016-service-points-billing.md)，`POINTS` 钱包仍不发放新租约，防止跨节点缓存付费批次掩盖新到账赠送批次。
- **双缓冲后台异步预续租**：`LeaseManager` 追踪每个活跃钱包/供应商租约的初始额度与消耗速率；当 `freeInMemory <= initialGrant * 35%` 或距到期小于续租阈值时，单飞后台协程以 `FOR NO KEY UPDATE NOWAIT` 捕获 `55P03` 异步向 PG 申请替换租约并无缝切换（配合按钱包/供应商维度的失效代次防止已退休租约被陈旧预续租回写），旧租约转入关闭队列自然排空，避免热钱包跌落租约悬崖。
- **自适应租约额度**：按近期消耗速率动态放大单次租约块大小（上限仍受 `available / 2` 与存储上界约束），大幅降低热点钱包触碰 `wallets` 主行的频率。
- **同钱包多租约快结算**：升级 `commit_leased_batch` 移除 `HAVING count(DISTINCT wallet_lease_id) > 1` 限制，按 `(wallet_id, wallet_lease_id, currency)` 汇总记账，避免多通道/换租约过渡期退化到慢路径。
- **入口租户亲和路由**：更新 [infra/Caddyfile](../../infra/Caddyfile) 多节点上游采用 `lb_policy header Authorization`（缺失回退 `least_conn`），降低跨节点行锁竞争。

### 4. 分级风险感知准入（`LEDGER_RESERVATION_MODE`）与异常物化

- 新增配置 `LEDGER_RESERVATION_MODE`（`strict` | `leased_fast`，默认 `strict` 保持向后兼容）及 `LEASED_FAST_MIN_HEADROOM_MULTIPLIER`（默认 `10`）。
- **`strict` 模式**：所有请求发送上游前写入 `billing_holds`，享受 WAL 压缩、幂等租约化、双缓冲预续租、自适应合批、合并 Outbox 与解耦日志带来的全部收益，强杀恢复契约不变。
- **`leased_fast` 模式**：仅在全部安全前提同时满足时启用内存租约预占（跳过上游派发前 `INSERT billing_holds` 与终态 `UPDATE billing_holds`）：
  1. 账户持有活跃本地 `wallet_lease` 与 `supplier_lease`，且 `wl.freeInMemory >= customerAtoms * headroomMultiplier`（低余额钱包自动降级回 `strict` 同步预扣防超支）；
  2. 非 `POINTS` 币种、无 `idempotency_key`、无显式价格快照、无需 `confirm_delivery`、非企业额度受限账户、API Key 无独立 `spend_limit_atoms`；
  3. 平台/账户/供应商当前无生效的 `inference_risk_limits` 策略（由快照/网关状态周期探测并在有策略时强制退回 `strict`，严禁绕过 `check_inference_risk` 触发器）。
- **正常终态结算**：调用 `public.commit_leased_fast_batch`，直接扣减 `wallet_leases` / `supplier_leases`，写入 `billing_charges`、`ledger_entries` 与 `outbox_events`，全程零 `billing_holds` 写入。
- **异常物化（Materialize-on-Exception）**：当 `leased_fast` 请求发生预派发前释放时，仅做 O(1) 内存归还（零 DB 写）；当发生 `switchSupplierAttempt`、`markUnknown`、`delivery_review`、`async_task`、`rememberProviderRequestId` 落盘或实际金额超过租约/预扣时，先在 PG 物化对应 `billing_holds` 行再执行状态推进。
- **崩溃安全与守恒**：因 `wallet_leases` 与 `supplier_leases` 已持久化在 PG，网关 `kill -9` 后 Worker 按 TTL 回收过期租约，归还未使用额度，`auditConservation().ok` 始终为 `true`；在途未落盘敞口严格以单节点活跃租约飞行额度为上界，并可通过供应商回执继续核账。
- **查询兼容**：`getRoutingCostReport` 与所有账单查询同时覆盖带 `billing_holds` 与无 `billing_holds` 的 `billing_charges`，不遗漏收入与供应商成本。

### 5. 合并 Outbox 批次事件（`OUTBOX_COALESCING_MODE`）

- 新增配置 `OUTBOX_COALESCING_MODE`（`per_event` | `batch`，默认 `per_event` 保持外部消费者兼容）。
- `batch` 模式下，`commit_leased_batch` 与 `commit_leased_fast_batch` 按 `outbox_shard(billing_account_id)` 将同批结算合并为每分片 1 条 `kind = 'billing.settled_batch'` 事件（载荷携带紧凑 `items[]`），消除逐笔重复索引写与外层元数据冗余。
- `apps/console-api/src/outbox-consumer.ts` 原生支持展开 `billing.settled_batch` 并幂等写入与 `billing.settled` 完全等价的 `usage_events`、`usage_daily_rollups` 与告警触发。

### 6. 请求日志与诊断分层（`REQUEST_LOG_MODE`）

- 新增配置 `REQUEST_LOG_MODE`（`sync` | `async` | `errors_only`，默认 `sync` 保持既有测试与强审计默认语义）：
  - `sync`：保留当前启动与终态同步落库。
  - `async`：跳过前置 `start` 写入，仅在终态异步批量写入 `inference_request_logs`（不保留派发前 `status IS NULL` 崩溃标记，但客户端实时断开取消仍补写 499 取消日志并按生命周期排空），从公开推理延迟热路径移除两次同步 PG 往返。
  - `errors_only`：仅在 HTTP >= 400、取消、故障切换、交付复核、核账或估算结算时写入 `inference_request_logs` 与 `inference_attempt_diagnostics`（SSE 异步错误日志纳入生命周期排空），并对标准实测（`observed`）快结算省略冗余默认 `billing_charge_settlement_bases` 行、改由 `billing_charges.observed_basis` 布尔位记录，查询与归档导出按该位精确回填 `{ customer: "observed", supplier: "observed", estimated_dimensions: [] }`。

## 取舍与未采纳方案

- **未采纳“纯内存攒账异步刷盘（类 new-api 批量模式）”**：停机或崩盘会直接丢账且破坏 `auditConservation()`，违背本项目的金融账本核心定位。
- **未采纳“移除 `billing_charges` 逐笔记录”**：商业客户明细对账、单笔退款与 `GET /v1/generation` 依赖逐笔 `billing_charges`；写放大通过省略正常路径 `billing_holds` 双写、压缩 WAL、合并 Outbox、解耦请求日志与归档清理解决。
- **未采纳“默认开启 `leased_fast` 替代 `strict`”**：保持 `strict` 默认确保现有金融强耐久验收零破坏，生产部署可通过显式环境档位启用全套 v5 高效档（`LEDGER_RESERVATION_MODE=leased_fast` + `OUTBOX_COALESCING_MODE=batch` + `REQUEST_LOG_MODE=errors_only`）。

## 角色权限与升级兼容

- `infra/postgres/roles.sql` 与迁移 `0086_ledger_v5_hotpath.sql` 同步授予 `stg_data` 对新版 `acquire_leased_holds`、`commit_leased_batch`、`commit_leased_fast_batch` 的 `EXECUTE` 权限，以及 `stg_worker` 对 `prune_ledger_hot_tables` 的 `EXECUTE` 权限。
- 生产升级先应用迁移 `2026122001` 与更新后的 `roles.sql`，再滚动发布 Console API（支持 `billing.settled_batch`），最后滚动发布 Gateway 与 Worker。
