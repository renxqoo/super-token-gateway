# Super Token Gateway v6 架构设计、重构实施与量化验收方案

- **目标分支与工作树**：基于 `main@87867fb7` 建立独立分支 `v6`（原 `refactor/ledger-hotpath-v5` 与 `perf/ledger-v5-1-commercial` 作为 v5/v5.1 金融双侧账本归档分支完整保留）
- **架构决策记录**：[ADR 0020](./decisions/0020-v6-commercial-gateway-architecture.md)
- **目标技术栈**：**Bun 1.5.0** + **TypeScript** + **Hono v5**（`@hono/bun`）+ **React** + **PostgreSQL 17** + **Redis 7/8**
- **前端形态**：保持双前端架构（`apps/front-client` 开发者门户 + `apps/front-admin` 管理后台），原生子域名隔离（`api.` / `app.` / `admin.`）
- **代码纪律**：延续项目硬规矩——全仓库源码与 SQL **绝对禁止代码注释**、严格零 `any`、单文件 `<= 800` 行

---

## 1. 产品目标与明确非目标

### 1.1 五大商业核心目标

1. **上游供给、稳定性与价格优势**：多 Key 号池独立冷却、多维实时智能路由（成本 / TTFT / 吞吐 / 优先级）、首字前无损切换、30+ 内置 Provider 预设与一键社区模型价格目录同步。
2. **主流客户端与 Agent 零报错兼容**：深度打磨 `packages/ai`，对 **Claude Code**、**Cursor**、**Codex** 及 **OpenAI / Anthropic / Gemini 官方 SDK** 实现协议、流式工具调用、Prompt Caching、Extended Thinking 与错误码保真的自动化零报错验收。
3. **3 分钟开箱与 3 分钟变现**：开源用户 1 条 `docker compose up -d` 在 3 分钟内拉起完整三子域名生产级拓扑并完成 60 秒向导发出首条请求；SaaS 终端用户支持 GitHub/Google OAuth 一键登录，3 分钟内完成支付充值并开始调用。
4. **完整商业变现闭环**：支持组织级锁定结算币种（`USD` 或 `POINTS`）、统一 Payment SPI（Stripe + 支付宝 / 微信支付 / 易支付）、订阅套餐、电子发票与账单导出、兑换码、邀请推广返佣。
5. **强防薅羊毛 + 100% 资金扣款一致性**：并发压测下杜绝 1 分钱刷穿余额或超限额，且 PostgreSQL 权威客户账本与 Redis 热配额之间保证数学守恒与单调版本零乱序覆盖。

### 1.2 明确非目标（v6 彻底剥离的过重复杂度）

- **不做**上游供应商实时资金池（移除 16 分片 `supplier_cells`、`supplier_leases`、供应商预扣与供应商复式分录；上游成本仅以 `supplier_cost_usd_atoms` 精确记账并支持渠道软预算告警/自动禁用）。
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

  subgraph Proxy["入口反代 (Caddy / Nginx · 子域名与自动 TLS)"]
    DomApi["api.&lt;domain&gt;"]
    DomApp["app.&lt;domain&gt;"]
    DomAdmin["admin.&lt;domain&gt;"]
  end

  subgraph Apps["后端三服务 (共享同一预构建镜像)"]
    GW["apps/gateway\n纯推理数据面 /v1/*\n无状态可水平扩展"]
    Console["apps/console-api\n商业控制面 /api/v1/* & /admin/v1/*\nOAuth / 支付 / 套餐 / 报表"]
    Worker["apps/worker\nPG 选主后台任务\n对账 / 探活 / 价格同步 / 分区"]
  end

  subgraph Static["独立双前端静态产物"]
    FrontClient["apps/front-client"]
    FrontAdmin["apps/front-admin"]
  end

  subgraph Data["权威数据与热状态"]
    PG[("单一 PostgreSQL 17\n权威账本 · 配置 · 按月分区账单")]
    Redis[("Redis 7/8\nLua 预占 · 限流 · 熔断 · Pub/Sub")]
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

### 2.2 模块职责与权威数据归属

