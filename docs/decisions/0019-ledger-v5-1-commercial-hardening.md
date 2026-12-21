# ADR 0019: Ledger v5.1 商业级加固 — 限额 Key 租约化、存储瘦身与单机高吞吐收敛

## 状态

已验收实施完成（基于 ADR 0018 / `refactor/ledger-hotpath-v5` 演进，新分支 `perf/ledger-v5-1-commercial`，独立 PR）。

## 背景与实测基线

Ledger v5（ADR 0018，提交 `0628a110`）通过热钱包租约延迟扣减（`wallet_leases` / `supplier_leases`）、`leased_fast` 零预扣行分级入账、`billing.settled_batch` Outbox 合并和 `errors_only` 诊断日志，已将 32 钱包 1,024 并发场景的 WAL 降至 `1,379 B/req`（较 `main` 下降 84.8%），单节点吞吐提升至 `12,821 RPS`，双节点租约命中率达 `99.69%`。

然而，对 `0628a110` 进行隔离 PostgreSQL 17.9（`fsync=on, full_page_writes=on, synchronous_commit=on, wal_compression=lz4`）表级 WAL 剖析、Bun `--cpu-prof-md` 采样和商业化场景实测后，暴露出四个直接影响全面商用的瓶颈：

1. **带支出限额的 API Key 完全绕过租约与 `leased_fast`（商业化第一大短板）**：
   - 商业租户几乎普遍为 API Key 配置 `DAILY` / `MONTHLY` / `LIFETIME` 支出限额（`spend_limit_atoms IS NOT NULL`）。
   - v5 中 `acquire_leased_holds` 与 `commit_leased_fast_batch` 遇到 `spend_limit_atoms IS NOT NULL` 直接强制退回事务型直连预扣与直连结算。
   - 实测 100 账户全限额 Key、25% 流量集中在 2 个热点 Key、512 并发场景下：**租约命中率 `0%`**，吞吐塌缩至 **`4,939.8 RPS`**，P99 升至 **`175.53 ms`**，WAL 暴涨至 **`10,125 B/req`**（是无限制租约模式的 7.3 倍）。
2. **`billing_charges` 单 lot JSONB 冗余与 `outbox_events` v1 载荷跨过 TOAST 阈值**：
   - `billing_charges` 平均单行 `569.0 B`，其中 `lot_allocations` JSONB 占 `109.0 B/行`（单 lot 未退款结算重复序列化 `lot_id`、`amount_atoms` 和 `"refunded_atoms":"0"`）。
   - `outbox_events` 的 `billing.settled_batch` v1 载荷平均 `2,465–3,064 B/行`，在 PostgreSQL 中跨过 2 KiB TOAST 阈值，反复重复 18 个 JSON 键名以及同分片内的账户、Key、渠道、模型、币种和余额字符串，额外产生 TOAST 堆与索引 WAL。
3. **千钱包规模下 `ledger_entries` 索引放大与冷启动直连占比偏高**：
   - 1,000 钱包 1,024 并发实测 WAL 为 `2,955 B/req`（32 钱包为 `1,377 B/req`）。
   - `pg_waldump` 与表增量剖析显示：批次内单钱包仅 1 笔请求时，v5 将 `single_req_id` 写入 `ledger_entries.request_id`，导致每笔多写 2 条 `ledger_entries_request_idx` B-tree 索引记录；同时高负载下每个新钱包仍需经历 2 笔全量直连预扣/结算才授予租约（1,000 钱包即 2,000 笔直连请求）。
4. **Gateway JS 热路径存在可消除的 CPU 热点与仅 `SHADOW` 风控规则过度降级**：
   - `--cpu-prof-md` 采样显示 `priceDigest`（`canonical` + `sha256Hex`）在每笔请求的预扣与结算阶段共执行 4 次，占 Gateway 总 CPU 的 **~15.7%**；`adaptiveRouteProfile` 每请求重复做两次 `canonical` + SHA-256；`attemptSnapshot` 在只读字段查询和正常请求上触发 `structuredClone`（~1.1% CPU）；`pgTextArray` 对纯 UUID/数字字符串逐项执行正则替换（~1.1% CPU）。
   - 当 `inference_risk_limits` 仅配置观测型 `SHADOW` 规则、无任何 `ENFORCE` 规则时，v5 仍禁用 `leased_fast`，使仅开启风险审计的商业集群无法享受免预扣行低 WAL 路径。

