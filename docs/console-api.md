# Console API

Console 对客户开放 `/api/v1`，在独立监听端口开放 `/admin/v1` 和 Worker 推送入口 `/internal/outbox/events`。两个监听端口分别配置 CORS。客户会话、平台管理会话和 Worker 推送凭证拥有独立的授权范围。

```mermaid
flowchart LR
  Client[客户] --> Public[Console 客户监听]
  Admin[平台管理员] --> Private[Console 管理监听]
  Worker -->|Outbox 推送| Private
  Public --> ConsoleDB[(Console PostgreSQL)]
  Private --> ConsoleDB
  Public -->|报价和账务查询| Gateway[Gateway 内部 API]
  Private -->|配置同步和资金管理| Gateway
  Job[Console 后台任务] -->|Outbox 拉取和余额查询| Gateway
  Job --> ConsoleDB
  Job -->|告警投递| Webhook[公共 HTTPS Webhook]
  Gateway --> Ledger[(Gateway PostgreSQL)]
  Worker --> Ledger
```

| 业务入口                                      | 数据归属与流向                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 注册、登录、会话、组织、成员和邀请            | Console 负责身份、会话及组织权限，数据保存在专用 PostgreSQL。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 计费账户、API Key、模型、渠道、路由和价格覆盖 | Console 记录期望配置，通过 Gateway 内部 HTTP API 按 revision 同步。Gateway 持有推理生效配置和 API Key 验证材料。                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 钱包、授信、资金调整、账单和对账              | Gateway PostgreSQL 持有资金权威状态。Console 在授权后转发到 Gateway，汇总使用原子单位和币种。平台默认信用策略按币种维护在 `platform_credit_default_policies`，单账户策略保存在 `billing_account_credit_policies`，其中 `credit_limit_mode` 与 `wallet_policy_mode` 各自独立支持 `INHERIT`（跟随同币种平台默认）和 `CUSTOM`（个人单独配置，含显式 `0`），个人覆写优先且不被平台默认调整覆盖。授信额度仅在目标模型存在正合资格可用余额且 `debt_atoms = 0` 时作为预扣缓冲生效（禁止 0 余额纯授信与带欠款调用），普通账户建议平台默认设为 `0`，企业账户不参与平台默认授信额度继承。 |
| 用量和告警                                    | Worker 推送或 Console 拉取 Gateway Outbox。Console 在同一个 PostgreSQL 事务中按事件 ID 去重、更新用量投影和持久化告警任务，事务提交后即可确认事件。后台独立评估低余额和当日支出规则并投递 Webhook。低余额评估读取 Gateway 当前余额，失败可重试。接收方可按 `x-stg-alert-delivery-id` 去重。                                                                                                                                                                                                                                                                                     |

用量接口的输入、输出、缓存读取、缓存写入和推理 token 计数按整数累加。客户汇总、按模型或 Key 分组、客户时序及平台时序在 JavaScript 安全整数范围内返回 JSON 数字，超过范围返回十进制字符串。按企业成员分组的接口沿用十进制字符串。小时和日投影使用相同的精度。升级从保留的结算事件恢复计数，来源完整的时间桶重新汇总。缓存写入使用上报总数，未上报总数时汇合两个时长分项。聚合金额以原子整数相加，可超过单笔 38 位上限。

[资金划转](wallet-transfers.md)仅支持不同用户的同币种计费账户之间划转现金和付费积分。客户期间对账与导出新增 `period_transfer_net_decimal`，正数为净转入，负数为净转出。账本分录和导出支持按 `journal_id` 精确查询划转单号。

账户报价读取 Gateway 已应用的价格覆盖。跨币种账单明细分别返回客户收入和供应商成本，`gross_margin_atoms` 与 `gross_margin_decimal` 返回 `null`。平台默认信用策略通过 `GET /admin/v1/finance/credit-policy/defaults` 和 `PUT /admin/v1/finance/credit-policy/defaults/:currency` 按币种配置，支持 `dry_run` 影响范围预览、`expected_revision` 并发校验，以及下调额度必填 `reason` 和欠款超额处置策略（`APPLY_AND_FREEZE` 或 `PIN_INDEBTED_AS_CUSTOM`）；保存后同步收敛最多 100 个同币种跟随账户，其余由 Reconciler 按修订号幂等追平。若 Gateway 钱包版本出现外部漂移，Console 标记 `CONFLICT` 而不覆盖，由管理员通过 `POST /admin/v1/finance/billing-accounts/:billingAccountId/credit-policy/reconcile` 选择 `ADOPT_GATEWAY_AS_CUSTOM` 或 `FORCE_INHERIT_DEFAULT`。批量授信 `POST /admin/v1/finance/credit-policy/batch` 单次最多处理 500 个计费账户，支持 `mode`（`CUSTOM` / `INHERIT`）、按 `currency` 和 `only_inherited` 筛选，并自动跳过企业账户；超出上限返回 HTTP 400，预览会逐项报告钱包查询失败。上游账户显式状态变更保留待应用状态及前置条件，普通改名沿用 Gateway 当前状态。价格模板发布新不可变版本时会更新对应模型的市场展示价。引用历史版本的路由由同步任务追补。任务先原样重放尚未确认的路由写入，再用已确认的版本申请费率更新。路由和模板的提交响应丢失时，原请求的版本及内容可继续重放。

授信写入在 Console 先持久化账户的目标金额、钱包策略及预期 Gateway 版本。响应丢失后，只有下一版本的金额和策略均与该目标一致才能确认。后台随后读取同币种最新修订的额度和欠款策略。预览中的 `will_freeze` 按欠款与授信预留之和判断额度冻结，`pin_eligible` 仅依据实际欠款判断是否可保留原额度。旧企业迁移须确认 Gateway 授信已清零才能完成并恢复启用。即使当前额度已为零，清零仍递增版本，从而拒绝携带旧版本迟到的正额度请求。

授信性质模型以非负整数原子和 Gateway 版本比较更新为前提。它验证跨币种隔离、个人覆写与企业额度、同版本重试、回执匹配、预留冻结阈值和迁移后的迟到写入。反例覆盖混用旧欠款策略、漏算预留、仅核对版本，以及迁移只读取零额度。HTTP 响应丢失和 PostgreSQL 锁顺序另由集成测试验证。 [账户授信性质模型](reviews/2026-12-05-credit-policy-invariants.smt2) · [故障恢复测试](../tests/integration/console-credit-policy-recovery-properties.test.ts)

创建或更新路由并指定模板时，Console 在保存路由的事务内读取当前价卡版本。编辑期间，模板发布等待 Gateway 接受编辑或 Console 完成拒绝后的回滚，再从实际生效的绑定传播新价卡。

主备路由发布仍在待确认状态时，相关路由沿用已确认价卡。发布确认、反向发布确认或拒绝后，同步任务继续追补已发布的模板价格。普通模型绑定使用已发布的不可变展示价快照。Gateway 拒绝模型编辑时，Console 恢复此前绑定的模板，并重新读取该模板的已发布版本。客户市场的 `currency` 表示生效费率币种，`list_currency` 表示目录标价币种。

`PATCH /admin/v1/orgs/:orgId` 持久化组织目标状态及单调递增的版本。Gateway 用组织准入记录控制已有密钥和新计费账户，账户与密钥各自的启用状态继续独立生效。管理接口返回 HTTP 200 时，Gateway 已确认该版本，后续请求使用数据库中的准入状态。已准入的请求沿用正常结算流程。确认尚未收到时返回 HTTP 202，`status` 是 Console 上次确认的状态，`requested_status` 是目标状态，`inference_sync_pending` 为 `true`。响应丢失时 Gateway 可能已经切换。Console 持久化待同步状态，在重试确认前限制该组织的 Console 操作。

平台管理员打开渠道、模型、路由目录或直接操作历史渠道时，Console 通过只读内网接口 `GET /internal/v1/catalog/inventory` 拉取 Gateway 目录。快照同时包含上游账户、渠道、模型和路由，包含停用项，使用数据库谱系和配置版本判断是否更新。Console 按原 ID 在一个事务内更新目录，保留本地待同步编辑和发布草稿。Gateway 独有的模型默认隐藏；同名不同 ID 的上游账户分别保留，导入账户用 ID 后缀区分。网关暂时不可用时，管理列表注明正在显示本地配置。“配置同步”显示最近一次读取的网关渠道数和路由数。

模型市场只展示具有相应已启用路由的公开模型。后台的路由数描述配置状态，实时熔断、降权、排空和探测结果见渠道健康。路由详情的客户价和成本取自该路由绑定的价格版本。调试台提供完整请求 ID，可直接打开同一请求的日志和账务详情。

渠道凭证只随同步请求发送至 Gateway。若渠道返回 `secretSyncPending: true`，管理员可使用同一渠道 ID 再次提交 `api_key`。凭证确认后才更新掩码和同步状态。

个人注册响应包含 `default_billing_account_id`，企业开通响应包含 `billing_account_id`。登录用户通过 `/api/v1/billing-accounts/:billingAccountId/api-keys` 签发或列出凭证，钱包、账单、用量及告警同样遵循该账户路径。成员和邀请继续使用组织路径。个人注册按 `CONSOLE_SELF_SERVICE_BILLING_UNIT` 开户，客户不选择单位。企业申请和开通用 `billing_currency` 选择单一不可变计费单位（法币或 `POINTS`，默认 USD）。用户随后可从 `/api/v1/auth/me` 或组织详情找到默认账户。账单、资金操作、财务摘要、任务和报价可按 `billing_account_id` 筛选。分录按 `entity_id` 或 `request_id` 等分录字段查询。未知筛选项返回 HTTP 400。网关遇到账户停用返回 HTTP 403 和 `billing_account_disabled`。账户与部署契约见 [ADR 0013](decisions/0013-personal-and-team-billing-accounts.md)。

