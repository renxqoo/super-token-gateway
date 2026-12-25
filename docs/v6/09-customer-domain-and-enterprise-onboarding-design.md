# 09. 客户域建模、企业开通审批、L2 超管逻辑隔离与企业成员配额架构方案（V14）

- **状态**：待评审确认（设计方案）
- **配套验收文档**：[10. V14 客户域与企业开通确定性数值验收标准（V14-1 ~ V14-10）](./10-customer-domain-deterministic-acceptance.md)
- **适用范围**：`packages/db`、`packages/contracts`、`packages/billing`、`apps/console-api`、`apps/front-admin`、`apps/front-client`、`docs/openapi.json`
- **不变量前提**：保持既有单轨账本（`wallets` / `wallet_grants` / `subscriptions` / `usage_charges`）与资金守恒 `I1–I6 === 0` 零退化；Gateway 推理热路径零新增数据库查询与 Redis RTT。

---

## 1. 问题背景与核心架构决策

### 1.1 现状痛点

当前系统底层已实现「自然人身份（`users`）」与「计费主体（`organizations`，含 `kind = PERSONAL | TEAM`）」分离，但在产品语义、运营视角和权限边界上存在 4 个明显断层：

1. **术语与后台视角错位**：运营后台把个人客户统称为“组织（`组织与钱包管理`）”，个人行内仍展示毫无意义的 `成员 1 人 · 有效配额 0 人` 和 `成员配额` 按钮，且无法直观按「个人客户 / 企业客户」分类检索，也看不到个人客户的归属用户邮箱。
2. **平台超管与付费客户零隔离（L1 缺陷）**：
   - `POST /admin/v1/quickstart/bootstrap` 为超管创建的调试空间 `Platform Admin's Workspace` 直接混在客户列表、经营概览（客户数/GMV/净营收/毛利）、趋势分析与待办事项中，污染真实商业报表；
   - `GET /admin/v1/users` 将外部客户登录账号与平台超级管理员混排，且 `PATCH /admin/v1/users/:userId` 允许把持有外部客户账户的用户直接提权为 `SUPER_ADMIN`，存在内外部身份混用风险。
3. **企业开通流缺少审批与治理**：当前 `POST /api/v1/orgs` 无条件允许任何登录用户直接创建无限个 `TEAM` 企业组织，缺少「个人申请 -> 管理员审核并同步配置客户组/限流/初始赠金」的企业准入闭环，也缺少按阶段切换自助/审批/仅后台开通的平台策略开关。
4. **企业普通成员（`MEMBER`）的财务隐私漏洞与体验割裂**：
   - **安全/隐私漏洞**：当前 Console API 中 `GET /api/v1/orgs/:orgId/wallet`、`members`、`billing-profile`、`subscription`、`referrals`、`alerts` 均未限制 `["OWNER", "ADMIN"]`，导致企业普通成员能直接看到整个公司的现金余额、赠金、订阅额度、税号、开票资料、全员邮箱列表和告警 Webhook；
   - **使用体验割裂**：前端仅提供统一的“当前组织”下拉框，个人停留在个人账户时看不到所属企业分配给自己的积分/额度，切到企业后顶部栏又试图拉取公司总余额，无法直观区分“花个人余额”与“花企业配额”。

### 1.2 已对齐的 4 项核心架构决策