## 架构决策

### 决策 1：持久化 `api_key_leases`（商业限额 Key 租约化）

为配置了 `spend_limit_atoms IS NOT NULL` 的热 API Key 引入与 `wallet_leases` / `supplier_leases` 对称的持久化租约表 `public.api_key_leases`：

- **表结构与约束**：
  - `public.api_key_leases (id PK, node_id, api_key_id FK, billing_account_id FK, spend_limit_window, window_start, window_expires_at, remaining_atoms, spent_atoms, state, expires_at, created_at, updated_at)`。
  - `public.billing_holds` 新增可空列 `api_key_lease_id uuid`（与 `wallet_lease_id`、`supplier_lease_id` 一致不建外键约束，避免清理 `api_key_leases` 时全表扫描及热路径 RI 触发开销）及对应部分索引。
  - `public.billing_charges` 新增 `key_spend_counted boolean NOT NULL DEFAULT false`，用于无预扣行（`leased_fast`）结算后精确记录“该笔费用是否计入过 Key 支出窗口”，确保 ADR 0009 规则 8（取消限额后的消费查询、退款、调账）在零 `billing_holds` 下仍按毫秒级窗口精确成立。
- **全局无死锁锁序（严格偏序）**：
  1. `billing_holds` 行锁（按 `request_id` 升序）
  2. `api_keys` 行锁（按 `id` 升序）
  3. 零 WAL 咨询锁 `pg_advisory_xact_lock(88421007, hashtext(api_key_id::text))`（`upsertApiKey` / `resetApiKeySpendWithEpoch` 持独占锁；`commit_leased_fast_batch` 对无租约 Key 持共享锁，替代 `api_keys FOR SHARE` 消除 `Heap/LOCK` WAL）
  4. 租约咨询锁 `88421006`（`api_key_leases`）→ `88421004`（`wallet_leases`）→ `88421005`（`supplier_leases`）（均按 slot 升序，由 `acquire_leased_holds`、`commit_leased_batch` 与 `commit_leased_fast_batch` 统一按序获取）
  5. `api_key_leases` → `wallet_leases` → `supplier_leases`（在 `READ COMMITTED` 隔离级别守卫与上述独占咨询锁 `88421007`/`88421006`/`88421004`/`88421005` 按 `(tier, slot)` 单语句有序持锁下，结算 RPC 先以普通只读 `SELECT` 采集租约 `ctid` 与扣减前余量并完成全部写前校验，校验不通过零写入直接返回 `fast: false`；通过后在单一最终 CTE 内按 `WHERE l.ctid = req.ctid AND l.id = req.id` 执行 `Tid Scan` 直接更新租约并落库，零子事务、零租约行 `Heap/LOCK` WAL）
  6. `wallets` → `wallet_lots` → `upstream_accounts` → `supplier_root_balances` → `supplier_cells`
  7. `LOCK TABLE public.billing_holds IN ROW EXCLUSIVE MODE`（表级锁严格置后，随后复查 `ENFORCE` 风控规则）
  8. `billing_charges` 表/分区写（全部写入路径统一先于 `ledger_entries`；直连结算如需执行 `isolateSupplierAccounts` 或 `returnClosedEnterpriseAllocations` 提前完成，`creditWallet`/`adjustWallet`/`refundCharge`/`adjustCharge`/`resolveSupplierAttemptInTx` 与 `settlement-direct-state` 均遵循 `billing_charges -> ledger_entries` 严格偏序），`enforce_billing_charges_uniqueness` 校验 `READ COMMITTED` 隔离级别并按 `(88421008, 0) -> (88421008, YYYYMM 降序)` 偏序获取共享/独占咨询锁
  9. `ledger_entries` 插入（`ins_le`）→ `outbox_events` 插入（`81442591`）；`prepare_ledger_month(DATE)` 亦严格遵循 `88421009 -> billing_charges（父先子后）-> ledger_entries（父先子后）` 同序
  - **关键防死锁约束**：
    - `closeApiKeyLease` / `closeIdleApiKeyLeaseBatch` 必须先锁 `api_keys (FOR NO KEY UPDATE)`，再锁 `api_key_leases (FOR UPDATE)`，再对关联在途预扣使用 `billing_holds (FOR NO KEY UPDATE NOWAIT)`（与 `closeWalletLease` 一致）。
    - `upsertApiKey`、`resetApiKeySpend`、`moveApiKeySpendWindow` 在锁 `api_keys (FOR UPDATE)` 后锁该 Key 的所有 `ACTIVE` `api_key_leases (ORDER BY id FOR UPDATE)`：先将 `spent_atoms` 归并回 `api_keys`（按 `lease.window_start` 归属窗口），对无在途预扣的租约直接关闭并返还 `remaining_atoms`；对仍有在途预扣的租约将 `expires_at` 立即压低至 `LEAST(expires_at, clock_timestamp())`，无需锁 `billing_holds`，既阻止任何新热路径继续使用旧租约，又保持 100% 无死锁。
    - `lockChargeContext`（退款与调账）在锁 `api_keys (FOR NO KEY UPDATE)` 后立即将活跃 `api_key_leases.spent_atoms` 刷回 `api_keys`（与 `flushActiveWalletLeaseSpendTx` 对称），避免在租约未关闭前退款导致 `spent_atoms` 过早钳位归零。
