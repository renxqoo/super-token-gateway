# 01. 单库数据模型、多币种账本与资金一致性协议

- **所属总纲**：[Super Token Gateway v6 架构设计与验收总纲](../v6-architecture-and-plan.md)
- **迁移策略**：
  - `0001_v6_baseline.sql`：已落地的 v6 轻量化基础单库（29 张核心表，保持不动以便已部署环境平滑升级）；
  - `0002_v6_business_parity.sql`：增量业务对齐迁移，补齐动态多币种、汇率、全模态定价与峰谷规则、异步任务、请求排障日志、渠道健康干预、客户告警、路由偏好、企业成员子配额与异常用量监控（**新增 13 张表，全库合计 42 张职责单一的表**，零双库投影表、零 Outbox 同步表、零供应商资金池表）。
- **连接池与语句超时隔离（PG `max_connections = 200`）**：
  - `apps/gateway`：连接池上限 `12`，`statement_timeout = 3s`，`idle_in_transaction_session_timeout = 10s`；
  - `apps/console-api`：连接池上限 `12`，`statement_timeout = 15s`，`idle_in_transaction_session_timeout = 10s`（大列表与 CSV 导出强制日期范围与 keyset 分页）；
  - `apps/worker`：直连会话（禁止经过事务级池化代理），连接池上限 `4`。

---

## 1. 单库 PostgreSQL 17 全量表模型（42 张表）

### 1.1 身份、OAuth、组织与企业协作域（10 张表）

| 表名                            | 来源                 | 核心列与约束                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                         | `0001`               | `id`, `email` (unique + lowercase), `email_verified`, `password_hash` (nullable), `name`, `avatar_url`, `role` (`USER` \| `SUPER_ADMIN`), `disabled`, `created_at`                                                                                                                                                                                                                                                                                 |
| `oauth_accounts`                | `0001`               | `id`, `user_id`, `provider` (`github` \| `google`), `provider_account_id`, `email`, `created_at`；唯一 `(provider, provider_account_id)`                                                                                                                                                                                                                                                                                                           |
| `sessions`                      | `0001`               | `id`, `user_id`, `audience` (`client` \| `admin`), `token_hash` (unique), `expires_at`, `ip`, `user_agent`, `created_at`（支持门户查看与按 `session_id` 主动踢出）                                                                                                                                                                                                                                                                                 |
| `organizations`                 | `0001` + `0002` 扩展 | `id`, `name`, `slug` (unique), `kind` (`PERSONAL` \| `TEAM`), **`settlement_currency`（`0002` 移除 `IN ('USD','POINTS')` 硬编码，改为外键 `REFERENCES currencies(code)`；触发器放宽为“零流水允许修改并同步改 `wallets.currency`，已有任意资金/订单/用量记录后永久锁定”）**, `customer_group_id` (nullable，`0002` 新增，用于商业调价匹配), `referral_code`, `referred_by_org_id`, `min_balance_atoms`, `max_concurrency`, `disabled`, `created_at` |
| `org_members`                   | `0001` + `0002` 扩展 | `organization_id`, `user_id`, `role` (`OWNER` \| `ADMIN` \| `MEMBER`), `suspended` (`BOOLEAN DEFAULT false`，`0002` 新增), `created_at`；主键 `(organization_id, user_id)`                                                                                                                                                                                                                                                                         |
| `org_invitations`               | `0001`               | `id`, `organization_id`, `invited_by_user_id`, `email`, `role`, `token_hash` (unique), `expires_at`, `accepted_at`                                                                                                                                                                                                                                                                                                                                 |
| `org_billing_profiles`          | **`0002` 新增**      | `organization_id` (PK), `legal_name`, `tax_id`, `billing_email`, `address_line1`, `city`, `country`, `updated_at`（开票自动快照至 `invoices.billing_profile`）                                                                                                                                                                                                                                                                                     |
| `org_routing_preferences`       | **`0002` 新增**      | `organization_id` (PK), `default_provider_sort` (`default` \| `price` \| `latency` \| `throughput`), `allowed_providers` (`TEXT[]`), `ignored_providers` (`TEXT[]`), `fallback_models` (`TEXT[]`), `zdr_only` (`BOOLEAN DEFAULT false`), `playground_presets` (`JSONB`), `updated_at`                                                                                                                                                              |
| `api_keys`                      | `0001` + `0002` 扩展 | `id`, `organization_id`, `created_by_user_id`, **`member_user_id`**（`0002` 新增，nullable，绑定成员子配额执行作用域）, `name`, `key_prefix`, `key_hash` (unique), `allowed_models` (`TEXT[]`), `tags` (`TEXT[] DEFAULT '{}'`，`0002` 新增), `rpm_limit`, `tpm_limit`, `max_concurrency`, `spend_limit_atoms`, `spend_limit_window` (`DAILY` \| `MONTHLY` \| `LIFETIME`), `enabled`, `expires_at`, `last_used_at`, `created_at`                    |
| `enterprise_member_allocations` | **`0002` 新增**      | `id` (UUIDv7), `organization_id`, `user_id`, `currency` (FK `currencies`), `allocated_atoms` (`> 0`), `spent_atoms` (`>= 0`), `expires_at` (nullable), `revoked_at` (nullable), `revoked_by_user_id`, `reason`, `allocation_version` (`BIGINT DEFAULT 0`), `created_at`；唯一部分索引 `(organization_id, user_id) WHERE revoked_at IS NULL`（注：采用单活配额行或累计配额账本，避免 `main` 中复杂的双轨 `wallet_lots` 切分，详见第 3.3 节）        |

