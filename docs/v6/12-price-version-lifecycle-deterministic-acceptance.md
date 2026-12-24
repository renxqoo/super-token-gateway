# 12. V15 价目版本生命周期确定性数值验收标准（V15-1 ~ V15-10）

- **所属方案**：[11. V15 价目版本不可变软生命周期与调价交互架构方案（V15）](./11-price-version-lifecycle-design.md)
- **验收原则**：**数据是检验真理的唯一标准。** 本验收标准禁止任何模糊描述，全部 10 组向量（`V15-1` ~ `V15-10`）均规定可复现的前置数据、人工独立推导的精确数值（精确至 `1 atom = 10^-9` 货币主单位，允许偏差 `0`）、精确 HTTP 状态码与错误码、精确审计记录数，以及全站资金守恒 `I1–I6 === 0`。

---

## 0. 全局验收铁律（任一条不满足即验收不通过）

1. **零模糊数值断言**：所有推理扣费、钱包余额、模拟试算、毛利率（`margin_bps`）、版本号（`version`）、返回行数、审计日志条数均采用精确等值断言，期望值由手工算式独立推导，禁止调用被测引擎反算。
2. **严格不可变验证**：任意调价、修订、撤销、停用操作结束后，直接查询 `public.price_versions` 原历史行，断言其 `rates`、`ceilings`、`pricing_spec`、`effective_from`、`version`、`source_digest` **100% 字节级未发生变化**，且历史行总数严格单调不减（物理删除行数 **`=== 0`**）。
3. **零复活与半开区间精确性**：在停用时刻 `t_retire` 处，`T = t_retire - 1ms` 必须命中原价卡，`T = t_retire` 必须严格不命中且绝不复活旧版本 `v1`。
4. **全站资金守恒零漂移**：每个涉及真实 Gateway 推理结算的验收场景结束后，必须运行 `auditBillingConservation(db, quotaGuard)`，严格断言 **`ok === true`** 且 **`I1–I6 === 0`、`violations.length === 0`**。
5. **全仓工程门禁**：
   - 根仓库：`bun run verify`（`check`、`lint` 0 警告、`fmt:check`、`openapi:check`、全部单测 + `architecture.test.ts` + `admin-api-coverage.test.ts` + `client-api-coverage.test.ts` + 兼容矩阵 + 全量真实 PG/Redis 集成测试 + `build` + `test:artifact` + `test:durability`）100% 全绿；
   - 双前端：`apps/front-admin` 与 `apps/front-client` 的 `format:check` + `typecheck` + `lint` + `vitest run` + `build` 100% 全绿；
   - 代码规范：新增及修改代码 **0 注释**、**0 `any`**、每非生成源文件 `<= 800` 行。

---

## 1. 确定性黄金验收向量矩阵（V15-1 ~ V15-10）

> 统一测试夹具基线：
>
> - 结算精度：`USD` 与 `CNY` 均 `decimals = 9`（`1` 主单位 = `1_000_000_000 atoms`）；
> - 固定活跃汇率：`USD → CNY = 725 / 100`（`7.25`），`effective_from = 2026-01-01T00:00:00Z`；
> - 测试模型 `v15-chat`：`context_window = 128000`、`max_output_tokens = 16384`，配置 1 条健康 Mock 路由；
> - 固定 Mock 单次用量（无缓存）：`prompt_tokens = 1000`（`input_tokens = 1000`）、`completion_tokens = 500`（`output_tokens = 500`）。

---

### V15-1：数据库迁移 `0009`、校验和与存量数据无损兼容

**前置**：隔离 PG 17 实例先迁移至 `0008`（`2026122401`），插入 2 条存量 `price_versions`（`v1` USD 售价卡与 `v1` USD 成本卡）。

