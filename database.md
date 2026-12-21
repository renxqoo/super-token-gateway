# PostgreSQL 模型与事务

Gateway 和 Worker 通过 `@gateway/ledger` 连接同一账本 PostgreSQL。Console 连接独立数据库，配置同步与事件消费使用 Gateway 私网 API。[系统架构](architecture.md) · [ADR 0009](docs/decisions/0009-enterprise-gateway-worker-architecture.md) · [ADR 0018](docs/decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md) · [ADR 0019](docs/decisions/0019-ledger-v5-1-commercial-hardening.md) · [Console 数据归属](docs/console-api.md)

## 账本数据

配置发布使用 `config_releases`、`config_release_acks` 与 `gateway_config_nodes`。插件、路由调整和新模型上架分别保存发布类型和配置，按同一纪元机制确认。新模型与全部部署共享一个客户价卡引用，每项部署记录各自的供应商价卡。Console 的 `route_release_requests` 保存两类目录发布意图和拒绝原因，通过模型及路由上的待发布 ID 协调单项编辑和提交投影。 [上架与投影契约](docs/console-api.md#新模型上架与价格预览)

类型定义见 [账本 schema](packages/ledger/src/schema.ts)，运行时以 [SQL 迁移清单](packages/ledger/src/migrations/manifest.json) 为准。

## 事务与恢复

首次派发前，账本提交请求预扣与首次供应商尝试。切换沿用请求 ID，原子登记新尝试和客户补足额。已确认不会执行的旧尝试可释放供应商预扣。未明成本保留在旧尝试供 Worker 核账。

Gateway 在成功 JSON 或 SSE 成功终态前等待结算提交。常规租约结算走集合写入，账单、数字用量、分录及 Outbox 先提交，余额的租约归并可延迟。其他请求走直接结算，按数据库当前预扣和资金状态计算。重复结算通过请求 ID 和数据库唯一约束收敛。带视频任务的结算在同一直接事务登记任务、消费名额。自动退款与任务凭证同事务提交，数据库要求 `AUTO_REFUNDED` 具有退款操作 ID。Worker 提交视频过期状态前重新核对最后更新时间，并回收失效租约和预扣、处理核账凭据及人工处置。

金额在数据库使用 `NUMERIC(38,0)`，TypeScript 用精确整数和有理数计算。账单保留适用的客户价格及供应商成本，账本记录来源分配和不可变平衡分录。退款和调整通过新增资金操作保存审计历史。普通推理结果正文不进入这些账务与投影表。详细规则见 [资金与定价](funds-and-billing.md)。

## 迁移与角色

`bun run db:migrate` 与构建产物 `bun dist/tools/migrate.js` 都从 `DATABASE_URL` 取得明确库名。工具在 PostgreSQL advisory lock 内校验清单，接受空库初始化或从已知版本顺序应用后续迁移。启动时运行进程核对完整已应用清单与校验和。部署不同版本前先检查目标迁移和兼容窗口。历史 v2 迁移资料见 [旧版本执行记录](docs/migrations/enterprise-v2.md)。

Gateway 迁移 `2026120503` 将有来源凭证的负向账单调账归入有符号调账，Console 迁移 `2026120502` 从保留的事件重建用量精度。按跨 schema 停写流程发布，各自暂停旧版本写入、运行对应数据库的迁移并启动匹配的新版本。Console 迁移会改写用量表并按小时和日汇总历史事件，现网窗口需按保留量评估。 [账本迁移](packages/ledger/src/migrations/0030_signed_charge_adjustments.sql) · [Console 迁移](apps/console-api/src/db/migrations/0016_exact_usage_counts.sql)

Gateway 迁移 `2026120504` 替换租约预扣函数，统一零欠款准入，并保留存量预扣和租约数据。生产环境按 [发布步骤](docs/decisions/0005-credit-boundaries-and-capacity.md#原子边界和迁移) 同步更新 Gateway 和数据库角色。

Gateway 迁移 `2026120505` 为租约结算增加持久化资金校验，沿用已有结算函数签名和存量账务记录。迁移后应用账本角色脚本并启动匹配版本。 [租约结算迁移](packages/ledger/src/migrations/0032_leased_settlement_funding.sql)

Gateway 迁移 `2026120601` 为共享供应商分片增加按键汇总的租约资金校验，沿用已有索引、角色权限和账务记录。迁移后启动匹配版本。 [共享分片迁移](packages/ledger/src/migrations/0033_shared_supplier_lease_reserves.sql)

Gateway 迁移 `2026120602` 为未绑定租约的未决供应商预扣建立部分 GIN 索引，将其纳入共享分片的结算校验。按停写流程构建索引并启动匹配版本，窗口按预扣表规模评估。建索引使用 15 分钟的迁移事务局部语句时限。 [直接预扣迁移](packages/ledger/src/migrations/0034_shared_supplier_direct_reserves.sql)

Gateway 迁移 `2026120603` 统一租约结算的供应商分片值比较。精确整数 JSON 数字及规范整数字符串沿用原租约资金路径。迁移替换现有函数定义，沿用现有角色权限和账务记录。 [分片精度迁移](packages/ledger/src/migrations/0035_exact_leased_supplier_cell.sql)

Gateway 迁移 `2026120604` 为关联供应商租约的开放预扣增加部分索引。同额重绑按租约读取全部相关预扣，到期关闭也使用该索引。迁移同步要求租约结算校验供应商尝试的状态。按停写流程建索引，迁移事务使用 15 分钟的语句时限。 [租约索引与结算校验](packages/ledger/src/migrations/0036_open_supplier_lease_claims.sql)

Gateway 迁移 `2026120605` 为关联钱包租约与未绑定租约的开放预扣分别增加部分索引 `billing_holds_open_wallet_lease_idx` 与 `billing_holds_open_direct_wallet_idx`，重建 `funded_leased_settlements` 以校验双侧共享租约全部开放预扣的归属、零授信、有效供应商尝试、合计额度及同钱包/同批次全量共享预占，并将 `commit_leased_batch` 的双侧租约锁提升为 `FOR UPDATE` 以与并发租约准入串行化。按停写流程建索引并启动匹配版本，迁移事务使用 15 分钟的语句时限，沿用现有角色权限和账务记录。 [共享租约全量校验](packages/ledger/src/migrations/0037_shared_lease_budget_funding.sql)

Gateway 迁移 `2026122001`（[Ledger v5 热路径迁移](packages/ledger/src/migrations/0086_ledger_v5_hotpath.sql)）为高频更新热表（`wallet_leases`、`supplier_leases`、`wallets`、`wallet_lots`、`supplier_cells`）设置 `fillfactor = 80` 以提高 HOT 更新比例；升级 `acquire_leased_holds` 接受 `p_idempotency_keys` 以允许幂等请求走租约快路径；升级 `commit_leased_batch` 支持同批次同钱包多租约快结算与 `p_coalesce_outbox` 分片合批发布 `billing.settled_batch`；新增 `commit_leased_fast_batch` 支持 `LEDGER_RESERVATION_MODE=leased_fast` 跳过 `billing_holds` 直接从租约结算；新增 `SECURITY DEFINER` 函数 `public.prune_ledger_hot_tables` 供 `stg_worker` 按保留期安全清理热表。生产升级先执行迁移 `2026122001` 与更新后的 `infra/postgres/roles.sql`，再滚动发布支持 `billing.settled_batch` 的 Console API，最后滚动发布 Gateway 与 Worker。详见 [ADR 0018](docs/decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md)。

Gateway 迁移 `2026122101`（[Ledger v5.1 商业级加固迁移](packages/ledger/src/migrations/0087_ledger_v5_1_commercial.sql)）新增带 `fillfactor = 80` 的持久化表 `public.api_key_leases` 与 `billing_holds.api_key_lease_id` 部分索引，使配置 `spend_limit_atoms` 的热 API Key 纳入租约与 `leased_fast`；为 `public.billing_charges` 新增 `primary_lot_id`（附互斥约束 `primary_lot_id IS NULL OR lot_allocations = '[]'::jsonb`）和 `key_spend_counted`，删除冗余索引 `billing_charges_api_key_created_idx` 并将 `billing_charges_supplier_journal_idx` 替换为部分 `BRIN` 索引（`pages_per_range = 16, autosummarize = on`，SQL 与 TS 全部结算/核账路径统一生成单调 RFC 9562 UUIDv7 `supplier_journal_id`），租约单 lot 结算紧凑存储 `primary_lot_id`、按 `charge_id` 顺序写入且客户批分录统一 `request_id = NULL` 与 `reference = 'settle_batch'`，并在查询、退款、收债、交付复核（含 `open_settled_delivery_review`）与月度归档导出中透明还原标准 `lot_allocations`；升级 `acquire_leased_holds`（21 参）、`commit_leased_batch`（31 参）与 `commit_leased_fast_batch`（31 参）支持 `api_key_leases`、零 WAL 咨询锁（`88421007`/`88421006`/`88421004`/`88421005`）保护下的零子事务普通只读 `SELECT` 预校验与 `ctid` `Tid Scan` 直接租约更新（消除租约与无租约 Key `Heap/LOCK` WAL）、仅 `SHADOW` 风控规则放行 `leased_fast`，并在 `OUTBOX_COALESCING_MODE=batch` 下输出含 `dict.usages` 与 22 字符 base64url 行/字典 UUID 的字典压缩 `billing.settled_batch` v2。紧随其后的迁移 `2026122102`（[billing_charges 按月分区迁移](packages/ledger/src/migrations/0088_billing_charges_monthly_partitioning.sql)）将 `public.billing_charges` 转换为 `PARTITION BY RANGE (created_at)` 按月时间分区表（各子分区本地维护 `PRIMARY KEY (id)` 与 `UNIQUE (request_id)`，每分区保持 5 个索引零冗余），解除 `async_tasks` 与 `billing_charge_settlement_bases` 对 `billing_charges(id)` 的单列外键束缚，回填 `funding_operations.payload` 中的账户/钱包/账单引用并重编译 `book_inference_risk()`，新增 `billing_charges_archived_months` 防止新建风控规则回溯已卸载冷月，以 `enforce_billing_charges_uniqueness()` 共享/独占咨询锁配合 `READ COMMITTED` 守卫与热分区裁剪保障全局唯一性，升级 `prepare_ledger_month(DATE)` 按严格父先子后及 `billing_charges -> ledger_entries` 顺序维护两表月分区，并新增仅授权 `stg_control` 的 `drop_archived_billing_charges_month(...)` 支持经服务端快照时间、数据库标识、7 项金额/行数核对及全套业务守卫验证后的 O(1) 冷月分区卸载。生产升级先执行账本迁移至 `2026122102` 与更新后的 `infra/postgres/roles.sql`，再滚动发布同时支持 `billing.settled_batch` v1/v2 的 Console API，最后滚动发布 Gateway 与 Worker。详见 [ADR 0019](docs/decisions/0019-ledger-v5-1-commercial-hardening.md)。

Console 迁移 `2026120504` 为账户授信保存待确认的 Gateway 写入，并将已迁移的旧企业加入授信清零队列。同步器以账户锁串行确认写入和最新同币种默认配置。 [Console 授信迁移](apps/console-api/src/db/migrations/0018_credit_policy_write_receipts.sql)

生产由迁移身份持有应用对象。在相应数据库应用 [账本角色脚本](infra/postgres/roles.sql)，再将 `stg_data`、`stg_control`、`stg_worker`、`stg_audit` 分别授予对应服务登录。Gateway 分开配置数据与管理登录，Worker 使用独立登录，归档使用审计登录。Console 单独执行 `bun run console:migrate`，应用其 [角色脚本](infra/postgres/console-roles.sql)。

## 分区、归档与留存

`billing_charges` 与 `ledger_entries` 均按 `created_at` 的 UTC 月份分区，均含默认分区。`prepare_ledger_month` 只允许准备当前和下一 UTC 月份，按 `billing_charges -> ledger_entries` 且父先子后锁序为两表创建月分区并可事务搬移默认分区中落入该月的数据（预建下月空分区时持父表 `SHARE UPDATE EXCLUSIVE` 与默认分区短暂 `ACCESS EXCLUSIVE`，与 `ANALYZE`/Autovacuum 严格同序，仅对依赖 `billing_charges_default` 探测的热月插入有亚毫秒级串行）。Worker 按配置维护分区。已关账并越过 60 秒宽限期的冷月在完成归档导出与校验后，可通过 `stg_control` 角色在低峰维护窗调用 `public.drop_archived_billing_charges_month(...)`（或 `archive drop <manifest.json>`，事务内先执行 `SET LOCAL statement_timeout = '15min'`），按 `88421009 -> billing_charges ACCESS EXCLUSIVE` 直接加锁完成全部安全守卫（无未结欠款、无覆盖该月的活跃风控规则、无依赖该月账单的无限额 `LIFETIME` Key、无未决/冲突/待确认/待复核预扣、无待处理对账回执或轮询、无活跃或待人工退款异步任务）、7 项独立行数/金额聚合核对及 `billing_charge_settlement_bases` 精确清理，随后执行 O(1) `DETACH PARTITION + DROP TABLE` 卸载 `billing_charges_YYYYMM` 并登记 `billing_charges_archived_months`（同时保留全量 `ledger_entries` 复式分录确保 `auditConservation` 恒成立）。事件使用独立的表与索引。

热表在线留存清理通过 `public.prune_ledger_hot_tables(p_settled_hold_cutoff, p_outbox_cutoff, p_request_log_cutoff, p_batch_limit)` 执行（授权给 `stg_worker`，每批 1–50000 行，行级 `FOR UPDATE SKIP LOCKED`）：仅删除超过保留期的 `SETTLED`/`RELEASED` 预扣（排除带幂等键、交付复核、待确认交付、未决/待复核超额/未绑租约仍在途供应商尝试，以及存在核账轮询、回执、豁免或人工处置记录的行）、所有已注册消费者均已确认（`seq <= min(acked_seq)`）且超过保留期的 `outbox_events`，以及已终态且超过保留期的 `inference_request_logs`。Worker 仅在持主锁且显式开启 `LEDGER_PRUNE_ENABLED=true` 或配置保留期变量时于维护通道周期执行。

使用归档登录导出指定 UTC 月份的账单与分录。导出在同一个重复读只读快照中分页生成 gzip NDJSON，清单记录各文件条数和 SHA-256。两个文件的创建时间均由 PostgreSQL 按 UTC 输出，保留六位小数；翻页也使用这个微秒时间。目标目录必须由运行用户持有且为私有目录。可独立复核清单，源数据继续在线可查。

独立验证要求同一次导出的账单文件和分录文件各有一份，空月份也需要这两份文件。清单中的排列顺序可以改变。验证逐个核对 gzip 内容、SHA-256 与记录数，并将每条记录的创建时间归入清单标注的 UTC 月份。早期生成的固定文件名也须成对出现。旧导出若已丢失微秒或写入错误的时区偏移，须从数据库或其备份重新导出才能恢复原始时刻。

```sh
bun run db:archive export YYYY-MM /absolute/private/archive-directory
bun run db:archive verify /absolute/private/archive-directory/manifest.json
bun run db:archive drop /absolute/private/archive-directory/manifest.json
```

`bun run db:archive` 读取 `.env.local`。部署环境可对照 [归档脚本](scripts/archive.ts)，导出使用 `stg_audit` 连接执行 `bun --no-env-file dist/tools/archive.js export ...`，冷月 `billing_charges` 分区卸载使用 `stg_control` 连接执行 `bun --no-env-file dist/tools/archive.js drop <manifest.json>`（卸载前强制校验归档 SHA-256、记录数与关账后导出时间）。财务灾难恢复使用 PostgreSQL 逻辑或物理备份及 WAL。月度导出适用于归档复核、审计与冷月分区卸载，数据范围由导出时快照决定。