### 1.2 币种、汇率、标准定价与调价域（5 张表）

| 表名                    | 来源            | 核心列与约束                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `currencies`            | **`0002` 新增** | `code` (PK, `^[A-Z]{3,8}$`), `name`, `symbol` (如 `$`, `¥`, `pts`), `decimals` (`SMALLINT CHECK (decimals BETWEEN 0 AND 9)`), `minor_digits` (`SMALLINT CHECK (minor_digits BETWEEN 0 AND 4)`，法币最小支付分单位), `kind` (`FIAT` \| `VIRTUAL`), `settlement_enabled` (`BOOLEAN DEFAULT true`), `fiat_payment_enabled` (`BOOLEAN DEFAULT false`), `created_at`。种子预置：`USD` (`9`/`2`/`FIAT`), `CNY` (`9`/`2`/`FIAT`), `POINTS` (`6`/`0`/`VIRTUAL`)                                                                                                                                                                |
| `fx_rate_versions`      | **`0002` 新增** | `id` (UUIDv7), `base_currency` (FK `currencies`), `quote_currency` (FK `currencies`), `rate_numerator` (`NUMERIC(38,0) > 0`), `rate_denominator` (`NUMERIC(38,0) > 0`), `effective_from`, `effective_to` (nullable), `cancelled_at` (nullable), `source_digest` (sha256), `created_at`；约束 `base_currency <> quote_currency`、非撤销同对同生效时间唯一                                                                                                                                                                                                                                                               |
| `price_versions`        | **`0002` 新增** | `id` (UUIDv7), `model_id` (FK `models`, nullable 支持共享模板), `operation` (`TEXT DEFAULT '*'`, 支持 17 操作或 `*`), `side` (`CUSTOMER` \| `SUPPLIER`), `currency` (FK `currencies`), `basis` (`PROVIDER_USAGE` \| `INPUT_CHARACTERS` \| `REQUEST_COMPLETION`), `rates` (`JSONB` 有理数映射，覆盖全部 26 维), `ceilings` (`JSONB` 预占上限), `pricing_spec` (`JSONB`：`media_pricing`, `quantizers`, `cliff`, `progressive`, `matrix`, `reasoning_rate`, `min_charge_atoms`, `max_charge_atoms`), `version` (`INTEGER >= 1`), `effective_from`, `source` (`MANUAL` \| `SYNC`), `source_digest` (sha256), `created_at` |
| `pricing_modifiers`     | **`0002` 新增** | `id` (UUIDv7), `name`, `layer` (`PRODUCT` \| `COMMERCIAL`), `kind` (`MULTIPLIER` \| `EXACT_RATE_CARD`), `stacking` (`MULTIPLY` \| `BEST_FOR_CUSTOMER` \| `EXCLUSIVE`), `priority` (`INTEGER DEFAULT 0`), `enabled`, `effective_from`, `effective_to`, **`time_windows` (`JSONB` 数组，峰谷时段规则)**, `match` (`JSONB`：按 `side`/`currency`/`model`/`operation`/`execution_mode`/`service_tier`/`region`/`organization_id`/`customer_group_id`/`channel_id`/`attrs` 匹配), `multiplier_numerator`, `multiplier_denominator`, `rate_card_price_version_id` (FK `price_versions`), `created_at`, `updated_at`          |
| `org_pricing_overrides` | **`0002` 新增** | `id` (UUIDv7), `organization_id` (FK `organizations`), `model_id` (FK `models`), `operation` (`TEXT DEFAULT '*'`), `override_kind` (`EXACT_PRICE` \| `MULTIPLIER`), `price_version_id` (FK `price_versions`), `multiplier_numerator`, `multiplier_denominator`, `enabled`, `created_at`, `updated_at`；唯一部分索引 `(organization_id, model_id, operation) WHERE enabled`                                                                                                                                                                                                                                             |