- **窗口滚动铁律**：
  - 授予与续期 `api_key_leases` 时，`window_expires_at` 设为当前窗口下界（`DAILY` 为下一 UTC 零点，`MONTHLY` 与 `LIFETIME` 均为下月 UTC 1 日零点，防止 `LIFETIME` 租约跨自然月污染月度累计），`window_start` 取 `max(spend_window_start, monthly_window_start, lifetime_window_start)`，且 `expires_at <= LEAST(now + ttl, window_expires_at)`。
  - 若距离 `window_expires_at` 不足 2 秒，不授予新租约、不续期，自动平滑回退事务路径完成跨日/跨月翻转。
  - 即使节点崩溃跨日或跨月后由 Worker 回收过期租约，`closeApiKeyLease` 按 `lease.window_start` 调用 `countKeySpend`，已过期的 `DAILY` / `MONTHLY` 窗口不会被误加，而未过期窗口（如 `MONTHLY` / `LIFETIME`）仍精确累计。
- **守恒审计与实时查询**：
  - `auditConservation` 严格校验：`api_keys.reserved_atoms = SUM(直连未绑定租约的 open_holds.key_reserved_atoms) + SUM(ACTIVE api_key_leases.remaining_atoms + spent_atoms)`；已关闭 `api_key_leases` 余额与已用必须归零；绑定 `api_key_lease_id` 的在途预扣总额不得超过 `remaining_atoms` 且 `key_reserved_atoms = 0`。
  - `getApiKeySpend` 在单一 `REPEATABLE READ READ ONLY` 快照事务内实时合并活跃 `api_key_leases` 的当前窗口已用金额（类似 `leaseAdjustedWallet`），保证 `/v1/key` 与内部账务查询无延迟漂移且无撕裂读；`PUT /internal/v1/api-keys` 与 `POST /internal/v1/api-keys/:keyId/reset-spend` 同步失效本地并推进 `config_epoch` 广播全集群失效内存中的 `api_key_leases`。

### 决策 2：`billing_charges` 按月时间分区（`0088`）、单 lot 紧凑存储（`primary_lot_id`）与索引写放大收敛

