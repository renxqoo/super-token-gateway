# Super Token Gateway v6 架构设计、重构实施与量化验收方案

- **目标分支与工作树**：基于 `main@87867fb7` 建立独立分支 `v6`（原 `refactor/ledger-hotpath-v5` 与 `perf/ledger-v5-1-commercial` 作为 v5/v5.1 金融双侧账本归档分支完整保留）
- **架构决策记录**：[ADR 0020](./decisions/0020-v6-commercial-gateway-architecture.md)
- **目标技术栈**：**Bun 1.5.0**（`@types/bun@1.5.0`）+ **TypeScript** + **Hono v5**（`5.x`，ESM-only）+ **React** + **PostgreSQL 17** + **Redis 7/8**
- **前端形态**：保持双前端架构（`apps/front-client` 开发者门户 + `apps/front-admin` 管理后台），原生三子域名隔离（`api.` / `app.` / `admin.`）
- **代码纪律**：
  - 全仓库源码与 SQL **绝对禁止任何代码注释**、严格零 `any`、严禁跳过或弱化断言；
  - **合理模块化拆分规则**：遇到单文件 `<= 800` 行约束时，**严禁机械截断或制造纯转发文件**，必须先按业务领域、状态边界与职责内聚性合理规划模块再编码。

---

## 1. 产品目标与明确非目标

### 1.1 五大商业核心目标

1. **上游供给、稳定性与价格优势**：多 Key 号池独立冷却、多维实时智能路由（`cost` / `latency` / `throughput` / `priority` + OpenRouter 扩展路由参数）、首字前无损切换、25+ 内置纯 TS Provider 预设与一键社区模型价格目录同步。
2. **主流客户端与 Agent 零报错兼容**：深度打磨 `packages/ai`，对 **Claude Code**、**Cursor**、**Codex** 及 **OpenAI / Anthropic / Gemini 官方 SDK** 实现协议、流式工具调用、Prompt Caching、Extended Thinking 与错误码保真的自动化零报错验收。
3. **3 分钟开箱与 3 分钟变现**：开源用户 1 条 `docker compose up -d` 拉起完整三子域名生产级拓扑并完成 60 秒向导发出首条请求；SaaS 终端用户支持 **GitHub / Google OAuth 2.0** 一键登录，3 分钟内完成支付充值并开始调用。
4. **完整商业变现闭环**：支持组织级锁定结算币种（`USD` 或 `POINTS`）、统一 Payment SPI（Stripe + 支付宝 + 微信支付 + 易支付）、订阅套餐、电子发票与账单导出、兑换码、邀请推广返佣。
5. **强防薅羊毛 + 100% 资金扣款一致性**：并发压测下杜绝 1 分钱刷穿余额或超限额，且 PostgreSQL 权威客户账本与 Redis 热配额之间保证 6 项数学守恒、零泄漏预占与单调版本防乱序覆盖。

### 1.2 明确非目标（v6 彻底剥离的过重复杂度）

- **不做**上游供应商实时资金池（移除 16 分片 `supplier_cells`、`supplier_leases`、供应商预扣与供应商复式分录；上游成本以 `supplier_cost_usd_atoms` 精确记账并支持渠道软预算告警/自动禁用）。
- **不做**银行清算级三层 PG 租约、8 级全局咨询锁序、`billing_holds` 预扣表与 `UNKNOWN` 人工交付复核状态机。
- **不做** Rust `wasmtime` 沙箱插件、WASM 编译工具链与多节点插件修订 ACK/紧急撤销协议。
- **不做**双独立 PostgreSQL 数据库、Gateway↔Console 内部 HTTP 同步代理、Outbox 投影消费、`apps/ops-cli` 与 AOT 双风味发布。
- **不做**跨洲多区域 Active-Active 写入与 ClickHouse OLAP（由单主 PG 17 + 按月分区 `usage_charges` + `usage_daily_rollups` 覆盖单区万级 RPS 与多年报表；保留未来按需外接 OLAP 的干净数据边界）。

---

## 2. 系统架构与模块边界

### 2.1 三服务 + 双前端 + 单库拓扑

```mermaid
flowchart LR
  subgraph Clients["客户端与浏览器"]
    Agent["Claude Code / Cursor / Codex / SDK"]
    DevBrowser["开发者浏览器"]
    AdminBrowser["管理员浏览器"]
  end

  subgraph Proxy["入口反代 (Caddy · 原生三子域名与自动 TLS)"]
    DomApi["api.&lt;domain&gt;"]
    DomApp["app.&lt;domain&gt;"]
    DomAdmin["admin.&lt;domain&gt;"]
  end

  subgraph Apps["后端三服务 (共享同一预构建镜像)"]
    GW["apps/gateway\n纯推理数据面 /v1/*\n无状态可水平扩展"]
    Console["apps/console-api\n商业控制面\nclient(:8092) + admin(:8093)"]
    Worker["apps/worker\nPG 直连选主后台任务\n对账 / 探活 / 价格同步 / 分区"]
  end

  subgraph Static["独立双前端静态产物"]
    FrontClient["apps/front-client"]
    FrontAdmin["apps/front-admin"]
  end

  subgraph Data["权威数据与热状态"]
    PG[("单一 PostgreSQL 17\n权威账本 · 配置 · 按月分区账单\nmax_connections=200")]
    Redis[("Redis 7/8\nZSET+HASH 预占 · 限流 · 熔断 · Pub/Sub")]
  end

  Upstream["上游模型渠道与多 Key 号池"]
  Pay["Stripe / 支付宝 / 微信 / 易支付"]
  OAuth["GitHub / Google OAuth"]

  Agent --> DomApi --> GW
  DevBrowser --> DomApp
  DomApp --> FrontClient
  DomApp --> Console
  AdminBrowser --> DomAdmin
  DomAdmin --> FrontAdmin
  DomAdmin --> Console

  GW --> Redis
  GW --> PG
  GW --> Upstream
  Console --> PG
  Console --> Redis
  Console --> Pay
  Console --> OAuth
  Worker --> PG
  Worker --> Redis
  Worker --> Upstream
```

### 2.2 工作区依赖 DAG 与职责归属

严格保持无环依赖并同步更新 [architecture.test.ts](../tests/unit/architecture.test.ts)：

- `packages/ai`（零 `@gateway/*` 依赖，清理旧 14 个 WASM 专用导出）
- `packages/kernel` → `ai/values`（显式 `CURRENCY_DECIMALS = { USD: 9, POINTS: 6 }`，保留纯函数与精确有理数 per-1M-token 费率计算）
- `packages/contracts` → `kernel`, `ai`, `ai/values`（统一公开推理 `/v1/*`、开发者面 `/api/v1/*`、管理面 `/admin/v1/*` Zod 契约与错误码）
- `packages/runtime` → `kernel`, `contracts`, `ai/values`（**保留并精简**：保留 `http-pool` / `bun-http1*` / `network` / `ip` / `cloud-auth` [AWS SigV4 + GCP Vertex JWT] / `crypto` [版本化 AES-256-GCM] / `router` / `lifecycle` / `local-rate-limiter`；删除 `supplier-funding-cooldowns`、`supplier-accounting-http`、`subsidy-budget*`、`cluster-acquire-queue`）
- `packages/db` → `kernel`, `contracts`（单一 PG 17 Drizzle Schema、单基线迁移 `0001_v6_baseline.sql`、按月分区与 O(1) 归档卸载、连接池与角色超时装配）
- `packages/billing` → `kernel`, `contracts`, `db`（核心客户账本、Redis Lua ZSET+HASH `QuotaGuard` + 内存回退、自适应同步微批结算、单调 `balance_version` 校准、退款/拒付回冲、`auditBillingConservation`）
- `packages/payments` → `kernel`, `contracts`, `db`, `billing`, `runtime`（统一 Payment SPI：Stripe、支付宝 RSA2、微信支付 v3、易支付主动核单 + 发票与返佣编排）
- `packages/providers` → `contracts`, `ai`, `ai/values`, `runtime`（25+ 纯 TS 声明式 Provider 预设、纯 TS PII 脱敏与基础风控中间件、可选 HTTP Moderation Webhook、社区价格目录同步解析器）

