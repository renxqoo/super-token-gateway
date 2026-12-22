# Super Token Gateway v6 运营闭环补齐方案与量化验收规格（V10）

## 1. 背景与目标

基于对 v6 全部 45 张 PostgreSQL 数据表（504 列）、174 条 Console API 路由与双前端（`front-admin`、`front-client`）的全量核对，核心推理、多币种定价、企业组织配额、渠道健康监控与账本守恒体系已完备，但在**商业闭环可逆操作、管理员应急治理、资金核账可观测性及自助体验**四个维度存在 12 项缺失能力（P0×4、P1×4、P2×4）。

本规格定义这 12 项功能的精确 API 契约、账务守恒边界、RBAC 规则与 **12 条确定性数值验收标准（`V10-1` – `V10-12`）**。

### 硬性约束

1. **零新增 SQL 迁移**：严格复用现有 45 张表及既定 CHECK 约束（`packages/db/src/migrations/manifest.json` 保持 2 份迁移，`tests/unit/architecture.test.ts` 持续通过）。
2. **资金账本零偏差**：所有涉及余额、赠金、订阅额度的变更（取消订阅、撤销赠金、取消异步任务）均在 PostgreSQL 行锁事务内原子提交，同步刷新 Redis `QuotaGuard`，确保 `auditBillingConservation` 覆盖的 6 条不变量（I1–I6）全部保持 **0 违例、0 atoms 漂移**。
3. **安全与脱敏**：所有一次性凭证（密码重置令牌、邮箱验证令牌）采用 `HMAC-SHA256(token, KEY_PEPPER)` 哈希校验；API 响应、Admin `mail_jobs` 视图及 Worker 发送完成后的 `mail_jobs.payload` 均严格脱敏/擦除明文令牌；所有 CSV 导出对 `= / + / - / @` 开头单元格执行公式注入转义。
4. **代码与文档规范**：0 代码注释、0 `any`、单个非生成 `.ts`/`.tsx` 文件 `<= 800` 行、同步更新 `docs/openapi.json`。

---

## 2. 功能规格明细

### P0（商业闭环与资金安全必补项）

#### #1 订阅生命周期闭环（租户自助取消 + 平台列表与强退）

- **复用底层原语**：`cancelOrExpireSubscription`（`packages/billing/src/wallet-mutations.ts`）。
- **Client API**：`POST /api/v1/orgs/:orgId/subscription/cancel`
  - 权限：组织 `OWNER` / `ADMIN`（`MEMBER` 返回 `403 forbidden`）。
  - 请求体（可选）：`{ reason?: string (<=500) }`。
  - 行为：查找该组织状态为 `ACTIVE` 或 `PAST_DUE` 的订阅；若不存在返回 `409 subscription_not_active`。调用 `cancelOrExpireSubscription(..., { status: "CANCELLED", idempotencyKey: "sub_cancel:<subId>" })`，原子将 `subscriptions.status` 置为 `CANCELLED`、`remaining_atoms` 归零、写入 `SUBSCRIPTION_EXPIRE` 流水（`sub_delta_atoms = -priorRemaining`）、递增 `balance_version`、同步 Redis `QuotaGuard` 并写 `admin_audit_logs`（`action = "subscription.cancel"`）。
  - 响应 `200`：`{ subscription_id, status: "CANCELLED", expired_atoms, transaction_id, balance_version, available_atoms }`。
- **Admin API**：
  - `GET /admin/v1/subscriptions`：支持 `organization_id`、`status`、`limit (1..200)` 筛选，关联 `organizations` 与 `plans` 返回全局订阅列表。
  - `POST /admin/v1/subscriptions/:subscriptionId/cancel`：可选 `{ reason?: string }`；不存在返回 `404 subscription_not_found`，已处于 `CANCELLED`/`EXPIRED` 返回 `409 subscription_not_active`；调用同一账本原语并记录 `action = "subscription.admin_cancel"`。
