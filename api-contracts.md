# API 契约

Gateway 路由的完整规范由 `bun run openapi` 生成，见 [OpenAPI](docs/openapi.json)。公开推理使用 `/v1` 和 `/v1beta`，Gateway 管理接口 `/internal/v1` 位于独立私网监听。Console 的客户与管理域见 [Console API](docs/console-api.md)。

## 认证与响应

推理使用 `Authorization: Bearer sk_...`；Messages 可用 `x-api-key`，Gemini 可用 `x-goog-api-key`。不把 URL 查询参数中的凭证写入访问日志；当前客户端应使用请求头。管理接口用独立的 Bearer 凭证按角色授权。

推理响应通过 `x-request-id` 标识请求。已有预扣和账单可用该标识查询。响应还携带 `x-trace-id` 和 `traceparent`。网关在选路前检查 `Idempotency-Key` 和当前版本的原始输入指纹。匹配时返回 409 及已有请求的 ID 和状态。不同输入或已保存的旧版摘要占用同一键时返回 `idempotency_conflict`，已有请求和账单继续按请求 ID 查询。响应体不作为幂等回放缓存。含路由扩展、模型后缀或历史裁剪的请求使用 `v2` 原始请求指纹，普通请求沿用 `v1`。过去按裁剪或改写后请求保存的指纹按旧版摘要规则处理。

400 输入无效；401 未认证；402 合资格资金或授信不足、钱包存在未结清欠款（`insufficient_balance`）；403 操作/模型越权或钱包冻结（`wallet_frozen`）；404 自有资源不存在；409 意图/配置冲突；413 字节超限；422 能力不可表达；429 准入超限；502 上游或转换失败；503 依赖、容量或提交不可用；504 超时。

非流式会话推理收到上游 SSE 时返回 HTTP 502 和 `invalid_upstream`，并关闭上游响应体。供应商以 HTTP 200 返回协议错误对象，或 Responses 返回失败、取消、处理中状态时，网关保留待核账预扣并返回 HTTP 502。Responses 的 `incomplete` 是协议终态，携带足够证据时可以结算。网关读取缓冲的上游推理 JSON 时，非法 UTF-8 与畸形 JSON 均返回 HTTP 502 和 `invalid_upstream_json`。两种情况都保留已派发请求的 `UNKNOWN` 预扣待核账，停止自动切换并且不产生客户扣费。

跨协议转换支持将 Responses 返回的 `output_text` 作为下一轮 `input` 中的历史消息回传。`compat` 模式省略 OpenAI 历史文本块里值为 `null` 或对象数组的 `annotations` 和 `logprobs`，并通过 `x-gateway-dropped-fields` 报告。严格模式校验 Responses 助手 `output_text` 中的 URL 引用和概率数组，Chat 文本块上的这两项扩展及无法接受的字段形态返回 `422/conversion_loss`。

输出上界只接受入口协议的原生字段（Chat `max_completion_tokens`/`max_tokens` 二选一，Responses `max_output_tokens`，Messages/Completions `max_tokens`，Gemini `generationConfig.maxOutputTokens`），显式 `null` 视为未提供；多个或非本协议的上界字段返回 400/invalid_request。目标渠道可强制输出上界时，未提供输出上界默认按 `min(max(DEFAULT_OMITTED_MAX_OUTPUT_TOKENS, 显式思考预算+1), model.max_output_tokens)` 计算预扣与出站上界（`DEFAULT_OMITTED_MAX_OUTPUT_TOKENS` 默认 `16384`，设为 `0` 时回退到模型上限）。省略上限时可在模型上限内满足目标渠道的最低有效输出。无法强制封顶的渠道以模型上限预扣。允许换路时，每条渠道按自己的价格和输出要求重新报价。当可用余额、授信余量、API Key 限额或企业分配余额不足以覆盖完整输出上界，但仍满足最小有效输出下限（`MIN_CLAMPED_OUTPUT_TOKENS`，默认 `512`，设为 `0` 时禁用）且目标路由强制执行出站输出上界时，网关会在账本事务内按可用预算原子收缩输出上界与预扣金额，向下游响应返回 `x-gateway-clamped-max-tokens` 响应头；不足最小输出下限时返回 402；错误消息根据零输出报价区分请求基础费用不足和可负担的最大输出 token 数。没有计量维度的服务端托管工具（如 web search、code interpreter、file search、Gemini Google Search/URL Context/Code Execution）在准入前返回 422/unmetered_tool；按白名单放行函数工具及只按 token 计费的客户端执行工具（列表见 ADR 0006），`tools: null` 视为未提供，未列入白名单的新工具类型默认拒绝。见 [ADR 0006](docs/decisions/0006-review-remediation.md)。

## 管理面

路由的 `request_policy.upstream` 可按出站协议配置目标模型的参数白名单、禁止路径、数值范围和允许的字符串值。出站载荷不符合策略时返回 `422/unsupported_capability`。具体配置见[路由设计](routing-and-execution.md)。