服务端三应用边界：

- **`apps/gateway`**（依赖 `ai`, `kernel`, `contracts`, `runtime`, `db`, `billing`, `providers`）：
  - 仅监听公开推理端口（`:8080`），仅暴露 `/v1/*`、`/livez`、`/readyz`（含当月+下月分区存在性检查）、`/metrics`；
  - 连接池上限 **`12`**，`statement_timeout = 3s`，`idle_in_transaction_session_timeout = 10s`；
  - 移植 `v5.1` 的 4 项 JS 热路径优化（`WeakMap` `priceDigest` 与路由画像缓存、零 `structuredClone` 遥测、`errors_only` 精简日志）。
- **`apps/console-api`**（依赖 `kernel`, `contracts`, `runtime`, `db`, `billing`, `payments`, `providers`, `ai/values`, `ai/playground`）：
  - 监听两个独立端口实现物理边界隔离：开发者面 `:8092`（仅挂 `/api/v1/*`、`/api/v1/webhooks/payments/*`、`/livez`、`/readyz`）与管理面 `:8093`（仅挂 `/admin/v1/*`、`/livez`、`/readyz`、`/metrics`）；
  - 连接池上限 **`12`**，`statement_timeout = 15s`，`idle_in_transaction_session_timeout = 10s`；所有报表导出强制日期范围与 keyset 分页限制；
  - 变更渠道/模型/定价/Key/余额后立刻递增 Redis `stg:config:epoch` 或写入 `stg:key:revoked:{keyHash}` 并发布 Pub/Sub 通知。
- **`apps/worker`**（依赖 `kernel`, `contracts`, `runtime`, `db`, `billing`, `providers`）：
  - 直连 PostgreSQL 会话（禁用事务级连接池代理）通过 `pg_try_advisory_lock` 选主，连接池上限 **`4`**；
  - 承担孤儿 hold 30s 扫描清扫、Redis↔PG 对账、1s/增量 `usage_daily_rollups` 刷新、渠道与 Key 健康探活、渠道软预算检查、社区价格目录同步、订阅周期重置、过期赠金过期落账、用量监控告警与 **3 个月 `usage_charges` 分区跑道** 维护（指标 `stg_worker_partition_runway_months < 2` 触发告警）。
- **`apps/front-client` & `apps/front-admin`**：保持 6 层单向依赖（`api -> lib -> hooks -> components -> components/ui -> features -> routes`），按 `CURRENCY_DECIMALS` 适配 `USD` / `POINTS` 组织展示。

### 2.3 代码清理矩阵（基于 `main@87867fb7` 实测基线 `242,228` 非测试行）

| 清理对象                                                                                                                        | `main` 基线非测试规模 | v6 处置                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------- | --------------------: | --------------------------------------------------------------------------------------- |
| `native/`（Rust Wasmtime 与 3 个 WASM 插件）                                                                                    |    1,903 行（6 文件） | 彻底删除；PII 脱敏与轻量 Token 估算改纯 TS                                              |
| `apps/ops-cli/`                                                                                                                 |  11,969 行（34 文件） | 彻底删除；由标准 `Dockerfile` + `docker-compose.yml` + `Caddyfile` 取代                 |
| `packages/ledger/`（84 SQL 迁移 + 旧双侧租约 TS）                                                                               |             37,097 行 | 彻底替换为 `packages/db` + `packages/billing` + `packages/payments`                     |
| `packages/plugin-engine/`（WASM 宿主与修订协议）                                                                                |              4,411 行 | 替换为纯 TS `packages/providers`（保留并扩展 15→25+ 预设；告警/监控迁入 `apps/worker`） |
| `packages/ai/` 中 14 个 `WasmProvider*` 导出与分支                                                                              |               ~800 行 | 清理 WASM 钩子并同步更新 `tests/unit/architecture.test.ts`                              |
| `apps/gateway/` 中 `internal-*.ts`、供应商资金/积分/插件修订路由                                                                |            ~12,000 行 | 彻底删除；推理面保持极致纯净                                                            |
| `apps/console-api/` 中双库同步、Outbox 消费、42 个独立迁移、企业子批次与旧积分双轨代码                                          |            ~19,000 行 | 彻底删除；重构为直连单库的商业控制面                                                    |
| `apps/front-admin/` 中 `enterprise`/`ledger`/`plugin-center`/`points`/`reconciliation`/`releases`/`transfers`/`upstream` 重旧页 |            ~28,000 行 | 清理替换为精简的渠道号池、价格同步、商业订单/退款/发票、套餐/返佣与毛利监控页           |
| 历史 AOT 双风味与 CI `cargo build`                                                                                              |             ~1,500 行 | 彻底删除；全链路统一锁定正式版 **Bun 1.5.0** + **Hono 5.x**                             |

---

## 3. 单库 PostgreSQL 17 数据模型（`0001_v6_baseline.sql`）

单一基线迁移 `0001_v6_baseline.sql` 覆盖 **29 张职责清晰的表**（零双库投影表、零 Outbox 同步表、零供应商资金池表），并预建当月及未来 **3 个月** 的 `usage_charges` 分区。

### 3.1 身份、OAuth 与组织域（7 张表）

- `users`：`id`, `email` (unique + `CHECK (email = lower(email))`), `email_verified`, `password_hash` (nullable), `name`, `avatar_url`, `role` (`USER` | `SUPER_ADMIN`), `disabled`, `created_at`
- `oauth_accounts`：`id`, `user_id`, `provider` (`github` | `google`), `provider_account_id`, `email`, `created_at`；唯一约束 `(provider, provider_account_id)`
- `sessions`：`id`, `user_id`, `audience` (`client` | `admin`), `token_hash` (unique), `expires_at`, `ip`, `user_agent`, `created_at`
- `organizations`：`id`, `name`, `slug` (unique), `kind` (`PERSONAL` | `TEAM`), **`settlement_currency` (`USD` | `POINTS`，数据库 `BEFORE UPDATE` 触发器锁定不可变)**, `referral_code` (unique), `referred_by_org_id` (`CHECK (referred_by_org_id <> id)`), `min_balance_atoms`, `max_concurrency`, `disabled`, `created_at`
- `org_members`：`organization_id`, `user_id`, `role` (`OWNER` | `ADMIN` | `MEMBER`), `created_at`（成员与项目预算统一由 `api_keys` 限额强制执行，不留无执行路径的死字段）
- `org_invitations`：`id`, `organization_id`, `invited_by_user_id`, `email` (`CHECK (email = lower(email))`), `role`, `token_hash` (unique), `expires_at`, `accepted_at`
- `api_keys`：`id`, `organization_id`, `created_by_user_id`, `name`, `key_prefix`, `key_hash` (unique), `allowed_models` (`TEXT[]`), `rpm_limit`, `tpm_limit`, `max_concurrency`, `spend_limit_atoms` (nullable), `spend_limit_window` (`DAILY` | `MONTHLY` | `LIFETIME`), `enabled`, `expires_at`, `last_used_at`, `created_at`

### 3.2 供给、多 Key 号池、定价与系统配置域（7 张表）

- `platform_settings`：`key` (PK), `value` (`JSONB`), `updated_at`（集中管理 `default_settlement_currency`、`points_per_usd`、`signup_bonus_usd_atoms`、`signup_bonus_points_atoms`、`referral_rate_bps`、`global_min_balance_usd_atoms` 等全局配置）
- `admin_audit_logs`：`id` (UUIDv7), `actor_user_id`, `action`, `target_type`, `target_id`, `payload` (`JSONB`), `ip`, `created_at`（记录所有人工调账、赠金、退款、渠道/定价/配置修改）
- `channels`：`id`, `name`, `provider_preset`, `base_url`, `routing_policy` (`JSONB`: `zdr`, `region`, `extra_headers`), `cost_multiplier_bps` (默认 `10000`), `soft_budget_usd_atoms` (nullable), `soft_budget_window` (`DAILY` | `MONTHLY`), `priority`, `weight`, `enabled`, `auto_disabled_reason`, `created_at`
- `channel_keys`：`id`, `channel_id`, `label`, `encrypted_secret` (**版本化信封 `v1:<kid>:<base64(iv|tag|ct)>`，AAD 绑定 `channel_key:${channel_id}:${id}`**), `secret_hint`, `weight`, `enabled`, `cooldown_until`, `consecutive_failures`, `last_error_code`, `created_at`
- `models`：`id`, `public_id` (unique), `display_name`, `provider_family`, `capabilities` (`TEXT[]`), `context_window`, `max_output_tokens`, `enabled`, `created_at`
- `model_routes`：`id`, `model_id`, `channel_id`, `upstream_model_id`, `priority`, `weight`, `enabled`；唯一约束 `(model_id, channel_id)`
- `pricing_catalog`：`id`, `model_id`, `version`, `effective_from`, `supplier_rates_usd` (`JSONB`，精确有理数 per-1M-tokens 字符串，支持 `< $0.001/1M` 极低单价), `customer_rates_usd` (`JSONB`), `customer_rates_points` (`JSONB`, nullable), `source` (`MANUAL` | `SYNC`), `created_at`