Console 创建和轮换计费账户的 API Key 时，Gateway 签发 `sk_` 加 43 位 Base64URL 字符。明文只在签发响应的 `key` 字段返回，后续列表返回 `keyPrefix`。

`GET /api/v1/meta` 的 `self_service_billing_unit` 返回自助开户单位。配置为 `POINTS` 时，个人工作空间的所有者可调用 `POST /api/v1/orgs/:orgId/billing-accounts` 并提交 `{"currency":"POINTS"}` 增开积分账户：首次开通返回 HTTP 201，已有积分账户时返回 HTTP 200 和该账户；未启用积分自助开户返回 HTTP 409 `points_unavailable`。积分账户不接受授信配置，授信接口返回 HTTP 409 `points_credit_unsupported`。Key 固定扣其所属账户。积分账户在模型市场读取按锚定价换算或显式配置的积分参考价。[积分与原币计费](../funds-and-billing.md#积分与原币计费)

### 请求预扣策略

`GET /admin/v1/finance/credit-policy/request-reservation` 返回生效版本、平台默认和范围规则。`PUT` 提交 `expected_revision`、`reason`、`default_policy` 和规则集合。设置 `dry_run` 时，返回计费账户、路由及渠道的匹配范围预览。版本冲突返回 `409 request_reservation_policy_conflict`。

规则可同时约束计费账户、模型、操作、上游账户及渠道。`scope.operation` 和 `scope.channel_id` 均接受单值或非空、无重复的数组，例如 `["chat", "messages"]` 或多个渠道 UUID。每个字段内命中任一选项即可，字段之间须同时满足。省略字段时匹配该字段的全部选项。指定上游账户时，所选渠道必须全部属于该账户。预览中每条匹配路由只计一次。无匹配时使用平台默认。同一请求匹配多条范围规则时取交集，严格模式优先。常规模式可配置触发降额的资金侧和降额后的输出上限。可选的 `fit_omitted_output_to_context` 在全部命中规则同意时，让未指定上限的纯文本请求适配剩余窗口，显式超窗则提前拒绝。诊断中 `CONTEXT` 表示窗口，`SUPPLIER_RESERVE_LIMIT` 表示路由预扣上限，两者可同时出现。请求详情记录使用的版本、规则、降额原因及实际发送的输出上限。开发者可通过响应头 `x-gateway-clamped-max-tokens` 读取缩短后的输出上限。

### 积分锚定价、商品与订单

管理端「积分运营」菜单提供积分订单、商品与定价、销售与预收三个页面，接口均位于 `/admin/v1/finance`，需要平台管理员。

| 管理接口                              | 契约                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /point-anchors`             | 列出或新增锚定价。新增提交 `base_currency`、正整数字符串 `points_numerator`、`points_denominator` 和可选的带时区的 `effective_from`（省略即立即生效），生效时间不得早于当前时间。`base_currency` 须在币种目录中，否则返回 HTTP 404 `currency_not_found`。最大订单（10¹² 个最小货币单位）折算的积分须小于 10²⁰，两位小数币种即每单位折算的积分小于 10¹⁰。通用 `/fx-rates` 接口拒绝 `POINTS`。                                                                                                                                                                                                                                     |
| `GET/PUT /point-packages`             | 维护商品：`payment_currency`、`amount_mode`、`enabled`。付款币种须在币种目录中，否则返回 HTTP 404 `currency_not_found`。固定金额商品（`FIXED`）提交 `payment_minor`、`bonus_points_atoms` 和可空的 `bonus_valid_days`；自定义金额商品（`CUSTOM`）提交单笔 `min_payment_minor` 与 `max_payment_minor`，不含赠送积分。每种付款币种最多一个开放购买的自定义金额商品，否则返回 HTTP 409 `custom_package_conflict`。列表返回币种的最小货币单位位数 `payment_minor_digits` 和当前锚定价 `anchor`，缺少锚定价时为 `null`；固定金额商品另返回换算后的 `points_atoms`。                                                                   |
| `GET /point-orders`                   | 订单队列，`state` 可选 `PENDING`、`EXPIRED`、`PAID`、`CREDITED`、`PAYMENT_REVIEW`、`REFUNDED` 或 `ATTENTION`，可按 `billing_account_id` 筛选。`ATTENTION` 包含待入账、入账暂停（含需人工核对账本的 `credit_reference_conflict`）、赠送积分发放失败、异常付款待退回和退款处理中的订单；响应的 `attention` 分别给出 `awaiting_credit`、`payment_review`、`bonus_failures`、`payment_exceptions` 和 `refunds_in_progress` 的全平台数量。                                                                                                                                                                                            |
| `GET /point-orders/:id`               | 订单详情，含付款凭据、异常凭据、退款记录和 `refundable_minor`。付款、结算和退款操作与收款系统接口相同。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `POST /point-orders/:id/credit-retry` | 重试未完成的入账。入账暂停的订单清除暂停原因后重新发放付费与赠送积分：付费积分入账返回 HTTP 200，赠送积分若被拒绝则订单转为待重发赠送积分；Gateway 无响应时返回 HTTP 202 并由对账任务继续；再次被拒绝时返回 HTTP 409 和新的暂停原因，订单回到 `PAYMENT_REVIEW`。已入账但赠送积分被拒绝的订单按原外部编号和有效期重发赠送积分：成功返回 HTTP 200，被拒绝返回 HTTP 409 和新的 `bonus_credit_error`，Gateway 无响应时返回 Gateway 错误，可再次重试。`credit_reference_conflict`（付费或赠送积分的外部编号已被不同内容占用）、已登记原路退回或没有待重试入账的订单返回 HTTP 409 `credit_retry_unavailable`，同号冲突需人工核对账本。 |
| `GET /points-summary`                 | 按付款币种汇总已入账订单的实付、已退款、退款中、预收负债和已确认收入，每行带 `payment_minor_digits`，以及赠送积分的发放、剩余、过期、退款收回、其他调减和已消耗。退款中包含 `DEBITING`、`READY` 和 `RESTORING` 状态的退款；已确认收入为实付减已退款、退款中和预收负债。可用 `from`、`to` 限定付款时间。                                                                                                                                                                                                                                                                                                                          |

管理后台的积分订单、商品与定价、销售与预收分别使用 `/points/orders`、`/points/products`、`/points/sales`。订单详情链接为 `/points/orders/:orderId`。订单队列可按 `BONUS_FAILURE`、`PAYMENT_EXCEPTION`、`REFUND_IN_PROGRESS` 筛选；待办数量按订单去重。`HAS_REFUND` 可查到已完成部分或全额退款的主订单。销售报表按付款时间、付款币种及其金额精度汇总，在同一查询中指定 `metric`、`currency`、`digits` 后，`breakdown` 返回对该指标有金额贡献的订单、原币金额和总条数，支持 `limit` 与 `offset` 分页。

客户通过 `GET /api/v1/point-packages` 查询锚定价能将所有允许金额兑换成可入账积分的在售商品，响应包含 `amount_mode`、`payment_minor_digits`、锚定价 `anchor`、赠送积分 `bonus_points_atoms` 和 `bonus_valid_days`，固定金额商品另含付费积分 `points_atoms`，自定义金额商品另含 `min_payment_minor` 与 `max_payment_minor`。订单列举和创建使用 `GET/POST /api/v1/billing-accounts/:id/point-orders`，需要账户 OWNER 或 FINANCE。下单提交新的 UUID `id` 和 `package_id`；自定义金额商品还须提交 `payment_minor`，超出商品区间返回 HTTP 409 `payment_amount_out_of_range`，固定金额商品提交 `payment_minor` 返回 HTTP 400 `validation_error`。重试提交同编号，服务端返回原始报价与当前账务状态，商品、金额或金额字段是否提供与原请求不同返回 HTTP 409 `point_order_conflict`；缺少可用锚定价返回 HTTP 409 `points_anchor_unavailable`。订单返回状态、下单时快照的 `payment_minor_digits`、已退款金额和 `refundable_minor`。所有 `*_minor` 金额均为对应币种最小货币单位的整数字符串。

### 外部收款

收款系统使用管理监听的 `/internal/points-orders/:id` 查询订单，使用独立的 `CONSOLE_POINTS_PAYMENT_TOKEN` 作为 Bearer 凭证。`CONSOLE_POINTS_CHECKOUT_URL` 为客户订单生成含 `order_id` 的支付跳转链接。自助单位为 `POINTS` 时两项都必须配置。平台管理员也可从管理端录入经渠道核实的实付及退款结果。

| 收款系统调用                                         | 契约                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /internal/points-orders/:id/payment`           | 提交全局唯一的 `payment_ref`（格式为 `<渠道标识>:<渠道交易号>`）、原报价的 `payment_currency`、`payment_minor` 字符串和带时区的 `paid_at`。付款保存后返回 HTTP 202，已入账返回 HTTP 200。                                                                                                                                                                                                                                                                                                                       |
| `PUT /internal/points-orders/:id/settlement`         | 提交 `reference`、到账 `currency`、`net_minor`、`fee_minor` 和 `settled_at`。到账币种须在币种目录中，否则返回 HTTP 404 `currency_not_found`；金额以该币种的最小货币单位计，结算记录带登记时的 `minor_digits`。                                                                                                                                                                                                                                                                                                  |
| `POST /internal/points-orders/:id/refunds`           | 提交退款 UUID `id` 和原币退款金额 `refund_minor`，按原订单仍可退回的付费积分校验金额（企业积分账户仅计企业池未分配付费积分，已分配给成员的未消费赠送积分须先收回，否则返回 `409 enterprise_bonus_allocated`）。超过立即可退的 `refundable_minor` 但仍有可归还预扣时，订单保持 `DEBITING` 等待最终扣减。付款超过 7 天返回 `refund_window_closed`，可重试的赠送积分发放成功前返回 `bonus_credit_pending`，退款期限不顺延。见到 `READY` 后按原订单、原支付渠道发起外部退款，渠道退款请求使用退款 UUID 作为幂等键。 |
| `PUT /internal/points-orders/:id/refunds/:refundId`  | 确认渠道退款时提交 `action: REFUND`、唯一的 `provider_ref`（格式同 `payment_ref`，渠道标识为实际执行退款的一方）、`payment_currency`、`refund_minor` 和 `refunded_at`。渠道确认退款失败时提交 `action: CANCEL` 和 `provider_ref`。渠道结果未知时保留积分锁定。                                                                                                                                                                                                                                                  |
| `POST /internal/points-orders/:id/uncredited-refund` | 可退款的 `PAYMENT_REVIEW` 订单须先提交原 `payment_ref` 并取得 Gateway 禁止入账的授权。根据返回的 `id` 设置渠道退款幂等键，并使用原币种和授权金额发起原路退款。                                                                                                                                                                                                                                                                                                                                                  |
| `PUT /internal/points-orders/:id/uncredited-refund`  | 对已存档的异常收款凭据、或已取得授权的 `PAYMENT_REVIEW` 付款，核实原路退回后提交 `payment_ref`、`provider_ref`、`payment_currency`、`refund_minor` 和 `refunded_at`。                                                                                                                                                                                                                                                                                                                                           |
| `GET /internal/points-refunds/ready`                 | 待执行退款队列，只列 `READY` 退款，按申请时间排序，可用 `channel` 按原付款渠道筛选，`limit` 默认 100、最大 500，配合 `offset` 翻页。每项含退款 `id`、`order_id`、原付款 `channel` 与 `payment_ref`、`payment_currency`、`payment_minor_digits`、订单实付 `payment_minor`、`paid_at`、`refund_minor` 和 `created_at`。                                                                                                                                                                                           |
| `GET /internal/points-statement`                     | 收付流水，按渠道上报的时间列出 `[from, to)` 内的记录，时间段不超过 31 天，可用 `channel` 筛选，分页同上。每项含 `kind`（`PAYMENT` 或 `REFUND`）、`source`、`channel`、`reference`、`order_id`、`payment_ref`、`currency`、`minor_digits`、`amount_minor` 和 `occurred_at`。                                                                                                                                                                                                                                     |

`payment_ref`、`provider_ref` 的渠道标识以小写字母开头，由小写字母、数字、`_` 和 `-` 组成，最长 32 个字符，冒号后为不含空白的渠道交易号，整体不超过 200 个字符，格式不符返回 HTTP 400 `validation_error`。

收付流水的 `source` 标识流水类型。`ORDER_PAYMENT` 为订单接受的付款，`EXCEPTION_PAYMENT` 为存档的异常收款，`POINTS_REFUND` 为已确认的积分退款，`UNCREDITED_REFUND` 为异常收款或未入账付款的原路退回。付款按 `payment_ref` 的渠道归属，退款按 `provider_ref` 的渠道归属。付款登记时保存 `minor_digits`，原路退回复用同一精度。订单付款沿用报价时的精度。历史异常收款只在付款币种与原订单一致时从订单恢复精度。精度未知时返回 `null`，金额按整数最小单位显示。

退款响应的 `points_atoms` 为本次退款报价需要锁定的付费积分，`bonus_points_atoms` 为账本确认的赠送积分扣减。累计舍入已为本次退款提供足够覆盖时，相应扣减可以为 `"0"`。`refundable_minor` 包含此类仍可退金额。企业订单的可退金额同时受未分配付费积分和可收回赠送积分约束。仍分配给成员的赠送积分降低当前上限时，订单附带 `refund_limit_reason: "enterprise_bonus_allocated"`。渠道仍以现金金额和 `READY` 状态为准。

接入新渠道由收款系统完成：收银页查询订单并按订单金额、位数和 `expires_at` 创建渠道支付；渠道通知后上报付款；轮询待执行退款队列，以退款 UUID 为幂等键原路退款并登记结果；每日用收付流水与渠道账单核对，渠道有而 Console 缺的付款按付款接口补报，Console 没有记录的渠道退款转人工核对，不得再经退款队列执行。

付款上报的 HTTP 409 按错误码处理：

| 错误码                                                                         | 凭据   | 收款系统处理                                                         |
| ------------------------------------------------------------------------------ | ------ | -------------------------------------------------------------------- |
| `payment_amount_mismatch`、`payment_outside_quote_window`、`payment_duplicate` | 已保存 | 订单详情的 `payment_exceptions` 列出该交易号，核实后原路退回并登记。 |
| `payment_receipt_conflict`                                                     | 未保存 | 该交易号已登记为本订单付款，按已登记内容核对，不退款。               |
| `payment_reference_conflict`                                                   | 未保存 | 交易号属于其他订单或异常凭据，按交易号排查。                         |
| `payment_time_in_future`                                                       | 未保存 | 付款时间晚于当前时间 5 分钟以上，校准时间后重报。                    |

收款方须在支付渠道限制报价有效期，只上报已捕获的交易。Gateway 明确拒绝发放时订单进入 `PAYMENT_REVIEW` 并暂停自动发放，详情中的 `credit_hold_reason` 为 `credit_reference_conflict` 时 Gateway 已有同号发放记录，不能直接退款。HTTP 202 且状态仍为 `PAID` 时，先查询订单入账状态，避免在响应丢失时重复退款。

上线顺序见 [ADR 0016 发布](decisions/0016-service-points-billing.md#发布)。

客户注册需要绑定邮箱的短期令牌。所有 Console 副本通过 `CONSOLE_REGISTRATION_SIGNING_SECRET` 配置同一个 32 字节十六进制随机密钥。平台管理员核实邮箱归属后，在管理监听调用 `POST /admin/v1/auth/registration-token`，传入 `email`，并通过已核实的渠道交付响应中的 `registration_token`。客户在 `POST /api/v1/auth/register` 中提交该令牌和同一邮箱。令牌有效期为 15 分钟。缺少配置或有效令牌时注册拒绝，已有账号登录和刷新无需注册令牌。

每个 Console 实例为客户侧和管理侧各保留两个密码计算名额，合计最多四个。未获授权的注册在数据库查询与密码计算前接受独立来源限流。

组织开发者可创建、修改和轮换本人持有的 INVOKER 或 VIEWER 密钥，其他限制仍按账单账户策略执行。管理员应在成员降级时按组织策略审查此前签发的凭据。告警规则和投递历史的客户响应仅返回投递状态及 `webhookConfigured`，回调地址作为写入字段提供。

`GET /admin/v1/upstream-accounts` 为当前页最多 200 个账户向 Gateway 批量读取状态和余额。`balances: []` 表示该账户在 Gateway 尚无已入账币种。网关中没有该账户或余额读取失败时，列表省略该字段，账户状态仍可单独读取。`GET /admin/v1/upstream-accounts/:id/balances` 返回该账户的全部已入账币种，未知账户返回 404。两处余额条目均有 `currency`、18 位小数的 `balance_decimal`、`reserved_decimal` 和 `spent_decimal`，以及对应的整数字符串 `*_atoms` 与 `scale`。已有的 `/balance?currency=...` 可查询单币种，未入账的币种返回零。管理前端按是否有消费或预占排列币种，多个同优先级币种需明确选择充值或调账币种。

账户和渠道以账户 ID 关联，列表可按账户名称、UUID 或末八位搜索。账户名称以 Gateway 的确认结果为准。修改名称时提交 `name`，修改状态时提交 `state`，并可用 `expected_state` 防止覆盖期间发生的状态变化。名称变更在 Gateway 确认后显示。

列表的 `channel_count` 和 `enabled_channel_count` 来自 Console 保存的渠道配置。管理端按币种展示本地可用资金（账面余额减去预占）。`GET /admin/v1/upstream-accounts/:id/provider-balance?channel_id=…` 按绑定渠道的配置读取上游余额，在账户详情保留原单位和采集时间。

管理端的「接入上游」依次创建账户、配置渠道、测试并启用。新账户没有渠道时显示「待配置」。接入流程创建的渠道以停用状态保存，显示「待验证」。实时测试通过后，当前配置显示「待启用」。修改配置后需要重新验证，其他渠道可按原有流程管理。充值登记从账户详情的「本地资金」进入。

新建渠道的状态为 `DRAFT`。`POST /admin/v1/channels/:id/test` 只为当前连接版本记录通过验证的服务响应。模型列表应返回带标识的模型条目，对话探测应返回对应协议的有效结果。没有模型列表或对话接口的渠道可用 `probe_mode: "balance"` 验证已配置且使用渠道凭据的余额接口。启用通过 `PATCH /admin/v1/channels/:id` 单独提交 `state: "ACTIVE"` 和当前 `expected_connection_revision`。连接信息变化后需要重新验证。账户列表显示「待配置」「待验证」「待启用」或「全部暂停」。

新建渠道必须提交已发布且启用的 `adapter_version_id`。已有渠道通过「插件发布」切换适配器。请求预览和实时连接测试读取该绑定版本。

在账户详情的「账务连接」中绑定渠道，再填写 `balance`。例如，读取同源余额接口返回的额度。

```json
{
  "balance": {
    "path": "/quota",
    "amount_path": "quota.remaining",
    "unit": "credits"
  }
}
```

系统从渠道地址的 HTTPS 源发起 GET 请求，沿 JSON 对象的点分路径读取单个数值或十进制字符串。支持 Bearer、指定请求头和无认证。限定同源访问并拒绝重定向。保存后可从账户详情发起查询。渠道移出原账户后，原账务连接继续接收对应原账户的历史回执，余额观测随当前渠道归属生效。

变更已有渠道的上游来源时，请在同一次管理请求中提供用于新目标的 `api_key`。目录配置变更保留同来源的现有凭据。供应商修订绑定继续通过独立的安全发布流程管理。

渠道列表读取 Console 已提交的绑定和对应渠道版本。正常发布响应即时更新投影，发布响应丢失及存量迁移通过 Outbox 投影补齐。关闭周期拉取时，管理列表仍可获取 Gateway 当前绑定，通过同一版本投影写入后读取。

`GET /admin/v1/channels/health` 返回 Gateway 当前生效目录的配置渠道总数 `total_channels`、路由器观测的熔断/多轨冷却/慢启动/人工覆盖状态 `channels`，以及多节点 Redis 活跃时的节点健康报告 `nodes`。管理侧另提供：

- `GET /admin/v1/channels/health/summary`：按时间窗口（`15m | 1h | 6h | 24h | 7d`）左连接全部配置渠道，汇总实时状态、完成率、10 类渠道异常、P50/P95 首字延迟、吞吐速率、KV 缓存命中率、自动切流统计及集群节点视图。供应商账户的资金冷却在 `supplier_funding_cooldowns` 中按币种展示拒绝下限（原子金额）与过期时间。渠道事件视图包含其当前供应商账户的资金拒绝及充值清除。
- `GET /admin/v1/channels/health/timeseries`：按分钟或小时粒度返回渠道健康时序分桶。
- `GET /admin/v1/channels/health/events`：返回熔断、多轨冷却、主动探测、人工覆盖及补贴预算告警等状态事件流。
- `PUT /admin/v1/channels/:id/runtime-override`：设置渠道运行时覆盖（`NORMAL` / `DRAINED` / `DEWEIGHTED`、`weight_factor`、`expires_at`、`reason`），不改动静态 `channels.enabled`，经配置纪元广播全节点即时生效。
- `POST /admin/v1/channels/:id/test` 支持可选 `probe_mode`（`models` / `chat_minimal`）与 `recover_on_success`（探测成功时将 `OPEN` / 隔离渠道平滑切入慢启动恢复）。
- `GET /admin/v1/request-logs` 对 `operation=gateway_http` 的新记录返回 `diagnostics.gateway_http`。管理端请求列表的「操作」列直接显示 HTTP 方法和脱敏路径，「客户端 IP」列附带由 User-Agent 识别的客户端类型。旧记录缺少该对象时显示「未记录」。客户端类型由调用方自报，仅供定位请求来源。客户侧接口不返回这些诊断字段。
- 对话和文本补全请求结束后，管理端请求日志可通过 `diagnostics.client_parameters` 查看客户端显式传入的调试参数。列表「操作」列优先显示输出上限和流式开关，点击请求 ID 可查看全部已记录参数。账务详情接口 `GET /admin/v1/finance/requests/:requestId` 通过 `diagnostics.request.client_parameters` 返回同一摘要。参数按[固定白名单](inference-errors-and-reconciliation.md)提取，未采集时省略。客户侧请求日志不返回该字段。
- `GET /admin/v1/request-logs` 新增按 `channel_id` 与 `failure_kind` 筛选，便于从渠道健康监控面板一键钻取失败请求。
- `GET /admin/v1/request-logs` 支持用完整的 `user_id` 筛选。筛选在游标分页前执行，个人 Key 按经核实的账户所有者归属，企业 Key 按绑定成员归属。结果中的 `request_user.id` 对应管理端用户详情。

Outbox 推送成功时返回 `ok`、`received` 和 `ingested`，告警结果随后写入告警记录。`CONSOLE_ALERT_EVALUATION_INTERVAL_MS` 控制评估周期，`CONSOLE_ALERT_DELIVERY_INTERVAL_MS` 控制 Webhook 投递周期。关闭 Webhook 投递时，后台仍默认每 5 秒评估一次。

平台可按渠道启用上游用量监控。策略配置、运维告警和人工处置接口见 [ADR 0014](decisions/0014-upstream-usage-monitoring.md#配置和发布)。

构建产物包含 `dist/console-api/main.js` 和 `dist/tools/console-migrate.js`。为 Console 准备独立数据库，配置 `CONSOLE_DATABASE_URL`、Gateway 内部 URL 和服务凭证、`OUTBOX_WEBHOOK_TOKEN`。先执行迁移，再启动 Console。源码运行入口分别为 `bun run console:migrate` 和 `bun run console`。Gateway 对外 URL 通过 `GATEWAY_PUBLIC_URL` 提供给客户端示例。

Console 在注册 `SIGINT` 和 `SIGTERM` 处理器后公布监听端口。收到停机信号后，服务器等待在途请求最多 4 秒，再强制关闭剩余连接，继续回收运行时资源。

Gateway 和 Console 使用同一源码版本或同一批构建产物。先启动 Gateway，再启动 Console。Console 用已有运维凭证读取 Gateway 的 `GET /internal/v1/console-contract`，校验 `console_contract_revision`。发现契约版本不匹配时，Console 启动失败并报告 `gateway_incompatible_api`。两个 Console 监听的 `/readyz` 要求 Console 数据库可写且 Gateway 契约探测成功。暂时无法连接 Gateway 时，进程可以启动并在连接恢复后就绪。变更 Console 依赖的不兼容内网契约时，应在共享定义中递增版本。

Gateway 私网目录使用 `PUT /internal/v1/billing-accounts`。账单、Outbox、内容 Webhook 和 WASM 的输入统一使用 `billing_account_id`。Gateway 的私网鉴权读取 `INTERNAL_AUTH_FILE`，Console 通过操作对应的 `GATEWAY_*_TOKEN` 访问。启用 Trace 时配置 `TRACE_QUEUE_PER_BILLING_ACCOUNT`，异步任务额度使用 `MAX_ACTIVE_ASYNC_TASKS_PER_BILLING_ACCOUNT` 和 `MAX_AUTO_REFUNDS_PER_BILLING_ACCOUNT_24H`。

## 企业工作区

客户监听的 `/` 提供企业申请、工作区切换、成员邀请、积分分配、Key 和用量界面。管理监听的 `/` 提供申请审批、客户建号、邮件激活、企业代开和实付入账。管理员通过现有内网 TLS 或本地隧道访问管理监听。公网 Caddy 仅转发客户页面、固定静态资源、健康检查和 `/api/v1/*`。

- 客户用 `POST /api/v1/enterprise-applications` 提交企业名称、币种和用途。平台通过 `/admin/v1/enterprise-applications/:id/decision` 审批，通过并完成同步后开通企业。客户直接创建组织的旧路由已删除。
- 管理员通过 `POST /admin/v1/users` 直接创建待激活客户账号，通过 `POST /admin/v1/user-invitations` 向新邮箱或待激活客户发送激活邮件。用户设置自己的密码，激活时保留已创建的账号 ID。通过 `POST /admin/v1/enterprise-openings` 可为活跃用户代开，或指定邮箱并等用户激活。对于已激活或已停用账号，平台管理员可通过 `POST /admin/v1/users/:userId/reset-password`（不可重置当前登录管理员自身）或运维命令行 `bun run console:reset-password -- --email <email> --password <password>` 重置密码并立即撤销该用户全部现有登录会话，同时记录审计日志。
- 管理员通过 `GET /admin/v1/users/:userId` 查询账号概览及按组织分组的计费账户和成员资格。个人计费账户的 `wallet.available_atoms` 来自网关钱包。托管企业账户的 `member_quota` 按当前成员资格和计费账户返回可用、已用和累计发放额度，标记 `ASSIGNED`、`UNASSIGNED` 或 `UNAVAILABLE`。没有当前托管成员资格的账户返回 `null`，历史资格的逐笔记录通过计费账户和历史 `member_id` 查询。累计发放包含已收回和已过期的原始发放金额，与分页大小无关。
- 管理员可为 `GET /admin/v1/orgs/:orgId/members` 传入该组织的托管 `billing_account_id`，企业 `OWNER` 与 `FINANCE` 也可为客户侧 `GET /api/v1/orgs/:orgId/members` 传入 `include_quotas=true`（及可选 `billing_account_id`），按所选账户查询当前页成员的额度摘要。可用额度扣除在途预扣并排除已收回和过期金额，已用为账本已消费金额，总额度为该成员资格的累计发放金额。当前页通过一次只读 Gateway 查询取得摘要。
  Gateway 暂不可用或计费币种与 Console 不一致时，响应保留成员列表并标记额度暂不可用。
- 企业 `OWNER` 邀请成员。成员以受邀邮箱登录确认并完成 Gateway 同步后才进入可分配名单。成员邀请有效期 7 天，账号激活邮件 24 小时有效。过期邀请可重发，同一链接只完成一次加入或激活。企业成员接受邀请可重试，响应始终引用原成员资格。邮箱存在有效激活邀请时，从邀请链接激活。
- 成员调整和移除使用 `PATCH/DELETE /api/v1/orgs/:orgId/members/:memberId`。参数取成员列表的 `member_id`，重新加入时产生新值。账号注册和激活分别使用 `/api/v1/auth/register` 和 `/api/v1/auth/user-invitations/accept`。新邮箱代开的激活页面展示指定企业并要求确认所有权。
- 企业钱包由平台实付入账或发放赠额。分配后保留资金批次的模型、操作限制和有效期。企业成员通过 `/api/v1/billing-accounts/:billingAccountId/member-allocations` 查看已分配额度，`OWNER` 或有权限的财务在同一路径创建分配。截止时间使用带时区且整分钟的时间戳，未设置额外截止时间用 `null`。所有绑定到同一成员资格的 Key 共用已分配资金。
- 企业 Key 访问 Gateway 的 `/v1/credits` 时，仅返回绑定成员的可用、预留和已消费额度。查询 `/v1/generation` 或 `/v1/generations/:id` 时仅能读取属于该成员的请求。企业账户汇总仍通过 Console 的财务权限读取。
- 分配或回收的结果无法确认时返回 202、`PENDING_CONFIRMATION` 和操作 ID。可用 `GET .../member-allocation-operations/:operationId` 查询已提交状态和该笔额度的可用金额，也可用原 ID 重试同一意图。门户在当前标签页保留待确认的发放或回收意图，确认完成后，相同输入的新操作使用新 ID。
- 批量分配按成员列出已确认、待确认和失败结果。当前标签页按收件成员集合、金额、截止时间及原因保留操作 ID。同一批重试可改变勾选顺序，关闭重开也会沿用原编号。改变收件成员集合视为新一批。整批确认成功后，重新打开表单可发起新一批相同输入的分配。
- 企业额度搜索由 Console 匹配当前和历史成员，再通过 Gateway 内网 `POST /internal/v1/console/billing-accounts/:billingAccountId/enterprise/allocations/query` 提交成员 ID。Gateway 按只读 `auditor` 权限执行查询，作用域限定在计费账户当前币种钱包并返回 `currency`，对匹配额度统一计数和分页。Console 在检测到 Gateway 与 Console 计费币种不一致时，客户与管理侧额度查询及客户侧企业钱包返回 `503 currency_mismatch`，管理侧钱包省略不匹配的企业汇总字段。企业单笔发放、批量发放和回收均写入 Console 审计日志。
- 个人和各企业的账务按计费账户隔离。企业汇总支持 `/usage/by-member`，按请求对账使用 `/charges/by-request/:requestId`。OWNER 和 FINANCE 可以查询企业账单、资金池批次（`wallet.lots`）与任务列表，消费明细附带归属成员信息并支持按 `member_id` 筛选；其他成员只可查询属于当前资格的记录与本人额度分配。消费明细和消费 CSV 均提供原费用、退款金额和净费用。超出预扣的实际费用不增加成员实扣额，平台可查询 `GET /admin/v1/finance/enterprise-overruns`。
- 存量企业先由平台暂停并确认 Gateway 状态，再调用 `POST /admin/v1/enterprise-migrations/:orgId`。迁移保留原钱包，旧 Key 撤销。迁移为 `READY` 后可恢复企业，按成员分配额度并签发替代 Key。具体顺序见[方案与发布步骤](console-enterprise-organizations.md)。

邮件配置使用 `CONSOLE_PUBLIC_URL`、`CONSOLE_MAIL_URL`、`CONSOLE_MAIL_TOKEN`、`CONSOLE_MAIL_FROM` 和 `CONSOLE_MAIL_ENCRYPTION_KEY`。前两个 URL 使用 HTTPS，公网 URL 为客户监听的公网 origin。发送端需接受带 Bearer 认证、`Idempotency-Key` 和 JSON `from`、`to`、`subject`、`text` 的 POST，并以 2xx 确认受理。用独立的 32 字节十六进制密钥加密待投递内容。所有 Console 副本共享相同邮件配置。部署前分别迁移 Gateway 与 Console 数据库并应用两份角色授权脚本，待 Gateway 服务节点全数升级后再开始存量企业迁移。

## 模型市场能力

积分账户在 `GET /api/v1/models` 和 `GET /api/v1/models/:name` 读取 `pricing`，详情的 `pricing_by_operation` 按操作区分报价。Gateway 的 `POST /internal/v1/pricing/point-quotes` 在客户价中计入生效的账户调整、倍率和汇率。固定价格由内部的 `rates` 映射为 `effective_rates`。分档报价的这两个字段均为空对象，另用 `tiered_rates` 表示，每档的 `rates` 都已包含继承的维度。

- `kind=context` 按 `driver` 所列用量之和选择 `min_driver` 不超过总量的最高档，整次请求使用该档费率。12 小时缓存写入已计入写入总量，选档时不重复相加。
- `kind=image_size` 按 `tiers[].size` 选择 1K、2K 或 4K。以像素指定尺寸时，最长边超过 1536 像素进入 2K，超过 3072 像素进入 4K。

同一操作的可用渠道报价有差异，或计费依赖其他请求属性、累进规则、取整步长或最低和最高收费时，市场不提供估价。实际费用以结算为准。

`GET /api/v1/models` 使用 `capability` 筛选模型能力，接受 `text`、`image`、`audio`、`video`、`music`、`embedding`、`rerank`、`moderation`、`files` 和 `batches`。列表和详情只展示已有生效部署承接的 `operations`，并从中派生去重后的 `capabilities`。管理端创建和发布模型时配置 `operations`，市场能力由系统生成。使用 `operation` 可筛选具体 API 入口。

`POST /admin/v1/models` 创建模型，模型名已存在时返回 409。编辑使用 `PATCH /admin/v1/models/:name`，路径中的模型名采用 URL 编码，模型不存在时返回 404。请求只填写要编辑的字段。展示价通过 `market_price_version_id` 绑定客户价格版本，传 `null` 清除展示价。待 Gateway 确认的编辑保存在一份配置草稿中，市场读取最近一次已确认的资料、操作和展示价。

## 模型主备路由发布

平台管理员通过管理监听编辑已有模型的两条路由。路径中的模型名采用 URL 编码。

| 方法和路径                                                 | 行为                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /admin/v1/models/:model/routing`                      | 返回 Gateway 当前目录纪元，以及模型路由的标识、价卡、权重、优先级和来源版本  |
| `POST /admin/v1/models/:model/route-releases/validate`     | 按当前纪元和目标版本检查整组改动，返回前后值。预检不修改路由                 |
| `POST /admin/v1/models/:model/route-releases`              | 原子发布两条路由的权重和优先级，同一请求 ID 及同一意图可以重放               |
| `GET /admin/v1/models/:model/route-releases/:id`           | 查询提交和节点应用，回读后同步可匹配的 Console 路由投影。待提交时返回 202    |
| `POST /admin/v1/models/:model/route-releases/:id/rollback` | 用新的 ID 和当前 `expected_epoch` 发布原前值。目标版本或绑定已变化时返回 409 |

管理端通过 `GET /admin/v1/sync/catalog` 对照 Gateway 与 Console 的渠道和路由数量，通过 `GET /admin/v1/sync/organizations` 查询待同步组织数。编辑路由时，`PATCH /admin/v1/routes/:id` 可携带列表返回的 `desiredRevision` 作为 `expected_revision`。版本发生变化时返回 HTTP 409，需刷新后重新编辑。通过 Gateway 直接修改历史路由时，省略版本号的配置变更也会推进路由版本。

设置路由范围使用 `operation_allowlist`。新建时省略或设置为 `null` 会继承模型开放的 API。编辑时省略字段会保留现有范围，传 `null` 切回继承。显式数组必须是模型操作的非空子集，且各项唯一。启用或改变路由的承接范围时，继承和显式两种模式都检查适配器。普通编辑要保留既有操作的有效承接路径。紧急停用通过暂停渠道或账户处理。管理列表返回 `operationAllowlist` 和派生的 `effectiveOperations`，内部路由视图使用 `operation_allowlist` 和 `effective_operations`。

模型接入可为每条部署配置 `operation_allowlist`。各部署合计须覆盖模型开放的全部 API，并通过适配器检查。已配置运行路由的模型扩大操作范围时，Gateway 会核对继承路由是否支持新增操作，以及新增操作是否有有效部署。缩减操作范围前，要先更新仍引用待移除操作的白名单。

路由的 `retry_policy.first_content_timeout_ms` 控制单次尝试等待首内容的时间，允许 100–1,800,000 毫秒。未设置时采用渠道默认值和平台默认值。管理端和 Gateway 同时校验重试策略。

预检和发布请求包含调用方生成的 UUID `id`、来自模型路由视图的 `expected_epoch`，以及两条 `targets`。目标各包含 `route_id`、`expected_revision`、`priority`、`weight`。路由版本来自视图的 `source_revision`。两条路由须支持相同操作，并与受影响操作的其他启用路由共用客户价卡和相同的启用内容插件配置，包括绑定顺序和优先级。内容插件可以改变按字符计费的输入或拦截后的收费结果。若客户定价依赖所涉及的渠道或上游账户，发布会被拒绝。配置资格检查涵盖启用状态、插件绑定和上游账户，实际请求仍受实时健康、限额和资金检查约束。

Gateway 在一个事务写入两条路由、发布记录和一个新纪元。返回的 `config_epoch` 为提交证明，`nodes[].status` 分别报告 `APPLIED`、`PENDING`、`SUPERSEDED`、`OFFLINE`。Console 会持久化请求意图并在单独的后台任务重放待处理请求。响应不明时，可用同一 ID 查询或原样重试。在 Console 等待确认时，对目标路由的单项编辑返回 409。已发布的路由仍可做单项编辑，Gateway 要求这些写入带上当前已确认版本。

Console 管理的路由通过 Console 发布。若已从 Gateway 私网提交，平台管理员可按发布顺序在 Console 查询对应发布 ID。两条本地路由都仍基于发布前的已同步版本时，查询会一起更新投影视图，外部发布只修改权重和优先级。若模板费率与发布争用同一版本，Console 用已确认的发布版本重试费率；若发布读取到费率已提交，则用发布记录中的不可变价卡 ID 确认该次费率写入。Gateway 私网使用对应的 `/internal/v1/models/:model/...` 路径和 `catalog` 角色。 [私网契约](../api-contracts.md#管理面)

## 新模型上架与价格预览

| 方法和路径                                   | 行为                                                             |
| -------------------------------------------- | ---------------------------------------------------------------- |
| `GET /admin/v1/models/onboarding`            | 读取当前目录纪元                                                 |
| `POST /admin/v1/models/onboarding/validate`  | 预检整组模型、渠道和价格版本引用                                 |
| `POST /admin/v1/models/onboarding/preview`   | 试算草稿中指定部署的收费、供应商成本、预扣和毛利                 |
| `POST /admin/v1/models/onboarding`           | 保存发布意图并提交模型和所有部署                                 |
| `GET /admin/v1/models/:model/onboarding/:id` | 查询提交、节点确认、当前配置和 Console 投影。模型名使用 URL 编码 |

发布请求包含 UUID `id`、`expected_epoch`、`model`、`billing_price_id` 和 `deployments`。模型包含名称、展示名、操作集和可选的展示及路由设置。每项部署包含 UUID `id`、`channel_id`、`upstream_model`、`cost_version_id`，以及可选的 `priority`、`weight` 和 `operation_allowlist`。部署合计覆盖模型开放的操作，同一发布使用统一客户价卡，供应商价卡可以不同。渠道须已同步，预检检查启用的账号和适配器。视频部署须使用可以按任务 ID 查询状态的声明式适配器。Multipart 部署按实际出站规则解析端点。已有模型依旧通过普通编辑或主备发布管理。

价格预览的请求体包含 `release` 和 `quote`。报价指定待发布的 `route_id`、`operation` 和 `currency`，并可输入 `billing_account_id`、`usage`、`rated_at`、`estimated_input_tokens` 和 `output_bound`。账户报价使用账户币种。Gateway 按样例上下文应用费率、账户覆盖、定价规则和 FX，金额以 atoms 返回。市场详情展示所绑定客户价卡的基础费率。指定获授权的账务账户时，列表和详情还返回账户覆盖后的币种与费率。最优先的精确价卡币种不适用时，使用基础价，较低优先级的通配折扣被遮蔽。正式结算使用实际计量与当时有效的价格规则，预检和试算没有供应商出站调用。

Gateway 在一个事务写入模型、全部部署、发布记录和目录纪元。节点从同一快照读取模型与部署。Console 读取不可变客户价卡后再次核对 Gateway 当前配置和节点状态。只有配置仍可用，且发布时在线的节点已应用、已推进或离线时，才一起确认草稿并公开市场信息。首次可见前，单项模型和路由写入返回 409。

发布或回读返回 200 时，Console 投影已提交。202 表示发布意图尚待 Gateway 提交或确认。Gateway 已提交时，响应带 `config_epoch`、`customer_price_id`、`nodes` 和 `current_configuration`。若最新快照已偏离发布配置，显示 `CHANGED` 及 `observed_revisions`，市场草稿继续隐藏。目录操作人员可按观测版本在 Gateway 修复绑定，补偿将在原发布已提交且配置恢复后继续投影。若 Gateway 明确拒绝且没有提交，Console 清理草稿，原 ID 仍可查询拒绝原因。

`GET /api/v1/models/:name/endpoints` 按 Console 的模型可见性授权，返回 Gateway 当前快照中的路由、渠道与基础客户费率。路由编辑等待同步或同步失败时，端点仍反映 Gateway 实际用于推理的配置。

连接中断可按原 ID 查询或提交相同请求。需要改动意图时使用新的 ID 和最新纪元。上线后的停用走现有模型接口。已发布的模型及部署要求 Gateway 单项写入携带已接受的来源版本，Console 自动提供此值。前一次单项编辑的提交结果不明时，Console 先确认该版本，再保存和同步后续编辑。编辑模型时省略市场价格字段会沿用已发布的展示费率和币种。

## 币种管理

平台管理员可在「供给与模型 → 定价 → 币种管理」维护 Console 的币种目录。每条记录包含唯一且不可编辑的 `code`（3–8 位大写英文字母）、`name`（1–80 字符）、可空的 `symbol`（最多 16 字符）和最小货币单位位数 `minor_digits`（0–4，如 CNY 为 2、JPY 为 0）。`minor_digits` 用于积分收款的 `*_minor` 金额。列表按代码升序排列。迁移预置现有汇率表单默认使用的 `USD` 和 `CNY`，两者位数为 2；积分收款迁移把已有目录记录的位数设为 2，其他位数的币种须在被积分商品引用前改正。

| 方法和路径                          | 行为                                                                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /admin/v1/currencies`          | 返回 `{ items }`                                                                                                                                                                                             |
| `POST /admin/v1/currencies`         | 提交 `code`、`name`、`minor_digits` 和可选的 `symbol`，返回 201 和新记录。代码重复时返回 409 `currency_exists`                                                                                               |
| `PUT /admin/v1/currencies/:code`    | 提交 `name`、`minor_digits` 和可选的 `symbol`，返回更新后的记录。省略 `symbol` 或传 `null` 时清除符号。代码不存在时返回 404 `currency_not_found`；已被积分商品引用的币种修改位数时返回 409 `currency_in_use` |
| `DELETE /admin/v1/currencies/:code` | 删除目录记录，返回 204。代码不存在时返回 404 `currency_not_found`，已被积分商品引用时返回 409 `currency_in_use`                                                                                              |

币种管理单独展示系统内置积分 POINTS，并链接到「商品与定价」中的兑换锚定价。法币的编辑和删除操作只作用于法币目录。

每次写入和对应的审计日志在同一个 Console 数据库事务提交。管理后台的币种选择器支持按代码和名称搜索，值由选择列表确定。币种目录提供通用选项，已经关联到当前账户或配置的历史币种可在对应场景继续使用。币种管理页面通过录入新代码扩充目录。钱包、价卡、账单和历史汇率按各自保存的代码读取，账务金额使用 18 位原子精度。

## 计价模板

`POST /admin/v1/pricing-templates` 创建价卡时，`pricing_spec` 以 JSON 对象提交。上下文分档使用 `cliff`，图片尺寸分档使用 `matrix` 中的 `match.image_size_tier`。创建成功返回 201，响应中的 `pricingSpec` 为已保存的规则，`currentPriceVersionId` 指向网关发布的价格版本。空的 `matrix` 数组会返回 400，修正规则后可用同一模板名重试。

`PATCH /admin/v1/pricing-templates/:id` 省略 `pricing_spec` 会保留原规则，显式传入 `null` 会清除规则。已发布版本保持不变，可用 `GET /admin/v1/pricing-templates/versions/:id` 按版本 ID 查看当时的费率和 `pricing_spec`。

## 汇率与价格倍率

汇率通过一个数字字段填写，表示一单位基础币种可兑换的目标币种数量。例如 `USD → CNY` 的汇率为 `6.67` 时，1 USD 可兑换 6.67 CNY。反向汇率可用精确分数 `100/667` 填写。

管理后台的 `GET /admin/v1/fx-rates` 仅返回法币对。`GET /admin/v1/finance/point-anchors` 提供付款币种兑换 POINTS 的版本。两个管理列表都包含历史和预约，页面默认按币种对显示当前有效且生效时间最新的一条。生效区间左闭右开，临时版本到期后重新按同一规则选价。立即保存与当前比例和到期时间相同的版本返回 409 `fx_rate_unchanged`。

`POST /admin/v1/fx-rates/:id/cancel` 和 `POST /admin/v1/finance/point-anchors/:id/cancel` 分别撤销各自的待生效版本。数据库在撤销时校验生效边界。重复撤销同一预约返回原记录，已生效的版本返回 409。历史中保留 `cancelled_at`，撤销后可重新预约同一时间。订单继续使用下单时保存的兑换价。

客户专属价和调价规则通过一个百分比字段填写倍率。倍率 `90%` 表示按原价的 90% 计费，`100/3` 表示按原价的三分之一计费。提交时按精确整数比换算，继续使用现有 API 契约。历史比例无法写成有限小数时标记为约值。编辑倍率时保留显示的百分比会继续提交原比例。

## 渠道连通性探测

管理端 `POST /admin/v1/channels/:id/test` 的实时探测在省略 `upstream_model` 时请求上游模型列表。使用官方 DeepSeek Anthropic Base URL 的渠道通过 `GET https://api.deepseek.com/models` 探测，凭据使用 Bearer 头。模型列表返回 `404` 或 `405` 时，`probe.reachable` 为 `true`，`probe.ok` 和汇总 `ok` 为 `false`，渠道页显示「上游可达」。传入 `upstream_model` 时，支持对话探测的渠道使用配置的推理端点。

## 上游对账回调

在「上游账户 → 账户详情 → 账务连接」中选择渠道，再填写该上游实际提供的接口。保存会发布不可变配置版本。查询余额时，设置请求路径、余额字段、单位和认证方式。直接回执使用 `webhook` 配置。仅有事件通知时，选择 `delivery: notification`，并在同一连接设置相同币种的 `poll`。仅能查单时，可单独设置 `poll`。

签名回执调用 Console 客户入口 `POST /api/v1/integrations/upstream-reconciliation/:source`，`:source` 是账务连接标识。默认头为 `X-Webhook-Signature` 和 `X-Webhook-Timestamp`。使用 HMAC-SHA256 签名，消息依次为 Unix 秒时间戳、一个点和原始请求正文，默认摘要编码为十六进制。可配置两个头名、签名前缀和 Base64 编码。允许五分钟时钟偏差，正文最多 64 KiB。金额采用字符串，可设 `cost_format: decimal` 或 `atoms`。

例如，连接标识为 `supplier-a`，凭据标识为 `INVOICES`，其签名密钥由 Console 环境变量 `SUPPLIER_WEBHOOK_SECRET_8_INVOICES_SUPPLIER_DA` 提供。密钥至少 32 个可见 ASCII 字符。变量名先写凭据标识长度，再写凭据标识和编码后的连接标识。连接标识转为大写后，将下划线映射为 `_U`，连字符映射为 `_D`。轮询使用只读 Bearer 凭据 `SUPPLIER_POLL_TOKEN_<credential>_<scope>`。其中 `scope` 取渠道 UUID、换行及规范化查询地址 origin 的 SHA-256 十六进制前 24 位，再转成大写。凭据由部署环境提供。

首次提交返回 202，表示回执已持久化。相同内容在待匹配或已匹配时重投返回 200。有内容冲突或已进入复核时返回 409，签名无效返回 401。直接回执提交有确认金额的终态。轮询可单独映射未执行终态。通知只决定查询优先顺序，费用取查询返回的确认结果。

Worker 按账户、渠道、币种和上游请求 ID 唯一匹配。已知歧义不自动入账。未匹配记录会重试，七天后仍未匹配则进入复核。同凭证不同内容会停止关联的待处理入账，已完成的历史入账保留原结果。在账户详情展开「查看待复核回执」可核对凭证号、上游请求 ID、申报金额和原因。管理接口为 `GET /admin/v1/upstream-accounts/:id/accounting-connections/:source/review`，返回 `items` 和 `next_offset`。

在发布前可以用 `POST /admin/v1/upstream-accounts/:id/accounting-connections/:source/test` 检查配置。检查按已选方式验证余额、回执样本或只读查询。填写原始回执正文和签名头可验证签名。实时查单测试所使用的只读凭据需要同时部署到 Gateway 和 Worker。测试不启用连接，也不写入回执或账本。

Worker 独立调度外部查询与本地回执入账。对同类任务按应查时间排序，逐单查询可在 `WORKER_RECONCILIATION_BATCH` 预算内继续查同一来源的其他待查单。整数型供应商请求 ID 按原始 JSON 数字字面量匹配。轮询提供逐单查询和账单批量补拉两种方式。批量补拉用 `poll.page.items_path` 指定记录列表。可用 `poll.page.filter` 按字段与值筛选消费记录。接口提供游标时，同时映射 `next_cursor_path` 和 `cursor_parameter`。每页最多 1000 条和 1 MiB，Worker 在整页持久化后推进游标。没有游标的接口只能补拉该接口持续保留且返回的记录。通知后取证使用按请求 ID 查单。平台保存每个连接版本的检查结果、游标及回执处理进度。

自动匹配要求上游在账户和渠道范围内提供稳定、唯一的供应商请求 ID，并支持逐笔确认。汇总额度保留原始单位，账户页区分最后成功观测、数据过期和最近一次失败。中转站如果以整数额度给出逐笔费用，可使用 `scaled_integer` 和 `cost_divisor` 按双方确认的原币种比例精确转换。先用实际请求核对响应标识与账单中的请求 ID。只提供账单导出的上游可按结算币种导入 CSV，字段为 `provider_request_id`、`evidence_ref` 和 `amount`。

`GET /admin/v1/finance/reconciliation/cases` 的 `review` 筛选和 `counts.review` 同时纳入凭证复核、交付复核、已达 15 分钟的待对账。每项返回 `delivery_review` 和 `overdue`，请求详情的预扣对象使用 `deliveryReview`。概览沿用 `receipt_reviews_pending` 返回这一分类的请求数。`POST /admin/v1/finance/requests/:requestId/resolve` 接受 `OPEN_REVIEW` 登记已扣款请求的客户侧交付证据。`reason` 填证据摘要。仅适用于未复核的非视频、非策略阻断账单，相同操作者和证据重试返回原结果，不能改写证据或重新开启已结束的复核。`deliveryReview.report` 保存 `actor`、`reason` 和 `reported_at`。已扣款交付复核接受 `CONFIRM_CHARGE` 和 `REFUND_REMAINDER`，只传 `action` 和 `reason`。未扣款的 `RELEASE`、`SETTLE` 及[交付复核流程](inference-errors-and-reconciliation.md#待对账怎么处理)由账本校验。

财务人员可在账户详情重试已过期的匹配、核对并关联实际请求与尝试，或归档回执。关联冲突时显式选择采用的证据。处置绑定回执版本并记录操作者、原因和当时的冲突内容。已处置的相同证据重投可幂等处理，后续新冲突仍进入复核。归档不产生扣款。

## 部署与验收

| 组件       | 运行方式                                                                                                                                                                                                                                                                                                             |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console    | [Systemd 实例](../infra/console-api@.service) 使用独立 `llm-console` 用户。为每个副本分配端口并从 [环境模板](../infra/console.example.env) 创建权限为 `0600` 的实例配置。或者使用 [Compose](../infra/console.compose.yml)，提供容器可达的 PostgreSQL 写入地址和 Gateway 内部 URL，端口发布在宿主回环。               |
| 公网入口   | 在已有 TLS 入口顶层导入 [Console Caddy 站点](../infra/console.Caddyfile)，配置 `CONSOLE_PUBLIC_HOST`，并为 `CONSOLE_CLIENT_UPSTREAMS` 指定 Console 客户监听地址，多个地址用空格分隔。验证完整 Caddy 配置后重载。管理员通过内网 TLS 或 SSH 隧道访问管理监听。                                                         |
| PostgreSQL | Console 独立数据库使用迁移账号和运行账号。先用迁移账号初始化 schema，再由 DBA 在该数据库执行 [Console 角色配置](../infra/postgres/console-roles.sql)，将 `stg_console` 授予专用登录。运行账号通过 `CONSOLE_DATABASE_URL` 连接。Gateway 初始化后，用 [Gateway 角色配置](../infra/postgres/roles.sql) 更新准入表权限。 |
| Outbox     | [环境模板](../infra/console.example.env) 采用拉取。所有 Console 副本使用同一个 `OUTBOX_CONSUMER_NAME`，Gateway 的 `events` 凭证允许这个消费者名。采用推送时，将 Worker 的 `BUSINESS_WEBHOOK_URL` 指向管理监听的 `/internal/outbox/events`，令 `BUSINESS_WEBHOOK_TOKEN` 与 `OUTBOX_WEBHOOK_TOKEN` 一致。              |

1. 在目标 OS 和架构的构建环境执行 `bun run verify`。保留 `dist/manifest.json`、对应工件和验收结果。服务器使用已验证的工件和相同 Bun 版本。Linux Gateway 工件需要目标平台的原生 Wasmtime 库。
2. 为 Gateway 和 Console 分别创建空数据库，由各自的迁移登录担任数据库所有者。使用各自的迁移登录运行 `dist/tools/migrate.js` 和 `dist/tools/console-migrate.js`，再应用两库角色授权。Console 使用 `CONSOLE_MIGRATION_DATABASE_URL` 指定初始化连接。使用 Compose 时执行 `docker compose -f infra/console.compose.yml run --rm console-migrate`，随后执行 `docker compose -f infra/console.compose.yml up -d console-api`。Compose 使用 `CONSOLE_ENV_FILE` 加载受保护的运行配置。
3. 在推理入口开放前启动 Gateway、Worker 和 Console。创建个人账户并审批开通企业，分别签发 Key 并验证钱包扣费。确认组织准入同步的 `pending` 为 `0`，并检查所有节点连向已验收的新库。

## 开发者门户与运营对标扩展

- **独立开发者门户（`apps/front-client`）**：默认开发端口 `5174`（代理 `/api/` 至 Console 客户监听 `8092`，`/v1/` 与 `/v1beta/` 至 Gateway `8080`），覆盖 `/api/v1/*` 客户接口（由 `tests/unit/client-api-coverage.test.ts` 校验）。
- **新增客户侧接口**：`GET /api/v1/meta`、`PATCH /api/v1/auth/me`、`GET/DELETE /api/v1/auth/sessions`、`GET /api/v1/billing-accounts/:id/request-logs`、`GET /api/v1/orgs/:orgId/audit-logs`、`PATCH/POST .../alerts/:ruleId(/test)`、`GET/PUT .../preferences`、`GET/PUT /api/v1/orgs/:orgId/billing-profile`、`GET .../export`（CSV 导出）、`GET /api/v1/models/:name/endpoints` 以及 `POST .../playground/invoke`（支持四协议流式代理、多模态调用与会话临时凭证自动签发）。
- Playground 自动签发的 Key 使用计费账户的开发者 Key 数量与消费上限。临时 Key 30 分钟到期，可从计费账户的 Key 列表吊销。已到期的 Key 不计入活动上限。
- **新增管理侧接口（`routes/admin-parity.ts`、`admin-reconciliation.ts`、`admin-finance-export.ts`）**：`GET /admin/v1/gateway/health`、`GET/PUT /admin/v1/pricing-modifiers`、`GET/POST /admin/v1/fx-rates`、`POST /admin/v1/pricing/simulate`、`POST /admin/v1/finance/reconciliation/receipts(/:attemptId/review)`、`GET /admin/v1/finance/statements/suppliers`、`GET /admin/v1/finance/statements/customers`、`GET /admin/v1/finance/export`、`GET /admin/v1/plugin-releases/:releaseId`、`POST /admin/v1/plugins/:pluginId/test`、`GET /admin/v1/orgs(/:orgId)`、`GET /admin/v1/enterprise-openings`、`GET/PATCH/DELETE /admin/v1/api-keys`、`GET /admin/v1/analytics/timeseries`、`POST /admin/v1/channels/:id/test` 与 `POST /admin/v1/playground/completions`。
- **财务对账工作台增强**：`GET /admin/v1/finance/reconciliation/cases` 支持服务端分页（`limit`/`offset`）、分类筛选（`filter=all|unknown|overrun|review|released`）以及按 `billing_account_id`、`account_id`、`channel_id`、`request_id`、`min_age_days` 筛选，并返回上游账户/渠道名称与精确分类计数 `counts`（同时用于 `GET /admin/v1/overview/action-items` 的 `reconciliation_pending`、`supplier_overruns_pending`、`receipt_reviews_pending`）。`GET /admin/v1/finance/statements/suppliers` 与 `GET /admin/v1/finance/statements/customers` 基于复式账本按原币种/计费单位提供期初到期末勾稽对账单；`GET /admin/v1/finance/export` 支持按当前筛选条件流式导出 `charges`、`transactions`、`ledger_entries`、`supplier_statement`、`customer_statement` 与 `enterprise_overruns` 全量 CSV；`GET /admin/v1/finance/enterprise-overruns` 支持 `from`/`to` 筛选并附带归属成员姓名、邮箱与按币种汇总。

开发者门户 Playground 按目录顺序从支持当前操作的模型中选取默认值，清空输入后沿用同一规则。双模型对比优先选择另一个兼容型号。没有兼容项时不自动填入其他协议的型号。手填名称和显式选择仍然有效。界面、预设和调用使用同一基础模型名，调用时再应用路由后缀。

开发者门户与管理端的 Playground 优先使用顶层 `stream` 选择流式或非流式响应。缺省时读取 `body.stream`。Gemini 流式调用转发到 `streamGenerateContent`，普通调用转发到 `generateContent`。Gemini 转发时从原生请求体移除 `stream`。客户端断开连接后，Console 会取消到 Gateway 的转发。开发者门户切换计费账户时清空当前对话和手工输入的密钥。

管理端趋势图按币种分别显示金额，请求数和 Token 可跨币种合计。Token 总数包括非缓存输入、缓存读取、缓存写入和输出，推理 Token 已计入输出。资金流水按业务类型分类，原购买批次的积分退款扣回及撤销恢复均归入 `REFUND`，通常的人工调账归入 `ADJUST`。记录的正负金额和原因反映每笔资金方向。登记对账凭证时，响应中逐项返回 `accepted`、`replayed` 或拒绝原因。界面展示拒绝原因，并保留表单内容供更正。

Playground 仅允许 `OWNER`、`ADMIN` 和 `DEVELOPER` 调用。自动签发的短期密钥遵守常规角色、额度与数量策略，关联当前用户和企业成员，并可在密钥管理界面停用。账户路由与 ZDR 偏好由 `OWNER` 或 `ADMIN` 管理，同步至 Gateway，应用于该账户的推理请求。ZDR 仅允许管理员已核实并在渠道 `routing_policy` 中设置 `zdr: true` 的渠道。

客户请求日志 `GET /api/v1/billing-accounts/:billingAccountId/request-logs` 在有权限且能关联账本时增加 `billing_explanation`。同币种金额均为最小单位的十进制字符串。当前冻结、已释放、原实扣、退款、净扣款分别是 `reserved_atoms`、`released_atoms`、`charged_atoms`、`refunded_atoms`、`net_atoms`。尚未扣款且待核时原实扣和净扣款为 `null`。另有 `hold_state`、`customer_deadline_at`、`delivery`、`review_decision` 和归类后的 `reason`。客户侧不返回供应商成本、回执或操作人。钱包完整视图可在同一快照内拆分资金时返回 `reservation_breakdown`，三个字段为 `executing_atoms`、`pending_atoms` 和 `other_atoms`，合计等于现金和批次的预占。

首次准入因预算失败且完成降额计算的 402 请求，具备账户资金查看权限时可见 `budget_rejection`。其中 `requested_atoms`、`minimum_atoms`、`available_atoms` 是请求时的预扣报价、最低报价及可用额度，输出数量分别为 `requested_output_tokens`、`minimum_output_tokens` 和 `affordable_output_tokens`。按错误码区分钱包、Key 和成员额度。缺少记录时不使用当前余额反推当时的原因。

管理端 `GET /admin/v1/finance/requests/:requestId` 返回与预扣序号对应的 `metering_decisions`。会话结算整单 `POST /admin/v1/finance/requests/:requestId/resolve` 必须传 `operation_id`、`expected_sequence`、`evidence_ref` 和理由。释放须显式选择 `CUSTOMER` 或 `ALL`。原样重放不重复入账，变更内容复用操作 ID 或使用旧序号会被拒绝。单次供应商尝试及超额复核在 `POST /admin/v1/finance/requests/:requestId/attempts/:attemptId/resolve` 同样提交操作 ID、预期序号、凭证和理由，不传整单释放范围。会话结算对账列表的 `metering_sequence` 和请求详情预扣的 `meteringSequence` 表示同一序号。普通订单保持原契约。

客户请求日志在分页前按计费账户筛选，普通企业成员只读取自己的记录。CSV 按导出时的时间上界和最后一条记录的 PostgreSQL 微秒时间、UUID 查找后续记录。扫描经过游标后才提交的较新记录归入下一次导出。消费导出支持 `api_key_id`、`request_id`、`outcome`、`from` 和 `to`，流水导出支持 `kind`、`from` 和 `to`。信用策略的 `expected_version` 过期时返回 `409 credit_policy_version_conflict`。

账户默认排序在请求未指定 `provider.sort` 且模型没有显式路由后缀时生效。Gateway 使用计费账户上已同步的路由偏好，分别匹配账户和请求对每个候选渠道的限制。开发者门户 Playground 的手工 Key 必须属于所选计费账户。配置了 CIDR 白名单的 Key 只能直接调用 Gateway，因为 Playground 代理连接上的地址属于转发服务。Console 转发到 Gateway 的链路须保留 `X-Gateway-Playground-Proxy`。

4. 设置 `CONSOLE_ACCEPTANCE_PUBLIC_URL`、`CONSOLE_ACCEPTANCE_ADMIN_URL` 和短期 `CONSOLE_ACCEPTANCE_ADMIN_TOKEN`，执行 `bun run test:console:deployment` 或 `bun --no-env-file dist/tools/verify-console-deployment.js`。验收使用正式公网 HTTPS 并验证证书，同时检查双监听健康、公网路由白名单、匿名拒绝、组织停用同步和 Gateway 管理连通性。隔离回环实验可显式设置 `CONSOLE_ACCEPTANCE_ALLOW_PUBLIC_LOOPBACK_HTTP=1`。
5. 在隔离预发布环境运行 `bun run test:production`，验证运行账号权限、组织停用、PostgreSQL 主备切换和同集群两库 PITR。启用了 Trace 时，用实际推理请求验证新库能写入和读取 Span，核对 `billing_account_id`。验收失败时保持公开推理入口摘除。在已有环境旁新建库时，历史数据留在原库。目标环境的备份、PITR 和切换参数按实际拓扑验证。

启用 Trace 时，在启动新版 Gateway 前创建新的独立 Trace 数据库。使用具备建表权限的 `TRACE_DATABASE_URL` 执行 `bun --no-env-file dist/tools/trace-db.js migrate`，初始化现行 schema，再为 Gateway 配置指向新库的运行账号。历史 Span 留在原库，新库从切换时开始记录。

Playground 的自动签发凭证有效期为 30 分钟，额度和数量遵循计费账户现行 Key 策略。已应用本地 Playground 租约迁移的库会在整合版迁移时保留现有租约，并将该迁移记录归入 2026120402。多个 Console 副本须为此能力配置相同的 `GATEWAY_SECURITY_TOKEN`。Console 持久化密钥记录和摘要。更换该凭证后，先前签发的 Playground Key 在原有效期内停止自动转发，下一次签发使用新配置。管理员仍可停用或撤销先前签发的 Key。

通过反向代理访问 Console 时，把 Console 实际看到的代理地址写入 `CONSOLE_TRUSTED_PROXY_CIDRS`。宿主机直接运行 Caddy 时通常为回环地址，Compose 下可能为 Docker 网桥地址。验证经代理访问的实际客户端地址被用于登录限流和审计。

在已准备服务账号、工件和 `/etc/super-token-gateway/console-1.env` 的 Linux 主机上，可用以下命令安装和核对第一个 Systemd 实例。

```sh
sudo install -m 0644 infra/console-api@.service /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/console-api@.service
sudo systemctl daemon-reload
sudo systemctl enable --now console-api@1.service
systemctl is-active console-api@1.service
```