| 决策项                         | 选定方案                                                                                                                                                | 架构理由                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1. 客户域底层模型**         | **方案 A：统一计费主体表（`organizations`）+ 1:1 钱包，业务与 UI 升级为「客户（个人客户 / 企业客户）+ 登录账号」**                                      | 保留单轨账本外键完整性、Redis Lua 预扣与 `I1–I6` 资金守恒零回退，避免拆成两套钱包表引入多态外键和双倍对账复杂度。                                                     |
| **D2. 个人使用企业积分模型**   | **模式 1：企业预算配额池制（`enterprise_member_allocations`）**                                                                                         | 资金始终留在企业钱包按实耗扣减；离职/撤销配额 `<= 1 s` 回收零资金损失；天然支持个人与企业异币种结算（如个人 USD + 企业 POINTS/CNY）；账单、审计与 IP 白名单公私分离。 |
| **D3. 平台超管隔离层级**       | **L2 逻辑隔离 + `is_internal` 内部调试标记 + 独立「平台管理员」管理**                                                                                   | 兼顾「开源 60 秒自托管一键出 Demo Key 调试」与「商业 SaaS 财务报表 100% 干净、外部客户禁止误提权」；后续新建平台管理员不生成任何个人客户与钱包。                      |
| **D4. 个人升级企业与开通策略** | **保留原个人客户 + 新增独立企业客户**；支持 **`enterprise_onboarding_mode`（`APPROVAL` / `AUTO` / `ADMIN_ONLY`，默认 `APPROVAL`）+ 平台管理员随时直开** | 公私账务与发票完全隔离；个人币种锁定不影响企业自选结算币种；未来交接企业 `OWNER` 不影响个人账户。                                                                     |

---

## 2. 实体关系与数据流总览

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                             自然人身份层 (users)                            │
│  • role = 'SUPER_ADMIN'  ──► 平台管理员 (独立管理，不自动建个人客户/钱包)   │
│  • role = 'USER'         ──► 外部登录账号 (注册时自动建 1 个 PERSONAL 客户) │
└───────────────────────────────┬──────────────────────────┬─────────────────┘
                                │                          │
                    提交企业开通申请                        │ N:M 成员关系
             (enterprise_applications)                     │ (org_members)
             PENDING → APPROVED / REJECTED                 │
                                │                          ▼
                                │          ┌─────────────────────────────────┐
                                └─────────►│   客户 / 计费主体 (organizations)│
                                  审批/直开 │  • kind: 'PERSONAL' | 'TEAM'   │
                                           │  • is_internal: boolean         │
                                           │    (true=内部调试, 排除经营报表) │
                                           └───────────────┬─────────────────┘
                                                           │
        ┌──────────────────────────┬───────────────────────┼────────────────────┐
        ▼                          ▼                       ▼                    ▼
  1:1 wallets              1:N api_keys        enterprise_member_allocations  商业化与风控
  (cash/grants/sub)     (可选 member_user_id)  (仅 TEAM: 成员配额上限/实耗)   orders/invoices
                                                                              IP白名单/限流