| 编号       | 执行操作                                                  | 精确期望结果（允许偏差 `0`）                                                                                                                          |
| ---------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-1a** | 执行 `migrateDatabase(db)` 升级至 `0009`（`2026122402`）  | 返回 `2026122402`；`MIGRATION_MANIFEST.migrations.length === 9`；全部 9 个 SQL 文件 SHA-256 与清单完全匹配；重复执行幂等返回 `2026122402`             |
| **V15-1b** | 检查存量 2 条 `price_versions` 的新字段                   | 2 条记录的 `effective_to === null` 且 `cancelled_at === null`；原有 `rates`、`source_digest`、`version` 字节级不变                                    |
| **V15-1c** | 直接尝试写入非法窗口 `effective_to = effective_from - 1s` | PostgreSQL 约束 `price_versions_effective_window_check` 严格拒绝（SQLSTATE **`23514`**）；写入 `effective_to = effective_from` 允许通过（空半开区间） |

---

### V15-2：常规调价升版（`v1 → v2`）与实时扣费精确数值切换

**前置**：

- `v15-chat` 发布 `SUPPLIER` USD `v1`：`input = 100 / 1`（`\$0.10/1M`）、`output = 400 / 1`（`\$0.40/1M`），`effective_from = 2026-01-01T00:00:00Z`。
- `v15-chat` 发布 `CUSTOMER` USD `v1`：`input = 1000 / 1`（`\$1.00/1M`）、`output = 4000 / 1`（`\$4.00/1M`），`effective_from = 2026-01-01T00:00:00Z`。
- 客户 `Org_USD` 初始现金 **`10_000_000`** atoms（`\$0.01`）。

**人工独立算例**：

- `v1` 单次费用：`1000 × 1000 + 500 × 4000 = 1_000_000 + 2_000_000 =` **`3_000_000` atoms**（`\$0.003`）。
- 调价发布 `v2`（`input = 1500 / 1` 即 `\$1.50/1M`，`output = 6000 / 1` 即 `\$6.00/1M`，立即生效）：
- `v2` 单次费用：`1000 × 1500 + 500 × 6000 = 1_500_000 + 3_000_000 =` **`4_500_000` atoms**（`\$0.0045`）。
- 两次调用后余额：`10_000_000 - 3_000_000 - 4_500_000 =` **`2_500_000` atoms**。

| 编号       | 执行操作                                                                                         | 精确期望结果（允许偏差 `0`）                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **V15-2a** | 调价前在 Gateway 发起第 1 次推理                                                                 | HTTP `200`；实扣 `customer_cost_atoms === "3000000"`；`pricing_snapshot.cr === v1.id`                                                                                                                                                                              |
| **V15-2b** | 管理员 `POST /admin/v1/pricing/versions` 发布 `v2` 并刷新网关                                    | HTTP `201`；`price_version.version === 2`、`lifecycle_status === "ACTIVE"`；查询 `GET /admin/v1/pricing/versions?model_id=...&latest_only=true` 仅返回 `v2`（`v1` 不在 `latest_only`）；全量查询中 `v1.lifecycle_status === "SUPERSEDED"` 且 `v1.rates` 字节级未变 |
| **V15-2c** | 调价后在 Gateway 发起第 2 次推理                                                                 | HTTP `200`；实扣 `customer_cost_atoms === "4500000"`；`pricing_snapshot.cr === v2.id`；`Org_USD` 现金余额精确为 **`"2500000"`**                                                                                                                                    |
| **V15-2d** | 历史时刻试算 `POST /admin/v1/pricing/simulate` 传 `rated_at = 2026-06-01T00:00:00Z`（早于 `v2`） | 精准命中 `v1.id`，`customer.total_atoms === "3000000"`（历史可重放）                                                                                                                                                                                               |

---

### V15-3：未来预约价目（`SCHEDULED`）的展示、撤销（`cancel`）与原子修订（`revise`）

**前置**：延续 `V15-2` 状态（当前 `ACTIVE` 为 `v2`，`input=1500, output=6000`）。设未来时刻 `T_future = now + 24h`。