| 模块 / 应用          | 部署边界                                                              | 负责规则与权威写归属                                                                                                                                                                                                                                                                                                        | 依赖与失败隔离                                                                                                                              |
| -------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/gateway`       | 独立无状态进程（可多副本横扩），绑定 `api.<domain>`                   | 仅暴露 `/v1/*`、`/livez`、`/readyz`、`/metrics`；API Key 鉴权、Redis Lua 预占/限流、协议转换、智能路由、流式转发、同步微批写 `usage_charges` / 扣减钱包 / 更新 `usage_daily_rollups`                                                                                                                                        | 只读配置来自内存快照（Redis Pub/Sub 秒级热刷新 + 30s 兜底）；后台报表或支付回调异常零影响推理面；生产 Redis 不可用时 Fail-Closed 返回 `503` |
| `apps/console-api`   | 独立进程，绑定 `app.<domain>/api/v1/*` 与 `admin.<domain>/admin/v1/*` | 写 `users`、`sessions`、`oauth_accounts`、`organizations`、`org_members`、`api_keys`、`channels`、`channel_keys`、`models`、`model_routes`、`pricing_catalog`、`plans`、`subscriptions`、`payment_orders`、`invoices`、`redeem_codes`、`referral_*`；处理充值/退款/调账后立刻带 `balance_version` 刷新 Redis 并广播配置失效 | 与 `gateway` 共用同一 PG 权威库，零双库同步胶水；开发者与管理员会话 Cookie 按子域名 Host-only 严格隔离                                      |
| `apps/worker`        | 独立单主进程（PG advisory lock 选主）                                 | 周期执行 Redis↔PG 余额纠偏、孤儿 hold 回收、渠道与 Key 探活、社区模型价格目录同步、渠道软预算检查、订阅周期刷新、过期赠金过期落账、提前建下月 `usage_charges` 分区与按策略归档清理                                                                                                                                          | 宕机或延迟不影响在线推理与管理面；主备切换自动接管                                                                                          |
| `apps/front-client`  | 独立前端工程，托管于 `app.<domain>`                                   | 开发者登录（邮箱密码 + GitHub/Google OAuth）、模型市场、多协议 Playground、API Key 管理、自助充值与订阅、消费账单与电子发票、兑换码、邀请推广                                                                                                                                                                               | 仅调用 `/api/v1/*`，按组织锁定币种（`USD` / `POINTS`）统一格式化展示                                                                        |
| `apps/front-admin`   | 独立前端工程，托管于 `admin.<domain>`                                 | 60 秒首启向导、渠道与多 Key 号池管理、模型与价格目录一键同步、组织与用户风控、订单/退款/发票审核、毛利与健康监控看板                                                                                                                                                                                                        | 仅调用 `/admin/v1/*`，彻底移除供应商资金池/批次/交付复核/插件修订旧页面                                                                     |
| `packages/ai`        | 共享纯 TS 库（零 `@gateway/*` 依赖）                                  | 4×4 协议转换、SSE 流解析、Prompt Cache / Extended Thinking / Reasoning / Tool / 多模态精确计量、错误归类、Agent 兼容处理                                                                                                                                                                                                    | 完整保留并持续扩充自动化 Agent 兼容矩阵                                                                                                     |
| `packages/kernel`    | 共享纯 TS 库                                                          | 精确整数原子定价计算、`USD`↔`POINTS` 无损整数换算、倍率与折扣计算                                                                                                                                                                                                                                                           | 零浮点误差                                                                                                                                  |
| `packages/providers` | 共享纯 TS 库（取代原重型 `plugin-engine`）                            | 30+ 内置声明式 Provider 适配器、内置纯 TS 脱敏与基础风控中间件、可选外部 HTTP Moderation Webhook、社区价格目录解析器                                                                                                                                                                                                        | 纯 TS 零原生编译依赖；新增上游只需 1 个声明式 TS 文件                                                                                       |
| `packages/db`        | 共享纯 TS 库                                                          | 单一 PostgreSQL 17 Drizzle Schema、单基线迁移 `0001_v6_baseline.sql`、按月分区与 O(1) 卸载工具、连接池与健康探针                                                                                                                                                                                                            | 唯一数据库模式真相源                                                                                                                        |
| `packages/billing`   | 共享纯 TS 库（取代原 49k 行 `packages/ledger`）                       | 客户三层余额结算引擎、同步微批器、`QuotaGuard`（Redis Lua + 内存双实现）、全库守恒审计 `auditBillingConservation`、Payment SPI 与发票/返佣核心领域逻辑                                                                                                                                                                      | 所有资金写路径收敛于单一模块，确保不变量 I1–I6 不可绕过                                                                                     |
| `packages/contracts` | 共享纯 TS 库                                                          | 公共与内部 Zod 契约、错误码体系、OpenAPI 生成                                                                                                                                                                                                                                                                               | 前后端与网关统一契约                                                                                                                        |

### 2.3 代码清理清单（从 `main` 迁移到 `v6`）

| 清理对象                                                                                   | 原规模（非测试） | v6 处置                                                                     |
| ------------------------------------------------------------------------------------------ | ---------------: | --------------------------------------------------------------------------- |
| `native/`（Rust Wasmtime 与 3 个 WASM 插件）                                               |         1,903 行 | 彻底删除；PII 脱敏与轻量估算改纯 TS                                         |
| `apps/ops-cli/`                                                                            |        11,969 行 | 彻底删除；由标准 `Dockerfile` + `docker-compose.yml` + `Caddyfile` 取代     |
| `packages/ledger/`（旧 86 迁移 + 100 个 TS 文件）                                          |        49,451 行 | 彻底替换为精简 `packages/db` + `packages/billing`（目标合计 `<= 6,000` 行） |
| `apps/console-api/` 中双库同步、Outbox 消费、内部 HTTP 代理、42 个独立迁移与企业子批次代码 |       ~18,000 行 | 彻底删除，保留并重构为直连单库的商业控制面                                  |
| `apps/front-admin/` 中供应商钱包/批次/交付复核/插件修订页面                                |       ~25,000 行 | 彻底删除，替换为渠道号池、价格同步、商业订单/套餐/返佣与毛利监控页          |
| 历史 AOT 双风味构建与 Bun Canary 适配脚本                                                  |        ~1,500 行 | 彻底删除；全链路统一锁定正式版 **Bun 1.5.0**                                |

---

## 3. 单库 PostgreSQL 17 数据模型（`0001_v6_baseline.sql`）

全新 `v6` 数据库仅由 **1 个可读基线迁移文件 `0001_v6_baseline.sql`** 初始化，包含 4 大域共 **23 张核心表**（零冗余投影表、零 Outbox 同步表）：

### 3.1 身份、OAuth 与组织域（7 张表）

- `users`：`id`, `email` (unique), `email_verified`, `password_hash` (nullable，支持纯 OAuth 注册), `name`, `avatar_url`, `role` (`USER` | `SUPER_ADMIN`), `disabled`, `created_at`
- `oauth_accounts`：`id`, `user_id`, `provider` (`github` | `google`), `provider_account_id`, `email`, `created_at`；唯一约束 `(provider, provider_account_id)`
- `sessions`：`id`, `user_id`, `audience` (`client` | `admin`), `token_hash` (unique), `expires_at`, `ip`, `user_agent`, `created_at`
- `organizations`：`id`, `name`, `slug` (unique), `kind` (`PERSONAL` | `TEAM`), **`settlement_currency` (`USD` | `POINTS`，创建后由数据库触发器锁定不可变)**, `referral_code` (unique), `referred_by_org_id`, `min_balance_atoms`, `max_concurrency`, `disabled`, `created_at`
- `org_members`：`organization_id`, `user_id`, `role` (`OWNER` | `ADMIN` | `MEMBER`), `monthly_limit_atoms` (nullable), `created_at`
- `org_invitations`：`id`, `organization_id`, `email`, `role`, `token_hash` (unique), `expires_at`, `accepted_at`
- `api_keys`：`id`, `organization_id`, `created_by_user_id`, `name`, `key_prefix`, `key_hash` (unique), `allowed_models` (`TEXT[]`), `rpm_limit`, `tpm_limit`, `max_concurrency`, `spend_limit_atoms` (nullable), `spend_limit_window` (`DAILY` | `MONTHLY` | `LIFETIME`), `enabled`, `expires_at`, `last_used_at`, `created_at`

### 3.2 供给、多 Key 号池与定价域（5 张表）

- `channels`：`id`, `name`, `provider_preset` (如 `openai`/`anthropic`/`bedrock`/`vertex`/`openrouter`/`deepseek`/...), `base_url`, `routing_policy` (`JSONB`: `zdr`, `region`, `extra_headers`), `cost_multiplier_bps` (上游成本倍率万分比，默认 `10000` = 1.0×), `soft_budget_usd_atoms` (nullable), `soft_budget_window` (`DAILY` | `MONTHLY`), `priority`, `weight`, `enabled`, `auto_disabled_reason`, `created_at`
- `channel_keys`：`id`, `channel_id`, `label`, `encrypted_secret` (AES-256-GCM 密文), `secret_hint`, `weight`, `enabled`, `cooldown_until`, `consecutive_failures`, `last_error_code`, `created_at`
- `models`：`id`, `public_id` (unique，如 `claude-sonnet-4-6`), `display_name`, `provider_family`, `capabilities` (`TEXT[]`), `context_window`, `max_output_tokens`, `enabled`, `created_at`
- `model_routes`：`id`, `model_id`, `channel_id`, `upstream_model_id` (上游映射名), `priority`, `weight`, `enabled`；唯一约束 `(model_id, channel_id)`
- `pricing_catalog`：`id`, `model_id`, `version`, `effective_from`, `supplier_rates_usd` (`JSONB`，纳美元单位：input / output / cache_read / cache_write_5m / cache_write_1h / reasoning / image / audio), `customer_rates_usd` (`JSONB`), `customer_rates_points` (`JSONB`, nullable，为空时按全局 `points_per_usd` 精确整数换算), `source` (`MANUAL` | `SYNC`), `created_at`

### 3.3 客户账本与分区用量域（5 张表）

- `wallets`：`organization_id` (PK), `currency` (`USD` | `POINTS`，必须与 `organizations.settlement_currency` 一致), `cash_atoms` (`BIGINT NOT NULL DEFAULT 0`), `balance_version` (`BIGINT NOT NULL DEFAULT 0`), `frozen_debt` (`BOOLEAN GENERATED ALWAYS AS (cash_atoms < 0) STORED`), `updated_at`
- `wallet_grants`：`id`, `organization_id`, `currency`, `source` (`SIGNUP_BONUS` | `TOPUP_BONUS` | `REDEEM_CODE` | `REFERRAL_REWARD` | `ADMIN_GRANT`), `initial_atoms` (`> 0`), `remaining_atoms` (`>= 0 AND <= initial_atoms`), `expires_at` (nullable), `reference_id`, `created_at`
- `wallet_transactions`（不可变资金总流水）：`id` (UUIDv7 PK), `organization_id`, `idempotency_key` (`TEXT NOT NULL UNIQUE`), `kind` (`TOPUP` | `USAGE_BATCH` | `REFUND` | `GRANT_CREDIT` | `GRANT_EXPIRE` | `SUBSCRIPTION_GRANT` | `SUBSCRIPTION_RESET` | `REDEEM` | `REFERRAL_REWARD` | `ADMIN_ADJUST`), `currency`, `sub_delta_atoms`, `grant_delta_atoms`, `cash_delta_atoms`, `grant_breakdown` (`JSONB`), `subscription_id`, `reference_type`, `reference_id`, `balance_version`, `created_at`
- `usage_charges`（**`PARTITION BY RANGE (created_at)` 按月分区**）：`id` (UUIDv7), `request_id` (UUID), `created_at`, `organization_id`, `api_key_id`, `model_id`, `channel_id`, `channel_key_id`, `operation`, `status` (`SETTLED` | `ERROR`), `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_5m_tokens`, `cache_write_1h_tokens`, `reasoning_tokens`, `media_units`, `customer_currency`, `customer_cost_atoms`, `sub_deducted_atoms`, `grant_deducted_atoms`, `cash_deducted_atoms`, `supplier_cost_usd_atoms`, `fx_rate_snapshot`, `latency_ms`, `ttft_ms`, `error_code`；强约束 `customer_cost_atoms = sub_deducted_atoms + grant_deducted_atoms + cash_deducted_atoms` 且每子分区保持精简索引（本地 `PRIMARY KEY (id)`、本地 `UNIQUE (request_id)`、`(organization_id, created_at DESC)`、`(api_key_id, created_at DESC)`），另设 `usage_charges_archived_months` 记录已安全卸载的冷月清单。
- `usage_daily_rollups`：`day` (`DATE`), `organization_id`, `api_key_id`, `model_id`, `channel_id`, `customer_currency`, `request_count`, `error_count`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `reasoning_tokens`, `customer_cost_atoms`, `supplier_cost_usd_atoms`；复合主键 `(day, organization_id, api_key_id, model_id, channel_id)`。

### 3.4 商业变现域（6 张表）

- `plans`：`id`, `code` (unique), `name`, `currency` (`USD` | `POINTS`), `billing_cycle` (`MONTHLY` | `YEARLY`), `price_fiat_cents`, `price_fiat_currency` (`USD` | `CNY`), `allowance_atoms`, `reset_interval` (`DAILY` | `MONTHLY`), `stripe_price_id`, `enabled`, `created_at`
- `subscriptions`：`id`, `organization_id`, `plan_id`, `currency`, `status` (`ACTIVE` | `PAST_DUE` | `CANCELLED` | `EXPIRED`), `allowance_atoms`, `remaining_atoms` (`>= 0 AND <= allowance_atoms`), `period_start`, `period_end`, `external_subscription_id` (unique), `updated_at`
- `payment_orders`：`id`, `organization_id`, `kind` (`TOPUP` | `SUBSCRIPTION`), `provider` (`stripe` | `alipay` | `wechat` | `epay`), `external_id`, `fiat_currency`, `fiat_amount_cents`, `credit_currency`, `credit_atoms`, `bonus_atoms`, `status` (`PENDING` | `PAID` | `REFUNDED` | `FAILED` | `EXPIRED`), `checkout_url`, `paid_at`, `created_at`；唯一约束 `(provider, external_id)`
- `invoices`：`id`, `organization_id`, `payment_order_id` (unique), `invoice_number` (unique), `currency`, `amount_cents`, `status` (`ISSUED` | `VOID`), `billing_profile` (`JSONB` 抬头/税号), `external_pdf_url`, `issued_at`
- `redeem_codes`：`id`, `code_hash` (unique), `code_prefix`, `currency`, `grant_atoms`, `expires_at`, `max_uses`, `used_count`, `claimed_by_org_id`, `claimed_at`, `created_at`（配合 `redeem_code_claims(code_id, organization_id)` 防止重复领取）
- `referral_rewards`：`id`, `referrer_org_id`, `referee_org_id`, `trigger_type` (`FIRST_TOPUP` | `TOPUP` | `USAGE`), `trigger_id`, `currency`, `reward_atoms`, `wallet_grant_id`, `created_at`；唯一约束 `(trigger_type, trigger_id)` 且强约束 `referrer_org_id <> referee_org_id`

---

## 4. 资金扣款一致性与防薅羊毛核心协议

这是 v6 绝不妥协的底线：**去掉 16 分片供应商锁和 8 级咨询锁后，客户资金扣款一致性依然必须做到数学可证、零双扣、零漏扣、零乱序覆盖、零并发刷穿。**

### 4.1 六条不可违背的数学守恒不变量（`auditBillingConservation`）

所有集成测试、并发压测、60 秒商业浸泡、强杀演练与冷月卸载结束后均自动执行 `auditBillingConservation(db, redis)`，断言以下 6 项偏差严格为 **`0`**：

| 编号   | 守恒不变量          | 精确公式                                                                                                                                                                                                                |                    允许偏差 |
| ------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------: |
| **I1** | 现金账实守恒        | `∀ org: wallets.cash_atoms === SUM(wallet_transactions.cash_delta_atoms)`                                                                                                                                               |               **`0` atoms** |
| **I2** | 赠金批次守恒        | `∀ grant: 0 <= remaining_atoms <= initial_atoms` 且 `SUM(wallet_grants.remaining_atoms) === SUM(wallet_transactions.grant_delta_atoms)`                                                                                 |               **`0` atoms** |
| **I3** | 订阅额度守恒        | `∀ active sub: 0 <= remaining_atoms <= allowance_atoms` 且 `SUM(active sub.remaining_atoms) === SUM(对应周期 subscription 流水净变动)`                                                                                  |               **`0` atoms** |
| **I4** | 账单与扣款精确等价  | `∀ c ∈ usage_charges`: `c.customer_cost_atoms === c.sub_deducted_atoms + c.grant_deducted_atoms + c.cash_deducted_atoms`，且 `SUM(usage_charges.customer_cost_atoms) === SUM(-USAGE_BATCH 净扣款)`，零重复 `request_id` |    **`0` atoms / `0` 重复** |
| **I5** | 入账与变更绝对幂等  | 重复支付 Webhook（同 `provider + external_id`）、并发兑换码、并发返佣、超额退款严格拦截；同笔订单入账次数 `=== 1`；累计退款 `<=` 原扣款                                                                                 | **`0` 重复入账 / `0` 超退** |
| **I6** | Redis↔PG 单调零漂移 | 排空与对账后 `∀ org: Redis.avail_atoms === PG.exact_avail_atoms` 且 `Redis.reserved_atoms === 0` 且 `Redis.balance_version === PG.balance_version`                                                                      |               **`0` atoms** |

### 4.2 端到端扣款时序与防并发乱序机制

```mermaid
sequenceDiagram
  participant C as Client / Agent
  participant GW as apps/gateway
  participant R as Redis (Lua)
  participant U as Upstream Provider
  participant PG as PostgreSQL 17

  C->>GW: POST /v1/messages (Bearer sk_...)
  GW->>GW: 1. 校验 Key 缓存 + 估算 max_est_atoms (packages/ai + kernel)
  GW->>R: 2. Lua RESERVE(orgId, keyId, reqId, max_est_atoms, min_bal, limits, ttl=600s)
  alt 余额不足 / 欠费冻结 / 低于最低门槛 / 超 Key 限额 / 超并发或 RPM
    R-->>GW: REJECT(reason)
    GW-->>C: 402 / 429 (零上游派发)
  else 预占成功
    R-->>GW: OK(hold_atoms = max_est_atoms)
    GW->>U: 3. 智能路由选渠道与 Key，派发推理 (首字前 429/5xx 无损切换)
    alt 上游确定失败且无交付内容
      GW->>R: 4a. Lua RELEASE_HOLD(orgId, keyId, reqId)
      GW-->>C: 透传规范错误码 (0 扣费)
    else 上游返回终态 Usage (含流式结束或中途断连已交付部分)
      GW->>GW: 4b. 计算精确 customer_cost_atoms & supplier_cost_usd_atoms
      GW->>PG: 5. 同步微批结算 (2-5ms 窗口, 最多 256 笔, 单 ACID 事务)
      Note over PG: 按 organization_id ASC 执行 SELECT FOR UPDATE 锁 wallets<br/>校验 request_id 唯一 -> 扣订阅 -> 扣最早过期赠金 -> 扣现金<br/>写 usage_charges + wallet_transactions + usage_daily_rollups<br/>balance_version = balance_version + 1，返回最新 avail_atoms
      PG-->>GW: COMMITTED(exact_avail_atoms, new_balance_version, frozen_debt)
      GW->>R: 6. Lua SYNC_SETTLE(orgId, keyId, reqId, actual_cost, exact_avail, new_ver, frozen)
      Note over R: 释放 hold 并扣减 reserved_atoms;<br/>仅当 new_ver > cached.balance_version 时覆盖 avail_atoms 与 frozen
      GW-->>C: 200 OK (完整响应交付)
    end
  end
```

### 4.3 关键故障窗口与恢复保证

| 故障 / 并发场景                                   | 触发条件                                                                                                                     | 保证机制                                                                                                                                    | 最终状态                                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **结算与充值并发乱序**                            | `gateway` 微批结算（`ver=10`）与 `console-api` Stripe 充值（`ver=11`）并发提交，网络返回时 `ver=10` 晚于 `ver=11` 抵达 Redis | PG 侧通过 `wallets FOR UPDATE` 严格串行化两笔事务，Redis Lua `SYNC_SETTLE` 仅在 `new_ver > cached.balance_version` 时更新 `avail_atoms`     | Redis 永远保留最新 `ver=11` 的准确余额，**绝不会把刚充的钱冲掉**              |
| **多组织微批死锁**                                | 两个 `gateway` 实例同时结算同一批多组织微批                                                                                  | 所有 PG 写事务在锁 `wallets` 前强制按 **`organization_id ASC` 升序锁定**，且无任何跨表双向锁依赖                                            | 结构性 **0 死锁**                                                             |
| **1 分钱并发刷穿（薅羊毛）**                      | 余额 `$0.01` 时并发发起 100 个 128K 上下文长请求                                                                             | Redis Lua 原子校验 `avail_atoms - reserved_atoms >= max(max_est_atoms, min_balance_atoms)` 并立即增加 `reserved_atoms`                      | 第 1 个估算超过 `$0.01` 的请求直接 `402`，**0 笔越界放行**                    |
| **实际流输出略超估算导致微负**                    | 罕见场景下上游实际输出大于预估值导致 `cash_atoms < 0`                                                                        | PG 事务正常记账（不丢账），生成列 `frozen_debt = true` 随最新 `balance_version` 立即写回 Redis                                              | 后续所有新请求在 Redis 层 100% 返回 `402`；下次充值自动先填平欠款再恢复正余额 |
| **网关进程 `SIGKILL`（PG 提交前）**               | 上游执行中或 PG 结算提交前网关进程被强杀                                                                                     | PG 无任何脏写入；Redis `hold:{requestId}` 到达 TTL（或 Worker 30s 扫描超期 hold）后自动回收 `reserved_atoms` 并按 PG `balance_version` 校准 | PG 守恒不变，Redis 额度自动归还无永久锁死                                     |
| **网关进程 `SIGKILL`（PG 提交后、Redis 释放前）** | PG 结算已提交但未来得及调用 Redis `SYNC_SETTLE`                                                                              | PG 账单与资金扣款已 100% 持久一致；Worker 30s 对账周期扫描孤儿 hold 并将 PG 最新 `(exact_avail_atoms, balance_version)` 覆盖回 Redis        | **0 丢账、0 双扣**，30 秒内 Redis 自动收敛至 `0` 偏差                         |
| **同一 `request_id` 重试**                        | 网络抖动触发重复结算或重放                                                                                                   | `usage_charges(request_id)` 唯一约束 + `wallet_transactions(idempotency_key)` 唯一约束拦截重复扣款                                          | 严格幂等，**0 双扣**                                                          |
| **Redis 不可用（生产）**                          | Redis 宕机或超时                                                                                                             | 配置 `REDIS_URL` 时默认 Fail-Closed 返回 `503` 且 `/readyz` 置不就绪                                                                        | 绝不放行失控请求刷穿上游账单                                                  |

---

## 5. 商业闭环、OAuth 与客户端兼容细化

### 5.1 OAuth 2.0 登录（GitHub + Google）

- **端点**：`GET /api/v1/auth/oauth/:provider/start`、`GET /api/v1/auth/oauth/:provider/callback`（支持 `github` 与 `google`）。
- **安全契约**：
  - 强制使用 **PKCE（S256）** + 加密随机 `state`（绑定 HttpOnly Short-TTL Cookie，防 CSRF 与重放）；
  - 严格防止**未验证邮箱账号劫持**：仅当 OAuth 返回 `email_verified = true`（GitHub 需查询 `/user/emails` 确认为 `primary && verified`）时才允许与已有本地同邮箱账号自动关联；否则必须显式验证邮箱或独立建号；
  - 首次通过 OAuth 注册自动创建个人组织（按平台默认或引导选择锁定 `USD` / `POINTS` 币种）、发放可选注册赠金并支持携带邀请码 `ref` 绑定推广关系。

### 5.2 统一 Payment SPI、套餐、发票与推广

- **Payment SPI 接口**：`createCheckout(order)` / `verifyWebhook(rawBody, headers)` / `refund(order, amount)` / `getInvoiceUrl(order)`；首批内置 4 个实现：
  1. **Stripe**：支持一次性充值 Checkout、周期订阅 Subscriptions（`invoice.paid` 自动重置周期额度）、官方 Invoice PDF 直连与 Webhook 签名校验；
  2. **支付宝（Alipay）**：电脑网站/当面付下单 + RSA2 异步通知验签；
  3. **微信支付（WeChat Pay v3）**：Native 扫码下单 + AEAD-AES-256-GCM 回调解密与验签；
  4. **易支付（EPay 通用协议）**：标准签名下单与异步回调，满足中小商业站快速接入。
- **三层消费扣减优先级**（严格固化于 PG 结算 SQL）：
  1. 活跃 `subscriptions.remaining_atoms`（周期刷新额度，不用会过期）；
  2. 未过期 `wallet_grants.remaining_atoms`（按 `expires_at ASC NULLS LAST, id ASC` 先扣最快过期赠金）；
  3. `wallets.cash_atoms`（永久充值现金）。
- **防刷返佣规则**：禁止自邀（`referrer_org_id <> referee_org_id`）、禁止同邮箱/同支付外部账号循环套利、仅在真实支付订单 `PAID` 或真实消费结算后按唯一 `(trigger_type, trigger_id)` 幂等发放返佣；原订单发生退款时自动回冲未消耗返佣或记录调整流水。

### 5.3 主流客户端 & Agent 零报错兼容矩阵

依托 `packages/ai` 建立独立回归套件 `tests/compatibility/`：

- **Claude Code**：`/v1/messages`、4 档 Prompt Caching（`ephemeral_5m` / `ephemeral_1h` 写入与读取精确计量）、Extended Thinking（`thinking` / `redacted_thinking` 及 `signature` 原样保真）、Tool Use 流式 `input_json_delta` 顺序、`/v1/messages/count_tokens`、`anthropic-beta` 头按上游能力智能过滤。
- **Codex / OpenAI Responses**：`/v1/responses` 全套 SSE 生命周期事件、reasoning items、function_call 流式拼接、structured outputs。
- **Cursor / Cline / OpenAI SDK / Gemini SDK**：`/v1/chat/completions`、`stream_options.include_usage`、多 tool call index 对齐、`400/422` 客户端错误原样保真透传（不误转 `502`）、首字前遇到 `429/5xx/超时` 无损切换同模型下一健康渠道或下一健康 Key。

### 5.4 上游供给、多 Key 号池与价格目录同步

- 每个 `channel` 可挂载多把 `channel_keys`（加密存储），单把 Key 触发 `429` 时按上游 `Retry-After`（默认 30s 指数退避）独立进入 `cooldown_until`，同渠道其他健康 Key 零中断继续服务；
- 支持 4 种路由策略：`cost`（按实时折后上游成本最低）、`latency`（Redis 滑动窗口 TTFT 最低）、`throughput`（输出 tok/s 最高）、`priority`（优先级 + 权重），同时完整兼容 OpenRouter 路由参数（`models[]`、`:nitro`、`provider.order`、`provider.sort`、`provider.zdr`）；
- `apps/worker` 与管理后台内置 **模型价格目录一键同步**（拉取标准参考价清单 → 生成变更预览 diff → 管理员确认后原子写入新版 `pricing_catalog` 并广播生效）。

---

## 6. 量化硬性验收标准总表（全部须真实运行取证）

所有验收指标均以**具体可测数字**判定，严禁估算、跳测或放宽阈值。

### 维度 A：3 分钟开箱、容器化与子域名隔离

| 验收项                   | 硬性数值指标                                                                                                                                                                      | 验证方式                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| **A1. 一键冷启动耗时**   | 全新空卷执行 `docker compose up -d` 至 `api`/`app`/`admin` 全部 `/readyz = 200` 耗时 **`<= 60 s`**                                                                                | 自动化脚本 `scripts/verify-quickstart.ts` 实测           |
| **A2. 首条请求完成耗时** | 经过 60 秒初始化向导配置 1 个上游 Key 到成功跑通首条推理请求总耗时 **`<= 180 s`**                                                                                                 | 端到端集成测试（向导 API → 首条 `/v1/chat/completions`） |
| **A3. 单机全栈内存占用** | `gateway + console-api + worker + caddy` 空闲常驻总 RSS **`<= 512 MiB`**，含 PG 17 + Redis 7 全栈总内存 **`<= 1.0 GiB`**                                                          | `docker stats` 实测采集                                  |
| **A4. 子域名与安全隔离** | `api.<domain>` 拒绝全部 `/api/v1/*` 与 `/admin/v1/*`（`404`，**`100%`** 隔离）；`app.` 与 `admin.` Cookie 交叉访问拒绝率 **`100%`**（`401`）；未登录访问管理接口拒绝率 **`100%`** | 子域名反代集成测试                                       |

### 维度 B：资金扣款一致性与防薅羊毛对抗（零妥协）

| 验收项                             | 硬性数值指标                                                                                                                                                                                                | 验证方式                            |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **B1. 六项守恒不变量（I1–I6）**    | 全套集成测试、压测、浸泡与归档卸载后执行 `auditBillingConservation`：**I1–I6 全部 `=== 0` atoms 偏差、`0` 重复 `request_id`**                                                                               | 自动断言内置于每项压测与集成套件    |
| **B2. 极低余额并发防刷穿**         | 组织余额 `$0.01`（及等价 `10 POINTS`）下同时发起 **100 并发** 128K 长上下文高估算请求：**`0` 笔越界放行**，全部返回 `402`                                                                                   | 真实 PG + Redis 并发对抗测试        |
| **B3. 限额 Key 并发防超额**        | 日限额 `$1.00`（及 `1,000 POINTS`）的 Key 发起 **200 并发** 请求：**总放行结算额 `<=` 限额（`0` 笔超限）**                                                                                                  | 真实 PG + Redis 并发对抗测试        |
| **B4. 结算与充值交错防乱序覆盖**   | 单组织 **100 并发** 推理结算与 **20 并发** 充值/退款/调账同时交错执行：**`0` 次死锁、`0` 次 `balance_version` 倒退**，结束后 Redis 与 PG 余额偏差 **`=== 0` atoms**                                         | 真实 PG + Redis 交错竞态测试        |
| **B5. 支付/兑换/返佣幂等性**       | 同一支付 Webhook 50 并发重放、同一兑换码 50 并发领取、同一消费 20 并发返佣触发：**精确入账 `=== 1` 次**，自邀返佣拒绝率 **`100%`**                                                                          | 真实 PG 并发幂等集成测试            |
| **B6. 强杀崩溃恢复（`SIGKILL`）**  | 压测进行中 `SIGKILL` 杀掉 `gateway` 进程（触发 16 笔在途 hold）：Worker 恢复周期后孤儿 hold 数 **`=== 0`**、PG 与 Redis 余额偏差 **`=== 0` atoms**、I1–I6 全部 **`=== 0`**                                  | `scripts/verify-durability.ts` 实测 |
| **B7. 双币种独立与毛利汇总一致性** | 同一实例下同时运行 `USD` 企业与 `POINTS` 企业各 500 笔混合调用：组织币种变更拒绝率 **`100%`**，两类企业扣款与 `usage_daily_rollups` 偏差 **`=== 0`**，全站 USD 口径毛利与明细逐笔加总偏差 **`=== 0` atoms** | 双币种全链路集成测试                |

### 维度 C：全耐久性能、吞吐与存储（隔离 PG 17 + Redis，全耐久 `fsync=on, full_page_writes=on, synchronous_commit=on, wal_compression=lz4`）

| 验收项                        | 压测场景                                                                                                  | 硬性数值指标                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **C1. 低并发延迟**            | 1 节点 `gateway`，32 组织 @ 32 并发（5s）                                                                 | P50 **`<= 3.50 ms`**、P99 **`<= 8.00 ms`**、`errors = 0`                                                                 |
| **C2. 单节点极限吞吐与 WAL**  | 1 节点 `gateway`，32 组织 @ 1,024 并发（5s）                                                              | 吞吐 **`>= 15,000 RPS`**、WAL **`<= 900 B/req`**、`errors = 0`                                                           |
| **C3. 双节点水平扩展**        | 2 节点 `gateway`，32 组织 @ 1,024 并发（5s）                                                              | 吞吐 **`>= 22,000 RPS`**、WAL **`<= 900 B/req`**、`errors = 0`                                                           |
| **C4. 限额 Key + 热点偏斜**   | 1 节点 `gateway`，100 组织全限额 `DAILY` Key + 25% 2 热点 @ 512 并发（5s）                                | 吞吐 **`>= 14,000 RPS`**、P99 **`<= 50.0 ms`**、WAL **`<= 1,100 B/req`**、`errors = 0`                                   |
| **C5. 60 秒商业高并发浸泡**   | 2 节点 `gateway` + `worker` + Redis + 100 限额 Key + 25% 热点 + `150 ms` 上游延迟 @ **2,048 并发**（60s） | `errors = 0`、`duplicates = 0`、**`tail_drift_ratio <= 1.25`**、排空对账后 **Redis↔PG 偏差 `=== 0` atoms**、I1–I6 全 `0` |
| **C6. O(1) 冷月分区归档卸载** | 写入 10 万行历史冷月 `usage_charges` 并导出归档后执行卸载                                                 | `DETACH + DROP` 耗时 **`<= 500 ms`**、篡改清单拒绝率 **`100%`**、卸载后 `usage_daily_rollups` 历史报表偏差 **`=== 0`**   |

### 维度 D：主流客户端与 Agent 零报错兼容矩阵

| 客户端 / 协议域                           | 必过验收场景与最低用例数                                                                                                                                                                                                   |              硬性指标 |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------: |
| **D1. Claude Code（Anthropic Messages）** | `/v1/messages` 流式/非流式、`ephemeral_5m` & `1h` Prompt Caching 计费、Extended Thinking 块与 `signature` 保真、Tool Use 流式 `input_json_delta`、`/v1/messages/count_tokens`、`anthropic-beta` 过滤（`>= 12` 条专项用例） | **100% PASS（0 错）** |
| **D2. Codex（OpenAI Responses）**         | `/v1/responses` 全套 SSE 事件生命周期、reasoning item、function_call 流式拼接、structured outputs、usage 计量（`>= 8` 条专项用例）                                                                                         | **100% PASS（0 错）** |
| **D3. Cursor / Cline / OpenAI Chat**      | `/v1/chat/completions`、`stream_options.include_usage`、多 tool call index 对齐、长上下文 400 错误原样透传、OpenRouter 扩展路由参数（`>= 10` 条专项用例）                                                                  | **100% PASS（0 错）** |
| **D4. Gemini & 多模态 + 无损切换**        | Gemini `generateContent` / `streamGenerateContent`、图像/Embedding、首字前 429/5xx 切 Key & 切渠道无损恢复、首字后断连不重发且按实计费（`>= 12` 条专项用例）                                                               | **100% PASS（0 错）** |

### 维度 E：上游供给、商业闭环、OAuth 与双前端

| 验收项                           | 硬性数值指标                                                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **E1. 内置 Provider 与号池路由** | 内置纯 TS Provider 预设 **`>= 25` 个**；4 种路由策略（`cost`/`latency`/`throughput`/`priority`）均经集成测试验证；单 Key 429 冷却期间同渠道健康 Key 成功率 **`100%`**；社区价格目录同步支持差异预览并原子生效  |
| **E2. OAuth 登录安全闭环**       | GitHub + Google OAuth 2.0 覆盖 PKCE 校验、无效/过期 `state` 拒绝率 **`100%`**、未验证邮箱自动合并拒绝率 **`100%`**、首登自动建组织与携带 `ref` 绑定推广关系                                                    |
| **E3. 支付 SPI + 商业化全链路**  | Stripe + 支付宝 + 微信支付 + 易支付 **4 种** 支付适配器验签与幂等回调集成测试 **100% PASS**；套餐额度 → 过期赠金 → 现金三层扣减顺序断言 **100% PASS**；发票生成/CSV 导出、兑换码、邀请返佣全链路 **100% PASS** |
| **E4. 双前端门禁**               | `apps/front-client` 与 `apps/front-admin` 各自的 `typecheck`、`eslint`、`vitest`、`vite build` **0 错误、0 警告**                                                                                              |

### 维度 F：代码瘦身与工程质量门禁

| 验收项                       | 基线（`main`）                            | v6 硬性目标                                                                                                                                                    |
| ---------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **F1. 全仓库非测试代码总量** | `245,501` 行                              | **`<= 110,000` 行**（减重 `>= 55%`）                                                                                                                           |
| **F2. 账本与计费核心规模**   | `49,451` 行（86 SQL + 100 TS）            | **`<= 6,000` 行**（`packages/db` + `packages/billing`）                                                                                                        |
| **F3. 数据库初始化迁移数**   | `128` 个（86 Gateway + 42 Console）       | **`1` 个**（`0001_v6_baseline.sql`）                                                                                                                           |
| **F4. 原生与重型移除项**     | `native/` 6 文件、`apps/ops-cli/` 34 文件 | 均为 **`0` 文件**                                                                                                                                              |
| **F5. 静态与规范门禁**       | —                                         | `bun run check` **0 错**、`bun run lint` **0 警告 0 错**、`bun run fmt:check` **100% 格式化**、`bun run openapi:check` **PASS**、源码/SQL 注释行数 **`=== 0`** |
| **F6. 独立对抗审查**         | —                                         | 核心账本、支付幂等、OAuth 安全、分区卸载与并发防刷穿须经独立只读对抗审查至 **`VERDICT: CLEAN`**                                                                |

---

## 7. 分阶段实施路线图（Phase 1 → Phase 5）

| 阶段                                           | 核心工作内容                                                                                                                                                                                                                                                                                                                                    | 里程碑出口门禁                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Phase 1：骨架瘦身、技术栈升级与单库基线**    | 升级 Bun 1.5.0 + Hono v5（`@hono/bun`）；删除 `native/`、`apps/ops-cli`、旧 `packages/ledger`、双库同步/Outbox 与 AOT 脚本；落地 `packages/db`（`0001_v6_baseline.sql`）与精简三服务（`gateway`/`console-api`/`worker`）骨架；建立标准 `Dockerfile` + `docker-compose.yml` + 三子域名 Caddy 配置                                                | F3/F4/F5 通过；`docker compose up -d` 拉起三服务 + PG 17 + Redis 7，`/readyz = 200`（A1/A4） |
| **Phase 2：资金一致性引擎、防刷穿与智能路由**  | 落地 `packages/billing`（Redis Lua `QuotaGuard` + 内存回退、同步微批结算、三层扣减、单调 `balance_version` 同步、`usage_charges` 按月分区与 O(1) 卸载、`usage_daily_rollups`、`auditBillingConservation`）；落地 `packages/providers`（25+ 纯 TS 预设、纯 TS 脱敏、多 Key 号池独立冷却、4 策略智能路由、价格目录同步）；移植 v5.1 JS 热路径优化 | B1–B7、C1–C6、E1 全部真 PG + Redis 实测达标，对抗审查 `VERDICT: CLEAN`                       |
| **Phase 3：主流客户端与 Agent 零报错兼容矩阵** | 基于 `packages/ai` 补齐 Claude Code、Codex、Cursor、OpenAI/Anthropic/Gemini SDK 协议边界与错误透传；构建并跑通 `tests/compatibility/` 全量回归套件                                                                                                                                                                                              | D1–D4 全部 `100% PASS`                                                                       |
| **Phase 4：OAuth、商业变现闭环与双前端改造**   | 落地 GitHub/Google OAuth 2.0（PKCE + state + 防劫持）；落地 Payment SPI（Stripe + 支付宝/微信/易支付）、订阅套餐、电子发票/CSV 导出、兑换码、邀请返佣与 60 秒向导；瘦身 `apps/front-admin` 并增强 `apps/front-client`（`USD`/`POINTS` 自适应展示与自助变现全流程）                                                                              | A2、E2–E4、B5、B7 全链路集成测试通过                                                         |
| **Phase 5：全量验收、性能认证与开源门面**      | 重写中英文 `README.md` 与文档；执行全套 `verify`、强杀耐久演练、A1–F6 全维度最终认证并出具实测验收报告；最终独立对抗审查收敛至 `CLEAN`                                                                                                                                                                                                          | 维度 A–F **100% 全项达标**，交付可合并/可发布的 `v6` 分支                                    |

---

## 8. 审阅确认项

本方案已落盘于独立分支 `v6`（[ADR 0020](./decisions/0020-v6-commercial-gateway-architecture.md) 与本文档）。确认以上 **资金一致性协议（I1–I6 + `balance_version` 单调回写）** 与 **维度 A–F 量化硬性验收数值** 无异议后，即可直接启动 **Phase 1：骨架瘦身、Bun 1.5.0 + Hono v5 升级与单库基线落地**。
