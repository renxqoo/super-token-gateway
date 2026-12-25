# 11. V15 价目版本不可变软生命周期与调价交互架构方案（V15）

- **文档状态**：已实施并通过全量确定性验收（`V15-1` ~ `V15-10`）
- **关联验收规范**：[12. V15 价目版本生命周期确定性数值验收标准（V15-1 ~ V15-10）](./12-price-version-lifecycle-deterministic-acceptance.md)
- **基线版本**：v6 Schema `2026122401`（本方案新增迁移 `0009_v6_price_version_lifecycle.sql`，升级至 `2026122402`）

---

## 1. 问题背景与核心产品目标

当前 `price_versions` 表采用严格的 Append-Only 不可变版本模型（仅 `GET`/`POST`，无原地 `PATCH`/`DELETE`），这一设计保障了历史账单回溯与财务守恒，但在实际运营中暴露出 4 个明显产品缺口：

1. **心智割裂**：前端仅提供「复制新建」按钮，运营人员第一反应是“为什么无法编辑/改价”，且弹窗未锁定维度、未阐明新版本自动替代旧版的留痕机制。
2. **预约调价不可撤回**：发布未来生效（`effective_from > now()`）的预约价目后，一旦手误填错单价（例如将 `\$3.0/1M` 误填成 `\$30/1M`），无法撤销或修订该预约，只能发更高版本硬盖，脏记录永久残留。
3. **误建维度陷入死胡同**：价目按 `(model_id, operation, side, currency)` 四元组隔离。若运营误为某模型创建了独立 `CNY` 价卡（实际希望走 `USD × 实时汇率`）或误建了 `chat` 专属价卡（实际希望走 `*` 通配），由于无法停用该维度价卡，后续无论发布多少版本都无法消除错误命中。
4. **缺少停售/下架单币种报价能力**：无法在不禁用整个模型的前提下，下线某币种或某操作的公开价目并恢复为未定价/汇率折算态。

### 核心设计原则（不可违背的红线）

1. **金融级不可变底线（Zero In-Place Mutation & Zero Physical Delete）**：
   - 任何已落库的 `price_versions` 的费率（`rates`）、公式（`pricing_spec`）、上下限（`ceilings`）、生效起点（`effective_from`）与版本号（`version`）**永远禁止原地修改，永远禁止物理 `DELETE`**。
   - 所有历史账单（`usage_charges` + `pricing_snapshots`）与审计轨迹在任意未来时间点均可 100% 精确重放。
2. **与汇率模型同构（Parity with `fx_rate_versions`）**：
   - 复用 [packages/db/src/schema/currencies.ts](../../packages/db/src/schema/currencies.ts) 中 `fx_rate_versions` 已验证的 `effective_from` / `effective_to` / `cancelled_at` 半开区间 `[effective_from, effective_to)` 模型，保持平台计费子系统概念完全统一。
3. **停用绝不复活旧版（Zero Resurrection Invariant）**：
   - 停用当前生效版本 `v2`（写 `effective_to = T`）后，在任意时刻 `t >= T`，该四元组作用域必须进入**无活跃价卡**态（从而自然回退至自动 FX 折算、`*` 通配或未定价态），**绝不允许静默复活已被替代的 `v1`**。
4. **全链路口径绝对一致**：
   - Gateway 推理定价（`pricing-loader.ts`）、Console 实时试算与负毛利校验（`pricing-compiler.ts`）、开发者模型市场（`client-marketplace.ts`）、模型端点页（`client-observability.ts`）、社区价格同步（`pricing-sync-job.ts`）与管理端标准价目表（`admin-pricing.ts`）必须执行完全同一套生效判定规则。

---

## 2. 状态机与时间区间数学定义

定义每个标准价卡的**作用域四元组**：

$$S = (\text{model\_id},\ \text{operation},\ \text{side},\ \text{currency})$$

> 注：被 `pricing_modifiers.rate_card_price_version_id` 或 `org_pricing_overrides.price_version_id` 绑定的专用价卡不参与标准作用域竞争，其生命周期受对应规则/覆盖记录控制。