- **按月时间分区与 O(1) 冷月归档卸载（Migration `0088_billing_charges_monthly_partitioning.sql`，`SCHEMA_VERSION = 2026122102`）**：
  - 将 `public.billing_charges` 重建为与 `public.ledger_entries` 对称的 `PARTITION BY RANGE (created_at)` 按月分区表；每个子分区（含 `billing_charges_default` 与全部 `billing_charges_YYYYMM`）本地维护单列 `PRIMARY KEY (id)`（保持 16 B 键宽零额外主键 WAL 膨胀，且硬件级串行化同月同 `id` 并发写入）与本地 `UNIQUE INDEX <part>_request_id_key (request_id)`，连同 3 个继承父索引每分区仍为 **5 个索引**（零冗余父级 `request_id` 索引），并在升级时无缝迁移历史数据、回填客户 `funding_operations.payload` 中的 `billing_account_id`/`wallet_id`/`charge_id`（确保冷月卸载后跨月退款与调账查询不断裂）、重编译 `book_inference_risk()` 避免长连接复合类型缓存失效，以及自动预建历史月份和当前/下月 UTC 分区。
  - 解除阻塞 O(1) `DETACH PARTITION` 的两处子表单列外键（`async_tasks_charge_id_fkey` 与 `billing_charge_settlement_bases_charge_id_fkey`）；为 `billing_charge_settlement_bases` 增加 `created_at timestamptz NOT NULL DEFAULT now()`（升级时按 `billing_charges.created_at` 回填）及索引 `billing_charge_settlement_bases_created_idx`，并新增 `billing_charges_archived_months` 登记已卸载月份以阻断历史 `inference_risk_limits.cost_since` 回溯并配合 `prune_ledger_hot_tables` 安全清理已卸载月份的旧预扣。
  - **严格无竞态且跳过热分区的全局唯一性保障**：语句级触发器 `enforce_billing_charges_uniqueness()`（`AFTER INSERT` / `AFTER UPDATE`）强制 `READ COMMITTED` 隔离级别（`25001`），非键 `UPDATE` 经 `EXCEPT ALL` 零改动即早退；常规当月单月 `INSERT` 仅取 2 个无竞争共享锁 `(88421008, 0)` + `(88421008, YYYYMM)`（月切换首 15 分钟内仅当 `pg_locks` 中仍存在上月共享锁时才取事务级 `pg_advisory_xact_lock(88421008, prev_YYYYMM)` 排空，零会话级锁泄漏且上月事务结束后立即恢复全并行），跨月/非当月/多月 `INSERT` 与改键 `UPDATE` 取独占锁 `(88421008, 0)` 彻底杜绝非对称竞态；单月 `INSERT` 借由本地 `PRIMARY KEY (id)` 与 `UNIQUE (request_id)` 完全跳过当前热分区，仅按 `created_at < v_min_month` / `created_at >= v_next_month` 探测其余在线分区（推荐运维仅在线保留近期数月、定期通过 `archive drop` 卸载历史冷月以保持探测常数阶）。
  - **父先子后死锁安全维护与全量核验 O(1) 卸载**：
    - `public.prepare_ledger_month(DATE)` 统一按 `88421009 -> billing_charges -> ledger_entries` 且严格父先子后锁序（预建下月先锁父表 `SHARE UPDATE EXCLUSIVE` 再短暂锁 `*_default` `ACCESS EXCLUSIVE` 以防与 `ANALYZE`/Autovacuum 死锁；补建当月锁父表 `ACCESS EXCLUSIVE`），注意因唯一性触发器需探测 `billing_charges_default`，预建下月 `ATTACH PARTITION` 期间对热月插入有亚毫秒级短暂串行。
    - 新增 `public.drop_archived_billing_charges_month(...)`（`SECURITY DEFINER`，仅授权 `stg_control`），强制过去 UTC 月份且越过 60 秒关账宽限期（`P0422`）、校验 `current_database()` 与服务端快照 `exported_at`；按 `88421009 -> billing_charges ACCESS EXCLUSIVE` 直接加锁（消除父弱子强升级死锁，且 `initialize_inference_risk()` 同步持 `SHARED(88421009)` 消除新建风控规则 TOCTOU 竞态），完成全部索引守卫校验（未结清欠款、覆盖该月的活跃 `inference_risk_limits`、依赖该月未计数账单的无限额 `LIFETIME` Key、未决/冲突/待交付确认/未结交付复核/供应商未知的 `billing_holds`、待处理/复核中的对账回执与轮询、活跃或待人工退款的 `async_tasks`）、与已验签归档 `charges` 文件的 7 项独立精确汇总核对（行数与 6 项金额总和，杜绝使用变更前旧清单卸载）及精确删除匹配 `billing_charge_settlement_bases`，随后执行 O(1) `DETACH PARTITION + DROP TABLE` 卸载冷分区并写入 `billing_charges_archived_months`（同时保留 `ledger_entries` 全量复式分录确保 `auditConservation` 恒为 `ok: true`；推荐在低峰维护窗执行 `archive drop`）。
    - 配套 `dropArchivedBillingChargesMonth(db, manifestPath)`（独立事务内先执行 `SET LOCAL statement_timeout = '15min'` 再调用 RPC，避免受 8 秒 OLTP 默认语句超时中断；先经 `verifyLedgerArchive` 校验 SHA-256 与行数，再流式汇总验证后的 `charges-*.ndjson.gz` 金额）与 CLI `stg-gateway archive drop <manifest.json>`（亦支持 `bun run db:archive drop <manifest.json>`）。