| 编号                                     | 执行操作                                                                                                                                                 | 精确期望结果（允许偏差 `0`）                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-3a（预约发布不污染当前计费）**     | 发布误填的未来预约 `v3`（`input=15000, output=60000`（10 倍误填），`effective_from = T_future`）                                                         | HTTP `201`；`v3.version === 3`、`lifecycle_status === "SCHEDULED"`；<br>1) `GET /admin/v1/pricing/versions?latest_only=true` 不含 `v3`（仅返回 `v2`）；<br>2) `GET /admin/v1/pricing/versions?latest_only=true&include_scheduled=true` 同时返回 `v2 (ACTIVE)` 与 `v3 (SCHEDULED)`；<br>3) Gateway 实测推理仍按 `v2` 扣费 **`"4500000"`** atoms                                                                       |
| **V15-3b（原子修订预约失败时零副作用）** | 调用 `POST /admin/v1/pricing/versions/${v3.id}/revise`，提交负毛利费率（`input=10, output=10`，未传 `allow_negative_margin`）                            | HTTP **`422`**，`error.code === "negative_margin_detected"`；核查数据库：`v3.cancelled_at === null`（**旧预约未被错误撤销**），`price_versions` 行数未增                                                                                                                                                                                                                                                             |
| **V15-3c（原子修订预约成功）**           | 调用 `POST /admin/v1/pricing/versions/${v3.id}/revise`，提交正确费率 `input=2000, output=8000`、`effective_from = T_future + 1h`                         | HTTP **`201`**；返回 `cancelled_version.id === v3.id`（`lifecycle_status === "CANCELLED"`、`cancelled_at !== null`）与新 `price_version`（`version === 4`、`lifecycle_status === "SCHEDULED"`）；`v3.rates` 仍保持原误填值字节级不变；`admin_audit_logs` 写入精确 **`1`** 条 `action = 'pricing.version.revise'`；<br>对 `T_future + 2h` 执行 `simulate` 命中 `v4`（`1000×2000 + 500×8000 =` **`"6000000"`** atoms） |
| **V15-3d（撤销预约与重放阻断）**         | 1) 调用 `POST /admin/v1/pricing/versions/${v4.id}/cancel` `{ reason: "取消涨价计划" }`<br>2) 再次调用同一 `/cancel`<br>3) 对已生效的 `v2` 调用 `/cancel` | 1) HTTP **`200`**，`v4.lifecycle_status === "CANCELLED"`、`cancelled_at !== null`；对 `T_future + 2h` 执行 `simulate` 回落命中 **`v2`**（**`"4500000"`** atoms）；审计写入 `1` 条 `pricing.version.cancel`；<br>2) HTTP **`409`**，`error.code === "price_version_already_cancelled"`；<br>3) HTTP **`409`**，`error.code === "price_version_already_effective"`                                                     |
| **V15-3e（禁止跨维度修订）**             | 发布新预约 `v5`（USD），调用 `POST /versions/${v5.id}/revise` 传 `currency: "CNY"`                                                                       | HTTP **`400`**，`error.code === "immutable_pricing_scope"`，`v5` 状态不变                                                                                                                                                                                                                                                                                                                                            |

---

### V15-4：停用价卡（`retire`）绝不复活旧版本 `v1`（核心防回归向量）

**前置**：`v15-chat` 的 `CUSTOMER` / `USD` / `*` 作用域已有两代已生效版本：`v1`（`input=1000, output=4000`）与 `v2`（`input=1500, output=6000`，当前 `ACTIVE`）。