### 3.3 客户账本与分区用量域（7 张表）

- `wallets`：`organization_id` (PK), `currency` (`USD` | `POINTS`), `cash_atoms` (`BIGINT NOT NULL DEFAULT 0`), `balance_version` (`BIGINT NOT NULL DEFAULT 0`), `frozen_debt` (`BOOLEAN GENERATED ALWAYS AS (cash_atoms < 0) STORED`), `updated_at`
- `wallet_grants`：`id`, `organization_id`, `currency`, `source` (`SIGNUP_BONUS` | `TOPUP_BONUS` | `REDEEM_CODE` | `REFERRAL_REWARD` | `ADMIN_GRANT`), `initial_atoms` (`> 0`), `remaining_atoms` (`>= 0 AND <= initial_atoms`), `expires_at` (nullable), `expired_at` (nullable), `reference_id`, `created_at`
- `wallet_transactions`（不可变资金流水）：`id` (UUIDv7 PK), `organization_id`, `idempotency_key` (`TEXT NOT NULL UNIQUE`), `kind` (`TOPUP` | `USAGE_BATCH` | `CHARGE_REFUND` | `REFUND` | `CHARGEBACK` | `GRANT_CREDIT` | `GRANT_EXPIRE` | `SUBSCRIPTION_GRANT` | `SUBSCRIPTION_RESET` | `SUBSCRIPTION_EXPIRE` | `REDEEM` | `REFERRAL_REWARD` | `REFERRAL_CLAWBACK` | `ADMIN_ADJUST`), `currency`, `sub_delta_atoms`, `grant_delta_atoms`, `cash_delta_atoms`, `grant_breakdown` (`JSONB`), `subscription_id`, `reference_type`, `reference_id`, `balance_version`, `created_at`
- `api_key_spend_buckets`：`api_key_id`, `window_key` (`YYYY-MM-DD` | `YYYY-MM` | `LIFETIME`), `currency`, `spent_atoms` (`BIGINT NOT NULL DEFAULT 0 CHECK (spent_atoms >= 0)`), `spend_version` (`BIGINT NOT NULL DEFAULT 0`), `updated_at`；主键 `(api_key_id, window_key)`（为 Redis 冷启动水化与跨日/跨月零漂移提供 O(1) 权威来源）
- `usage_charges`（**`PARTITION BY RANGE (created_at)` 按月分区**）：`id` (UUIDv7), `request_id` (UUID), `created_at`, `commit_xid` (`xid8 NOT NULL DEFAULT pg_current_xact_id()`), `organization_id`, `api_key_id`, `model_id`, `channel_id` (nullable), `channel_key_id` (nullable), `operation`, `status` (`SETTLED` | `ERROR`), 精确计量列（`input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_5m_tokens`, `cache_write_1h_tokens`, `reasoning_tokens`, `media_units`）, 精确金额列（`customer_currency`, `customer_cost_atoms`, `sub_deducted_atoms`, `grant_deducted_atoms`, `cash_deducted_atoms`, `refunded_atoms`, `supplier_cost_usd_atoms`, `fx_rate_snapshot`）, `latency_ms`, `ttft_ms`, `error_code`；强约束 `customer_cost_atoms = sub_deducted_atoms + grant_deducted_atoms + cash_deducted_atoms`、`0 <= refunded_atoms <= customer_cost_atoms`；每子分区 3 个 B-tree 索引 + 1 个轻量 BRIN 索引（本地 `PRIMARY KEY (id)`、本地 `UNIQUE (request_id)`、`(organization_id, created_at DESC)`、`BRIN (commit_xid) WITH (pages_per_range = 16, autosummarize = on)`），跨月 `request_id` 全局唯一由缓存计划触发器 `enforce_usage_charges_uniqueness()` + 共享/独占咨询锁 `88421008` 保护（且拒绝早于 `max(archived_month_end)` 的写入）。
- `usage_charges_archived_months`：`month_start`, `currency`, `month_end`, `charge_rows`, `total_customer_cost_atoms`, `total_sub_deducted_atoms`, `total_grant_deducted_atoms`, `total_cash_deducted_atoms`, `total_refunded_atoms`, `total_supplier_cost_usd_atoms`, `manifest_sha256`, `dropped_at`；**复合主键 `PRIMARY KEY (month_start, currency)`**（支撑双币种同月共存与 O(1) 冷月卸载后的 I4 分币种永久守恒）。
- `usage_daily_rollups`：`day` (`DATE`), `organization_id`, `api_key_id` (默认 nil UUID 避免 `NULL`), `model_id`, `channel_id` (无渠道错误使用 nil UUID 避免 `NULL`), `customer_currency`, `request_count`, `error_count`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `reasoning_tokens`, `customer_cost_atoms`, `refunded_atoms`, `supplier_cost_usd_atoms`；主键 `(day, organization_id, api_key_id, model_id, channel_id)` + 辅助索引 `(channel_id, day)`（支撑渠道软预算检查）。MVCC 安全增量水位（`last_commit_xid` + `last_id`）存放于 `platform_settings`（保持严格 **29 张表**）：Worker 通过 `BRIN (commit_xid)` 仅消费 `commit_xid < pg_snapshot_xmin(pg_current_snapshot())` 并在冷月 `DETACH + DROP` 前校验当月汇总 0 偏差；Worker 增量刷新只累加 `customer_cost_atoms`（不读取 `usage_charges.refunded_atoms`），`usage_daily_rollups.refunded_atoms` 仅由 `CHARGE_REFUND` 事务原子递增，杜绝重复计入。

### 3.4 商业变现域（8 张表）