- **`primary_lot_id` 紧凑编码**：
  - `public.billing_charges` 新增 `primary_lot_id uuid` 列及约束 `CHECK (primary_lot_id IS NULL OR lot_allocations = '[]'::jsonb)`。
  - 在 `commit_leased_batch`、`commit_leased_fast_batch` 及单 lot 未退款租约结算中，将单一资金 lot 写入 `primary_lot_id`（16 B），`lot_allocations` 保持 `'[]'::jsonb`（8 B），每笔消除 ~85–90 B 堆与 WAL。
  - 所有读取方（`refundChargeInTransaction`、`conversation-delivery.ts`、`open_settled_delivery_review`、`exportLedgerArchive`、`queries.ts`）统一通过公共还原逻辑在读取时透明还原为标准 `[{ lot_id, amount_atoms: funded_atoms, refunded_atoms: "0" }]`；发生部分/全额退款时写回展开后的 `lot_allocations` 并将 `primary_lot_id` 置 `NULL`。对外 HTTP API 与归档 NDJSON 契约 100% 不变。
- **批量插入顺序与 `ledger_entries` 索引瘦身**：
  - `commit_leased_batch` 与 `commit_leased_fast_batch` 插入 `billing_charges` 时按 `charge_id`（单调 UUIDv7）升序插入，减少主键 B-tree 中间页分裂。
  - 租约批量提交（`commit_leased_batch` 与 `commit_leased_fast_batch`）中，Customer 与 Supplier 汇总分录统一使用批凭证格式（`request_id = NULL`，Customer `reference = 'settle_batch'`，Supplier SQL 快路径 `reference = 'supplier_cost_batch:'`，TS 多 lot 回退路径 `reference = 'supplier_cost_batch:' || journal_id`），彻底避免千钱包场景下 1 笔/钱包的批次写入 `ledger_entries_request_idx`；`getRequestBilling` 与 `inference_risk_exposure` 均通过 `customer_journal_id` / `supplier_journal_id` 精确关联，双式分录仍实时原子落库。
  - 删除冗余索引 `billing_charges_api_key_created_idx`：`getApiKeySpend` 与 `listCharges({ api_key_id })` 通过不可变的 `billing_account_id` 走 `billing_charges_billing_account_created_idx (billing_account_id, created_at)`，每笔结算再消除一条索引 WAL；并将 `billing_charges_supplier_journal_idx` 由 B-tree 替换为部分 `BRIN` 索引（`pages_per_range = 16, autosummarize = on`），SQL RPC 与全部 TypeScript 结算/核账路径（`settlement-direct.ts`、`settlement-leased.ts`、`supplier-attempt-resolution.ts`）统一生成单调 RFC 9562 UUIDv7 `supplier_journal_id`，保持 BRIN 块区间单调性与低索引 WAL 写放大。
  - 当同 lane 供应商已进入高负载（`leases.hasSupplier(acctCurKey, lane)` 为真）且钱包可用余额满足 `LEASE_MIN_MULTIPLIER` 时，钱包首次直连请求即触发租约授予，将千钱包冷启动直连占比减半。

### 决策 3：紧凑 Outbox v2 编码（`billing.settled_batch` v2）

- 在 `commit_leased_batch`、`commit_leased_fast_batch` 及 `publishLeasedOutbox` 的 `OUTBOX_COALESCING_MODE=batch` 路径中，输出无损、自描述的 `billing.settled_batch` **version 2** 载荷：
  - `dict` 字典表对分片批次内重复出现的 `accounts`、`keys`、`channels`、`models`、`operations`、`currencies`、`overrides`、`balances`、`usages` 去重，其中 `accounts`、`keys`、`channels`、`overrides` 的非空 UUID 同样采用规范 22 字符 base64url 编码（保留 `null` 与下标位置）。
  - `rows` 使用定长 15 元组数组 `[event_id_b64, charge_id_b64, request_id_b64, attempt_id_b64, acct_idx, key_idx, channel_idx, model_idx, op_idx, cur_idx, override_idx, bal_idx, usage_idx, customer_atoms, supplier_cost_atoms]`，每行 4 个 UUID 编码为规范 22 字符 base64url，`usage_idx` 为 `dict.usages` 下标，省略租约结算恒定字段（`outcome="SETTLED"`、`debt_atoms="0"`、`funded_atoms=customer_atoms`）。
  - 载荷体积缩小约 65%–75%，多数分片批次落在 PostgreSQL 2 KiB TOAST 阈值以内，消除 TOAST 堆与 TOAST 索引 WAL。