```

### 2.1 三条端到端核心数据流

1. **外部用户注册与企业开通流**
   - 注册 `POST /api/v1/auth/register` -> 创建 `users(role='USER')` + 1 个 `organizations(kind='PERSONAL', is_internal=false)` + `wallets` + `org_members(OWNER)`。
   - 提交企业开通 `POST /api/v1/enterprise-applications`：
     - `enterprise_onboarding_mode = 'ADMIN_ONLY'` -> `403 enterprise_self_service_disabled`；
     - `enterprise_onboarding_mode = 'APPROVAL'` -> 写入 `enterprise_applications(status='PENDING')`；管理员在 Admin 审批 `POST /admin/v1/enterprise-applications/:id/approve`（`FOR UPDATE` 并发锁）-> 同一事务内原子创建 `organizations(kind='TEAM', is_internal=false)` + `wallets` + `org_members(applicant, OWNER)` + `org_billing_profiles`（自动带入企业抬头/税号/财务邮箱）+ 可选客户组/限流 + 可选 `ADMIN_GRANT` 初始赠金 + 审计日志；
     - `enterprise_onboarding_mode = 'AUTO'` -> 同事务直接自动通过并创建上述企业客户，原个人客户 `100%` 保持不变。
   - 平台直开 `POST /admin/v1/orgs` -> 任何模式下超管均可直接开通 `kind='TEAM', is_internal=false` 企业客户。

2. **平台超管 L2 逻辑隔离流**
   - 首次初始化 `POST /admin/v1/quickstart/bootstrap` 创建初始 `SUPER_ADMIN` 与调试空间时，将该空间显式标为 `organizations.is_internal = true`。
   - 后续运营新增管理员调用 `POST /admin/v1/platform-admins` -> 仅写 `users(role='SUPER_ADMIN', email_verified=true)`，**不创建** `organizations`、`wallets`、`org_members`。
   - 外部用户管理 `PATCH /admin/v1/users/:userId` 若试图将绑定了任意 `is_internal = false` 组织的 `USER` 提权为 `SUPER_ADMIN`，服务端强制拒绝 `409 external_customer_cannot_be_promoted`。
   - 经营概览（`/admin/v1/dashboard/overview`）、趋势分析（`/admin/v1/analytics/timeseries`）、待办事项（`/admin/v1/overview/action-items`）及客户列表（`/admin/v1/orgs`）默认附加 `o.is_internal = false`，保证真实客户数与财务 KPI 零污染；同时 `auditBillingConservation` 仍覆盖全库全部钱包确保账本绝对守恒。

3. **企业 `MEMBER` 配额使用与隐私隔离流（模式 1）**
   - 企业 `OWNER/ADMIN` 邀请个人加入 `org_members(TEAM, user_id, MEMBER)` 并通过 `enterprise_member_allocations` 分配预算配额（不预扣企业钱包、不转入个人钱包）。
   - `GET /api/v1/orgs` 聚合返回登录用户全部所属账户：
     - 对 `PERSONAL` 或担任 `OWNER/ADMIN` 的 `TEAM`：返回账户可用余额摘要 `wallet_available_atoms`；
     - 对担任 `MEMBER` 的 `TEAM`：**绝不返回 `wallet_available_atoms`（恒为 `null`）**，仅返回个人专属配额摘要 `my_allocation`（`allocated_atoms` / `spent_atoms` / `remaining_atoms` / `expires_at`）。
   - 企业普通成员（`MEMBER`）访问企业总钱包、流水、订单、发票、订阅、返佣、开票资料、全员名单、邀请、告警配置、组织审计日志等 12 类敏感端点一律返回 `403 forbidden`。
   - `MEMBER` 在企业空间内创建 API Key 时，服务端强制写入 `member_user_id = auth.user.id`；Gateway 推理时按现有单趟 Lua 原子校验企业钱包 + 个人配额，扣减企业钱包并累加 `spent_atoms`，个人账户余额零变化；配额耗尽返回 `402 member_allocation_exceeded`，撤销或移出成员后 `<= 1 s` 生效且未用额度自动留在企业钱包。

---

## 3. 数据库迁移方案（Migration `0007`）

新增单向迁移文件 `packages/db/src/migrations/0007_v6_customer_domain_and_enterprise_onboarding.sql`，更新 `manifest.json` 与 `SCHEMA_VERSION = 2026122305`（用户表总数由 `46` 增至 **`47`**）。

### 3.1 `public.organizations` 新增 `is_internal` 与存量无损回填

```sql
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS organizations_kind_internal_created_idx
  ON public.organizations (is_internal, kind, created_at DESC, id DESC);

UPDATE public.organizations o
SET is_internal = true
WHERE o.kind = 'PERSONAL'
  AND o.is_internal = false
  AND EXISTS (
    SELECT 1
    FROM public.org_members m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.organization_id = o.id
      AND m.role = 'OWNER'
      AND u.role = 'SUPER_ADMIN'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.payment_orders po
    WHERE po.organization_id = o.id
  );
```

- **回填安全性说明**：仅把「唯一/拥有者为 `SUPER_ADMIN` 且从未发生外部支付订单的个人调试空间」安全标记为 `is_internal = true`；任何外部注册用户的个人客户、所有企业客户、以及有真实外部支付订单的组织均保持 `is_internal = false`。

### 3.2 新增表 `public.enterprise_applications`

```sql
CREATE TABLE public.enterprise_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  slug TEXT,
  settlement_currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  legal_name TEXT NOT NULL DEFAULT '',
  tax_id TEXT,
  billing_email TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  expected_monthly_spend_note TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT enterprise_applications_company_name_check
    CHECK (char_length(btrim(company_name)) BETWEEN 1 AND 120),
  CONSTRAINT enterprise_applications_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT enterprise_applications_review_consistency_check CHECK (
    (status IN ('PENDING', 'CANCELLED') AND reviewed_at IS NULL AND created_organization_id IS NULL)
    OR (status = 'APPROVED' AND reviewed_at IS NOT NULL)
    OR (status = 'REJECTED' AND reviewed_at IS NOT NULL AND created_organization_id IS NULL)
  )
);