- **前端 UI**：
  - `front-client` `/billing` 订阅页签：生效中订阅展示 `取消订阅` 按钮与二次确认弹窗（说明剩余周期额度将立即清零）。
  - `front-admin` `/plans` 页面升级为双页签：`订阅套餐` + `租户订阅（subscriptions）`，支持筛选与 `强制取消`。

#### #2 兑换码应急停用与额度编辑

- **Admin API**：
  - `PATCH /admin/v1/redeem-codes/:codeId`：支持修改 `max_uses`（正整数 `1..1_000_000`）与 `expires_at`（ISO 时间戳或 `null`），至少传一项。事务内 `FOR UPDATE` 锁定记录：若 `max_uses < used_count` 返回 `400 max_uses_below_used_count`；记录 `action = "redeem_code.update"`。
  - `POST /admin/v1/redeem-codes/:codeId/expire`：事务内 `FOR UPDATE` 将 `expires_at` 置为 `now()`；若已过期返回 `409 redeem_code_already_expired`；记录 `action = "redeem_code.expire"`。后续租户调用 `POST /api/v1/orgs/:orgId/redeem` 命中 `claimRedeemCode` 的过期判断并返回 `409 redeem_code_expired`。
- **前端 UI**：`front-admin` `/growth` 兑换码列表为未过期兑换码增加 `立即失效` 按钮及二次确认弹窗。

#### #3 支付渠道动态能力发现

- **Client API**：`GET /api/v1/payments/providers`（公开接口，与 `/api/v1/plans`、`/api/v1/currencies` 对齐）。
  - 数据来源：`deps.payments.listProviders()`（动态反映实际注册的支付适配器，不写死）。
  - 响应 `200`：
    ```json
    {
      "providers": [
        {
          "id": "stripe",
          "name": "Stripe",
          "enabled": true,
          "supported_fiat_currencies": ["USD", "CNY", "EUR", "GBP", "HKD", "JPY", "SGD"]
        },
        {
          "id": "alipay",
          "name": "Alipay",
          "enabled": false,
          "supported_fiat_currencies": ["CNY"]
        },
        {
          "id": "wechat",
          "name": "WeChat Pay",
          "enabled": false,
          "supported_fiat_currencies": ["CNY"]
        },
        {
          "id": "epay",
          "name": "Epay",
          "enabled": false,
          "supported_fiat_currencies": ["CNY", "USD"]
        }
      ],
      "enabled_providers": ["stripe"]
    }
    ```
- **前端 UI**：`front-client` `TopUpPanel` 与 `SubscriptionsPanel` 查询该接口，仅展示 `enabled === true` 的渠道；若 `enabled_providers.length === 0`，展示明确引导提示并禁用下单按钮，杜绝点击后出现 `503`。

#### #4 资金守恒在线核账 API 与看板（I1–I6）

- **Admin API**：`GET /admin/v1/billing/conservation`
  - 查询参数：`include_redis`（`"true" | "false"`，默认 `"true"`）。
  - 执行 `auditBillingConservation(deps.db, includeRedis ? deps.quotaGuard : null)`。
  - 响应 `200`：`{ ok, checked_at, include_redis, invariants_checked (5|6), violation_count, violations, metrics: { i1_cash_drift_atoms, i2_grant_drift_atoms, i3_subscription_drift_atoms, i4_charge_drift_atoms, i4_refund_drift_atoms, i4_duplicate_request_ids, i5_bounds_violations, i6_redis_drift_atoms, i6_redis_reserved_atoms, i6_redis_holds_count, i6_key_spend_drift_atoms, i6_member_allocation_drift_atoms }, invariants: [...] }`。
- **前端 UI**：`front-admin` `/orders` 新增 `资金守恒核账（I1–I6）` 页签，展示 6 项不变量实时状态、漂移数值、违例明细及一键重算按钮。

---

### P1（高频运营管理必补项）

#### #5 模型路由 `request_policy` 与 `retry_policy` 可视化配置