> **向后兼容迁移说明**：`0002_v6_business_parity.sql` 将现有 `pricing_catalog` 中已存在的记录自动无损迁移为对应 `price_versions`（拆分为 `SUPPLIER` USD + `CUSTOMER` USD + 可选 `CUSTOMER` POINTS 标准价卡），将现有 `platform_settings.points_per_usd` 种子化为 `fx_rate_versions`（`USD -> POINTS`）与默认 `USD -> CNY` 初始参考汇率，迁移完成后彻底移除旧 `pricing_catalog` 表与旧扁平字段，不保留双轨死表。

### 1.3 供给、渠道号池、模型目录与运行时健康域（8 张表）

| 表名                        | 来源                 | 核心列与约束                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform_settings`         | `0001`               | `key` (PK), `value` (`JSONB`), `updated_at`（全局默认币种、基准报表币种 `reporting_base_currency`、注册赠金、返佣比例、默认风控与授信/预扣策略、日汇总水位线、SMTP 配置等）                                                                                                                                                                                                                                                                |
| `admin_audit_logs`          | `0001`               | `id` (UUIDv7), `actor_user_id`, `organization_id` (`0002` 新增 nullable，支持组织级审计查询), `action`, `target_type`, `target_id`, `payload` (`JSONB`), `ip`, `created_at`                                                                                                                                                                                                                                                                |
| `channels`                  | `0001` + `0002` 扩展 | `id`, `name`, `provider_preset`, `base_url`, `routing_policy` (`JSONB`), `cost_multiplier_bps`, `soft_budget_atoms`（原 `soft_budget_usd_atoms` 升级支持 `soft_budget_currency`）, `soft_budget_currency` (`0002` 新增 FK `currencies`, 默认 `USD`), `soft_budget_window`, `upstream_balance_snapshot` (`JSONB`, `0002` 新增，缓存主动探针拉取的上游余额与刷新时间), `priority`, `weight`, `enabled`, `auto_disabled_reason`, `created_at` |
| `channel_keys`              | `0001`               | `id`, `channel_id`, `label`, `encrypted_secret`（版本化信封 `v1:<kid>:<base64(iv                                                                                                                                                                                                                                                                                                                                                           | tag | ct)>`，AAD 绑定 `channel_key:${channel_id}:${id}`）, `secret_hint`, `weight`, `enabled`, `cooldown_until`, `consecutive_failures`, `last_error_code`, `created_at` |
| `channel_runtime_overrides` | **`0002` 新增**      | `channel_id` (PK FK `channels`), `forced_status` (`NORMAL` \| `DRAINING` \| `DISABLED`), `weight_override` (nullable), `priority_override` (nullable), `reason`, `expires_at` (nullable), `updated_by_user_id`, `updated_at`                                                                                                                                                                                                               |
| `channel_health_events`     | **`0002` 新增**      | `id` (UUIDv7), `channel_id`, `channel_key_id` (nullable), `event_type` (`PROBE_OK` \| `PROBE_FAIL` \| `CIRCUIT_OPEN` \| `CIRCUIT_RESET` \| `SOFT_BUDGET_DISABLED` \| `RUNTIME_OVERRIDE`), `http_status`, `latency_ms`, `error_code`, `detail` (`JSONB`), `created_at`（Worker 按保留窗口 30 天定期裁剪，不进入热路径同步事务）                                                                                                             |
| `models`                    | `0001` + `0002` 扩展 | `id`, `public_id` (unique), `display_name`, `provider_family`, `capabilities` (`TEXT[]`), **`allowed_operations` (`TEXT[] DEFAULT '{}'`，`0002` 新增，空数组表示按 `capabilities` 推导，非空则严格白名单)**, `context_window`, `max_output_tokens`, `enabled`, `created_at`                                                                                                                                                                |
| `model_routes`              | `0001` + `0002` 扩展 | `id`, `model_id`, `channel_id`, `upstream_model_id`, **`operations` (`TEXT[] DEFAULT '{}'`，`0002` 新增，支持单路由按操作分流，如文本走渠道 A、图像走渠道 B)**, `request_policy` (`JSONB`, `0002` 新增：参数覆写与上限), `retry_policy` (`JSONB`, `0002` 新增), `fallback_subsidy_policy` (`JSONB`, `0002` 新增：故障切换价差补贴上限), `priority`, `weight`, `enabled`；唯一约束 `(model_id, channel_id)`                                 |

### 1.4 客户账本、按月分区账单、异步任务与排障日志域（8 张表）

| 表名                            | 来源                 | 核心列与约束                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wallets`                       | `0001` + `0002` 扩展 | `organization_id` (PK), `currency` (**`0002` 改为 FK `currencies(code)`**), `cash_atoms` (`BIGINT`), `balance_version` (`BIGINT`), `frozen_debt` (`GENERATED ALWAYS AS (cash_atoms < 0) STORED`), `updated_at`                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `wallet_grants`                 | `0001` + `0002` 扩展 | `id`, `organization_id`, `currency` (FK `currencies`), `source` (`SIGNUP_BONUS` \| `TOPUP_BONUS` \| `REDEEM_CODE` \| `REFERRAL_REWARD` \| `ADMIN_GRANT`), `initial_atoms`, `remaining_atoms`, `expires_at`, `expired_at`, `reference_id`, `created_at`                                                                                                                                                                                                                                                                                                                                                                                    |
| `wallet_transactions`           | `0001` + `0002` 扩展 | 不可变流水：`id` (UUIDv7), `organization_id`, `idempotency_key` (unique), `kind`（保留全部 14 种，支持 `ASYNC_TASK_REFUND` 归口 `CHARGE_REFUND`）, `currency` (FK `currencies`), `sub_delta_atoms`, `grant_delta_atoms`, `cash_delta_atoms`, `grant_breakdown`, `subscription_id`, `reference_type`, `reference_id`, `balance_version`, `created_at`                                                                                                                                                                                                                                                                                      |
| `api_key_spend_buckets`         | `0001` + `0002` 扩展 | `(api_key_id, window_key)` PK，`currency` (FK `currencies`), `spent_atoms`, `spend_version`, `updated_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `usage_charges`                 | `0001` + `0002` 扩展 | **`PARTITION BY RANGE (created_at)` 按月分区**：保留所有精确计量列与 3 B-tree + 1 BRIN 索引及跨月唯一触发器；`0002` 扩展列：`customer_currency` (FK `currencies`), `supplier_currency` (FK `currencies`, 默认 `USD`), `supplier_cost_atoms` (`BIGINT`, 供应商原币种成本), `supplier_cost_usd_atoms` (`BIGINT`, 折算至 `USD` 便于跨币种毛利聚合), `subsidy_atoms` (`BIGINT DEFAULT 0`, 故障切换平台补贴差价), `pricing_snapshot` (`JSONB` 轻量审计摘要：价卡 ID/命中峰谷规则 ID/汇率 ID/阶梯索引/维度明细), `member_user_id` (nullable), `response_id` (nullable，支撑 `/v1/generation` 检索)                                              |
| `usage_charges_archived_months` | `0001` + `0002` 扩展 | `(month_start, currency)` PK，`currency` 改为 FK `currencies`，保留各维度聚合总和与 `manifest_sha256`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `usage_daily_rollups`           | `0001` + `0002` 扩展 | `(day, organization_id, api_key_id, model_id, channel_id)` PK，`customer_currency` 改为 FK `currencies`，增加 `subsidy_atoms`；继续由 Worker 按 `commit_xid < pg_snapshot_xmin(...)` 安全增量刷新                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `inference_request_logs`        | **`0002` 新增**      | **`PARTITION BY RANGE (started_at)` 按月分区**（默认保留 30–90 天 O(1) 卸载）：`request_id` (UUID), `started_at`, `charge_id` (nullable), `organization_id` (nullable), `api_key_id` (nullable), `operation`, `model_public_id`, `channel_id` (nullable), `http_status`, `duration_ms`, `ttft_ms`, `error_code`, `error_message`, `response_id`, `app_referer`, `app_title`, `tags` (`TEXT[]`), `attempts` (`JSONB` 数组：各次路由尝试的渠道/Key/耗时/HTTP 状态/错误码)。**仅异步微批落盘，不阻塞推理响应，不与结算同事务**                                                                                                               |
| `async_tasks`                   | **`0002` 新增**      | `id` (公开任务 ID), `request_id` (unique), `charge_id` (nullable), `organization_id`, `api_key_id`, `channel_id`, `channel_key_id`, `model_public_id`, `operation` (`videos` \| `batches`), `upstream_task_id`, `status` (`QUEUED` \| `PROCESSING` \| `SUCCEEDED` \| `FAILED` \| `CANCELLED`), `user_cancelled`, `upstream_billed`, `failure_category`, `refund_eligibility` (`PENDING` \| `AUTO_REFUNDED` \| `DENIED_USER_CANCELLED` \| `DENIED_POLICY_OR_CLIENT` \| `DENIED_UPSTREAM_BILLED` \| `DENIED_ABUSE_LIMIT` \| `MANUAL_REVIEW` \| `NOT_APPLICABLE`), `refund_tx_id`, `result_json`, `created_at`, `updated_at`, `completed_at` |

### 1.5 商业变现域（8 张表，与 `0001` 兼容并去币种硬编码）

`plans`、`subscriptions`、`payment_orders`、`payment_refunds`、`invoices`、`redeem_codes`、`redeem_code_claims`、`referral_rewards` 保持 `0001` 完整结构，仅在 `0002` 中将所有 `currency` / `credit_currency` / `fiat_currency` / `price_fiat_currency` 的硬编码 `IN (...)` 约束替换为外键 `REFERENCES currencies(code)`，并在 `payment_orders` 中新增 `fx_rate_version_id` 与 `fx_rate_snapshot` 记录充值法币到钱包币种的精确折算凭证。

### 1.6 客户告警、异常监控与通知域（4 张表，全部 `0002` 新增）

| 表名                     | 核心列与约束                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alert_rules`            | `id`, `organization_id`, `kind` (`LOW_BALANCE` \| `DAILY_SPEND` \| `ERROR_RATE`), `threshold_atoms` (`BIGINT`, 对应组织结算币种；`ERROR_RATE` 存万分比 `bps`), `webhook_url` (nullable, SSRF 校验), `notify_email` (nullable), `cooldown_seconds` (`DEFAULT 3600`), `enabled`, `last_triggered_at`, `created_at`, `updated_at`             |
| `alert_deliveries`       | `id`, `rule_id`, `organization_id`, `channel` (`WEBHOOK` \| `EMAIL`), `status` (`PENDING` \| `DELIVERED` \| `FAILED`), `payload` (`JSONB`), `attempts`, `next_attempt_at`, `last_http_status`, `last_error`, `created_at`, `delivered_at`                                                                                                  |
| `usage_monitor_findings` | `id`, `organization_id`, `api_key_id` (nullable), `rule_code` (`SPEND_SPIKE` \| `ERROR_BURST` \| `HIGH_REJECT_RATE` \| `KEY_ABUSE`), `severity` (`INFO` \| `WARN` \| `CRITICAL`), `status` (`OPEN` \| `ACKNOWLEDGED` \| `RESOLVED`), `window_start`, `window_end`, `metrics` (`JSONB`), `resolved_by_user_id`, `resolved_at`, `created_at` |
| `mail_jobs`              | `id`, `recipient_email`, `template` (`ORG_INVITE` \| `ALERT` \| `PASSWORD_RESET`), `subject`, `payload` (`JSONB`), `status` (`PENDING` \| `SENT` \| `FAILED`), `attempts`, `next_attempt_at`, `last_error`, `created_at`, `sent_at`                                                                                                        |