CREATE UNIQUE INDEX enterprise_applications_pending_company_uidx
  ON public.enterprise_applications (applicant_user_id, lower(btrim(company_name)))
  WHERE status = 'PENDING';

CREATE INDEX enterprise_applications_status_created_idx
  ON public.enterprise_applications (status, created_at DESC, id DESC);

CREATE INDEX enterprise_applications_applicant_created_idx
  ON public.enterprise_applications (applicant_user_id, created_at DESC, id DESC);
```

- **角色权限（`infra/postgres/roles.sql`）**：为 `stg_console` 授予 `public.enterprise_applications` 的 `SELECT, INSERT, UPDATE, DELETE` 权限（Gateway 与 Worker 无需访问该表，贯彻最小权限边界）。
- **Drizzle Schema 同步**：新增 `packages/db/src/schema/enterprise-applications.ts`（或归入 `identity.ts` 若未超 800 行），更新 `packages/db/src/schema/identity.ts` 中 `organizations.isInternal` 与 `packages/db/src/schema/index.ts`、`db-unit.test.ts`、`architecture.test.ts`。

### 3.3 新增平台设置项

| `platform_settings.key`      | 类型 / 允许值                          | 默认值（无行时回退） | 语义                                                                                                                                                 |
| ---------------------------- | -------------------------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enterprise_onboarding_mode` | `'APPROVAL' \| 'AUTO' \| 'ADMIN_ONLY'` | `'APPROVAL'`         | 控制开发者端开通企业客户的策略：`APPROVAL` 需提交申请审核，`AUTO` 申请即自动通过且允许直调 `/api/v1/orgs`，`ADMIN_ONLY` 关闭自助入口仅管理员后台直开 |

---

## 4. Console API 契约设计（完整清单）

### 4.1 平台设置（扩展）

- **`GET /admin/v1/settings`** / **`PATCH /admin/v1/settings`**
  - 新增字段：`enterprise_onboarding_mode?: "APPROVAL" | "AUTO" | "ADMIN_ONLY"`（读取时若未持久化默认返回 `"APPROVAL"`）。

### 4.2 客户管理与经营报表（扩展 `is_internal` 隔离与客户视角字段）