### 2.1 单条记录的 5 种确定性状态（在任意时刻 $T$）

对非专用价卡集合中属于作用域 $S$ 的版本 $v$，先定义该作用域在时刻 $T$ 的**当期胜出候选** $w(S, T)$：

$$w(S, T) = \arg\max_{\substack{x \in S \\ x.\text{cancelled\_at} = \text{NULL} \\ x.\text{effective\_from} \le T}} \big(x.\text{effective\_from},\ x.\text{version},\ x.\text{id}\big)$$

则版本 $v$ 在时刻 $T$ 的状态 `lifecycle_status` 严格唯一划分如下：

| 状态                             | 数学判定条件                                                          | 是否参与 $T$ 时刻计费                  | 允许的运维操作                                                 |
| -------------------------------- | --------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------------------- |
| **`CANCELLED`**（已撤销）        | `v.cancelled_at IS NOT NULL`                                          | 否                                     | 无（终态，只读）                                               |
| **`SCHEDULED`**（待生效预约）    | `v.cancelled_at IS NULL` 且 `v.effective_from > T`                    | 否（到达 `effective_from` 时自动激活） | **修改预约**（`revise`）、**撤销预约**（`cancel`）             |
| **`ACTIVE`**（当前生效）         | `v = w(S, T)` 且 `(v.effective_to IS NULL OR v.effective_to > T)`     | **是**（作用域 $S$ 唯一生效卡）        | **调价（发新版本）**、**停用价卡**（`retire`）、另存为其他维度 |
| **`RETIRED`**（已停用）          | `v = w(S, T)` 且 `v.effective_to IS NOT NULL AND v.effective_to <= T` | 否（**不复活旧版**）                   | **重新定价（发新版本）**                                       |
| **`SUPERSEDED`**（已被新版替代） | `v.cancelled_at IS NULL` 且 `v.effective_from <= T` 且 `v ≠ w(S, T)`  | 否                                     | 只读（可「基于此版本调价」恢复历史费率发布新版本）             |

### 2.2 状态迁移图

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED : POST /pricing/versions (effective_from > now)
    [*] --> ACTIVE : POST /pricing/versions (effective_from <= now)

    SCHEDULED --> CANCELLED : POST /:id/cancel
    SCHEDULED --> CANCELLED : POST /:id/revise (原子撤销旧预约 + 生成新版)
    SCHEDULED --> ACTIVE : 时钟推进至 effective_from

    ACTIVE --> SUPERSEDED : 同作用域发布新版且新版到达 effective_from
    ACTIVE --> RETIRED : POST /:id/retire (effective_to <= now 或到达预约停用时刻)

    RETIRED --> SUPERSEDED : 同作用域重新发布新版本且生效