- `apps/console-api/src/outbox-batch.ts` 同时支持 **v1** 与 **v2** 无损展开，v2 行 UUID 与字典 UUID（`accounts`、`keys`、`channels`、`overrides`）均兼容标准 36 字符 UUID 与规范 22 字符 base64url（拒绝非规范尾部比特），并对字典越界、类型和 UUID 格式执行严格校验（非法载荷一律抛 `400 invalid_outbox_batch`，绝不静默丢弃或误 ACK）。

### 决策 4：`SHADOW`-only 风控兼容 `leased_fast`

- 当 `public.inference_risk_limits` 中不存在任何 `mode = 'ENFORCE'` 规则（仅存在 `SHADOW` 规则或表为空）时，允许 `leased_fast` 路径运行：
  - `leased-fast.ts` 与 `commit_leased_fast_batch`（在获取全部咨询锁及 `LOCK TABLE billing_holds IN ROW EXCLUSIVE MODE` 之后、统一锁后 `READ COMMITTED` 快照校验中检查）均检查 `EXISTS (SELECT 1 FROM public.inference_risk_limits WHERE mode = 'ENFORCE')`。
  - `book_inference_risk()` 触发器仍对每笔已结算的 `SUPPLIER_COST` 分录实时累加 `inference_risk_totals.booked_atoms`，且 `pending_atoms` 在 `inference_risk_totals` 与 `inference_risk_exposure` 两侧均为 0，保持 `inference_risk_audit` 100% 一致；需要明确的是，在仅配置 `SHADOW` 规则的 `leased_fast` 模式下，未物化的在途请求不产生 `billing_holds`，因此在途 `pending_atoms` 保持为 `0`，PostgreSQL 触发器的 `RAISE LOG` dry-run 越界日志仅在预扣物化（异常回落）或 `strict` 模式下触发。
  - 一旦任一规则切换为 `ENFORCE`，`serialize_inference_risk_policy` 获取 `SHARE ROW EXCLUSIVE` 锁与 `commit_leased_fast_batch` 串行化，保证 `ENFORCE` 规则零绕过。

### 决策 5：Gateway JS 热路径去冗余与可调 Lane 并发

- **价格摘要缓存**：在目录快照装载和倍率派生时冻结 `rates` 对象，在 `settlement-pricing.ts` 的 `priceDigest` 中对已冻结对象使用 `WeakMap` 缓存，消除每请求 4 次 `canonical` + SHA-256（~15.7% CPU）。
- **路由兼容性摘要缓存**：在 `provider-binding.ts` 的 `adaptiveRouteProfile` 中按 `(route, snapshot, channel, isStream)` 复用 `WeakMap` 缓存。
- **`pgTextArray` 无正则快路径**：对不含 `"` 和 `\` 的字符串避免正则替换，并为纯 UUID/数字/布尔数组提供无转义编码。
- **避免无效 `structuredClone`**：在 `telemetry.ts` 中为只读字段访问提供无克隆读取方法，仅在需要快照隔离时按需克隆。
- **模式感知默认 Lane 与 `LEDGER_SETTLEMENT_LANES`**：按预扣模式默认启用最优 Lane 数（`strict` 默认 `4`、`leased_fast` 默认 `2`，均整除 `CELL_COUNT=16`），并支持通过 `LEDGER_SETTLEMENT_LANES=1|2|4` 或 `LedgerOptions.settlementLanes` 显式覆盖。

## 不可妥协的铁律

1. PostgreSQL 持久化参数保持生产标准：`fsync=on`、`full_page_writes=on`、`synchronous_commit=on`。
2. 双式分录实时原子写入，`auditConservation` 全部 6 项指标恒为 0（含新增 `api_key_leases` 守恒校验）。
3. 零 `ENFORCE` 风控绕过、零限额超支、零跨日/跨月窗口漂移、零退款漏扣。
4. 对外 HTTP API、Console Outbox 消费（v1+v2 兼容）、归档导出格式与权限最小化（`stg_data`/`stg_control`/`stg_worker`/`stg_audit`）100% 兼容。
5. 所有新增与修改的源码文件严格遵守零代码注释、零 `any`、零 `@ts-ignore`、后端单文件 `<= 800` 行。