---

## 2. 资金扣款一致性核心协议（I1–I6，多币种升级版）

### 2.1 六条不可违背数学守恒不变量（`auditBillingConservation(db, redis)`）

所有集成测试、高并发压测、60 秒浸泡、强杀恢复、异步任务退款与冷月卸载后必须运行 `auditBillingConservation(db, redis)`，以下 6 项允许偏差严格为 **`0`**：

| 编号   | 守恒不变量                                      | 精确公式                                                                                                                                                                                                                                                                                                                                                                                          |                 允许偏差 |
| ------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------------------: |
| **I1** | 现金账实守恒（全币种）                          | `∀ org: wallets.cash_atoms === SUM(wallet_transactions.cash_delta_atoms WHERE organization_id = org)`                                                                                                                                                                                                                                                                                             |            **`0` atoms** |
| **I2** | 赠金批次守恒（全币种）                          | `∀ grant: 0 <= remaining_atoms <= initial_atoms`；过期赠金由 Worker 落账 `GRANT_EXPIRE` 置零；`SUM(wallet_grants.remaining_atoms) === SUM(wallet_transactions.grant_delta_atoms)`                                                                                                                                                                                                                 |            **`0` atoms** |
| **I3** | 订阅额度守恒                                    | 订阅重置/取消/过期均先写 `SUBSCRIPTION_EXPIRE` 归零原余量；`∀ sub: sub.remaining_atoms === SUM(wallet_transactions.sub_delta_atoms WHERE subscription_id = sub.id)`                                                                                                                                                                                                                               |            **`0` atoms** |
| **I4** | 账单与扣款精确等价（任意多币种 + 兼容冷月卸载） | `∀ c ∈ usage_charges`: `c.customer_cost_atoms === c.sub_deducted_atoms + c.grant_deducted_atoms + c.cash_deducted_atoms`；`∀ currency ∈ currencies`: `SUM(live usage_charges.customer_cost_atoms) + SUM(archived.total_customer_cost_atoms) === SUM(-USAGE_BATCH 净扣款)` 且 `SUM(live refunded_atoms) + SUM(archived.total_refunded_atoms) === SUM(CHARGE_REFUND 净回冲)`；`0` 重复 `request_id` | **`0` atoms / `0` 重复** |
| **I5** | 入账、退款、返佣与异步退款绝对幂等              | 支付订单最多 1 次 `PENDING -> PAID`；同兑换码/返佣最多入账 1 次；同 `async_task` 最多 1 次自动退款；`refunded_credit_atoms <= credit_atoms`、`usage_charges.refunded_atoms <= customer_cost_atoms`                                                                                                                                                                                                |  **`0` 重复 / `0` 超退** |
| **I6** | Redis↔PG 单调零漂移（含 Key 限额与成员子配额）  | 排空对账后 `∀ org`: `Redis.avail_atoms === PG.exact_avail_atoms`、`reserved_atoms === 0`、`balance_version === PG.balance_version`、`holds_count === 0`；`api_key_spend_buckets` 与 Redis Key 窗口 `0` 偏差；`enterprise_member_allocations.spent_atoms` 与 Redis 成员已用 `0` 偏差                                                                                                               |            **`0` atoms** |