```

### 2.3 关键边界规则（消除歧义）

1. **半开区间 `[effective_from, effective_to)`**：
   - `T = effective_from` 时**已生效**（含左端点）；
   - `T = effective_to` 时**已停用**（不含右端点），避免 1ms 重叠。
2. **禁止复活旧版的统一 SQL 模板**（6 处读取方全部严格采用此两层结构）：
   ```sql
   SELECT * FROM (
     SELECT DISTINCT ON (model_id, operation, side, currency)
       ...
     FROM public.price_versions
     WHERE cancelled_at IS NULL
       AND effective_from <= $cutoff::timestamptz
       AND id NOT IN (
         SELECT rate_card_price_version_id FROM public.pricing_modifiers WHERE rate_card_price_version_id IS NOT NULL
         UNION
         SELECT price_version_id FROM public.org_pricing_overrides WHERE price_version_id IS NOT NULL
       )
     ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
   ) latest
   WHERE latest.effective_to IS NULL OR latest.effective_to > $cutoff::timestamptz
   ```
   - 若 `v1 (t0, to=NULL)` 被 `v2 (t1, to=t2)` 替代，在 $T \ge t_2$ 时内层 `DISTINCT ON` 选出 `v2`，外层 `WHERE` 因 `v2.effective_to <= T` 将其过滤，最终作用域 $S$ 返回 **0 行**，`v1` 绝不复活。
3. **停用回退优先级**：
   - 停用某模型的 `CUSTOMER` 独立 `CNY` 价卡后，CNY 组织调用该模型自动回退至 `USD` 价卡 × 实时 FX 汇率（若存在），再回退至 `*` 通用操作卡；若该模型所有 `CUSTOMER` 价卡均已停用，则模型市场展示「暂未发布公开单价」且 Playground 禁用，与未定价模型一致。
4. **版本号单调性**：
   - 同一作用域 `(model_id, operation, side, currency)` 的 `version` 按 `coalesce(max(version), 0) + 1` 全局严格递增（包含已撤销和已停用行），永不复用旧版本号。

---

## 3. 数据库迁移方案（`0009_v6_price_version_lifecycle.sql`）

- **目标版本**：`SCHEMA_VERSION = 2026122402`（同步更新 `packages/db/src/migrations/manifest.json`、`packages/db/src/migrate.ts`、`packages/db/src/schema/pricing.ts` 与架构/单测断言）。
- **变更内容**（全向后兼容，无锁表风险，存量行默认 `effective_to = NULL, cancelled_at = NULL`）：

```sql
ALTER TABLE public.price_versions
  ADD COLUMN IF NOT EXISTS effective_to TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'price_versions_effective_window_check'
  ) THEN
    ALTER TABLE public.price_versions
      ADD CONSTRAINT price_versions_effective_window_check
      CHECK (effective_to IS NULL OR effective_to > effective_from);
  END IF;
END $$;

DROP INDEX IF EXISTS public.price_versions_lookup_idx;
CREATE INDEX IF NOT EXISTS price_versions_active_lookup_idx
  ON public.price_versions (model_id, operation, side, currency, effective_from DESC, version DESC)
  WHERE cancelled_at IS NULL;