- `plans`：`id`, `code` (unique), `name`, `currency` (`USD` | `POINTS`), `billing_cycle` (`MONTHLY` | `YEARLY`), `price_fiat_cents`, `price_fiat_currency` (`USD` | `CNY`), `allowance_atoms`, `reset_interval` (`DAILY` | `MONTHLY`), `stripe_price_id`, `enabled`, `created_at`
- `subscriptions`：`id`, `organization_id`, `plan_id`, `currency`, `status` (`ACTIVE` | `PAST_DUE` | `CANCELLED` | `EXPIRED`), `allowance_atoms`, `remaining_atoms` (`>= 0 AND <= allowance_atoms`), `period_start`, `period_end`, `next_allowance_reset_at`, `external_subscription_id` (unique), `updated_at`；部分唯一索引 `UNIQUE (organization_id) WHERE status = 'ACTIVE'`
- `payment_orders`：`id`, `organization_id`, `kind` (`TOPUP` | `SUBSCRIPTION`), `provider` (`stripe` | `alipay` | `wechat` | `epay`), `external_id`, `fiat_currency`, `fiat_amount_cents`, `credit_currency`, `credit_atoms`, `bonus_atoms`, `refunded_fiat_cents` (`DEFAULT 0 CHECK (refunded_fiat_cents <= fiat_amount_cents)`), `refunded_credit_atoms` (`DEFAULT 0 CHECK (refunded_credit_atoms <= credit_atoms)`), `status` (`PENDING` | `PAID` | `PARTIALLY_REFUNDED` | `REFUNDED` | `CHARGEBACK` | `FAILED` | `EXPIRED`), `checkout_url`, `paid_at`, `created_at`；部分唯一索引 `UNIQUE (provider, external_id) WHERE external_id IS NOT NULL`
- `payment_refunds`：`id`, `payment_order_id`, `provider`, `external_refund_id`, `kind` (`REFUND` | `CHARGEBACK`), `fiat_cents`, `credit_atoms`, `bonus_clawback_atoms`, `status` (`SUCCEEDED` | `FAILED`), `created_at`；唯一约束 `(provider, external_refund_id)`
- `invoices`：`id`, `organization_id`, `payment_order_id` (unique), `invoice_number` (unique), `currency`, `amount_cents`, `status` (`ISSUED` | `VOID`), `billing_profile` (`JSONB`), `external_pdf_url`, `issued_at`
- `redeem_codes`：`id`, `code_hash` (unique), `code_prefix`, `currency`, `grant_atoms`, `expires_at`, `max_uses` (`>= 1`), `used_count` (`>= 0 AND <= max_uses`), `created_at`
- `redeem_code_claims`：`code_id`, `organization_id`, `wallet_grant_id`, `claimed_at`；主键 `(code_id, organization_id)`
- `referral_rewards`：`id`, `referrer_org_id`, `referee_org_id`, `trigger_type` (`FIRST_TOPUP` | `TOPUP` | `USAGE`), `trigger_id`, `currency`, `reward_atoms`, `clawed_back_atoms` (`DEFAULT 0 CHECK (clawed_back_atoms <= reward_atoms)`), `wallet_grant_id`, `created_at`；唯一约束 `(trigger_type, trigger_id)` + `CHECK (referrer_org_id <> referee_org_id)`

---

## 4. 资金扣款一致性与防薅羊毛核心协议

### 4.1 六条不可违背的数学守恒不变量（`auditBillingConservation(db, redis)`）

所有集成测试、并发压测、60 秒浸泡、强杀恢复与冷月卸载后自动执行 `auditBillingConservation(db, redis)`，断言以下 6 项偏差严格为 **`0`**：

| 编号   | 守恒不变量                                  | 精确公式                                                                                                                                                                                                                                                                                                                                                                                                                                     |                    允许偏差 |
| ------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------: |
| **I1** | 现金账实守恒                                | `∀ org: wallets.cash_atoms === SUM(wallet_transactions.cash_delta_atoms)`                                                                                                                                                                                                                                                                                                                                                                    |               **`0` atoms** |
| **I2** | 赠金批次守恒                                | `∀ org`: `∀ grant: 0 <= remaining_atoms <= initial_atoms`；已过期赠金经 Worker 落账 `GRANT_EXPIRE` 置零；`SUM(wallet_grants.remaining_atoms WHERE organization_id = org) === SUM(wallet_transactions.grant_delta_atoms WHERE organization_id = org)`                                                                                                                                                                                         |               **`0` atoms** |
| **I3** | 订阅额度守恒                                | 订阅重置/取消/过期均写 `SUBSCRIPTION_EXPIRE` 归零原余量后再写 `SUBSCRIPTION_RESET`；`∀ sub: sub.remaining_atoms === SUM(wallet_transactions.sub_delta_atoms WHERE subscription_id = sub.id)`                                                                                                                                                                                                                                                 |               **`0` atoms** |
| **I4** | 账单与扣款精确等价（双币种 + 兼容冷月卸载） | `∀ c ∈ usage_charges`: `c.customer_cost_atoms === c.sub_deducted_atoms + c.grant_deducted_atoms + c.cash_deducted_atoms`；`∀ currency`: `SUM(live usage_charges.customer_cost_atoms) + SUM(usage_charges_archived_months.total_customer_cost_atoms) === SUM(-USAGE_BATCH 净扣款)` 且 `SUM(live usage_charges.refunded_atoms) + SUM(usage_charges_archived_months.total_refunded_atoms) === SUM(CHARGE_REFUND 净回冲)`；`0` 重复 `request_id` |    **`0` atoms / `0` 重复** |
| **I5** | 入账、退款与返佣绝对幂等                    | 同一支付订单仅允许 1 次 `PENDING -> PAID` 入账；同一兑换码/返佣仅入账 1 次；`payment_orders.refunded_credit_atoms <= credit_atoms`、`usage_charges.refunded_atoms <= customer_cost_atoms`                                                                                                                                                                                                                                                    | **`0` 重复入账 / `0` 超退** |
| **I6** | Redis↔PG 单调零漂移                         | 排空与对账后 `∀ org`: `Redis.avail_atoms === PG.exact_avail_atoms`、`Redis.reserved_atoms === 0`、`Redis.balance_version === PG.balance_version`、`Redis.holds_count === 0`；且 `api_key_spend_buckets` 与 Redis 窗口消费 `0` 偏差                                                                                                                                                                                                           |               **`0` atoms** |

### 4.2 零泄漏 Redis 数据结构与单调版本协议

1. **Redis 数据结构（严禁对 hold 使用静默 Key TTL 过期！）**：
   - 组织余额 Hash：`stg:quota:org:{orgId}` = `{ avail_atoms, reserved_atoms, balance_version, hydrated_as_of_ms, frozen_debt, next_expiry_ms }`
   - 活跃 Hold 存储：`stg:holds:meta:{orgId}`（Hash：`requestId -> holdAtoms|keyId|windowKey|gwId|createdMs`）+ `stg:holds:exp:{orgId}`（ZSET：`requestId -> expireAtMs`）+ 全局活跃组织集 `stg:holds:active_orgs`（SET）
   - Key 限额 Hash：`stg:quota:key:{keyId}:{windowKey}` = `{ spent_atoms, reserved_atoms, spend_version }`（对 `DAILY`/`MONTHLY` 窗口在窗口结束后设置 `EXPIREAT = window_end + 48h` 防历史键内存泄漏；未命中时返回 `KEY_CACHE_MISS` 走 `HYDRATE_KEY_IF_NEWER` 从 `api_key_spend_buckets` 水化且绝不覆盖活跃 `reserved_atoms`）
   - 网关实例心跳：`stg:gw:alive:{gwId}`（TTL = `15s`，每 `5s` 续期）
   - 配置纪元与吊销：`stg:config:epoch`（单调递增整数）+ `stg:key:revoked:{keyHash}`（吊销墓碑）
   - 整数安全域：单组织 `avail_atoms` 校验上限 `< 2^52`（约 `$4.5M USD` 或 `4.5B POINTS`，远超常规余额），保证 Redis Lua 53 位浮点比较零精度损失。
2. **单次原子水化与零活锁 `STALE_EXPIRY` 重水化**：
   - Redis 未命中或 Lua 发现 `redis_time_ms >= next_expiry_ms` 返回 `STALE_EXPIRY` 时，将 `as_of_ms = redis_time_ms` 传入单条 `REPEATABLE READ READ ONLY` PG 查询，以 `effective_now = GREATEST(now(), to_timestamp($as_of_ms / 1000.0))` 排除所有 `expires_at <= effective_now` 的赠金与 `period_end <= effective_now` 的订阅，一次性返回 `(exact_avail_atoms, balance_version, hydrated_as_of_ms, frozen_debt, next_expiry_ms)`；
   - 通过 Lua `HYDRATE_IF_NEWER` 写入 Redis：仅在键不存在 OR `ver > cached.balance_version` OR **`(ver == cached.balance_version AND hydrated_as_of_ms > cached.hydrated_as_of_ms)`** 时更新 `avail_atoms`/`balance_version`/`hydrated_as_of_ms`/`frozen_debt`/`next_expiry_ms`（彻底消除只读重水化时 `ver` 未变导致的 `STALE_EXPIRY` 活锁），且**绝不覆盖正在进行的 `reserved_atoms`**。