### 2.2 组织币种锁定规则（升级版）

- 任意新建组织可选择任意 `currencies.settlement_enabled = true` 的币种（默认读取 `platform_settings.default_settlement_currency`，可设为 `CNY`、`USD`、`POINTS` 或自定义币种）。
- **零流水可改，有流水永久锁**：修改 `organizations.settlement_currency` 时，事务内锁定 `organizations` + `wallets` 行，检查 `wallet_transactions`、`payment_orders`、`subscriptions`、`usage_charges`、`enterprise_member_allocations` 是否全部为 `0` 条记录：
  - 全为 `0`：允许修改，并原子同步更新 `wallets.currency`、清空 Redis 旧缓存、递增 `balance_version` 与 `stg:config:epoch`；
  - 任意表存在 `>= 1` 条记录：数据库触发器 `lock_organization_settlement_currency()` 与 API 均严格拒绝（HTTP `409 currency_locked`），从根源杜绝单组织混币种账务错乱。

---

## 3. 零泄漏 Redis 预占、成员子配额与 WAL 红线保护

### 3.1 Redis 数据结构与单调版本协议

1. **核心键空间（严禁对 hold 使用静默 Key TTL 过期！）**：
   - 组织余额 Hash：`stg:quota:org:{orgId}` = `{ avail_atoms, reserved_atoms, balance_version, hydrated_as_of_ms, frozen_debt, next_expiry_ms }`
   - 活跃 Hold 存储：`stg:holds:meta:{orgId}`（Hash：`requestId -> holdAtoms|keyId|windowKey|memberUserId|gwId|createdMs`）+ `stg:holds:exp:{orgId}`（ZSET：`requestId -> expireAtMs`）+ `stg:holds:active_orgs`（SET）
   - Key 限额 Hash：`stg:quota:key:{keyId}:{windowKey}` = `{ spent_atoms, reserved_atoms, spend_version }`
   - **成员子配额 Hash（`0002` 扩展）**：`stg:quota:member:{orgId}:{userId}` = `{ allocated_atoms, spent_atoms, reserved_atoms, allocation_version, expires_at_ms }`（仅当 `api_keys.member_user_id IS NOT NULL` 时参与 Lua 原子校验与预占，**非企业成员 Key 零额外 Redis 开销！**）
   - 网关实例心跳：`stg:gw:alive:{gwId}`（TTL = `15s`，每 `5s` 续期）
   - 配置纪元与吊销：`stg:config:epoch` + `stg:key:revoked:{keyHash}`