| 接口                                  | 新增查询参数 / 行为                                                                                                                         | 新增返回字段                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/v1/orgs`                  | `kind?: "PERSONAL" \| "TEAM"`、`include_internal?: "true" \| "false"`（默认 `"false"`）；`q` 同步支持按 **Owner 邮箱** 模糊搜索             | 每项新增：`is_internal: boolean`、`owner_user_id: string \| null`、`owner_email: string \| null`、`owner_name: string \| null` |
| `GET /admin/v1/orgs/:orgId/detail`    | 无破坏变更                                                                                                                                  | `organization` 新增 `is_internal`、`owner_user_id`、`owner_email`、`owner_name`                                                |
| `GET /admin/v1/dashboard/overview`    | 新增 `include_internal?: "true" \| "false"`（默认 `"false"`）；`usage_daily_rollups` 与 `organizations` 统计按 `o.is_internal = false` 过滤 | `organizations` 细分新增：`personal_total: number`、`team_total: number`、`internal_total: number`                             |
| `GET /admin/v1/analytics/timeseries`  | 新增 `include_internal?: "true" \| "false"`（默认 `"false"`），过滤 `o.is_internal = false`                                                 | 结构不变，口径严格排除内部调试账户                                                                                             |
| `GET /admin/v1/overview/action-items` | 默认排除 `o.is_internal = true` 产生的欠费/告警/人工复核任务；新增待审批企业申请统计                                                        | `counts.pending_enterprise_applications: number`、`pending_enterprise_applications: PendingApplicationSummary[]`（最多 50 条） |
| `POST /admin/v1/orgs`                 | 始终允许超管直开 `kind = "TEAM", is_internal = false`，不受 `enterprise_onboarding_mode` 限制                                               | `organization.is_internal === false`                                                                                           |
| `POST /admin/v1/quickstart/bootstrap` | 首次创建的引导测试空间设置 `is_internal = true`                                                                                             | 不污染外部客户列表与营收统计                                                                                                   |

### 4.3 L2 平台管理员与外部登录账号分离

| 接口                             | 行为与硬约束                                                                                                                                                                                                                                      | 错误码                                                                                       |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `GET /admin/v1/users`            | 新增查询参数 `role?: "USER" \| "SUPER_ADMIN"`；每条返回新增 `owned_org_count: number`、`member_org_count: number`、`has_external_customer_org: boolean`                                                                                           | `400 validation_error`                                                                       |
| `POST /admin/v1/platform-admins` | **新建纯粹的平台超级管理员**：入参 `{ email, password, name }`；仅写入 `public.users(role='SUPER_ADMIN', email_verified=true)`，**不创建任何 `organizations`、`wallets`、`org_members`**；写审计日志 `platform_admin.create`，返回 `201 { user }` | `409 email_already_registered`、`400 validation_error`                                       |
| `PATCH /admin/v1/users/:userId`  | 若 `input.role === "SUPER_ADMIN"` 且目标用户关联了任意 `organizations(is_internal = false)`（即外部客户身份），**严格拒绝提权**；同时保留现有 `cannot_modify_self` 与并发锁保护的 `last_super_admin` 校验                                         | `409 external_customer_cannot_be_promoted`、`409 cannot_modify_self`、`409 last_super_admin` |

### 4.4 企业开通申请与审批流（Client + Admin）

#### 开发者端（`/api/v1/*`）

| 接口                                              | 行为与约束                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 错误码                                                                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/enterprise-applications`             | 返回当前登录用户的企业申请列表（按 `created_at DESC`）及当前平台策略 `enterprise_onboarding_mode`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `401`                                                                                                                                    |
| `POST /api/v1/enterprise-applications`            | 入参：`{ company_name, slug?, settlement_currency, legal_name?, tax_id?, billing_email?, contact_name?, contact_phone?, expected_monthly_spend_note? }`。<br>1. `ADMIN_ONLY` -> 拒绝；<br>2. 校验 `settlement_currency` 已启用；<br>3. `APPROVAL`：校验单用户当前 `PENDING` 数 `< 3`（防刷）、同 `(applicant, lower(company_name))` 无 `PENDING` 重复 -> 插入 `PENDING`，返回 `201 { application, organization: null }`；<br>4. `AUTO`：同事务内自动批准并创建 `TEAM` 企业客户 + `wallets` + `org_members(OWNER)` + `org_billing_profiles`，返回 `201 { application, organization }` | `403 enterprise_self_service_disabled`、`409 duplicate_pending_application`、`429 too_many_pending_applications`、`400 validation_error` |
| `POST /api/v1/enterprise-applications/:id/cancel` | 仅申请人本人可撤回 `status = 'PENDING'` 的申请 -> 置为 `CANCELLED`，返回 `200 { application }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `404 application_not_found`、`409 application_already_processed`                                                                         |
| `POST /api/v1/orgs`（既有端点策略收口）           | 读取 `enterprise_onboarding_mode`：<br>• `AUTO`：保持既有直接创建 `TEAM` 企业客户行为（`201`）；<br>• `APPROVAL`：返回 `403 enterprise_approval_required`；<br>• `ADMIN_ONLY`：返回 `403 enterprise_self_service_disabled`                                                                                                                                                                                                                                                                                                                                                           | `403 enterprise_approval_required`、`403 enterprise_self_service_disabled`                                                               |

#### 平台管理端（`/admin/v1/*`）

| 接口                                                 | 行为与约束                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 错误码                                                                                                             |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/v1/enterprise-applications`              | 查询参数：`status?: "PENDING" \| "APPROVED" \| "REJECTED" \| "CANCELLED"`、`q?`（按公司名或申请人邮箱搜索）、`limit`、`before_created_at` / `before_id`；返回 `{ items, next_cursor, total, pending_count }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `400 validation_error`                                                                                             |
| `POST /admin/v1/enterprise-applications/:id/approve` | 事务内 `SELECT ... FROM public.enterprise_applications WHERE id = $1 FOR UPDATE`：<br>• 若 `status !== 'PENDING'` -> 立即回滚返回 `409 application_already_processed`；<br>• 可选审批覆盖入参：`{ settlement_currency?, customer_group_id?, min_balance_atoms?, max_concurrency?, rpm_limit?, tpm_limit?, initial_grant_atoms?, grant_expires_at?, review_note? }`；<br>• 原子创建 `organizations(kind='TEAM', is_internal=false)` + `wallets` + `org_members(applicant_user_id, OWNER)` + `org_billing_profiles`（若填了 `legal_name`/`tax_id`/`billing_email`）+ 更新申请单为 `APPROVED` 并回填 `created_organization_id` + 审计日志 `enterprise_application.approve`；<br>• 若 `initial_grant_atoms > 0`，调用 `issueWalletGrant` 幂等键 `enterprise_app_grant:${applicationId}` 发放 `ADMIN_GRANT` 并同步 Redis 余额；<br>• 触发 `deps.invalidator.bumpConfigEpoch()`；返回 `200 { application, organization, grant }` | `404 application_not_found`、`409 application_already_processed`、`409 slug_already_taken`、`400 validation_error` |
| `POST /admin/v1/enterprise-applications/:id/reject`  | 入参：`{ review_note }`（必填 `1~500` 字符）；`FOR UPDATE` 锁定校验 `status === 'PENDING'` -> 更新为 `REJECTED` + 审计日志 `enterprise_application.reject`；返回 `200 { application }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `404 application_not_found`、`409 application_already_processed`、`400 validation_error`                           |

### 4.5 企业 `MEMBER` 财务与组织隐私硬边界 + 双账户配额摘要

#### 1) `GET /api/v1/orgs` 增强响应

除已有组织基础字段外，顶层新增 `enterprise_onboarding_mode`，每条组织记录新增：

- `wallet_available_atoms: string | null`：当且仅当 `kind === "PERSONAL"` 或 `member_role IN ("OWNER", "ADMIN")` 时返回该账户实时可用余额（现金 + 有效赠金 + 活跃订阅剩余）；当 `kind === "TEAM"` 且 `member_role === "MEMBER"` 时**严格返回 `null`**。
- `my_allocation: { id, currency, allocated_atoms, spent_atoms, remaining_atoms, expires_at } | null`：当 `kind === "TEAM"` 且登录用户在该企业存在未撤销活跃配额时返回精确配额对象，否则为 `null`。

#### 2) 严格权限矩阵（服务端强制收口，前端同步收敛）

| 端点                                                            | `PERSONAL (OWNER)` | `TEAM (OWNER / ADMIN)` | `TEAM (MEMBER)`                                        |
| --------------------------------------------------------------- | ------------------ | ---------------------- | ------------------------------------------------------ |
| `GET /api/v1/orgs/:orgId/wallet`                                | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/transactions`                          | `200`              | `200`                  | `403 forbidden`（已有）                                |
| `GET /api/v1/orgs/:orgId/orders` / `POST .../orders/*`          | `200/201`          | `200/201`              | `403 forbidden`（已有）                                |
| `GET /api/v1/orgs/:orgId/invoices` / `export.csv`               | `200`              | `200`                  | `403 forbidden`（已有）                                |
| `GET /api/v1/orgs/:orgId/subscription`                          | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/referrals`                             | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/billing-profile`                       | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/members`                               | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/invitations`                           | `200`              | `200`                  | `403 forbidden`（已有）                                |
| `GET /api/v1/orgs/:orgId/alerts` & `alerts/deliveries`          | `200`              | `200`                  | **`403 forbidden`**（新增收口）                        |
| `GET /api/v1/orgs/:orgId/audit-logs`                            | `200`              | `200`                  | `403 forbidden`（已有）                                |
| `GET /api/v1/orgs/:orgId/allocations`                           | `200`（空）        | `200`（全员）          | `200`（**仅本人**，已有）                              |
| `GET /api/v1/orgs/:orgId/rate-limit-overrides`                  | `200`              | `200`                  | `200`（**收口为仅本人 Key 覆盖**）                     |
| `GET/POST/PATCH/DELETE .../api-keys`                            | `200`              | `200`                  | `200`（**仅本人 Key，建 Key 强绑 `member_user_id`**）  |
| `GET .../usage`、`usage/summary`、`request-logs`、`async-tasks` | `200`              | `200`                  | `200`（**仅本人数据**）                                |
| `DELETE /api/v1/orgs/:orgId/members/:selfUserId`                | `400`（不可删）    | 仅剩 1 Owner 禁删      | `200`（**成员自助退出企业并吊销本人企业 Key 与配额**） |

---

## 5. 双前端信息架构与渐进披露设计

### 5.1 管理后台（`apps/front-admin`）

1. **侧边栏重组（`nav-groups.ts`）**：
   - 将「租户与系统」升级为更清晰的运营结构：
     - **客户管理**（`/orgs`）：管理全部外部客户（个人客户 / 企业客户）及钱包余额；
     - **企业申请**（`/enterprise-applications`）：集中审批个人提交的企业开通申请（带待审核角标，也可从经营概览待办直达）；
     - **账号与管理员**（`/users`）：双 Tab 分离「外部登录账号（`USER`）」与「平台管理员（`SUPER_ADMIN`）」；
     - **平台设置**（`/settings`）、**账号安全**（`/account`）。
2. **客户管理页（`orgs-page.tsx` 升级）**：
   - 顶部提供分段 Tab：**`全部客户` / `企业客户` / `个人客户`**，右侧提供 **`显示内部调试账户`** 开关（默认关闭）与 **`+ 开通企业客户`** 主按钮；
   - **个人客户行**：展示归属用户邮箱与姓名、结算币种、余额、限流/启停、调账/赠金/风控编辑，**不渲染**“成员数/有效配额”和“成员配额”按钮；
   - **企业客户行**：展示企业名称、Owner 邮箱、专属客户组徽章、成员数/有效配额、结算币种、余额、调账/赠金/成员与配额抽屉/编辑。
   - 内部调试账户行（仅当勾选「显示内部调试账户」时可见）清晰展示 `内部调试` 徽章，提示「不计入经营报表与营收统计」。
3. **企业申请审批页（新增 `features/enterprise-applications/`）**：
   - 按 `待审核 / 已通过 / 已驳回 / 已撤回` Tab 筛选；
   - 点击「批准开通」弹出审批弹窗，可预览企业信息与开票资料，并可选配置**专属客户组、并发/RPM/TPM 上限、初始赠金**，确认后一步完成开通并展示新企业入口；
   - 点击「驳回」必须填写驳回原因。
4. **账号与管理员页（`users-page.tsx` 升级）**：
   - Tab 1「外部登录账号（`role=USER`）」：展示邮箱、关联个人客户与所属企业数，编辑弹窗**移除角色下拉框**（仅允许修改姓名、启停与重设密码，从 UI + API 双重杜绝外部用户误提权）；
   - Tab 2「平台管理员（`role=SUPER_ADMIN`）」：展示全部平台管理员，提供 **`+ 新建平台管理员`** 弹窗（调用 `POST /admin/v1/platform-admins`，不创建个人客户）及启停管理（保留至少 1 位活跃超管防锁死）。
5. **经营概览与平台设置**：
   - 经营概览顶部客户 KPI 卡细分为「客户总数（企业 X · 个人 Y）」并在待办面板新增「待审批企业申请」卡片；
   - 平台设置页新增「企业开通策略（`enterprise_onboarding_mode`）」单选/下拉配置。

### 5.2 开发者门户（`apps/front-client`）

1. **侧边栏「账户切换器」重构（`client-shell.tsx`）**：
   - 将原「当前组织」下拉框升级为分组清晰的 **「个人账户」** 与 **「企业账户」**：
     - `个人账户` 组：展示个人空间名 + 币种 + 个人余额；
     - `企业账户` 组：列出用户所属企业；`OWNER/ADMIN` 展示币种与企业余额，`MEMBER` 展示币种与 **`配额剩余 xxx`**；
   - 底部动作按钮根据 `enterprise_onboarding_mode` 动态渲染：
     - `APPROVAL`：显示 **`申请开通企业`**（弹窗含企业信息/开票信息与「我的申请记录」列表，支持查看驳回原因与撤回待审申请）；
     - `AUTO`：显示 **`开通企业账户`**（提交即开通并自动切入新企业）；
     - `ADMIN_ONLY`：隐藏按钮，不展示无效入口。
2. **顶部余额栏与导航权限收敛（`client-shell.tsx` / `nav-items.ts`）**：
   - 当切换至 **`TEAM + MEMBER`** 企业上下文时：
     - **完全禁止发起 `GET /api/v1/orgs/:id/wallet` 请求**，顶部余额徽标改为展示 **`我的企业配额：剩余 XXX / 总额 YYY`**（若未分配或已用尽则展示 `暂无可用企业配额` 提示）；
     - 侧边导航收敛为成员视角：总览、模型市场、Playground、我的 API Key、我的用量、请求日志、路由偏好（只读）、我的企业额度与退出企业；自动隐藏「充值与账单」「告警」「企业管理（成员/邀请/开票/风控设置）」。
   - 当处于 **`PERSONAL`** 或 **`TEAM + OWNER/ADMIN`** 上下文时：保留全部账务、发票、成员与风控管理能力。
3. **个人账户总览页「我加入的企业配额」卡片（`overview-page.tsx`）**：
   - 停留在个人账户时，若用户加入了带配额的企业，直接展示一张「企业分配给我的可用额度」卡片，列出企业名、币种、已用/总额、到期时间与 **`切换并使用`** 快捷按钮（一键切换到该企业上下文并跳转 API Key 或 Playground）。
4. **API Key 创建弹窗扣款归属提示（`key-dialog.tsx`）**：
   - 个人账户创建 Key：提示「此 Key 消耗您的**个人账户余额**」；
   - 企业 `MEMBER` 创建 Key：提示「此 Key 消耗 **\{企业名\}** 分配给您的个人配额（剩余 XXX），调用账单与审计归属企业」。

---

## 6. 分阶段实施路线图

| 阶段                                      | 交付内容                                                                                                                                                                                                                      | 核心验证                                                                                              |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Phase 1：数据层与契约**                 | Migration `0007`（`organizations.is_internal` + 无损回填 + `enterprise_applications`）、`roles.sql`、Drizzle 47 表、`packages/contracts` 契约扩展                                                                             | `db-unit.test.ts`、`v6-business-parity-migration.test.ts`、`architecture.test.ts`                     |
| **Phase 2：Console API 控制面与 OpenAPI** | `admin-enterprise-applications.ts`、`client-enterprise-applications.ts`、`POST /admin/v1/platform-admins`、`is_internal` 报表与待办过滤、12 项 `MEMBER` 隐私硬收口、`GET /api/v1/orgs` 双账户聚合、重生成 `docs/openapi.json` | `bun run check && bun run lint && bun run openapi:check`                                              |
| **Phase 3：双前端 UI（Admin + Client）**  | Admin 客户分 Tab / 内部开关 / 企业审批页 / 账号与管理员双 Tab / 平台设置；Client 分组账户切换器 / 成员配额顶栏与菜单收敛 / 个人首页企业配额卡 / 企业申请弹窗 / Key 扣款归属提示                                               | `admin-api-coverage.test.ts`、`client-api-coverage.test.ts`、双前端 `typecheck + lint + test + build` |
| **Phase 4：确定性验收套件与全量门禁**     | 新增集成测试 `tests/integration/v6-customer-domain.test.ts` 完整覆盖 `V14-1 ~ V14-8`；补充双前端交互单测覆盖 `V14-9`；运行 `bun run verify` 与 AST 卫生审计并迁移本地 `stg_local` 至 `0007`                                   | `V14-1 ~ V14-10` 100% 确定性零偏差通过                                                                |