- **后端**：沿用 `POST /admin/v1/routes` 与 `PATCH /admin/v1/routes/:routeId` 已实现的 `requestPolicySchema`（`conversion_mode`、`blocked_parameters`、`allowed_parameters`）与 `routeRetryPolicySchema`（`max_attempts`、`connect_timeout_ms`、`first_content_timeout_ms`、`stream_idle_timeout_ms`、`retry_on_ambiguous`）持久化与 `config_epoch` 失效广播。
- **前端 UI**：在 `front-admin` 模型路由弹窗（`RouteFormDialog` + 独立拆分的 `route-policy-fields.tsx`）开放上述策略配置项并完整回显。

#### #6 平台全局发票管理（列表、CSV 导出与人工作废）

- **Admin API**：
  - `GET /admin/v1/invoices`（已有，支持 `organization_id`、`status`、`limit`）。
  - `POST /admin/v1/invoices/:invoiceId/void`：请求体 `{ reason: string (1..500) }`；事务内 `FOR UPDATE` 将 `ISSUED` 置为 `VOID`，已为 `VOID` 返回 `409 invoice_already_void`，不存在返回 `404 invoice_not_found`，写入 `admin_audit_logs`（`action = "invoice.void"`）。
  - `GET /admin/v1/invoices/export.csv`：支持 `organization_id`、`status`、`from`、`to`，复用 `packages/payments/src/invoices.ts` 的 `exportInvoicesCsv`（扩展 `status` 过滤并严格执行公式注入防护）。
- **前端 UI**：`front-admin` `/orders` 升级为三页签：`支付订单`、`全局发票`、`资金守恒核账`。全局发票页签提供组织/状态筛选、CSV 导出与作废对话框。

#### #7 租户赠金批次查询与误发撤销

- **账本原语**：新增 `revokeWalletGrant(db, quotaGuard, input)`（`packages/billing/src/grant-revocation.ts` 并从 `@gateway/billing` 导出）。
  - 事务内按序锁定 `wallets` 与目标 `wallet_grants` 行；校验幂等键（跨组织冲突返回 `409`）；若 `remaining_atoms <= 0` 或 `expired_at IS NOT NULL` 返回 `409 GRANT_ALREADY_EXHAUSTED`。
  - 原子将 `wallet_grants.remaining_atoms = 0, expired_at = now()`，递增 `wallets.balance_version`，插入 `wallet_transactions`（`kind = 'GRANT_EXPIRE'`, `grant_delta_atoms = -priorRemaining`, `grant_breakdown = [{ grant_id, delta_atoms }]`），写入 `admin_audit_logs`（`action = "wallet.grant_revoke"`），提交后同步 Redis `QuotaGuard`。
- **Admin API**：
  - `GET /admin/v1/orgs/:orgId/wallet/grants`：返回该组织全部赠金批次（有效批次排前）。
  - `POST /admin/v1/orgs/:orgId/wallet/grants/:grantId/revoke`：请求体 `{ reason, idempotency_key }`，调用 `revokeWalletGrant` 返回 `{ applied, grant_id, transaction_id, audit_log_id, revoked_atoms, balance_version, available_atoms }`。
- **前端 UI**：`front-admin` 组织抽屉概览内新增 `赠金批次（wallet_grants）` 区块，支持查看余量与撤销误发赠金。

#### #8 平台用户详情聚合与代发密码重置邮件

- **Admin API**：
  - `GET /admin/v1/users/:userId/detail`：返回 `{ user, has_password, memberships, oauth_accounts, active_sessions_count, active_sessions }`。
  - `POST /admin/v1/users/:userId/password-reset`：复用抽取的 `enqueuePasswordResetInTx` 逻辑，禁用用户返回 `409 user_disabled`，不存在返回 `404 user_not_found`；成功入队 1 条 `PASSWORD_RESET` 邮件任务并记录 `action = "user.admin_password_reset"`，返回 `202 { mail_job_id, user_id, email, expires_at }`（严禁返回明文令牌）。