2. **整数安全域（适配任意币种精度）**：
   - 单组织 `avail_atoms` 及单次 `allocated_atoms` 校验上限 `< 2^52`（对于 `decimals = 9` 的 `CNY`/`USD` 约为 `450 万`，对于 `decimals = 6` 的 `POINTS` 约为 `45 亿`），确保 Redis Lua 53 位双精度整数算术零精度丢失。
3. **统一写锁规则**：
   - 所有写 `wallets`、`wallet_grants`、`subscriptions` 或 `enterprise_member_allocations` 的 PG 事务，必须统一经过 `packages/billing`，按 `organization_id ASC` 升序锁定 `wallets FOR UPDATE`，递增值版本号，并在提交后通过 pipelined Lua 同步 Redis。

### 3.2 端到端扣款时序（含多币种定价与成员子配额）

```mermaid
sequenceDiagram
  participant C as Client or Agent
  participant GW as apps/gateway
  participant R as Redis Lua
  participant U as Upstream Provider
  participant PG as PostgreSQL 17

  C->>GW: POST /v1/* (Bearer sk_...)
  GW->>GW: 1. 解析路由偏好 + 内存 CompiledPricingPlan 估算 max_est_atoms + 按预算钳制 max_tokens
  GW->>R: 2. Lua RESERVE(org, key, member?, reqId, max_est, limits, exp=+30s, gwId, cfgEpoch)
  alt 欠费冻结 / Key吊销 / 组织余额不足 / 成员配额不足 / 超限额或限流
    R-->>GW: REJECT(reason)
    GW-->>C: 401 / 402 / 429 (零上游派发)
  else STALE_EXPIRY / CACHE_MISS / KEY_OR_MEMBER_CACHE_MISS
    GW->>PG: REPEATABLE READ 单次水化余额 + Key 消费 + 成员配额
    GW->>R: Lua HYDRATE_IF_NEWER -> 重试 RESERVE
  else 预占成功
    R-->>GW: OK
    GW->>U: 3. 多 Key 智能路由派发 (流式每 10s 续租 hold +30s; 首字前无损切换)
    alt 上游确定失败且零交付
      GW->>R: 4a. Lua RELEASE_HOLD (HDEL==1 幂等归还 org/key/member reserved_atoms)
      GW-->>C: 透传规范错误码 (0 扣费)
    else 上游返回终态 Usage (独立于客户端 AbortSignal)
      GW->>GW: 4b. CompiledPricingPlan 精确计算客户费 + 供应商原币/USD 成本 + 价差补贴
      GW->>PG: 5. 按 org 分片自适应同步微批结算 (0.5-5ms, 上限 256 笔, 异常二分隔离)
      PG-->>GW: COMMITTED / ALREADY_SETTLED (返回最新 exact_avail + version)
      GW->>R: 6. Pipelined Lua SYNC_SETTLE (单调版本覆盖 + HDEL 释放预占)
      GW-->>C: 200 OK
      GW-->>PG: 7. 异步微批写入 inference_request_logs (非阻塞)
    end
  end
```