管理路由的方法、角色及请求形状见 [OpenAPI](docs/openapi.json)。事件认领返回租约令牌，确认时用该令牌提交已消费序号。签发后的 API Key 只返回一次明文。

`GET /internal/v1/supplier-balances` 由 `auditor` 调用，查询参数 `account_ids` 接收 1 至 200 个逗号分隔的 UUID。每个已存在的账户返回一条记录，包含同一数据库快照中的状态和按币种聚合的余额。重复 ID 只返回一次，未知账户省略，已存在但没有已入账币种的账户返回空余额数组。此读请求遵循管理 GET 的审计规则。目录账户列表继续只返回目录信息。

`PUT /internal/v1/upstream-accounts` 创建时要求 `name`，更新已有账户时可独立提交名称或状态。重试同一已生效的 `source_revision` 时返回当前账户记录。更旧的来源版本返回 `409/stale_revision`。

`GET /internal/v1/upstream-accounts/:accountId/provider-balance?channel_id=…` 由 `ops` 调用。Gateway 校验渠道归属，以当前账户渠道的独立账务连接 `balance` 从同源 HTTPS 路径查询余额。返回 `channel_id`、十进制字符串 `amount`、配置的原始单位 `unit`、采集时间 `observed_at` 和采集使用的渠道配置版本 `config_revision`。余额观测没有账本副作用。渠道不存在或不属于账户返回 404。未配置余额查询、来源不支持或凭证缺失返回 422。供应商拒绝或响应无效返回 502，超时返回 504。

渠道连接探测的成功响应带有测试使用的 `connection_revision` 及配置快照 `config_revision`。Console 启用已验证渠道时，通过 `PUT /internal/v1/channels` 提交 `state: "ACTIVE"`、相同的 `expected_connection_revision` 和本次启用的 `source_revision`。配置变化后返回 `409/channel_verification_required`。已完成的同一启用请求可以重放。

`PUT /internal/v1/channels` 创建渠道时要求 `adapter_version_id`。`GET /internal/v1/channels` 和插件发布的渠道绑定返回同一版本 ID。已有渠道的版本变更通过插件发布提交。客户端路由偏好按渠道名称、渠道 ID 和 `routing_policy.tags` 匹配。模型端点的 `adapter_name` 来自已绑定版本，为空时表示无法读取版本名称。