- **前端 UI**：`front-admin` `/users` 增加 `详情` 抽屉（`user-detail-sheet.tsx`），展示邮箱验证状态、关联组织列表、OAuth 绑定、活跃会话数及 `代发重置密码邮件` 按钮。

---

### P2（体验与字段可见性补齐项）

#### #9 主动邮箱验证闭环（0 迁移复用 `mail_jobs`）

- **数据结构**：复用 `mail_jobs`（`template = 'ALERT'`，`payload.kind = 'EMAIL_VERIFY'`，严格满足 `mail_jobs_template_check`），24 小时有效。
- **Client API**：
  - `POST /api/v1/auth/verify-email/request`（需登录）：若 `users.email_verified === true` 返回 `409 email_already_verified`；作废旧未用验证令牌，写入新 `mail_jobs` 与审计日志，返回 `202 { accepted: true, mail_job_id, expires_at }`。
  - `POST /api/v1/auth/verify-email/confirm`（公开）：请求体 `{ token }`；校验哈希、未用、未过期与未禁用，原子更新 `users.email_verified = true`、标记该邮箱所有未用验证任务已使用并擦除 `verify_token`/`verify_url`，返回 `200 { verified: true, user_id }`。重复使用返回 `400 invalid_verify_token`。
- **Worker & Admin 脱敏**：
  - `apps/worker/src/alerts-and-mail-job.ts` 格式化 `EMAIL_VERIFY` 邮件正文，并在发送成功后擦除 `verify_token` 与 `verify_url`。
  - `admin-enterprise.ts` `sanitizeMailPayload` 对 `verify_token` 与 `verify_url` 统一返回 `"[redacted]"`。
- **前端 UI**：`front-client` `/account` 未验证用户展示 `发送验证邮件` 与令牌验证表单，并新增 `/verify-email` 页面承接邮件直达链接。

#### #10 Playground 组织预设持久化（`playground_presets`）

- **后端**：复用 `GET/PUT /api/v1/orgs/:orgId/preferences` 中的 `playground_presets` 字段（`OWNER`/`ADMIN` 可保存/删除，所有成员可读取与加载）。
- **前端 UI**：在 `front-client` `/playground` 集成 `playground-presets-bar.tsx`，支持从已保存预设下拉加载、命名保存当前配置（协议/模型/温度/Max Tokens/系统提示词/用户提示词/路由后缀）与删除预设。

#### #11 开发者门户异步任务主动取消

- **Client API**：`POST /api/v1/orgs/:orgId/async-tasks/:taskId/cancel`
  - 权限：`MEMBER` 仅可取消本人创建或绑定 API Key 发起的任务（越权返回 `403 forbidden`）；`OWNER`/`ADMIN` 可取消组织内任意任务。
  - 强一致顺序（继承 R4 安全约束）：在调用任何上游 HTTP 之前，先原子执行 `UPDATE public.async_tasks SET user_cancelled = true, status = 'CANCELLED', failure_category = 'USER_CANCELLED', refund_eligibility = 'DENIED_USER_CANCELLED', completed_at = COALESCE(completed_at, now()), updated_at = now() WHERE id = $1 AND organization_id = $2 AND status IN ('QUEUED', 'PROCESSING')`。若任务已终态返回 `409 async_task_not_cancellable`。随后尽力向上游发送 cancel POST（复用 `buildAsyncTaskCancelUrl` + `safeFetch`），上游失败不影响本地取消结果；记录 `action = "async_task.cancel"`。
- **前端 UI**：`front-client` `/logs` 异步任务面板为 `QUEUED`/`PROCESSING` 任务提供 `取消任务` 按钮与二次确认弹窗（明确提示主动取消不触发自动退款）。

#### #12 `grant_breakdown` 与 `referred_by_org_id` 溯源可视化

- **后端**：`GET /api/v1/orgs/:orgId` 与 `GET /admin/v1/orgs/:orgId/detail` 左连接推荐人组织，返回 `referred_by_org_id`、`referred_by_org_name`、`referred_by_org_slug`。
- **前端 UI**：
  - `front-client` 资金流水表（`transactions-panel.tsx`）展示非空 `grant_breakdown` 明细（赠金批次短 ID + 精确增减额）。
  - `front-client` `/organization` 与 `front-admin` 组织概览展示 `推荐来源组织`（名称、Slug 与组织 ID）。