### 3.3 企业成员子配额轻量化设计（彻底避免 `main` 双轨 `wallet_lots` 复杂度）

- 在 `main` 中，企业成员配额通过拆分 `wallet_lots` 子批次实现，极大增加了账本与过期回收复杂度。
- 在 `v6` 中，成员子配额作为 **组织总钱包之上的二级消费上限护栏**（与 API Key 消费上限同构）：
  - 成员消费仍直接扣除所属组织的统一钱包（套餐 → 赠金 → 现金），保持 I1–I4 极简不分裂；
  - 绑定 `member_user_id` 的 API Key 在 Redis `RESERVE` 时同时校验 `allocated_atoms - spent_atoms - reserved_atoms >= max_est_atoms` 且 `now < expires_at_ms`；
  - PG 同步微批结算在同一事务内原子更新 `enterprise_member_allocations.spent_atoms += customer_cost_atoms` 并递增 `allocation_version`（退款时原子扣减 `spent_atoms`，`GREATEST(0, spent_atoms - refund)`）；
  - 管理员可随时分配、批量分配、调额或撤销成员配额，并发下 **0 笔超额刷穿**，且对普通个人/无子配额组织 **零额外数据库写入**。

### 3.4 存储与 WAL 红线保护设计（如何做到补齐功能仍维持 `<= 900 B/req` WAL）