| 编号                                         | 执行操作                                                                                 | 精确期望结果（允许偏差 `0`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-4a（对已替代旧版禁止停用）**           | 调用 `POST /admin/v1/pricing/versions/${v1.id}/retire`                                   | HTTP **`409`**，`error.code === "price_version_superseded"`；`v1.effective_to` 保持 `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **V15-4b（立即停用 `v2` 后 `v1` 绝不复活）** | 调用 `POST /admin/v1/pricing/versions/${v2.id}/retire` `{ reason: "暂停 USD 报价" }`     | HTTP **`200`**，`v2.lifecycle_status === "RETIRED"`、`v2.effective_to !== null`；审计写入 `1` 条 `pricing.version.retire`；<br>1) `GET /admin/v1/pricing/versions?model_id=...&side=CUSTOMER&currency=USD&latest_only=true` 返回 **`items.length === 0`**（**`v1` 未复活！**）；<br>2) `GET /api/v1/models?currency=USD` 中 `v15-chat.pricing === null`；<br>3) `GET /api/v1/models/v15-chat/endpoints?currency=USD` 中 `pricing === null`；<br>4) Gateway `GET /v1/models` 中 `v15-chat.pricing === null`；<br>5) `POST /admin/v1/pricing/simulate`（当前时刻）返回 `404`/`pricing_not_found`（不命中 `v1`），而传历史时刻（`v2.effective_from < T < v2.effective_to`）仍精确返回 **`"4500000"`** atoms（命中 `v2`） |
| **V15-4c（重复停用与未生效版本误调停用）**   | 1) 再次调用 `POST /versions/${v2.id}/retire`<br>2) 对一个 `SCHEDULED` 版本调用 `/retire` | 1) HTTP **`409`**，`error.code === "price_version_already_retired"`；<br>2) HTTP **`409`**，`error.code === "price_version_not_yet_effective"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **V15-4d（停用后重新定价恢复生效）**         | 发布 `v6`（`input=1200, output=4800`，立即生效）                                         | HTTP `201`，`v6.lifecycle_status === "ACTIVE"`，原 `v2` 转为 `"SUPERSEDED"`；Gateway 推理精确扣费 `1000×1200 + 500×4800 =` **`"3600000"`** atoms                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

---

### V15-5：误建多币种独立价卡（`CNY`）停用后精确回退至 `USD × FX (7.25)` 折算

**前置**：

- `v15-chat` 存在 `ACTIVE` 的 `CUSTOMER` `USD` 价卡：`input = 1000/1`（`\$1.00/1M`）、`output = 4000/1`（`\$4.00/1M`）；
- 运营误建了一条 `CUSTOMER` `CNY` 独立公式价卡 `v1_cny`：`input_tokens / 1e6 * 10 + output_tokens / 1e6 * 40`（`¥10/1M` 入、`¥40/1M` 出）；
- 活跃汇率 `USD → CNY = 7.25`；
- 客户 `Org_CNY` 初始现金 **`100_000_000`** atoms（`¥0.10`）。

**人工独立算例**（固定用量 `in=1000, out=500`）：

- 停用 `v1_cny` 前（命中独立 CNY 卡）：`1000 × 10_000 + 500 × 40_000 =` **`30_000_000` atoms**（`¥0.03`）。
- 停用 `v1_cny` 后（自动回退 `USD × 7.25`）：`USD 成本 = 3_000_000 atoms` → 折算 CNY：`3_000_000 × 725 / 100 =` **`21_750_000` atoms**（`¥0.02175`）。
- 两次推理后 `Org_CNY` 现金余额：`100_000_000 - 30_000_000 - 21_750_000 =` **`48_250_000` atoms**。

| 编号       | 执行操作                                                                                                                     | 精确期望结果（允许偏差 `0`）                                                                                                                                                                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-5a** | 停用 `v1_cny` 前，`Org_CNY` 在 Gateway 发起 1 次推理 + 查 `/api/v1/models?currency=CNY`                                      | 推理实扣 **`"30000000"`** atoms；模型市场 `customer_rates.fx_applied === false`、`pricing_mode === "FORMULA"`                                                                                                                                                                     |
| **V15-5b** | 调用 `POST /admin/v1/pricing/versions/${v1_cny.id}/retire`，立即刷新网关后发起第 2 次推理 + 查 `/api/v1/models?currency=CNY` | HTTP `200`；模型市场即时切换为 `customer_rates.fx_applied === true`、`source_currency === "USD"`、`input === "7.25"`、`output === "29"`；<br>第 2 次推理实扣精确为 **`"21750000"`** atoms，`fx_rate_snapshot === "7.250000"`；<br>`Org_CNY` 钱包余额精确为 **`"48250000"`** atoms |

---

### V15-6：被启用规则/覆盖引用的价卡保护（防悬空引用）

**前置**：创建专用价卡 `pv_mod` 绑定至一条 `enabled = true` 的 `pricing_modifiers`（`EXACT_RATE_CARD`），以及专用价卡 `pv_ov` 绑定至一条 `enabled = true` 的 `org_pricing_overrides`（`EXACT_PRICE`）。