3. **统一写锁规则与跨零点窗口绑定**：
   - `packages/billing` 规定：**任何修改 `wallets`、`wallet_grants` 或 `subscriptions` 的 PG 事务**（微批结算、支付入账、单笔账单退款 `CHARGE_REFUND`、订单退款、拒付回冲、赠金发放/过期、订阅发放/重置/过期、兑换码、返佣、人工调账），**必须**首先按 `organization_id ASC` 升序执行 `SELECT ... FROM wallets WHERE organization_id = ANY($1) ORDER BY organization_id ASC FOR UPDATE`，并递增 `wallets.balance_version`、写入对应 `wallet_transactions` 增量，提交后按批流水线执行 Redis `SYNC_SETTLE` / `SYNC_BALANCE`。
   - **跨 UTC 零点窗口绑定**：`spend_window_key` 在 `RESERVE` 时刻固定（写入 `stg:holds:meta`）并原样传入 PG 微批结算写入 `api_key_spend_buckets`；`SYNC_SETTLE` 始终按 `stg:holds:meta` 记录的 `windowKey` 释放 `key.reserved_atoms` 并同步该窗口最新 `spent_atoms`/`spend_version`，杜绝跨日/跨月泄漏或超限。

### 4.3 端到端扣款时序与故障恢复矩阵

```mermaid
sequenceDiagram
  participant C as Client / Agent
  participant GW as apps/gateway
  participant R as Redis (Lua)
  participant U as Upstream Provider
  participant PG as PostgreSQL 17

  C->>GW: POST /v1/messages (Bearer sk_...)
  GW->>GW: 1. 校验 Key 缓存 + 估算 max_est_atoms + 按预算钳制上游 max_tokens
  GW->>R: 2. Lua RESERVE(org, key, reqId, max_est, min_bal, limits, exp=+30s, gwId, cfgEpoch)
  alt 欠费冻结 / Key已吊销 / 余额不足 / 超限额 / 超并发或RPM
    R-->>GW: REJECT(reason)
    GW-->>C: 401 / 402 / 429 (零上游派发)
  else STALE_EXPIRY / CACHE_MISS / KEY_CACHE_MISS
    GW->>PG: REPEATABLE READ (as_of_ms=redis_time_ms) 水化余额/next_expiry_ms/key_spend
    GW->>R: Lua HYDRATE_IF_NEWER (ver>cached 或 同ver且as_of更新) -> 重试 RESERVE
  else 预占成功 (写入 holds:meta + holds:exp, 累加 reserved_atoms)
    R-->>GW: OK
    GW->>U: 3. 智能路由选渠道与 Key (流式每 10s 续期 hold +30s; 首字前 429/5xx 无损切换)
    alt 上游确定失败且零交付
      GW->>R: 4a. Lua RELEASE_HOLD(org, reqId) [HDEL==1 幂等扣减 reserved_atoms]
      GW-->>C: 原样透传规范错误码 (0 扣费)
    else 上游返回终态 Usage (独立于客户端 AbortSignal，防断连白嫖)
      GW->>GW: 4b. 精确计算 customer_cost_atoms & supplier_cost_usd_atoms
      GW->>PG: 5. 自适应同步微批结算 (低载 0.5-1.5ms / 高载 2-5ms, 上限 256 笔)
      Note over PG: 按 org_id ASC 锁 wallets -> 裸 ON CONFLICT DO NOTHING 去重(异常二分隔离)<br/>按 套餐->最早过期赠金->现金 顺序扣减 -> 写 wallet_transactions & api_key_spend_buckets<br/>balance_version + 1，返回最新 (exact_avail, new_ver, hydrated_as_of_ms, frozen_debt, next_expiry_ms)
      PG-->>GW: COMMITTED / ALREADY_SETTLED
      GW->>R: 6. Pipelined Lua SYNC_SETTLE(org, key, reqId, winKey, exact_avail, new_ver, as_of, frozen, next_exp, key_spent, key_ver)
      Note over R: 仅当 HDEL(reqId)==1 才减 reserved_atoms;<br/>仅当 new_ver > cached_ver 才覆盖 avail_atoms 与 frozen
      GW-->>C: 200 OK
    end
  end
```

| 故障 / 并发场景                | 保证机制                                                                                                                                                                             | 可验证结果                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| **结算与充值并发乱序**         | PG `wallets FOR UPDATE` 严格递增 `balance_version`；Redis Lua 仅接受 `new_ver > cached_ver`                                                                                          | 旧结算绝不覆盖新充值，偏差 `=== 0`                         |
| **毒丸行 / 批量重试双扣**      | PG 微批以裸 `ON CONFLICT DO NOTHING` 的 `inserted_charges` CTE 去重同月重复 `request_id`；遇跨月触发器 `23505` 或毒丸行异常时自动二分/逐条隔离重试，仅对成功插入行扣款并返回逐行状态 | 1 条跨月重复或异常行绝不拖垮同批其余 255 笔，重试 `0` 双扣 |
| **跨月午夜 `request_id` 重试** | `enforce_usage_charges_uniqueness()` + 咨询锁 `88421008`（~49 µs 缓存计划）                                                                                                          | 跨月边界 `0` 重复扣费                                      |
| **客户端流末断连白嫖**         | 流结束结算挂载独立超时上下文，与客户端 HTTP `AbortSignal` 解耦                                                                                                                       | 断连仍按已交付 Token 100% 落账                             |
| **网关 `SIGKILL` 强杀**        | Hold 为 30s 可续租 ZSET 项 + 网关 15s 心跳；Worker 30s 清扫过期或死节点 hold（幂等 `HDEL == 1`）并从 PG 同步余额                                                                     | 0 泄漏 `reserved_atoms`、0 永久锁死余额、0 丢已提交账单    |
| **赠金/订阅跨零点过期**        | `next_expiry_ms` 写入 Redis Hash，Lua 命中 `now >= next_expiry_ms` 强制同步重水化；Worker 落账 `GRANT_EXPIRE` / `SUBSCRIPTION_EXPIRE`                                                | 过期后 0 毫秒即可拦截超用                                  |
| **支付拒付（Chargeback）**     | 锁定 `[referee_org_id, referrer_org_id]` 升序 `wallets FOR UPDATE`：扣现金（允许入 `frozen_debt`）+ 回冲未消耗 `TOPUP_BONUS` 与推广人未消耗 `REFERRAL_REWARD`                        | 跨组织 0 死锁、I1–I6 保持 0 偏差                           |
| **生产 Redis 故障**            | 配置 `REDIS_URL` 时 Fail-Closed 返回 `503` 且 `/readyz` 不就绪                                                                                                                       | 绝不放行失控请求刷穿上游账单                               |

---

## 5. OAuth、支付 SPI、Agent 兼容与双前端规范

### 5.1 OAuth 2.0 登录（GitHub + Google）与 Cookie 会话安全

- 端点：`GET /api/v1/auth/oauth/:provider/start`、`GET /api/v1/auth/oauth/:provider/callback`。
- 强制安全契约：
  1. Redis 单次状态 `oauth_state:{state}`（`TTL=300s`，含 `provider`, `code_verifier`, `cookie_nonce_hash`, `referral_code`, `return_to`），回调时通过 **`GETDEL`** 消费并核验 HttpOnly Cookie Nonce；`return_to` 仅允许站内相对路径 `/^\/(?![\/\\])/`（阻断 `//evil.com` 与 `/\evil.com`）；已禁用用户（`users.disabled = true`）100% 拒绝登录。
  2. GitHub 强制校验 `/user/emails` 的 `primary && verified` 并同时发送 PKCE + `client_secret`；Google 严格验签 ID Token 的 `iss`/`aud`/`exp`/`nonce`/`email_verified`。
  3. **防预注册账号劫持（零残留后门）**：若 OAuth 邮箱匹配到本地已有用户但本地 `users.email_verified = false`，原子执行：`password_hash = NULL`、吊销该用户全部既有 `sessions`、吊销其创建的全部 `api_keys`（并写入 `stg:key:revoked:{keyHash}`）、作废 `invited_by_user_id = user.id` 及个人组织名下全部未接受 `org_invitations`、移除其非自身组织的 `org_members` 关系、置 `email_verified = true` 后再绑定 `oauth_accounts`。
  4. 浏览器会话使用分域名独立 Cookie（HTTPS 下 `__Host-stg_client_session` / `__Host-stg_admin_session`，显式 `INSECURE_LOCAL_DEV=1` 允许本地 HTTP `stg_*_session`），属性 `HttpOnly; SameSite=Lax`；对**全部非 GET/HEAD/OPTIONS 请求（包括 `application/json`，绝不仅限表单 Content-Type，仅豁免 `/api/v1/webhooks/payments/*`）**强制执行自定义 `Origin` / `Sec-Fetch-Site` 严格同源 CSRF 校验，前端 Axios 与 `postPlaygroundRequest` 统一启用 `credentials: "include"`。