为防止补齐 `inference_request_logs` 与 `pricing_snapshot` 推高磁盘 WAL，明确 4 条硬约束：

1. **`usage_charges.pricing_snapshot` 精简策略**：仅存储紧凑摘要（`{ rc, sc, mods, fx, tier }` 约 `80–140 B`，零冗余费率表全文；无修饰器/汇率时省略对应键）。
2. **`inference_request_logs` 异步可配置与独立微批**：
   - 默认模式 `INFERENCE_LOG_MODE=full`（商业部署，异步每 `500 ms` 或 `256` 条 `COPY`/多行 `INSERT` 批量落盘，完全不阻塞响应路径）；
   - 高压基准 / 极致省盘模式支持 `INFERENCE_LOG_MODE=errors_only`（仅记录失败/慢请求/重试请求）或 `off`，与原 v6 基准预设口径一致；
   - 按月分区存储，Worker 自动按 `INFERENCE_LOG_RETENTION_DAYS`（默认 `30` 天）O(1) `DROP` 过期分区，零 `DELETE` 真空膨胀。
3. **`channel_health_events` 仅记录状态跃迁与周期采样**：绝不为每笔正常推理写入健康事件表；实时 TTFT/TPS 统计常驻内存与 Redis 滑动桶，仅在熔断切换、探活状态变化、手工覆盖或 60 秒聚合点写入 PG。
4. **普通个人/团队无成员配额请求**：热路径 PG 写入数与原 v6 完全一致（`usage_charges` 1 行 + 每批按 org 合并的 `wallets` 1 次更新 + `wallet_transactions` 1 行），确保 **C1–C6 全部硬指标零退化**。