| 编号                                            | 执行操作                                                                             | 精确期望结果（允许偏差 `0`）                                                                                                                                    |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-6a（启用规则阻止停用/撤销）**             | 对 `pv_mod`、`pv_ov` 调用 `/retire`（已生效）或 `/cancel`（未生效）                  | 严格返回 **`409`**，`error.code === "price_version_referenced_by_active_rule"`，响应 `details` 精确包含对应的 `modifier_ids` / `override_ids`；原价卡状态未变更 |
| **V15-6b（禁用规则后允许停用）**                | 将对应 modifier / override 设为 `enabled = false` 后再次调用 `/retire`               | HTTP **`200`**，价卡成功置为 `RETIRED`                                                                                                                          |
| **V15-6c（禁止新建规则绑定已停用/已撤销价卡）** | 调用 `POST /admin/v1/pricing/modifiers` 或 `/overrides` 指向已停用/已撤销的 `pv_mod` | 严格返回 **`409`**，`error.code === "price_version_inactive"`                                                                                                   |

---

### V15-7：`cost_plus` 客户公式价卡对 `SUPPLIER` 基准价卡的停用保护

**前置**：模型 `v15-costplus` 拥有 1 条 `ACTIVE` 的 `SUPPLIER` USD 价卡 `pv_sup` 与 1 条 `ACTIVE` 的 `CUSTOMER` CNY 公式价卡 `pv_cust`（`mode: "cost_plus"`, `expr: "supplier_cost * 1.2"`）。

| 编号                                 | 执行操作                                                                                   | 精确期望结果（允许偏差 `0`）                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-7a（拦截停用唯一上游基准卡）** | 直接调用 `POST /admin/v1/pricing/versions/${pv_sup.id}/retire`                             | 严格返回 **`409`**，`error.code === "supplier_price_required_by_cost_plus"`，响应 `details.dependent_customer_version_ids` 精确为 `[pv_cust.id]`；`pv_sup.effective_to` 保持 `null` |
| **V15-7b（先停用客户卡后放行）**     | 先 `POST /versions/${pv_cust.id}/retire`（`200`），再 `POST /versions/${pv_sup.id}/retire` | 两次均返回 **`200`**，两者状态均为 `RETIRED`                                                                                                                                        |

---

### V15-8：半开区间 `[effective_from, effective_to)` 精确时钟边界测试

**前置**：在可控时钟（注入 `nowMs`）环境下，配置：

- `v1`：`effective_from = T0`，`effective_to = T1`（`T1 = T0 + 60_000ms`，预约停用），`input=1000, output=4000`（单次 `3_000_000` atoms）；
- `v2`：`effective_from = T2`（`T2 = T1 + 60_000ms`，未来预约），`input=2000, output=8000`（单次 `6_000_000` atoms）。

| 编号       | 测试时刻 $T$                      | 期望命中版本                          | 精确单次计费（atoms）       |
| ---------- | --------------------------------- | ------------------------------------- | --------------------------- |
| **V15-8a** | $T = T_0 - 1\text{ms}$            | 无                                    | 无价卡（`null` / `0` 命中） |
| **V15-8b** | $T = T_0$（左闭端点）             | **`v1`**                              | **`3_000_000`**             |
| **V15-8c** | $T = T_1 - 1\text{ms}$            | **`v1`**                              | **`3_000_000`**             |
| **V15-8d** | $T = T_1$（右开端点，空窗期开始） | **无**（`v1` 已停用且不复活更早版本） | 无价卡                      |
| **V15-8e** | $T = T_2 - 1\text{ms}$            | **无**                                | 无价卡                      |
| **V15-8f** | $T = T_2$（新版左闭端点）         | **`v2`**                              | **`6_000_000`**             |

> 同步验证 Gateway 定时器自动切换：在真实集成环境中设置 `effective_from = now + 1200ms`（或预约 `effective_to = now + 1200ms`），**不手工调用 `reload()`**，等待 `1500ms` 后发起推理，断言 Gateway 自动切换至新版/停用态，零陈旧缓存扣费。