### 5.2 统一 Payment SPI（`packages/payments`）、退款与跨币种返佣

- 回调路由统一挂载于 `/api/v1/webhooks/payments/:provider`（豁免会话认证与 CSRF，读取原始 `ArrayBuffer` 字节流验签）：
  1. **Stripe**：校验 `Stripe-Signature` 原始字节 HMAC（300s 容差）+ 核对 `amount_total`/`currency` + 原子 `PENDING -> PAID` + 订阅 `invoice.paid`/`customer.subscription.deleted`/`invoice.payment_failed` + 官方 Invoice PDF 直连。
  2. **支付宝（Alipay）**：RSA2 验签 + 核对 `app_id`/`seller_id`/`total_amount`/`trade_status` + 幂等入账 + 严格返回纯文本 `"success"`。
  3. **微信支付（WeChat Pay v3）**：先校验 `Wechatpay-Timestamp`/`Nonce`/`Signature`/`Serial`（300s 容差，支持平台公钥/证书缓存轮换），再执行 AEAD-AES-256-GCM 解密并核对金额。
  4. **易支付（EPay）**：验签后必须**主动调用服务端查单接口 `act=order`** 核实已支付状态与金额，杜绝无时间戳 MD5 回调重放/伪造。
- **退款与拒付回冲规则**：
  - **自愿订单退款（`REFUND`）**：锁定 `[referee_org_id, referrer_org_id]` 升序 `wallets FOR UPDATE`，要求 `wallets.cash_atoms >= refund_atoms`（不足则拒绝），并同步回冲未消耗 `TOPUP_BONUS` 与推广人未消耗 `REFERRAL_REWARD`（防充值领赠金/返佣后立刻退款套利）；
  - **强制拒付（`CHARGEBACK`）**：同锁序强制扣现金（允许入 `frozen_debt = true`）并回冲未消耗赠金与返佣；
  - **单笔推理账单退款（`CHARGE_REFUND`）**：管理端针对异常计费单笔发起，锁定 `wallets FOR UPDATE` 后校验 `refunded_atoms + amount <= customer_cost_atoms`；其中属于原现金扣减的份额退回 `wallets.cash_atoms`（`cash_delta_atoms = +cash_refund`），原非现金份额（订阅/赠金）发放为一条新的无过期 `wallet_grants`（`source = 'ADMIN_GRANT'`，`grant_delta_atoms = +grant_refund`，绝不回写已过期赠金或撑爆 `subscriptions.allowance_atoms`），写 `CHARGE_REFUND` 流水、递增 `balance_version` 同步 Redis，并原子递增 `usage_daily_rollups.refunded_atoms`（Worker 增量刷新不读取该列，避免双重计入）。
- **跨币种邀请返佣与欠费展示**：若推荐人组织与被推荐人组织币种不同（`USD` ↔ `POINTS`），返佣金额按 `platform_settings.points_per_usd` 精确整数换算为推荐人组织币种入账；当 `frozen_debt = true` 时，前端与余额 API 显式返回 `frozen_debt: true` 及待补平欠款额，且须补平 `cash_atoms >= 0` 后方可解除冻结。

### 5.3 主流客户端与 Agent 零报错兼容矩阵

- 清理 `packages/ai` 的旧 WASM 钩子，保持其零 `@gateway/*` 依赖、显式导出列表与共享请求/响应边界，新增 `tests/compatibility/` 专项套件覆盖 Claude Code、Codex、Cursor/Cline、OpenAI/Anthropic/Gemini SDK；
- 当组织处于低余额或 API Key 带有 `spend_limit_atoms` 时，准入层根据预占的 `max_est_atoms` 预算调用 `packages/ai` 钳制上游 `max_tokens`，确保并发结算严格不突破限额（B3）。

---

## 6. 量化硬性验收标准总表（维度 A–F）

所有验收指标均须在真实隔离环境下实测取证，严禁估算、跳测或放宽门槛。

### 维度 A：3 分钟开箱、容器化与子域名隔离

| 验收项                         | 前置条件                                                                                  | 硬性数值指标                                                                                                                                                                             | 验证入口                                      |
| ------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| **A1. 一键冷启动耗时**         | 镜像已构建/拉取，全新空数据卷执行 `docker compose up -d`                                  | `api.` / `app.` / `admin.` 三域名 `/readyz = 200` 总耗时 **`<= 60 s`**                                                                                                                   | `scripts/verify-quickstart.ts`                |
| **A2. 首条请求完成耗时**       | 经 60 秒初始化向导配置 1 个上游 Key 到跑通首条推理请求                                    | 端到端总耗时 **`<= 180 s`**                                                                                                                                                              | `tests/integration/v6-quickstart.test.ts`     |
| **A3. 单机全栈空闲内存**       | 标准 Docker Compose（PG `shared_buffers=128MB`，Caddy `tls internal` 或本地 dev profile） | `gateway + console-api + worker + caddy` 合计 RSS **`<= 512 MiB`**；含 PG 17 + Redis 7 全栈总内存 **`<= 1.0 GiB`**                                                                       | `docker stats` 实测采集                       |
| **A4. 子域名与 CSRF 安全隔离** | 三子域名（`api.`/`app.`/`admin.`）独立端口/域名反代                                       | `api.` 拒绝全部 `/api/v1/*` & `/admin/v1/*`（`404`，**`100%`**）；`app.` 与 `admin.` Cookie 交叉访问拒绝率 **`100%`**（`401`）；跨源非只读请求无合法 `Origin` 拒绝率 **`100%`**（`403`） | `tests/integration/v6-subdomain-auth.test.ts` |

### 维度 B：资金扣款一致性与防薅羊毛对抗（零妥协）

| 验收项                            | 硬性数值指标                                                                                                                                                                                      | 验证入口                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **B1. 六项守恒不变量（I1–I6）**   | 所有集成、并发、浸泡、强杀与冷月卸载后 `auditBillingConservation(db, redis)`：**I1–I6 全部 `=== 0` atoms 偏差、`0` 重复 `request_id`**                                                            | 内置于全部资金集成与压测脚本                       |
| **B2. 极低余额并发防刷穿**        | 余额 `$0.01`（及等价 `10 POINTS`）发起 **100 并发** 128K 长上下文高估算请求：**`0` 笔越界放行**，全部 `402`                                                                                       | `tests/integration/v6-billing-consistency.test.ts` |
| **B3. 限额 Key 并发防超额**       | 日限额 `$1.00`（及 `1,000 POINTS`）Key 发起 **200 并发**（含输出上限钳制 + 跨 UTC 零点窗口切换测试）：**总结算额 `<=` 限额（`0` 笔超限）**                                                        | `tests/integration/v6-billing-consistency.test.ts` |
| **B4. 结算与充值交错防乱序**      | 单组织 **100 并发** 结算 + **20 并发** 充值/退款/调账/赠金过期并发交错：**`0` 死锁、`0` `balance_version` 倒退**，排空后 Redis↔PG 偏差 **`=== 0` atoms**                                          | `tests/integration/v6-billing-consistency.test.ts` |
| **B5. 支付/兑换/返佣幂等与拒付**  | 支付 Webhook 50 并发重放、兑换码 50 并发领取、返佣 20 并发触发：**精确入账 `=== 1` 次**；自邀返佣拒绝率 **`100%`**；拒付跨组织回冲 **`0` 死锁** 且 I1–I6 全 `0`                                   | `tests/integration/v6-payments-and-growth.test.ts` |
| **B6. 强杀崩溃恢复（`SIGKILL`）** | 压测进行中 `SIGKILL` 杀掉 `gateway`（16 笔在途 hold + 客户端流末强制断连）：Worker 恢复周期后孤儿 hold **`=== 0`**、Redis `reserved_atoms === 0`、Redis↔PG 偏差 **`=== 0` atoms**、已交付流零白嫖 | `scripts/verify-durability.ts`                     |
| **B7. 双币种独立与毛利汇总**      | 同实例并行运行 `USD` 与 `POINTS` 企业各 500 笔混合调用：组织币种修改拒绝率 **`100%`**；`usage_daily_rollups` 刷新后两类企业营收与全站 USD 口径毛利与明细逐笔加总偏差 **`=== 0` atoms**            | `tests/integration/v6-dual-currency.test.ts`       |