---

## 3. 确定性量化验收矩阵（V10-1 – V10-12）

所有验收项均在真实 PostgreSQL 17 + Redis + Console API + Gateway + Worker 环境下通过自动化集成测试（`tests/integration/v6-operational-completeness.test.ts`）与前端浏览器测试验证：

| 验收编号   | 覆盖项                     | 测试场景与精确输入                                                                                                                                                                                                                                                                                                                    | 确定性数值 / 逻辑判据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V10-1**  | #1 订阅取消与全局管理      | 组织激活订阅 `allowance = 25_000_000_000`，模拟消耗 `5_000_000_000` 后剩余 `20_000_000_000`；`MEMBER` 尝试取消；随后 `OWNER` 调用取消（另一组织由 Admin 调用取消）；再次重复取消                                                                                                                                                      | 1) `MEMBER` 返回 `403`；2) 取消返回 `200`，`status === "CANCELLED"`，`expired_atoms === "20000000000"`；3) PG `subscriptions.remaining_atoms === "0"`，写入精确 1 条 `SUBSCRIPTION_EXPIRE`（`sub_delta_atoms === "-20000000000"`）；4) Redis `availAtoms` 与 PG `exactAvailAtoms` 精确下降 `20_000_000_000`；5) 重复取消返回 `409 subscription_not_active`；6) `GET /admin/v1/subscriptions` 返回正确条数与状态；7) `auditBillingConservation` 违例数 `=== 0`                                           |
| **V10-2**  | #2 兑换码应急失效与编辑    | 创建 `max_uses = 10`、`grant_atoms = 5_000_000_000` 兑换码；组织 A 领取 1 次（`used_count = 1`）；Admin `PATCH` 设 `max_uses = 0` 或 `< 1`；设 `max_uses = 5`；执行 `POST .../expire`；组织 B 尝试领取；重复执行 `expire`                                                                                                             | 1) `max_uses < used_count` 返回 `400`；2) `PATCH max_uses = 5` 返回 `200` 且 `max_uses === 5`；3) `expire` 返回 `200` 且 `expires_at <= now`；4) 组织 B 领取返回 `409 redeem_code_expired` 且组织 B `wallet_grants` 新增行数 `=== 0`；5) 重复 `expire` 返回 `409 redeem_code_already_expired`                                                                                                                                                                                                           |
| **V10-3**  | #3 动态支付渠道发现        | 使用仅配置 `stripe` 与 `epay`（未配置 `alipay`/`wechat`）的 Console 实例调用 `GET /api/v1/payments/providers`                                                                                                                                                                                                                         | 1) HTTP `200`；2) `providers.length === 4`；3) `enabled_providers` 精确等于 `["stripe", "epay"]`（计数 `=== 2`）；4) `alipay.enabled === false` 且 `wechat.enabled === false`（禁用计数 `=== 2`）                                                                                                                                                                                                                                                                                                       |
| **V10-4**  | #4 资金守恒核账 API        | 正常账本状态下调用 `GET /admin/v1/billing/conservation?include_redis=true` 与 `include_redis=false`；随后在测试独立事务外注入 1 笔 `wallets.cash_atoms += 123` 漂移再调用，验证后立即恢复                                                                                                                                             | 1) 正常态 `ok === true`，`invariants_checked === 6`（含 Redis）/ `5`（不含 Redis），`violation_count === 0`，全部漂移字段 `=== "0"`；2) 注入漂移后 `ok === false`，`violation_count >= 1`，`metrics.i1_cash_drift_atoms === "123"`，恢复后重回 `ok === true, violation_count === 0`                                                                                                                                                                                                                     |
| **V10-5**  | #5 路由策略与网关生效      | `PATCH /admin/v1/routes/:id` 写入 `request_policy: { conversion_mode: "strict", blocked_parameters: ["seed"] }` 与 `retry_policy: { max_attempts: 2, connect_timeout_ms: 4000 }`；经 Gateway 发送含 `include` 的 `/v1/responses` 请求与含 `seed` 的 `/v1/chat/completions` 请求；切回 `compat` 且清空 `blocked_parameters` 再发同请求 | 1) `PATCH` 返回 `200` 且持久化字段完全一致，`config_epoch` 严格 `+1`；2) `strict` 下 `/v1/responses` 带 `include` 返回 `422 conversion_loss`，带 `seed` 被拒绝；3) 切回 `compat` 后同 `/v1/responses` 请求返回 `200`                                                                                                                                                                                                                                                                                    |
| **V10-6**  | #6 全局发票作废与 CSV 导出 | 为开票抬头含 `=CMD                                                                                                                                                                                                                                                                                                                    | test`的组织生成 1 张`ISSUED`发票；调用`GET /admin/v1/invoices/export.csv`；调用 `POST /admin/v1/invoices/:id/void`；重复调用 `void`                                                                                                                                                                                                                                                                                                                                                                     | 1) CSV 导出 HTTP `200`，数据行数精确等于数据库发票数，且 `=CMD | test`被转义为`'=CMD | test`（防公式注入）；2) 首次 `void`返回`200`且`invoice.status === "VOID"`，审计日志新增 `invoice.void`1 条；3) 二次`void`返回`409 invoice_already_void` |
| **V10-7**  | #7 赠金列表与误发撤销      | 给组织发放 `10_000_000_000` atoms 赠金，结算消耗 `2_000_000_000` atoms（剩余 `8_000_000_000`）；`GET .../wallet/grants` 查询；调用 `POST .../wallet/grants/:id/revoke`；同 `idempotency_key` 重放；换新 `idempotency_key` 二次撤销                                                                                                    | 1) 列表返回精确 `remaining_atoms === "8000000000"`；2) 撤销返回 `200`，`applied === true`，`revoked_atoms === "8000000000"`；3) PG `remaining_atoms === "0"` 且 `expired_at IS NOT NULL`，写入 `GRANT_EXPIRE`（`grant_delta_atoms === "-8000000000"`，含该 `grant_id` 的 `grant_breakdown`）；4) Redis `availAtoms` 与 PG 精确下降 `8_000_000_000`；5) 幂等重放返回 `applied === false` 不重复扣减；6) 新幂等键二次撤销返回 `409 grant_already_exhausted`；7) `auditBillingConservation` 违例数 `=== 0` |
| **V10-8**  | #8 用户详情与代发重置邮件  | 为含 2 个组织成员身份与 1 个活跃会话的用户调用 `GET /admin/v1/users/:id/detail` 与 `POST /admin/v1/users/:id/password-reset`；校验响应脱敏与 Admin `mail_jobs` 脱敏；用数据库令牌完成 `/api/v1/auth/password-reset/confirm`；对已禁用用户调用重置                                                                                     | 1) `detail` 返回 `memberships.length === 2`、`active_sessions_count === 1`；2) `password-reset` 返回 `202` 且响应不含 `reset_token`/`reset_url`，`mail_jobs` 新增精确 `1` 条 `PASSWORD_RESET`；3) `GET /admin/v1/mail-jobs` 中 `reset_token === "[redacted]"`；4) 确认重置后新密码可登录且旧会话全部吊销（数 `=== 0`）；5) 禁用用户触发重置返回 `409 user_disabled`                                                                                                                                     |
| **V10-9**  | #9 主动邮箱验证闭环        | 新注册未验证用户（`email_verified === false`）调用 `POST /api/v1/auth/verify-email/request`；Worker 消费并发送邮件；调用 `POST /api/v1/auth/verify-email/confirm`；再次使用同令牌确认；已验证用户再次请求验证                                                                                                                         | 1) 请求返回 `202` 并入队 `1` 条 `mail_jobs`（`template === "ALERT"`, `payload.kind === "EMAIL_VERIFY"`）；2) Worker 发送后 `mail_jobs.status === "SENT"` 且 `payload` 中已擦除 `verify_token`/`verify_url`；3) `confirm` 返回 `200 verified === true` 且 `users.email_verified === true`；4) 同令牌二次 `confirm` 返回 `400 invalid_verify_token`；5) 已验证用户再次 `request` 返回 `409 email_already_verified`                                                                                        |
| **V10-10** | #10 Playground 预设持久化  | `OWNER` 调用 `PUT /api/v1/orgs/:orgId/preferences` 写入 2 个命名 `playground_presets`；`MEMBER` 读取 `GET .../preferences` 并尝试 `PUT`；`OWNER` 删除其中 1 个预设后再次 `GET`                                                                                                                                                        | 1) 写入后 `GET` 精确返回 2 个预设且协议/模型/温度/提示词全字段一致；2) `MEMBER` `GET` 返回 `200`、`PUT` 返回 `403`；3) 删除后剩余预设数 `=== 1`                                                                                                                                                                                                                                                                                                                                                         |
| **V10-11** | #11 客户端异步任务取消     | 为组织写入 1 条 `PROCESSING` 异步任务（关联成员 A 的 API Key 与已结算 `usage_charge`）及 1 条 `SUCCEEDED` 任务；成员 B 尝试取消成员 A 任务；成员 A 取消本人任务并验证上游 cancel 被 POST 1 次；随后执行 Worker 轮询与 `reconcileAsyncTaskRefund`；尝试取消 `SUCCEEDED` 任务                                                           | 1) 成员 B 越权取消返回 `403`；2) 成员 A 取消返回 `200`，任务状态立即变为 `CANCELLED`、`user_cancelled === true`、`refund_eligibility === "DENIED_USER_CANCELLED"`，且数据库状态先于上游 cancel 请求提交；3) 后续 Worker/核账发放退款额 `=== 0` atoms（`refund_tx_id === null`）；4) 终态任务取消返回 `409 async_task_not_cancellable`；5) `auditBillingConservation` 违例数 `=== 0`                                                                                                                     |
| **V10-12** | #12 赠金明细与推荐来源展示 | 组织 A（推荐人）推荐注册组织 B（受邀人）；组织 B 获赠金后发生消耗产生含 `grant_breakdown` 的流水；查询 `GET /api/v1/orgs/:orgBId`、`GET /admin/v1/orgs/:orgBId/detail` 与 `GET /api/v1/orgs/:orgBId/transactions`                                                                                                                     | 1) Client/Admin 组织接口均返回 `referred_by_org_id === orgA.id`、`referred_by_org_name === orgA.name`、`referred_by_org_slug === orgA.slug`；2) 流水接口返回非空 `grant_breakdown` 数组，各 `delta_atoms` 之和严格等于 `grant_delta_atoms`                                                                                                                                                                                                                                                              |

---

## 4. 验证与交付门禁

1. 后端类型检查、Lint、格式检查与 OpenAPI 一致性：`bun run check && bun run lint && bun run fmt:check && bun run openapi:check`。
2. 架构与单元测试：`bun run test`（包含 `tests/unit/architecture.test.ts` 与全部包级单测）。
3. 确定性集成测试：`bun --env-file=.env.local test tests/integration/v6-operational-completeness.test.ts`（覆盖 `V10-1` – `V10-12` 全部 12 项量化判据）及全量 `bun run test:integration`。
4. 前端双工作区门禁：`front-admin` 与 `front-client` 分别通过 `typecheck`、`lint`、`test`（Vitest headless Chromium 浏览器测试）与 `build`。
5. AST 静态审查：所有改动与新增 `.ts`/`.tsx` 文件 0 注释、0 `any`、行数 `<= 800`。
6. Live 验证：重启本地 `bun run dev`，在 `ego-lite` 真实页面核验管理后台与开发者门户新增交互与接口返回（保持本地服务与用户标签页常驻开启）。