---

### V15-9：高并发竞争安全（`FOR UPDATE` 严格互斥）

| 编号                                  | 并发压测场景                                                         | 精确期望结果（允许偏差 `0`）                                                                                                                        |
| ------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V15-9a（10 并发撤销同一预约）**     | `Promise.all` 同时向同一 `SCHEDULED` 版本发 10 次 `POST /:id/cancel` | 严格 **`1`** 个返回 `200`、**`9`** 个返回 `409 price_version_already_cancelled`、`0` 个 `5xx`；审计日志精确新增 **`1`** 条 `pricing.version.cancel` |
| **V15-9b（10 并发修订同一预约）**     | `Promise.all` 同时向同一 `SCHEDULED` 版本发 10 次 `POST /:id/revise` | 严格 **`1`** 个返回 `201`、**`9`** 个返回 `409 price_version_already_cancelled`、`0` 个 `5xx`；数据库仅新增 **`1`** 条新版本，旧预约仅被撤销一次    |
| **V15-9c（10 并发停用同一生效价卡）** | `Promise.all` 同时向同一 `ACTIVE` 版本发 10 次 `POST /:id/retire`    | 严格 **`1`** 个返回 `200`、**`9`** 个返回 `409 price_version_already_retired`、`0` 个 `5xx`；审计日志精确新增 **`1`** 条 `pricing.version.retire`   |

---

### V15-10：全站资金守恒（I1–I6）+ 管理端前端交互回归验收

1. **资金守恒核验（`V15-10a`）**：在完成 `V15-2` ~ `V15-5` 全部真实推理、调价、停用、FX 回退和历史退款操作后，对隔离 PG + Redis 执行 `auditBillingConservation(db, quotaGuard)`：
   - 断言 `audit.ok === true`、`audit.violations === []`、**`i1_cash_drift_atoms === "0"`** ~ **`i6_redis_drift_atoms === "0"`**；
   - 断言全部 `price_versions` 历史行物理删除数 **`=== 0`**，所有历史行原始 `rates` 与 `source_digest` 零篡改。
2. **管理端前端确定性 Vitest 验收（`V15-10b`）**：
   - 默认视图同时渲染 `ACTIVE`（按钮为 **「调价」**，而非「复制新建」）与 `SCHEDULED`（按钮为 **「修改预约」** + **「撤销预约」**）；
   - 点击「调价」弹窗显示版本不可变提示文案，模型/侧别/币种/操作 4 项维度为锁定态，提交调用 `POST /admin/v1/pricing/versions`；
   - 点击「另存为其他币种/操作」时 4 项维度为可编辑态；
   - 点击「修改预约」提交调用 `POST /admin/v1/pricing/versions/:id/revise`；点击「撤销预约」确认后调用 `POST /admin/v1/pricing/versions/:id/cancel`；
   - 点击「停用价卡」支持立即停用与预约停用，确认后调用 `POST /admin/v1/pricing/versions/:id/retire`，遇到 `409 supplier_price_required_by_cost_plus` 或 `409 price_version_referenced_by_active_rule` 时精准展示中文原因提示；
   - 切换至「全部历史」时正确渲染 `SUPERSEDED`、`RETIRED`、`CANCELLED` 徽标与对应时间戳，已停用行提供「重新定价」入口。

---

## 2. 交付与门禁验收清单

- [x] 迁移 `0009_v6_price_version_lifecycle.sql` 校验和与 `SCHEMA_VERSION = 2026122402` 注册完成，本地 `stg_local` 无损升级；
- [x] `V15-1` ~ `V15-10` 全部写入自动化测试（后端单元 + 真实 PG/Redis 集成 + `front-admin` Vitest），且**所有 10 组向量 100% 确定性通过**；
- [x] `bun run openapi:check`、`tests/unit/architecture.test.ts`、`tests/unit/admin-api-coverage.test.ts`、`tests/unit/client-api-coverage.test.ts` 100% 通过；
- [x] `bun run verify` 与双前端 `format:check + typecheck + lint + test + build` 全部通过，零代码注释、零警告。