### 维度 C：全耐久性能、吞吐与存储

- **统一测量前置条件**：参考机（本机 Apple M4 10C / 16 GiB），隔离 PG 17（`fsync=on, full_page_writes=on, synchronous_commit=on, wal_compression=lz4, shared_buffers=2GiB, max_wal_size=4GiB`）+ **真实启用隔离 Redis 7/8（所有 C1–C5 全程开启 Redis，且 `SYNC_SETTLE` 按微批流水线批量发送）** + 本地 0ms Mock 上游（C5 设为 `150 ms`）+ `errors_only` 日志；结算车道按组织哈希分片、双节点 C3/C5 启用 `tenant_affinity=1` 避免跨节点同钱包锁争用；自适应微批低载刷新 `<= 1.5 ms`；`tail_drift_ratio = P99(后半段 30s) / P99(前半段 30s)`。

| 验收项                        | 压测场景                                                                                              | 硬性数值指标                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1. 低并发延迟**            | 1 节点 `gateway` + Redis，32 组织 @ 32 并发（5s）                                                     | P50 **`<= 3.50 ms`**、P99 **`<= 8.00 ms`**、`errors = 0`                                                                                        |
| **C2. 单节点极限吞吐与 WAL**  | 1 节点 `gateway` + Redis，32 组织 @ 1,024 并发（5s）                                                  | 吞吐 **`>= 15,000 RPS`**、WAL **`<= 900 B/req`**、`errors = 0`                                                                                  |
| **C3. 双节点水平扩展**        | 2 节点 `gateway` + Redis，32 组织 @ 1,024 并发（5s）                                                  | 吞吐 **`>= 22,000 RPS`**、WAL **`<= 900 B/req`**、`errors = 0`                                                                                  |
| **C4. 限额 Key + 热点偏斜**   | 1 节点 `gateway` + Redis，100 全限额 `DAILY` Key + 25% 2 热点 @ 512 并发（5s）                        | 吞吐 **`>= 14,000 RPS`**、P99 **`<= 50.0 ms`**、WAL **`<= 1,100 B/req`**、`errors = 0`                                                          |
| **C5. 60 秒商业高并发浸泡**   | 2 节点 `gateway` + `worker` + Redis + 100 限额 Key + 25% 热点 + `150 ms` 延迟 @ **2,048 并发**（60s） | `errors = 0`、`duplicates = 0`、**`tail_drift_ratio <= 1.25`**、排空对账后 **Redis↔PG 偏差 `=== 0` atoms**、I1–I6 全 `0`                        |
| **C6. O(1) 冷月分区归档卸载** | 写入 10 万行冷月 `usage_charges` 并导出归档后卸载                                                     | `DETACH + DROP` 耗时 **`<= 500 ms`**、篡改清单拒绝率 **`100%`**、卸载后 I4 守恒偏差 **`=== 0`**、`usage_daily_rollups` 历史报表偏差 **`=== 0`** |

### 维度 D：主流客户端与 Agent 零报错兼容矩阵

| 客户端 / 协议域                           | 必过场景与最低用例数                                                                                                                                                                                |      硬性指标 |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------: |
| **D1. Claude Code（Anthropic Messages）** | `/v1/messages` 流/非流、`ephemeral_5m` & `1h` Cache 计费、Extended Thinking 与 `signature` 保真、Tool Use 流式 `input_json_delta`、`/v1/messages/count_tokens`、`anthropic-beta` 过滤（`>= 12` 条） | **100% PASS** |
| **D2. Codex（OpenAI Responses）**         | `/v1/responses` 全套 SSE 生命周期事件、reasoning item、function_call 流式拼接、structured outputs、usage 计量（`>= 8` 条）                                                                          | **100% PASS** |
| **D3. Cursor / Cline / OpenAI Chat**      | `/v1/chat/completions`、`stream_options.include_usage`、多 tool call index 对齐、`400/422` 错误原样保真透传、OpenRouter 扩展参数（`>= 10` 条）                                                      | **100% PASS** |
| **D4. Gemini & 多模态 + 无损切换**        | Gemini `generateContent`/`streamGenerateContent`、图像/Embedding、首字前 429/5xx 切 Key & 切渠道无损恢复、首字后断连按实计费（`>= 12` 条）                                                          | **100% PASS** |

### 维度 E：上游供给、商业闭环、OAuth 与双前端

| 验收项                           | 硬性数值指标                                                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **E1. 内置 Provider 与号池路由** | 内置纯 TS Provider 预设 **`>= 25` 个**；4 种路由策略（`cost`/`latency`/`throughput`/`priority`）全通过；单 Key 429 冷却期同渠道健康 Key 成功率 **`100%`**；社区价格目录同步差异预览与原子生效全通过                                                                                 |
| **E2. OAuth 登录安全闭环**       | GitHub + Google OAuth 2.0：PKCE 校验、单次 `state` 重放拒绝率 **`100%`**、跨站/反斜杠 `return_to` 拒绝率 **`100%`**、禁用用户拒绝率 **`100%`**、未验证本地邮箱防预注册劫持（旧密码清空 + 旧会话/`api_keys`+`stg:key:revoked`/未接受 `org_invitations`/非自身成员吊销率 **`100%`**） |
| **E3. 支付 SPI + 商业化全链路**  | Stripe + 支付宝 + 微信支付 v3 + 易支付 **4 种** 适配器验签与幂等回调 **100% PASS**；套餐 → 最早过期赠金 → 现金三层扣减顺序 **100% PASS**；发票生成/CSV 导出、兑换码、返佣全链路 **100% PASS**                                                                                       |
| **E4. 双前端门禁**               | `apps/front-client` 与 `apps/front-admin` 各自 `typecheck`、`eslint`、`vitest`、`vite build` **0 错误、0 警告**                                                                                                                                                                     |

### 维度 F：代码瘦身与工程质量门禁

（由入库脚本 `scripts/count-loc.ts` 统计 `apps/`、`packages/`、`native/` 下非测试 `.ts`/`.tsx`/`.sql`/`.rs` 文件总行数）

| 验收项                       | `main@87867fb7` 实测基线                  | v6 硬性目标                                                                                                                                                                                          |
| ---------------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1. 全仓库非测试代码总量** | `242,228` 行                              | **`<= 135,000` 行**（减重 `>= 44%`）                                                                                                                                                                 |
| **F2. 核心账本与数据层规模** | `packages/ledger`: `37,097` 行            | `packages/db + packages/billing` **`<= 6,500` 行**；`packages/payments` **`<= 2,500` 行**                                                                                                            |
| **F3. 数据库初始化迁移数**   | `126` 个（84 Gateway + 42 Console）       | **`1` 个**（`0001_v6_baseline.sql`）                                                                                                                                                                 |
| **F4. 原生与重型移除项**     | `native/` 6 文件、`apps/ops-cli/` 34 文件 | 均为 **`0` 文件**                                                                                                                                                                                    |
| **F5. 静态与规范门禁**       | —                                         | `bun run check` **0 错**、`bun run lint` **0 警告 0 错**（单文件 `<= 800` 行且按职责合理组织）、`bun run fmt:check` **100% 格式化**、`bun run openapi:check` **PASS**、源码/SQL 注释行数 **`=== 0`** |
| **F6. 独立对抗审查**         | —                                         | 核心资金账本、Redis Lua 预占、支付幂等、OAuth 安全、分区卸载与最终全仓 diff 均经独立只读对抗审查至 **`VERDICT: CLEAN`**                                                                              |

---

## 7. 任务图与分阶段编排路线（`/task-orchestrator` + `/repo-migration`）