`POST /internal/v1/reconciliation/supplier-webhook-receipts` 由 `finance` 调用。接收已验证来源、账户、渠道、币种、上游请求 ID、证据编号和已确认的供应商成本。持久化经过当前来源与版本检查的回执，并返回收件结果。Worker 使用账户、渠道、币种和上游请求 ID 唯一匹配待核尝试或已有回执。配置来源必须与事件的账务范围一致。轮询和签名回执走同一自动匹配入口。外部验签、重投和字段映射见 [Console 上游对账回调](docs/console-api.md#上游对账回调)。

`POST /internal/v1/supplier-accounting-preflight` 由 `ops` 调用，检查草稿的额度和只读查询。空账单返回 `no_sample`，已映射的批次返回实际记录数。`POST /internal/v1/supplier-accounting-summaries` 由 `catalog` 按账户批量读取持久化的上游额度和收件进度。正常额度采集保存最后一次成功结果，后续失败另行记录。

`GET /internal/v1/upstream-accounts/:id/accounting-connections/:source/review` 由 `catalog` 读取待复核或已归档回执及处置历史。同路径的 `POST` 由 `finance` 提交处置和当前复核版本。旧复核版本返回 HTTP 409。`POST /internal/v1/upstream-accounts/:id/accounting-connections/:source/import` 由 `finance` 按当前连接版本导入逐笔回执，逐项返回接收、重放、冲突或队列已满。

模型路由视图和发布使用 `/internal/v1/models/:model/routing` 与 `/internal/v1/models/:model/route-releases`，使用 `catalog` 角色。发布支持预检、按 ID 查询和反向发布。发布过的路径执行来源版本保护，单项 `PUT /internal/v1/routes` 携带 `expected_source_revision` 和推进的 `source_revision`。相同版本和配置可重放。 [请求与状态契约](docs/console-api.md#模型主备路由发布)

`PUT /internal/v1/routes` 使用 `operation_allowlist` 管理操作范围。空值继承模型，显式数组限制该路由承接的 API。路由视图返回配置及派生的 `effective_operations`。旧的路由写入字段 `operations` 返回 HTTP 400。

目录、财务、审计和事件使用各自的管理角色。变更渠道上游来源时提供新目标凭据，已有上游任务依其记录的渠道处理。客户通过 Console 的 `/api/v1/billing-accounts/:billingAccountId/api-keys` 管理账户 Key。

当充值、赠额、调账或退款会使钱包可用余额与仍记在预留中的实有资金之和超出金额上限时，财务管理接口返回 HTTP 409 和 `wallet_balance_limit_exceeded`。计算时从预留中扣除租约内已结算、待归并的消费。被拒请求可在余额有足够空间时重提。异步任务的自动退款遇到此限制时转人工处理。

新模型上架使用 `GET/POST /internal/v1/models/onboarding`、`POST /internal/v1/models/onboarding/validate` 和 `GET /internal/v1/models/:model/onboarding/:id`，使用 `catalog` 角色并返回价格版本引用。 `POST /internal/v1/models/onboarding/preview` 复用价格试算权限，使用 `auditor` 角色。单项 `PUT /internal/v1/models` 修改已上架模型时需要 `expected_source_revision` 和推进的 `source_revision`。同一版本及同一配置可重放。 [上架契约](docs/console-api.md#新模型上架与价格预览)

模型的 `adaptive_routing` 可通过 `PUT /internal/v1/models` 或 Console 模型更新发布。`mode` 控制排序，显式策略必须设置 `execution_policy`，取值为 `route` 或 `protected`。旧显式配置由迁移补齐为 `protected`。 [观察、执行与回退配置](docs/adaptive-provider-routing.md#3-选路策略与配置)

## 数据面与资源

个人注册和团队创建自动开通计费账户。登录用户通过 Console 的账户路径管理 Key。账户选择在签发时固定，推理请求继续使用 Key 作为调用凭证。账户停用返回 HTTP 403 和 `billing_account_disabled`。组织角色与签发权限见 [Console API](docs/console-api.md)。

`GET /v1/models` 按 Key 的模型范围过滤，只列出当前目录快照中已启用且至少有一条启用路由能处理其声明操作的模型。视频使用 `POST /v1/videos` 提交，`GET /v1/videos/:taskId` 查询，`POST /v1/videos/:taskId/cancel` 取消。同账户内，普通 Key 只可操作其轮换链签发的任务。账户 ADMIN 可查询或取消该账户内任意 Key 签发的任务。查询与取消均按数据库的最新限制复核调用方 Key 的模型、操作和客户端 IP 权限。跨账户或同账户其他调用方的任务返回 404。

`POST /v1/videos` 使用非流式响应。异步渠道返回可查询任务标识后，Gateway 同时提交任务登记与初始结算。缺少标识时返回 HTTP 502 `invalid_upstream_task`，该次预扣进入核账。转写、翻译和图片编辑支持 multipart，具体允许字段由协议、路由与上游适配共同决定。

## 授信策略

`POST /internal/v1/wallets/:billingAccountId/credit-policy` 需要 `finance` 权限，钱包须已经存在。请求体接受以下字段和可选的 `policy`，其值可为 `GIFT_FIRST`、`CASH_FIRST` 或 `EARLIEST_EXPIRY`。`currency` 默认 USD。

```json
{
  "currency": "USD",
  "expected_version": "0",
  "credit_limit_atoms": "100000000000000000000"
}
```

成功时返回 HTTP 200 和更新后的钱包，包含 `id`、`credit_policy_version` 和 `credit_limit_atoms`。每次成功更新使版本加一。再次提交旧版本时，返回 HTTP 409 和 `credit_policy_version_conflict`。钱包不存在时返回 HTTP 400 和 `internal_api_error`。请求体格式错误返回 HTTP 400。降低额度后，系统按新额度和现有敞口重新计算钱包冻结状态。

公开 `GET /v1/credits` 返回账户级授信余量。钱包冻结、存在欠款或钱包可用资金为零时，`available_credit_atoms` 为 `0`。其余情况报告额度减去在途占用后的非负差额。针对指定模型、操作和请求的预扣仍按资金批次资格与在途授信规则判定。

私网钱包查询返回 `credit_limit_atoms`、`credit_reserved_atoms`、`credit_policy_version` 和 `debt_atoms`，均为整数串。`GET /internal/v1/requests/:requestId` 的 `hold.creditAtoms` 记录原预扣中的信用部分。实际应收超出可用资金时完整记入欠款，敞口超过额度时冻结钱包。

OpenAI Chat 和 Responses 的输入明细支持 `cache_write_tokens_details.ttl_12h_tokens`。用量字段 `cache_write_12h_tokens` 包含在 `cache_write_tokens` 内，不能超过总量或与 5 分钟、1 小时的分组混用。计价矩阵的 `image_size_tier` 根据 `size` 派生，按最长边 1536 和 3072 两个界限及显式档名区分 1K、2K 和 4K。

`PUT /internal/v1/routes` 支持可选 `request_policy`，策略整体替换，`{}` 清空。Gateway 和 Console 在写入前校验 `allowed_parameters`、`blocked_parameters`、`parameter_ranges`、`conversion_mode` 和 `upstream`。转换模式可选 `strict` 或 `compat`，省略时使用 `strict`。跨协议 `compat` 按协议边界处理消息外层扩展字段。形状无效或包含未定义字段的策略返回 HTTP 400。校验阶段和扩展约束见 [路由设计](routing-and-execution.md) 与 [ADR 0007](docs/decisions/0007-money-and-model-compatibility.md)。缓存写入维度 `cache_write_5m_tokens`、`cache_write_1h_tokens` 均为精确非负整数字符串。同一费率只使用合计或明细中的一种。金额和用量通过 PostgreSQL 账单与 Outbox 交付，见 [资金与定价](funds-and-billing.md)。
