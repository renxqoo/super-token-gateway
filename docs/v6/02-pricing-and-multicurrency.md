# 02. 多币种、全模态标准定价、峰谷分时与毛利风控设计

- **所属总纲**：[Super Token Gateway v6 架构设计与验收总纲](../v6-architecture-and-plan.md)
- **核心设计原则**：**100% 复用仓库中已完整实现的 `packages/kernel/src/pricing/` 引擎**（`compiler.ts`, `resolver.ts`, `evaluator.ts`, `reserver.ts`, `time.ts`, `margin.ts`, `override.ts`, `validate.ts`），彻底消除 v6 Phase 1–5 对币种与定价的过度简化和硬编码。
- **性能承诺**：所有 `currencies`、`fx_rate_versions`、`price_versions`、`pricing_modifiers` 与 `org_pricing_overrides` 在网关加载配置快照时一次性编译为不可变内存对象 **`CompiledPricingPlan`**；推理热路径的预占估算、费率解析、峰谷时间窗匹配与结算计费全部在纯内存微秒级完成，**零额外数据库查询**。

---

## 1. 动态多币种与版本化汇率体系

### 1.1 彻底去除币种硬编码

1. **数据库层（`currencies` 表）**：
   - 内置 3 个开箱种子币种：
     - `USD`：美元，符号 `$`，结算原子精度 `decimals = 9`（`10^-9`，纳美元），法币分精度 `minor_digits = 2`，`kind = 'FIAT'`，`settlement_enabled = true`，`fiat_payment_enabled = true`；
     - `CNY`：人民币，符号 `¥`，结算原子精度 `decimals = 9`（`10^-9`，纳元），法币分精度 `minor_digits = 2`，`kind = 'FIAT'`，`settlement_enabled = true`，`fiat_payment_enabled = true`；
     - `POINTS`：积分，符号 `pts`，结算原子精度 `decimals = 6`（`10^-6`，微积分），`minor_digits = 0`，`kind = 'VIRTUAL'`，`settlement_enabled = true`，`fiat_payment_enabled = false`。
   - 管理员可在后台新增任意 ISO 法币（如 `EUR`、`GBP`、`HKD`、`JPY`）或自定义虚拟代币（如 `CREDITS`、`COINS`），自行配置代码（3–8 位大写字母）、名称、符号、原子精度（`0–9`）与是否允许作为组织结算币种 / 法币支付币种。
   - 删除/禁用保护：若某币种已被任何组织钱包、活跃套餐、未撤销汇率或价卡引用，严禁物理删除（HTTP `409 currency_in_use`），仅允许将 `settlement_enabled` 置为 `false` 停止对新组织开放。
2. **`packages/kernel/src/money.ts` 动态化升级**：
   - 保留 `DEFAULT_CURRENCY_DECIMALS = { USD: 9, CNY: 9, POINTS: 6 }` 作为默认兜底；
   - 所有金额解析/格式化/有理数缩放函数接收 `CurrencyMetaRegistry`（或显式 `decimals: number` 参数），不再硬编码 `if (currency === "USD") ... if (currency === "POINTS") ...` 拒绝 `CNY` 或其他币种；
   - 币种格式化严格遵循各自 `symbol` 与 `decimals`（前后端共享格式化契约，彻底解决人民币显示 `$` 或无法录入的问题）。

### 1.2 版本化汇率（`fx_rate_versions`）与三大应用场景