遵循**垂直切片、严格依赖、先核验再推进、合理按领域拆分文件**原则，分为 5 个阶段共 **14 个可独立核验的任务节点**：

| 阶段                                           | 任务 ID  | 交付与写入范围                                                                                                                                                                                                                                                                                                                                                                                                     | 依赖       | 验收命令 / 证据                                                                                                        |
| ---------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Phase 1：骨架瘦身、技术栈升级与单库基线**    | **T1.1** | 升级 Bun `1.5.0`、`@types/bun@1.5.0`、`hono@5.x`、统一 `zod` 版本；删除 `native/`、`apps/ops-cli/`、AOT 脚本与 CI `cargo build`；更新 `packages/ai` 移除 14 个 WASM 导出；重构 `packages/kernel` 为显式 `CURRENCY_DECIMALS = { USD: 9, POINTS: 6 }`；精简 `packages/runtime`（移除供应商冷却/补贴耦合，升级版本化 AES-256-GCM 密钥环）                                                                             | —          | `bun run check && bun run lint`（`ai`/`kernel`/`runtime` 单测全绿）                                                    |
|                                                | **T1.2** | 落地 `packages/db`（`0001_v6_baseline.sql` 29 表 + 3 个月分区跑道 + 跨月唯一触发器 + Drizzle Schema + 分区卸载工具 + 连接池/超时封装）并移除旧 `packages/ledger` 与旧双库迁移                                                                                                                                                                                                                                      | T1.1       | `packages/db` 真 PG 迁移/分区/触发器集成测试通过                                                                       |
|                                                | **T1.3** | 落地 `packages/contracts` v6 契约与 `packages/providers`（25+ 纯 TS Provider 预设、纯 TS PII 脱敏、可选 Moderation Webhook、社区价格目录解析器），移除旧 `packages/plugin-engine`；更新 `tests/unit/architecture.test.ts` 与 `scripts/count-loc.ts`                                                                                                                                                                | T1.1, T1.2 | `tests/unit/architecture.test.ts` 与 `packages/providers` 单测全绿                                                     |
| **Phase 2：资金一致性引擎、防刷穿与智能路由**  | **T2.1** | 落地 `packages/billing`：Redis ZSET+HASH Lua `QuotaGuard`（30s 可续租 hold + 心跳 + `next_expiry_ms` + `stg:config:epoch` + `stg:key:revoked` 吊销墓碑）与 `MemoryQuotaGuard`；PG 按组织分片自适应同步微批结算（裸 `ON CONFLICT DO NOTHING` + 异常二分隔离 + 三层扣减 + `api_key_spend_buckets` + 单调 `balance_version`）；`auditBillingConservation`（I1–I6）；订单退款/`CHARGE_REFUND`/拒付回冲与 O(1) 冷月卸载 | T1.2       | `v6-billing-consistency.test.ts`、`v6-dual-currency.test.ts` 实测 B1–B4, B7, C6 全绿                                   |
|                                                | **T2.2** | 重构 `apps/gateway`（纯推理面 `/v1/*`，移除全部 `internal-*.ts`，接入 `packages/billing` + `packages/providers` + 多 Key 号池独立冷却 + 4 策略智能路由 + 移植 v5.1 JS 热路径优化 + `max_tokens` 预算钳制 + 独立 AbortSignal 结算）与 `apps/worker`（PG 选主、30s 孤儿 hold 清扫、Redis↔PG 对账、1s/水位线 `usage_daily_rollups` 刷新、探活、软预算检查、价格同步、3 月分区跑道、用量告警）                         | T1.3, T2.1 | `apps/gateway` & `apps/worker` 单测 + 真 PG/Redis 路由/号池/故障切换集成测试通过                                       |
|                                                | **T2.3** | **Phase 2 独立对抗审查（R1）**：只读审查 `packages/db`、`packages/billing`、`apps/gateway`、`apps/worker` 的资金守恒、Lua 预占、并发锁序、跨月唯一性与断连结算，修复至 `VERDICT: CLEAN`                                                                                                                                                                                                                            | T2.2       | 独立审查 `VERDICT: CLEAN` + 回归用例全绿                                                                               |
| **Phase 3：主流客户端与 Agent 零报错兼容矩阵** | **T3.1** | 基于 `packages/ai` 与 `apps/gateway` 补齐并验证 `tests/compatibility/`：Claude Code（D1 >= 12）、Codex（D2 >= 8）、Cursor/Chat（D3 >= 10）、Gemini/多模态/无损切换（D4 >= 12），含 `apps/mock-providers` Hono v5 升级                                                                                                                                                                                              | T2.2       | D1–D4 全量兼容矩阵 100% PASS                                                                                           |
| **Phase 4：商业变现闭环、OAuth 与双前端改造**  | **T4.1** | 落地 `packages/payments`（统一 Payment SPI：Stripe + 支付宝 RSA2 + 微信支付 v3 + 易支付主动核单 + 发票与返佣编排）                                                                                                                                                                                                                                                                                                 | T2.1       | Payment SPI 验签/幂等/退款/拒付单元与集成测试通过                                                                      |
|                                                | **T4.2** | 重构 `apps/console-api`（移除全部双库同步与 Outbox 消费；独立 `:8092` 开发者面 + `:8093` 管理面；GitHub/Google OAuth 2.0 + 分域名 Cookie + 全非安全方法含 `application/json` 的自定义 `Origin`/`Sec-Fetch-Site` CSRF 防护；组织/成员/Key；渠道号池/价格同步；支付/套餐/发票/兑换码/返佣；60 秒首启向导；`admin_audit_logs`）；重写 `scripts/openapi.ts`                                                            | T2.2, T4.1 | `v6-payments-and-growth.test.ts`、`v6-subdomain-auth.test.ts`、`v6-quickstart.test.ts`、B5/E2/E3、`openapi:check` 全绿 |
|                                                | **T4.3** | 改造 `apps/front-client`（`credentials: "include"`、GitHub/Google OAuth 登录、按 `USD`/`POINTS` 自适应展示、自助充值/套餐/发票/兑换码/推广页）与瘦身改造 `apps/front-admin`（删旧重页面，落地 60 秒向导、渠道多 Key 号池、价格目录同步预览、商业订单/退款/发票、毛利与健康看板）                                                                                                                                   | T4.2       | 双前端各自 `typecheck` / `eslint` / `vitest` / `vite build`（E4）全绿                                                  |
|                                                | **T4.4** | **Phase 4 独立对抗审查（R2）**：只读审查 OAuth 防劫持、CSRF/子域名 Cookie 隔离、4 种支付 Webhook 验签幂等与权限越权，修复至 `VERDICT: CLEAN`                                                                                                                                                                                                                                                                       | T4.3       | 独立审查 `VERDICT: CLEAN` + 回归用例全绿                                                                               |
| **Phase 5：容器开箱、全耐久性能认证与收口**    | **T5.1** | 落地根 `Dockerfile`（单预构建多入口镜像 + 静态双前端）、`docker-compose.yml`、三子域名 `infra/Caddyfile` 与 `scripts/verify-quickstart.ts`；验证 A1–A4（3 分钟开箱、内存 `<= 1.0 GiB`、三子域名隔离）                                                                                                                                                                                                              | T4.3       | A1–A4 实测全部 PASS                                                                                                    |
|                                                | **T5.2** | 适配 `scripts/bench-prod*.ts` 与 `scripts/verify-durability.ts`（Redis 全程启用 + `SIGKILL` 恢复 + I1–I6 守恒）；跑齐 C1–C6 全耐久基准与 B6 强杀耐久演练；产出 `docs/performance/v6-verification.md` 与新版中英文 `README.md`                                                                                                                                                                                      | T5.1       | C1–C6、B6、F1–F5 全量 `bun run verify` 实测 PASS                                                                       |
|                                                | **T5.3** | **最终全仓独立对抗审查（R3）**与交付核验：核对 `git status`、维度 A–F 全项实测证据表与零遗留缺陷                                                                                                                                                                                                                                                                                                                   | T5.2       | 最终审查 `VERDICT: CLEAN`，维度 A–F **100% PASS**                                                                      |