```

- **数据完整性约束**：
  - `effective_to IS NULL OR effective_to > effective_from`：保证任意版本时间窗严格正向非空；
  - 若 `retire` 发生在 `effective_from` 同一毫秒内，服务端使用 `GREATEST(now(), effective_from + interval '1 millisecond')` 或确保写入值严格满足 `effective_to > effective_from`（且在立即停用后，网关和控制台以当前时刻判定已停用；若请求在 `effective_from` 刚过不足 1ms 内立即停用，等待 1ms 或写入 `effective_from + 1ms` 并要求 `now() >= effective_to` 即可确定性满足约束）。更稳妥做法：对于即时创建的 `price_version`，`effective_from` 默认 `date_trunc('milliseconds', now())`；`retire` 立即停用时，若 `now() <= effective_from`，则对 `effective_from <= now()` 且 `effective_from == now()` 的极端同微秒情况，DB 约束允许 **`effective_to >= effective_from`**（半开区间 `[t, t)` 天然为空集！）：
    - 数学上半开区间 $[a, b)$ 在 $a = b$ 时为空集，完全合法且能彻底避免极速自动化测试中“创建后 0.1ms 内立即停用”触发 `CHECK` 违例！
    - **定稿约束**：`CHECK (effective_to IS NULL OR effective_to >= effective_from)`！

---

## 4. 后端 API 契约与安全护栏

### 4.1 扩展 `PriceVersionView`（`packages/contracts/src/pricing.ts`）

在现有字段基础上新增：

- `effective_to: string | null`（ISO 8601 UTC）
- `cancelled_at: string | null`（ISO 8601 UTC）
- `lifecycle_status: "ACTIVE" | "SCHEDULED" | "SUPERSEDED" | "RETIRED" | "CANCELLED"`（由服务端基于当前查询基准时刻确定性计算返回）

### 4.2 查询接口增强：`GET /admin/v1/pricing/versions`

新增可选查询参数：

- `lifecycle_status?: "ACTIVE" | "SCHEDULED" | "SUPERSEDED" | "RETIRED" | "CANCELLED"`
- `include_scheduled?: "true" | "false"`（默认 `false`；当 `latest_only=true` 且 `include_scheduled=true` 时，同时返回所有当前 `ACTIVE` 价卡 + 全部未撤销的 `SCHEDULED` 预约价卡，支撑前端默认一屏既看当前生效又不错过待生效预约）
- `latest_only=true` 语义更新：采用第 2.3 节两层 SQL，**排除已撤销与已停用价卡，绝不复活旧版**。

### 4.3 新增 3 个生命周期动作接口（`apps/console-api/src/routes/admin-pricing.ts`）

所有动作接口均受 `requireAdmin` + CSRF 保护，执行事务内 `FOR UPDATE` 行锁、写 `admin_audit_logs` 并在事务提交后调用 `deps.invalidator.bumpConfigEpoch()`。

#### (1) 撤销未生效预约：`POST /admin/v1/pricing/versions/:versionId/cancel`

- **请求体**（可选 JSON）：`{ reason?: string }`（`max 500`）
- **前置校验与确定性错误码**：
  - 版本不存在 → `404 price_version_not_found`
  - 已被撤销（`cancelled_at IS NOT NULL`）→ `409 price_version_already_cancelled`
  - 已经到达或超过生效时间（`effective_from <= now()`）→ `409 price_version_already_effective`（提示应使用停用或发布新版本）
  - 被启用的 `pricing_modifiers` 或 `org_pricing_overrides` 引用 → `409 price_version_referenced_by_active_rule`（附 `{ modifier_ids, override_ids }`）
- **行为**：更新 `cancelled_at = now()`；写审计 `pricing.version.cancel`；调用 `bumpConfigEpoch()`；返回 `200 { price_version }`（`lifecycle_status: "CANCELLED"`）。

#### (2) 原子修订未生效预约：`POST /admin/v1/pricing/versions/:versionId/revise`

- **请求体**：与 `POST /admin/v1/pricing/versions` 相同费率/公式/生效时间字段（**禁止修改作用域四元组** `model_id` / `operation` / `side` / `currency`，若传入与原版不一致返回 `400 immutable_pricing_scope`），支持 `allow_negative_margin`、`reason?: string`。
- **前置校验**：
  - 同 `cancel`：不存在 `404`；已撤销 `409 price_version_already_cancelled`；已生效 `409 price_version_already_effective`；被启用规则引用 `409 price_version_referenced_by_active_rule`；
  - 新 `effective_from` 若显式传入则必须 `> now()`（否则直接提示发布立即生效版本；若省略则继承原预约的 `effective_from`）；
  - 完整执行 `validateRateCard`、公式护栏校验（`previewFormulaPricing`，失败 `400`）与负毛利护栏校验（`evaluateCandidateCustomerMargin`，未确认返回 `422 negative_margin_detected`）。
- **原子事务行为**：
  - 在单个事务内锁定旧行 `FOR UPDATE` + 锁定模型行 `FOR UPDATE`；
  - 任一校验失败直接回滚，旧预约保持原样不受影响；
  - 校验全部通过后：将旧版置 `cancelled_at = now()`，同时插入新版本 `v(N+1)`；
  - 写审计 `pricing.version.revise`（`payload` 含 `replaced_version_id`、`replaced_version`、`new_version`、`reason`）；
  - 返回 `201 { cancelled_version, price_version }`。

#### (3) 停用当前生效价卡：`POST /admin/v1/pricing/versions/:versionId/retire`

- **请求体**（可选 JSON）：`{ effective_to?: ISO8601, reason?: string }`
  - 省略 `effective_to` 表示**立即停用**（写入 `effective_to = GREATEST(now(), effective_from)`）；
  - 指定未来 `effective_to` 表示**预约停用**（必须严格满足 `effective_to > now()` 且 `effective_to > effective_from`，否则 `400 invalid_effective_to`）。
- **前置校验与安全护栏**：
  - 版本不存在 → `404 price_version_not_found`
  - 已被撤销 → `409 price_version_already_cancelled`
  - 尚未生效（`effective_from > now()`）→ `409 price_version_not_yet_effective`（提示应使用「撤销预约」）
  - 已经停用（`effective_to IS NOT NULL AND effective_to <= now()`）→ `409 price_version_already_retired`
  - 已被同作用域更新的已生效版本替代（非当前胜出版本）→ `409 price_version_superseded`
  - 被启用的 `pricing_modifiers` 或 `org_pricing_overrides` 直接引用 → `409 price_version_referenced_by_active_rule`（附 `{ modifier_ids, override_ids }`）
  - **Cost-Plus 依赖保护**：若目标版本为 `SUPPLIER` 侧、且停用后该模型在该操作下不再有其他有效 `SUPPLIER` 基准价卡，且存在当前生效或未来预约的 `CUSTOMER` 公式价卡使用了 `supplier_cost` 变量 → 严格拦截 **`409 supplier_price_required_by_cost_plus`**（附 `{ dependent_customer_version_ids }`），防止线上推理结算因缺少上游基准价而故障！
- **行为**：更新 `effective_to`；写审计 `pricing.version.retire`（含 `effective_to`、`reason`、`immediate: boolean`）；调用 `bumpConfigEpoch()`；返回 `200 { price_version }`（立即停用时 `lifecycle_status: "RETIRED"`，预约停用时仍为 `"ACTIVE"` 且带 `effective_to`）。

### 4.4 全链路读取方同步改造清单

| 模块             | 文件                                                       | 改动要点                                                                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway 定价加载 | `apps/gateway/src/pricing-loader.ts`                       | `activePriceRows` 改用 2.3 节两层 SQL；`referencedPriceRows` 增加 `AND cancelled_at IS NULL AND (effective_to IS NULL OR effective_to > now())`；记录最近一个未来 `effective_from` / `effective_to` 边界时间戳，驱动 `snapshotStore` 精确到期重载（避免等待长轮询周期） |
| Console 定价编译 | `apps/console-api/src/pricing-compiler.ts`                 | `loadCompiledConsolePricing(db, cutoffIso)` 改用 2.3 节两层 SQL（参数为 `cutoffIso`），保障模拟器回放历史时刻与未来预约试算 100% 准确                                                                                                                                   |
| 规则绑定校验     | `apps/console-api/src/routes/admin-pricing-rules.ts`       | `loadReferencedRateCard` 拒绝绑定 `cancelled_at IS NOT NULL` 或已过期 `effective_to <= now()` 的价卡（`409 price_version_inactive`）                                                                                                                                    |
| 开发者模型市场   | `apps/console-api/src/routes/client-marketplace.ts`        | 改用 2.3 节两层 SQL，停用后的价卡立即从模型市场消失或回退至自动 FX                                                                                                                                                                                                      |
| 模型端点页       | `apps/console-api/src/routes/client-observability.ts`      | 改用 2.3 节两层 SQL，与模型市场保持 100% 一致                                                                                                                                                                                                                           |
| 社区价格同步     | `apps/worker/src/pricing-sync-job.ts` & `admin-pricing.ts` | 基线读取改用 2.3 节两层 SQL；同步新价自动作为最新 `version + 1` 写入（若模型先前曾停用，可重新激活或由运营预览确认）                                                                                                                                                    |
| 币种删除护栏     | `apps/console-api/src/routes/admin-currencies.ts`          | 保持原样：即使价卡已撤销/停用，因外键与历史引用仍禁止删除已引用币种                                                                                                                                                                                                     |
| OpenAPI 规范     | `scripts/openapi.ts` & `docs/openapi.json`                 | 注册 3 条新管理端点并保持 `bun run openapi:check` 与 `admin-api-coverage.test.ts` 100% 通过                                                                                                                                                                             |

---

## 5. 管理端 UI 交互升级方案（`apps/front-admin`）

在 `apps/front-admin/src/features/pricing/` 中收口全部交互，消除用户“改不了”的困惑：

1. **顶部筛选与状态视图**（`pricing-versions-panel.tsx`）：
   - 保留「全部模型 / 侧别 / 币种 / 操作」筛选；
   - 将原本单一的「仅看最新生效」开关升级为清晰的**状态视图切换**：
     - 默认：**「生效与预约」**（调用 `latest_only=true&include_scheduled=true`，同时展示所有 `ACTIVE` 价卡 + 置顶/徽标提示的 `SCHEDULED` 待生效预约，绝不遗漏未来调价）；
     - 可切换：**「全部历史」**（查看 `SUPERSEDED`、`RETIRED`、`CANCELLED` 全量留痕）或按状态筛选。
2. **行状态徽标与精准操作按钮**：
   - **`ACTIVE`（生效中，绿色）**：
     - 主操作按钮：**「调价」**（原「复制新建」，图标改用 `Pencil` / `SlidersHorizontal`）；若已设未来 `effective_to`，行内展示 `将于 YYYY-MM-DD HH:mm 停用`。
     - 更多菜单（`...`）：「另存为其他币种/操作」（不锁定维度）、「查看公式」（公式卡）、「停用价卡」（弹出二次确认，支持立即停用或指定停用时间 + 原因输入框）。
   - **`SCHEDULED`（待生效预约，靛蓝）**：
     - 主操作按钮：**「修改预约」**（打开修订弹窗，保存调用 `/revise` 原子替换）。
     - 次操作按钮：**「撤销预约」**（二次确认 + 原因，调用 `/cancel`）。
   - **`RETIRED`（已停用，琥珀/灰）**：
     - 操作按钮：**「重新定价」**（基于原费率发布新版本 `vN+1`）。
   - **`SUPERSEDED` / `CANCELLED`**：
     - 展示明确状态徽标与停用/撤销时间，提供「查看公式」与「基于此版本调价」（历史回滚快捷入口）。
3. **调价 / 修订弹窗认知引导**（`pricing-version-dialog.tsx`）：
   - 区分 4 种清晰模式：`create`（新建价目版本）、`adjust`（调价发布新版本 `vN+1`，锁定模型/侧别/币种/操作并在顶部展示蓝色提示条 _"价目版本不可原地篡改以保障账单可追溯，本次保存将发布 v{next} 自动替代 v{current}"_）、`revise`（修改预约，锁定维度并提示 _"保存将原子撤销原预约 v{current} 并生成新预约 v{next}"_）、`clone_scope`（另存为新维度，解锁全部维度字段）。

---

## 6. 风险与边界核对

| 风险点                                                          | 防护措施                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 停用 `v2` 后意外复活 `v1`                                       | 全部 6 处 SQL 强制使用“内层 `DISTINCT ON` 选最新未撤销 + 外层 `WHERE effective_to IS NULL OR effective_to > T`”两层结构，由确定性向量 `V15-4` 强制回归验证         |
| 并发修订/撤销/停用同一版本产生双活或脏数据                      | 所有写接口事务内 `SELECT ... FOR UPDATE` 锁定目标 `price_version` 行与所属 `models` 行，由 `V15-9` 并发压测断言严格 `1` 成功 + 其余 `409`                          |
| 停用基准 `SUPPLIER` 价卡导致 `cost_plus` 客户卡运行时报缺失成本 | `retire` 事务内检测同模型活跃/预约的 `supplier_cost` 公式客户卡，严格返回 `409 supplier_price_required_by_cost_plus`（由 `V15-7` 验证）                            |
| 预约停用/预约生效到达时钟边界时 Gateway 延迟感知                | `snapshotStore` 在加载定价时记录最近一个未来 `effective_from` / `effective_to` 时间戳，调度一次性精准定时器在边界触发重载，确保毫秒级无漂移切换（由 `V15-8` 验证） |
| 历史账单退款、重放、I1–I6 资金守恒受影响                        | 零物理删除、零修改历史费率；每次停用/调价/撤销后均执行 `auditBillingConservation` 断言 `I1–I6 === 0`（由 `V15-10` 验证）                                           |