汇率以精确正有理数 `rate_numerator / rate_denominator` 存储（杜绝浮点舍入误差），含义为 `1 base_currency = (rate_numerator / rate_denominator) quote_currency`，并支持 `effective_from` / `effective_to` / `cancelled_at`。当基础币种精度 $d_b$ 与目标币种精度 $d_q$ 不同时（例如 `USD` `9` 位转 `POINTS` `6` 位），原子到原子的精确换算因子为 $(N / D) \times 10^{d_q - d_b}$，保证同精度（`CNY ↔ USD`）与异精度（`USD/CNY ↔ POINTS`）换算均满足零偏差（完整数值算例见 [06. 确定性数值验证基准集 V1](./06-deterministic-verification-vectors.md#v1-动态多币种精度fx-原子缩放与币种锁定对应-g1--b7)）：

1. **场景 A：跨币种模型计价（上游成本币种 ≠ 客户结算币种）**
   - 例子：DeepSeek 官方按人民币收费（供应商价卡直接录入 `CNY`：`¥2.00 / 1M` 输入、`¥0.04 / 1M` 缓存命中、`¥8.00 / 1M` 输出）；
   - 当 **`CNY` 组织** 调用时：直接匹配 `CNY` 客户价卡，**零汇率折算**；
   - 当 **`USD` 组织** 或 **`POINTS` 组织** 调用时：若存在目标币种原生客户价卡则直接优先命中；若未单独录该币种客户价卡，则由 `packages/kernel/src/pricing/resolver.ts` 自动按 `rated_at` 时刻生效的 `fx_rate_versions`（如 `CNY -> USD` 或 `USD -> POINTS`）精确折算，并将 `fx_version_id` 与 `fx_rate` 冻结在 `pricing_snapshot` 中。
2. **场景 B：跨币种充值与套餐入账**
   - 例如 `USD` 组织用微信/支付宝支付 `¥100.00 CNY`，或 `CNY` 组织用 Stripe 支付 `$20.00 USD`，或 `POINTS` 组织用 `CNY` 购买积分：`packages/payments` 读取当前生效 `fx_rate_versions` 精确计算应入账 `credit_atoms`，并在 `payment_orders` 中冻结 `fx_rate_version_id` 与 `fx_rate_snapshot`（确保后续汇率变动不影响已下单订单及退款核算）。
3. **场景 C：全站跨币种毛利与看板汇总**
   - `usage_charges` 同时记录 `supplier_currency` + `supplier_cost_atoms`（上游原币种真实成本）与 `supplier_cost_usd_atoms`（按请求时刻汇率折算的基准成本）；
   - 后台总览页按 `platform_settings.reporting_base_currency`（默认 `CNY` 或 `USD` 可配）展示**分币种原始营收**与**折算至统一基准币种的净营收、上游成本与毛利率**。

---

## 2. 全模态 26 维度标准价目表（`price_versions`）

彻底接通 `packages/ai/src/values/vocabulary.ts` 定义的 26 个计量维度与 `packages/kernel/src/pricing/types.ts` 定义的完整 `RateCard` 契约。

### 2.1 按模态分组的计费能力全覆盖

| 模态 / 业务场景          | 适用 `operation`                                         | 核心计费维度（`rates`）                                                                                                                                                      | 支持的属性矩阵（`matrix`）与高级规则（`pricing_spec`）                                                                                                                                                                          |
| ------------------------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **文本对话与思考**       | `chat`, `responses`, `messages`, `gemini`, `completions` | `input_tokens`, `output_tokens`, `cached_input_tokens`, `cache_write_tokens`, `cache_write_5m_tokens`, `cache_write_1h_tokens`, `cache_write_12h_tokens`, `reasoning_tokens` | 长上下文悬崖阶梯（`cliff`，如总输入 `> 128K` / `> 200K` 触发高价档）、`service_tier`（`priority`/`flex`）、单笔保底/封顶                                                                                                        |
| **图片生成与编辑**       | `images`, `image_edits`（及多模态对话图像 Token）        | `images`（按张）, `image_input_tokens`, `image_output_tokens`, `input_tokens`, `output_tokens`                                                                               | `matrix` 匹配 `size`（`1024x1024`, `1024x1536`）、`image_size_tier`（`1K`/`2K`/`4K`）、`quality`（`low`/`medium`/`high`/`hd`）、`background`（`transparent`/`opaque`）、`style`；支持 `media_pricing: partitioned \| surcharge` |
| **视频生成与理解**       | `videos`（及多模态视频输入）                             | `video_seconds`（按秒）, `video_ms`（按毫秒）, `video_input_tokens`, `requests`                                                                                              | `matrix` 匹配 `resolution`（`480p`/`720p`/`1080p`/`4k`）、`has_audio`（`true`/`false`）、`aspect_ratio`（`16:9`/`9:16`）、`mode`（`fast`/`pro`）；支持 `quantizers`（如 `min_units: "5", step: "1"` 不足 5 秒按 5 秒算）        |
| **语音合成、转写与音乐** | `speech`, `transcription`, `translation`, `music`        | `audio_seconds`, `audio_ms`, `music_ms`, `audio_input_tokens`, `audio_output_tokens`, `characters`                                                                           | `matrix` 匹配 `voice`, `response_format`, `mode`；`basis = INPUT_CHARACTERS`（如 TTS 按字符计费）；`quantizers` 起算与步长量化                                                                                                  |
| **向量、重排与审核**     | `embeddings`, `rerank`, `moderations`                    | `input_tokens`, `search_units`, `requests`                                                                                                                                   | `progressive` 超额累进分段定价、`min_charge_atoms`                                                                                                                                                                              |
| **托管工具与文档解析**   | 任意含工具调用操作                                       | `web_search_calls`, `file_search_calls`, `code_interpreter_sessions`, `pages`, `requests`                                                                                    | 与主 Token 维度在同一张价卡内自动叠加计费，并在 `pricing_snapshot` 中逐维拆解                                                                                                                                                   |

### 2.2 `RateCard` 解析与回退优先级

Gateway 在请求到达时刻 `rated_at` 调用 `resolvePricingSnapshot(compiledPlan, context)`，执行确定性解析：

1. **价卡选择**：
   - 先匹配 `(side, model, operation, currency)` 原生精确价卡（`operation` 精确匹配优先于 `*` 通配）；
   - 若无目标币种原生价卡，自动查找其他币种价卡 + 有效 `fx_rate_versions` 推导；若存在多张冲突候选直接校验期拦截，运行期绝不静默误选。
2. **属性矩阵匹配（`matrix`）**：
   - 使用请求提取的规范属性（`size`/`quality`/`resolution`/`has_audio`/`image_size_tier` 等）命中对应矩阵条目，覆写对应维度费率与量化器。
3. **修饰器应用（`pricing_modifiers`）**：
   - 先执行 `PRODUCT` 层（如峰谷时段规则、批量 `BATCH` 半价、服务等级倍率），再执行 `COMMERCIAL` 层（如客户组折扣、渠道定向调价、组织级覆盖 `org_pricing_overrides`）；
   - 同层内按 `stacking` 规则结算：`EXCLUSIVE`（最高优先级独占）、`BEST_FOR_CUSTOMER`（取对客户最优惠，防多层活动叠加穿仓）、`MULTIPLY`（精确有理数连乘）；
   - 客户侧与供应商侧（`side = CUSTOMER | SUPPLIER`）可**分别配置**（例如 DeepSeek 闲时上游成本打 5 折，平台可选择同步给客户打 5 折，或给客户打 7 折赚取额外闲时毛利）。
4. **预占与结算闭环**：
   - 准入阶段调用 `reservePricingSnapshot()`，结合 `ceilings`、`SnapshotReservationMeasurement`（估算输入 Token、请求图片张数、视频时长秒数、授权托管工具上限）计算保守且紧致的 `max_est_atoms`，同时支持对文本输出上限自动钳制；
   - 终态结算阶段调用 `evaluatePricingSnapshot()`，对长上下文 `cliff`、累进 `progressive`、量化 `quantizers`、推理 Token 独立价、最小/最大保底封顶进行精确有理数求和后向上取整至原子单位，确保零精度漂移。

---

## 3. 峰谷分时定价（`time_windows`）规范

- **数据结构**：每条 `pricing_modifiers` 可携带 `0..32` 个 `TimeWindow`（与 [packages/kernel/src/pricing/time.ts](../../packages/kernel/src/pricing/time.ts) 100% 一致）：
  - `timezone`：标准 IANA 时区字符串（如 `"Asia/Shanghai"`、`"UTC"`、`"America/New_York"`）；
  - `days_of_week`：可选，ISO 星期数组（`1 = 周一 ... 7 = 周日`，省略表示每天生效）；
  - `start_minute` / `end_minute`：`0..1440`（左闭右开 `[start_minute, end_minute)`）；
  - **跨午夜规则规范**：前端可视化表单允许用户输入 `22:00 – 06:00` 这类跨午夜区间，保存时自动拆分为两条标准窗口 `[1320, 1440)` 与 `[0, 360)`（若带 `days_of_week` 则第二段星期自动顺延 `+1`），确保 `time.ts` 评估与跨日边界 100% 精确。
- **评定时间点（`rated_at`）**：严格锁定为**请求准入/受理时刻（`admitted_at`）**并冻结进本次请求快照，避免长推理横跨峰谷交界点导致预占与结算价不一致。

---

## 4. 四个典型商业配置示例（校验数据模型表达力）

### 示例 A：DeepSeek 官方人民币价目 + 北京时间 00:30–08:30 闲时五折

- **价卡 1（供应商成本 `CNY`）**：`side: "SUPPLIER"`, `currency: "CNY"`, `model: "deepseek-flash"`, `operation: "*"`，`rates`（每百万 Token 转换有理数）：输入 `¥2.00`、缓存命中 `¥0.04`、输出 `¥8.00`；
- **价卡 2（客户标准价 `CNY`）**：`side: "CUSTOMER"`, `currency: "CNY"`，输入 `¥2.00`、缓存命中 `¥0.04`、输出 `¥8.00`（若 `USD` 组织调用，自动按 `fx_rate_versions` `CNY -> USD` 折算，或单独配置 `USD` 价卡 `$0.30 / $0.006 / $1.20`）；
- **峰谷规则（`pricing_modifiers`）**：
  - `name`: `"DeepSeek 官方闲时五折（北京时间 00:30–08:30）"`
  - `layer`: `"PRODUCT"`, `kind`: `"MULTIPLIER"`, `stacking`: `"MULTIPLY"`
  - `time_windows`: `[{ "timezone": "Asia/Shanghai", "start_minute": 30, "end_minute": 510 }]`
  - `match`: `{ "model": "deepseek-flash" }`（同时覆盖 `SUPPLIER` 与 `CUSTOMER`，或拆成两条独立倍率）
  - `multiplier`: `1 / 2`（`0.5x`）。

### 示例 B：图片生成按尺寸与画质矩阵定价（如 `gpt-image-1`）

- **价卡**：`operation: "images"`, `currency: "USD"`, `basis: "PROVIDER_USAGE"`, `ceilings: { "images": "10" }`；
- **`pricing_spec.matrix`**：
  - `{ "match": { "size": "1024x1024", "quality": "low" }, "rates": { "images": "$0.011/张" } }`
  - `{ "match": { "size": "1024x1024", "quality": "medium" }, "rates": { "images": "$0.042/张" } }`
  - `{ "match": { "size": "1024x1024", "quality": "high" }, "rates": { "images": "$0.167/张" } }`
  - `{ "match": { "size": "1024x1536", "quality": "high" }, "rates": { "images": "$0.250/张" } }`
  - 支持 `image_size_tier`（`1K` / `2K` / `4K`）自动归档匹配。

### 示例 C：视频生成按秒 + 分辨率/音频矩阵 + 起算步长量化（如 `sora-2` / `veo-3`）

- **价卡**：`operation: "videos"`, `currency: "USD"`, `ceilings: { "video_seconds": "60" }`；
- **`pricing_spec.matrix`**：
  - `{ "match": { "resolution": "720p", "has_audio": false }, "rates": { "video_seconds": "$0.10/秒" }, "quantizers": { "video_seconds": { "min_units": "5", "step": "1" } } }`
  - `{ "match": { "resolution": "1080p", "has_audio": true }, "rates": { "video_seconds": "$0.30/秒" }, "quantizers": { "video_seconds": { "min_units": "5", "step": "1" } } }`。

### 示例 D：长上下文阶梯价（如 Claude / Gemini `> 200K` 输入翻倍）

- **价卡**：`operation: "chat"`, `currency: "USD"`, 基础 `rates`（`<= 200K`）：输入 `$3.00/1M`、输出 `$15.00/1M`；
- **`pricing_spec.cliff`**：`driver: ["input_tokens", "cached_input_tokens", "cache_write_tokens"]`，`tiers: [{ "min_driver": "200001", "rates": { "input_tokens": "$6.00/1M", "output_tokens": "$22.50/1M" } }]`。

---

## 5. 定价试算器、毛利护栏与社区价格同步

1. **实时试算器（`POST /admin/v1/pricing/simulate`）**：
   - 管理员输入 `model`、`operation`、`currency`、`rated_at`（可指定任意高峰/低谷时间点测试峰谷规则）、`organization_id`（测试客户专属覆盖）、`channel_id`、`attrs`（如 `size`/`resolution`/`has_audio`）与模拟 `usage`；
   - 后端直接调用 `CompiledPricingPlan` 返回：命中的供应商价卡与成本、客户价卡与售价、生效的 `applied_modifiers`（含峰谷规则名称与倍率）、生效汇率、各维度费用拆解（`components`）与经 `evaluateMargin()` 计算的毛利额/毛利率及是否触发负毛利警告。
2. **毛利风控护栏（`packages/kernel/src/pricing/margin.ts`）**：
   - 发布价卡或批量同步价格时自动检测是否存在负毛利（如客户价低于上游成本或峰谷折扣配置导致倒挂），返回显式告警并要求管理员确认（或拦截禁止发布）。
3. **社区价格目录同步升级（OpenRouter / LiteLLM）**：
   - `pricing/sync/preview` 与 `apply` 升级写入标准 `price_versions`（不再写扁平 JSONB）：支持导入文本输入/输出/缓存读写/推理/图片费率与上下文阶梯，保留本地已配置的峰谷规则与客户覆盖不被覆盖，并支持设定默认客户加价倍率（如 `1.2x`）或目标定价币种（自动按当前 `fx_rate_versions` 预览折算后的 `CNY` / `USD` / `POINTS` 售价）。
