# 推理异常排查与账务对账

从管理后台的「请求日志」按请求 ID 查找，进入请求详情后查看「请求结果」和「资金预扣」。没有预扣的请求也可以从请求日志打开详情。本文覆盖影响推理交付和结算的主要异常。[数据流与存储设计](decisions/0015-inference-outcomes-and-reconciliation.md)

关于长上下文预扣、缺少用量时能否正常交付、SDK 重试导致多笔冻结及客户预扣到期处理，见[计量与结算提案](decisions/0017-conversation-usage-and-settlement.md)。需要缓存分区证据的预付费 Chat 请求自动使用会话结算，客户待核期限以预扣的 `customerDeadlineAt` 为准。没有配置风险限额时也会登记交付。若出现 `risk_budget_exhausted`，请核对账户是否符合预付费条件，以及相关主体已启用的强制风险限额和币种。

## 先核对同一次调用

1. 按首个 `x-request-id` 查明是否已有派发和预扣。收到 `x-should-retry: false` 时停止自动重试。同一幂等键重放返回 409 并指向原请求。没有幂等键的重发可能产生另一笔预扣。遇到 502 后又报 402，分开看两笔请求。
2. 对已声明需要缓存证据的对话，缺命中分区会阻止按全价计费。默认错误返回或流式错误终帧都不能证明供应商未执行。符合交付条件且允许省略缺失用量的 Chat 可先交付，已登记待核且尚能写头时返回 `x-gateway-billing-status: pending`。没有该头时仍以账本为准。
3. 有 `deliveryWrite` 时核对尝试、写出状态和截止时间。待确认期间先核对供应商。超过 15 分钟没有确认时由对账任务转交付复核，已扣原账单保留。确认前即使凭证先到也不提前扣款。客户期限到达后查实际释放记录，单侧释放不结束未决供应商尝试。
4. 会话结算的整单人工决议需要证据和当前决策序号。序号过期或证据冲突应刷新后重新核实。只有确认客户不承担费用时才选择仅释放客户，所有尝试均有明确未执行证据且无交付冲突时才考虑整单释放。不能把缺用量当成免费依据。

## 先看请求交付，再看上游与账务

| 页面位置                       | 应该怎么看                                                                                                                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 请求交付                       | `成功`、`截断完成`、`失败`或`客户端取消`。请求错误码和已记录的错误说明描述最终交付结果。                                                                                                                                        |
| 客户端 HTTP 状态、网关终止状态 | 客户端 HTTP 表示网关已提交的响应状态。实时 SSE 可以先提交 HTTP `200`，随后以网关错误结束。仅当网关确实写出错误帧时，详情才显示「SSE 终止错误」。                                                                                |
| 每次上游调用                   | 查看上游 HTTP、派发证据、上游终态、停止原因、业务错误码和网关错误。HTTP `200` 只说明收到了成功状态的响应头。判断是否生成完成，还要看协议终态、停止原因和读取情况。故障切换时逐次查看。                                          |
| 计费证据与输出限制             | 查看用量是否可用、用量来源、缺少的计费维度，以及客户端请求、实际发给上游和预扣计算使用的输出 Token 上限。输出用量超过出站上限或出现未授权的托管工具用量时，预扣转入待对账。触发响应体上限时，另有字节限制及已知的声明或读取量。 |
| 客户及供应商账务               | `UNKNOWN` 显示为「待对账」。它表示有一侧费用或资金提交结果需要核实。请求交付可以已经明确失败，同时客户预扣或某次供应商预扣仍待对账。                                                                                            |

旧记录可能只显示「历史错误码」，未采集的字段显示「未记录」「未留存」或留空。上游业务错误码、类型和来源按已采集的值显示。错误说明只保留允许的内容，完整上游错误正文、模型输出和凭证不进入诊断记录。[管理端字段](../apps/front-admin/src/features/ledger/request-diagnostics.tsx)

中断的流允许按既有规则估算已交付输出，估算不得超过实际出站的输出上限。上游已回报的最终数量超过上限时，保留用量并进入待对账。

派发前先估算实际出站内容中可见文字、系统提示词和工具声明的用量。工具声明的估算包含参数 Schema 的字段名和值，包括原生 Chat 的 `functions`。Chat 和 Responses 的结构化输出格式还计入名称和说明。Messages 的工具输入（含服务端工具）、Gemini 的函数参数与结构化结果按实际 JSON 估算，容器、键名、数字和布尔值都占用输入。该估算超过客户或供应商价卡的输入上限时，当前渠道不派发。媒体用量单独估算，有媒体的请求仍按价卡预留无法在网关确认的输入用量。符合条件的纯文本请求可用字节估算收紧预扣。公开 `count_tokens` 的响应头 `x-gateway-token-count-source` 区分上游原生计数 `upstream-native`、路由分词器 `route-tokenizer` 和入口估算 `client-estimate`。实际选路或出站内容不同时，网关按具体尝试重新计算。

设有 `context_length` 的对话模型，派发前比较出站输入估算与有效输出上限之和。输入取本地可见文本与媒体估算之和、以及可用的供应商原生输入计数中的较大值。两者之和等于上下文总长时可派发，超出时尝试合格备用模型，最终无可用模型时返回 `400 context_length_exceeded`。供应商仍负责验证实际上下文用量。

仅有空工具占位或没有函数名的参数片段，不能独立证明业务交付。已确认工具名后，后续分片可以省略名称。Responses 自定义工具允许独立的文本输入事件，关联有效 `item_id` 的非空输入增量也可作为交付证据。

正常完成的流式和非流式对话优先使用上游完整用量。`STREAM_ESTIMATED_SETTLEMENT` 默认开启，具备可信文本或客户端工具调用证据的回复可补估缺失的 Token，并在客户和供应商预扣范围内结算。正常结束、中断和审核阻断的纯文本请求共用同一份出站可见输入估算，不能因响应中断把用户标识、协议封装等非提示字段计入输入。混合媒体缺少必要输入或输出总量时保留待对账。请求详情标记估算来源。关闭开关或证据不足时，缺少必要用量的请求进入 `UNKNOWN`。

## 长上下文如何复算

用响应头 `x-request-id` 打开管理后台的「请求日志」，在请求详情里展开具体尝试。先看「上下文预算」，再看客户和供应商各自的报价用量、金额及降额原因，最后核对账单用量和结算依据。旧记录可能没有这些诊断字段。窗口检查发生在预扣之前且被拒绝时，可能没有尝试记录，此时看错误中的输入量、输出上限和窗口大小。

### 为什么请求能进入模型

- 入口账户和 Key 的每分钟 Token 额度（TPM）按入口输入估算加可选模型的最大有效输出上限占用。渠道 TPM 使用该次准备好的输入和输出上限。两种额度都与钱包预扣分开计算。
- 对话按本轮提交的完整历史计算，包括系统提示、工具定义及结果等。普通文本分段计算，每段按 `ceil(指定中日韩字符数 × 1.5 + 其余字符数 ÷ 4)` 估算，字符范围见[输入计量](../packages/ai/src/protocol/characters.ts)。纯文本取可见估算、可用的路由分词器和供应商计数中的最大值。含媒体时，比较本地文本（至少 1）加媒体占位与供应商总数，取较大者。缓存命中也占上下文。
- `input_reservation` 中的 `context_input_tokens + context_output_tokens` 与 `context_length` 比较。等于窗口时剩余为零，超出时不自动删除旧消息。未配窗口上限时，网关无法计算剩余量。资金策略允许降额且未启用窗口适配时，预检按最低可接受输出排除必然超窗的请求，派发前仍按实际出站上限复核。默认不主动缩短输出以适配窗口。

例如窗口为 128,000、输入为 120,000 时，可用输出空间为 8,000。省略输出上限时，默认配置按 16,384 计算，还要受模型上限、显式思考预算和路由约束影响。[实库回归](../tests/integration/gateway-input-reservation.test.ts)在模型输出上限为 32,768、允许资金降额且余额充足的条件下观察到以下结果。

| 请求的输出上限 | 最终检查                     | 资金与派发                     |
| -------------- | ---------------------------- | ------------------------------ |
| 省略           | 120,000 + 16,384，超出 8,384 | 返回 400，释放两侧预扣，未派发 |
| 8,000          | 120,000 + 8,000，剩余 0      | 派发，按上游可信用量结算       |
| 8,001          | 120,000 + 8,001，超出 1      | 返回 400，释放两侧预扣，未派发 |

在管理端的请求预扣策略中，常规模式可启用 `fit_omitted_output_to_context`。多个规则命中时，所有规则都须同意，且存在共同允许的资金降额条件。表中是未启用时的结果。启用后有以下区别。

- 仅当客户端省略上限、出站协议能执行上限、输入可以按纯文本计量且没有计费托管工具时，才尝试适配。窗口不足时，取剩余窗口和已配置降额上限中的较小值，同时满足最低输出、显式思考预算和路由下限。未配窗口或计数不可用时不能据此降额。
- 例中默认 16,384 被限制为 8,000，客户和供应商两侧均按 8,000 重新报价。资金还能进一步限制输出。最终出站参数仍须通过窗口复核。请求详情中 `CONTEXT` 表示窗口限制，`CUSTOMER` 和 `SUPPLIER` 分别表示两侧资金限制。`SUPPLIER_RESERVE_LIMIT` 表示路由的供应商预扣上限。例如窗口容纳 8,000，但路由只允许供应商预扣 5,000 个输出 Token 对应的金额时，记录窗口和路由两种限制，实际发送 5,000。测试中上游实报 119,800 输入、3 输出，费率为输入 2、输出 3 个原子单位，结算为 `119800 × 2 + 3 × 3 = 239609`。
- 显式超窗的 8,001 不自动缩小。若最低输出为 512 而只剩 511，同样在预扣前拒绝。仍可选择有授权且能容纳该请求的备用模型。原本能放入窗口的显式输出仍允许按资金策略降额。

早期检查已经能判定超窗时，不需要建立预扣。预扣后才发现超窗时，请求详情保留 `RELEASED` 记录，账单没有扣款。

### 为什么两侧预扣可能不同

- Chat 纯文本请求的顶层 `metadata` 可以是空对象或字符串键值对。文本块可带 `cache_control`，其中 `type` 为 `ephemeral`，可选的 `ttl` 为 `5m` 或 `1h`。这些字段按最终出站 JSON 的完整字节数参与预扣估算，估算器不会删除或改写它们。未声明的顶层控制项、嵌套元数据、未知缓存选项和多模态内容仍按原规则保留价卡上限。
- Chat 助手历史文本块中的 `annotations` 可以是空数组或符合协议的 URL 引用列表。引用只按出站文本计算，不加载链接内容。文件引用、未知属性和非文本内容仍保留价卡上限。
- Chat、Responses、Messages 和 Gemini 按最终出站消息判断输入覆盖范围。消息信封中普通的字符串、布尔值和非负安全整数扩展按完整 UTF-8 字节计入，不需要识别客户端或组合特定追踪字段。协议保留字段、资源引用、外部上下文和未知嵌套结构不能据此收紧预扣。资源引用包括复数链接、媒体字段以及文件和缓存标识，例如 `imageUrls`、`images`、`fileUuid`、`cachedContentId`。助手历史中的纯用量计数和与推理正文一致的副本只占输入字节，不参与本次用量结算。转发和跨协议转换的规则不变。
- 每次选路、切换渠道或重写出站正文后，分别核对该次请求的可见输入、媒体、文本估算和计数依据。只有完整覆盖输入成本且价卡适用时才能收紧预扣。原生 Chat 的本地函数定义需要供应商模板计数时，只有与生成正文逐字节一致且返回有效正数的原生计数可用。遇到未识别的计费控制、托管工具或缺少计费上界的媒体时，计数成功也不能解除上限保护。
- 图片预扣取最终上游模型档案的 `input_image_tokens`，按出站协议查询。未声明可信上限、模型不匹配或端点不在声明范围时，沿用价卡上限。以官方 DeepSeek Flash 的 Chat、Responses 和 Messages 内嵌图片为例，文本按出站字节扣除 Base64 数据段后加协议开销，每张图另按 [DeepSeek 图像理解的上限](https://api-docs.deepseek.com/zh-cn/guides/vision/) 预留 1,024 个输入 Token。图片原样发送。远程链接、其他媒体或未知结构仍保留价卡上限。媒体请求缺失用量时不能按纯文本补算。
- 先检查可见文本是否越过该侧输入价卡上限。若当前候选因此被拒且无适用备选，返回 `422 billing_ceiling`。另算适用的纯文本预扣候选值。单条、无工具和额外控制项的 Messages 请求取出站 JSON 的 UTF-8 字节数加 `128 + 32`。多条消息、工具、思考模式及协议的额外开销见[出站估算](../packages/ai/src/input-estimate.ts)。纯文本可用的分词器或上游计数可提高该值。
- `reservation_policy.customer_quote` 和 `supplier_quote` 分别记录成功预扣的本次报价。`text_input_source` 的 `wire` 表示依据最终出站文本收紧（包括同一正文的原生计数），`ceiling` 表示保留价卡上限。仅候选值大于上限时仍可使用上限。没有明确上界的媒体、无法可靠估算的隐藏上下文及部分复杂价卡也会保留上限。`worst_case_usage` 列出所选报价的各维度数量，金额见 `amount_atoms`。互斥输入和缓存维度按适用的最高成本情形预留。全量阶梯价卡按可达档位中的最高金额预留，结算按实际命中的档位。管理后台档位从 1 起算。
- 严格模式要求足额预扣。常规模式按配置的资金侧触发输出降额，默认仅客户侧。降额还要满足路由可强制限制输出、保留显式思考预算和最低输出等条件。降额后看 `x-gateway-clamped-max-tokens`。切换渠道可能沿用较高的客户预扣，实际冻结金额以「资金预扣」为准。详见[资金规则](../funds-and-billing.md#金额价格与资金来源)。

### 为什么最终扣款会变化

有完整可信用量时按计价维度结算，区分普通输入、缓存读写、输出等。只有缺少且允许估算的维度才出现在 `billing_usage.estimated_dimensions`。在 `settlement_estimate` 中逐项核对以下三个值。

1. `initial` 记录分词器或文本估算的起点。补估输入扣除已知缓存读写，输出保留已观察到的下界。可见正文的输出估算取 `max(1, ceil(ASCII 单元数 ÷ 4 + 非 ASCII 单元数))`，按 UTF-16 代码单元统计。
2. `limited` 记录适用的价卡上限及中断输出授权限制处理后的数量。已实报的数量不会因估算被缩小。
3. `fitted` 记录满足客户和供应商两侧预扣的候选数量。估算部分可按万分比等比下调并向下取整，保留已知下界，跨全量阶梯时分档查找。无法满足条件时转待核。最终是否扣款及实际扣款以账单为准。

### 单条 Messages 请求算例

[实库回归](../tests/integration/gateway-input-reservation.test.ts)使用窗口 20,018、输出上限 18、客户和供应商输入价卡上限分别为 100,000 和 32,768。两侧每输入 Token 计 2 个原子单位，每输出 Token 计 3 个，无缓存或其他费用。两个请求的模型名均为 8 个 ASCII 字符。

| 本轮正文        | 上下文输入 | 出站字节加 160 | 客户预扣 | 供应商预扣 |
| --------------- | ---------: | -------------: | -------: | ---------: |
| 80,000 个 `a`   |     20,000 |         80,238 |  160,530 |     65,590 |
| 13,333 个「汉」 |     20,000 |         40,237 |   80,528 |     65,590 |

两者都剩余 0 Token。再增加一个相同字符且没有备用模型时，输入变为 20,001，返回 `400 context_length_exceeded`，没有预扣或派发。窗口恰好用满时，上游若实报 17,800 输入、3 输出，两侧各计 `17,800 × 2 + 3 × 3 = 35,609`。上游若只回复 `OK` 且无用量，允许估算时两侧各计 `20,000 × 2 + 1 × 3 = 40,003`。未用的预扣在结算时释放。

用 `z3 docs/reviews/2026-12-13-long-context-invariants.smt2` 可复算[整数模型](reviews/2026-12-13-long-context-invariants.smt2)。模型限于以上单条纯文本模板、普通汉字和无需转义的 ASCII、固定线性单价、两侧价卡均覆盖可见输入。三个不可满足查询验证准入覆盖已知计数、再加一个 Token 即超窗时余量为零，以及按该输入与不超过上限的输出计价时两侧预扣足够。另三个可满足查询给出中英文预扣不同和初检通过但最终超窗的反例。模型不覆盖真实分词误差或全部价卡规则。

## 客户端错误码

本节覆盖 Gateway 的公开推理、相关元数据和视频任务 API。一次请求可以尝试多个渠道。客户端只收到最终交付结果，排查之前的失败时按尝试查看。以 `x-request-id` 或响应中的 `request_id` 关联请求详情。

- Chat 等 OpenAI 兼容接口以及 Messages 在 `error.code` 返回网关错误码。Gemini 在 `error.gateway_code` 返回网关码，`error.code` 是数字 HTTP 状态。
- Responses 的 SSE 错误事件在顶层 `code` 返回错误码。其他协议使用各自的错误对象。实时 SSE 已提交 HTTP `200` 时，网关仍可用错误帧结束响应，此时以错误帧和请求日志的终止状态判断。
- `499 client_aborted` 表示网关观察到客户端断开。客户端可能已经无法接收错误对象。供应商返回 HTTP `499` 时，客户端收到 `502 upstream_error`，原状态保留在上游尝试。
- 派发前取消且同步释放未完成时，Worker 在对账时复查尚未过期的非视频预扣。仅当终态为 `499` 且明确取消，唯一尝试与预扣中的尝试、渠道均一致，准备阶段记录 `client_aborted` 和 `not_sent`，且无正文、上游执行、回执、扣费或既有复核证据时，才一起释放客户和供应商预留。复查遇到资金锁竞争时让出本轮。仅凭状态码或缺少计量不能提前释放。

[客户端错误格式](../packages/ai/src/protocol/errors.ts) · [请求终止状态的记录](../apps/gateway/src/inference/telemetry.ts)

| HTTP 或终止状态      | 网关错误码                                                                                                                                                                                                                                                                                                      | 含义                                                                                                                    |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `400`                | `invalid_request`、`invalid_amount`、`upstream_client_error`                                                                                                                                                                                                                                                    | 请求体、参数、模型参数或预扣金额无效。                                                                                  |
| `400`                | `context_length_exceeded`                                                                                                                                                                                                                                                                                       | 可见输入估算和有效输出上限之和超出已配置的模型上下文总长。                                                              |
| `400`                | `invalid_client_ip`、`invalid_forwarded_ip`、`invalid_cidr`                                                                                                                                                                                                                                                     | 无法识别客户端地址、可信代理地址链无效，或用于检查的网段配置无效。                                                      |
| `401`                | `unauthorized`、`key_expired`                                                                                                                                                                                                                                                                                   | Key 缺失、无效、停用或已过期。                                                                                          |
| `402`                | `insufficient_balance`、`key_spend_limit_exceeded`、`member_allocation_insufficient`                                                                                                                                                                                                                            | 钱包资金、Key 支出额度或成员分配额度不足。                                                                              |
| `403`                | `forbidden`、`ip_not_allowed`、`operation_not_allowed`、`model_not_allowed`、`billing_account_disabled`、`billing_account_not_allowed`、`org_suspended`、`wallet_frozen`、`wallet_not_found`、`member_not_active`                                                                                               | 角色、IP、操作、模型、组织、计费账户、钱包或成员状态限制。                                                              |
| `404`                | `model_not_found`、`not_found`                                                                                                                                                                                                                                                                                  | 模型不可用，或视频任务、Generation 记录不存在或对当前 Key 不可见。                                                      |
| `408`                | `request_timeout`                                                                                                                                                                                                                                                                                               | 网关读取客户端请求体超时。                                                                                              |
| `409`                | `idempotency_conflict`、`idempotency_in_progress`、`idempotency_replayed`                                                                                                                                                                                                                                       | 同一个幂等键对应不同请求、原请求正在处理，或原请求已结束。                                                              |
| `413`                | `body_too_large`                                                                                                                                                                                                                                                                                                | 客户端请求体过大。                                                                                                      |
| `415`                | `unsupported_content_encoding`                                                                                                                                                                                                                                                                                  | 客户端请求的内容编码不受支持。                                                                                          |
| `422`                | `unsupported_capability`、`conversion_loss`、`billing_ceiling`、`unmetered_context`、`unmetered_tool`、`price_limit_exceeded`、`invalid_cloud_credentials`                                                                                                                                                      | 能力不受支持、转换会丢失语义、超出预扣或价格限制、上下文或工具缺少计费配置，或云凭证无效。                              |
| `422`，报价阶段      | `invalid_request`、`invalid_tariff`、`tariff_unavailable`、`ambiguous_pricing`                                                                                                                                                                                                                                  | 报价输入或价卡无效、没有匹配价卡，或存在多个同优先级的匹配。此阶段会保留计费领域原码。                                  |
| `429`，账户和渠道    | `ip_rate_limited`、`rate_limit_rpm`、`rate_limit_tpm`、`rate_limit_concurrency`、`rate_limit_async_tasks`、`channel_saturated`、`upstream_rate_limited`                                                                                                                                                         | IP、账户速率、并发、视频任务或渠道准入受限。                                                                            |
| `429`，API Key       | `key_rate_limit_rpm`、`key_rate_limit_tpm`、`key_rate_limit_concurrency`、`key_rate_limit_unavailable`                                                                                                                                                                                                          | Key 的限流条件触发，或 Key 配额检查不可用。                                                                             |
| `499`                | `client_aborted`                                                                                                                                                                                                                                                                                                | 网关观察到客户端断开。                                                                                                  |
| `500`                | `internal_error`、`plugin_execution_failed`                                                                                                                                                                                                                                                                     | 网关内部异常，或内容策略插件执行失败。                                                                                  |
| `502`，响应和计量    | `invalid_upstream`、`invalid_upstream_json`、`invalid_upstream_usage`、`usage_alias_conflict`、`invalid_upstream_task`、`conversion_loss`、`conversion_limit`、`json_limit`、`numeric_limit`、`invalid_numeric_literal`、`unsupported_upstream_upgrade`                                                         | 上游响应类型、格式、字节数、用量、任务 ID、协议转换或升级异常。上游响应体超限归入 `invalid_upstream`。                  |
| `502`，流与 Provider | `empty_stream`、`stream_interrupted`、`stream_truncated`、`unexpected_trailing_event`、`upstream_stream_error`、`provider_failed`、`provider_adapter_failed`、`provider_plugin_fault`、`invalid_provider_config`                                                                                                | 流为空、断流、缺终止标记、收到非法尾帧、Provider 报错或适配异常。                                                       |
| `502`，调用失败      | `upstream_error`、`upstream_failed`、`upstream_auth_error`                                                                                                                                                                                                                                                      | 调用上游、所有候选、视频轮询或上游鉴权失败。                                                                            |
| `503`，网关与配置    | `overloaded`、`config_unavailable`、`config_diverged`、`ingress_capacity_unavailable`、`ingress_quota_unavailable`、`request_body_capacity_unavailable`、`rate_limit_unavailable`、`no_route`、`fx_rate_unavailable`                                                                                            | 网关过载或排空、配置异常、入口或配额资源不足、无可用路由或缺汇率。                                                      |
| `503`，账务与插件    | `risk_budget_exhausted`、`ledger_busy`、`hold_not_active`、`ledger_commit_failed`、`supplier_unavailable`、`supplier_insufficient_balance`、`supplier_reserve_limit`、`plugin_capacity_unavailable`、`plugin_revoked`、`invalid_plugin_binding`、`provider_capacity_unavailable`、`provider_plugin_unavailable` | 账本提交、预扣、供应商资金、内容策略或 Provider 插件不可用。                                                            |
| `503`，出站连接      | `upstream_capacity`、`upstream_unreachable`、`upstream_transport_closed`、`cloud_auth_failed`、`cloud_auth_overloaded`                                                                                                                                                                                          | 出站队列、连接、传输器或云鉴权不可用。                                                                                  |
| `504`                | `upstream_timeout`                                                                                                                                                                                                                                                                                              | 上游派发、响应等待或调用期限耗尽。                                                                                      |
| 随路径或配置         | `content_blocked`                                                                                                                                                                                                                                                                                               | 内容审核默认 `400`。撤销流的准入许可或中止网关时，也可能出现 `503 stream_interrupted` 或 `503 rate_limit_unavailable`。 |

`503 risk_budget_exhausted` 表示供应商成本额度不足、未覆盖该币种或相关占用无法核实。给客户充值不能解除该限制。运营可按请求 ID 和[成本额度](decisions/0011-production-operations.md#供应商成本额度)复核。初次准入拒绝没有预扣或账单，切换被拒仍须处理之前已派发的尝试。

出站准备阶段，DNS、TCP、TLS 或地址检查失败通常对用户显示 `503 upstream_unreachable`，未派发超时可显示 `504 upstream_timeout`。尝试诊断可保留 `upstream_dns`、`upstream_connect`、`upstream_tls`、`unsafe_upstream`、`upstream_not_dispatched`。视频任务轮询使用同一公开映射。审核的客户端错误码在 `error.code` 或协议等价字段，审核规则另放在 `rule_code`。 [鉴权](../apps/gateway/src/inference/auth.ts) · [请求准入](../apps/gateway/src/inference/request.ts) · [资金错误映射](../apps/gateway/src/inference/accounting.ts) · [派发归类](../apps/gateway/src/inference/upstream-attempt.ts) · [视频任务查询](../apps/gateway/src/async-tasks.ts)

## 上游错误映射

### HTTP、业务错误和流事件

客户端请求的模型选择路由。路由指向带有 Provider 插件的渠道，并指定上游模型。网关使用该尝试生效的 Provider 修订、模型配置和渠道及路由覆盖项识别上游错误，再按下表生成公开错误。如果备用尝试成功，客户端收到成功结果，管理端仍可查到此前的失败。

| Provider 分类或上游回退条件                                           | 客户端 HTTP 或 SSE 终止状态 |
| --------------------------------------------------------------------- | --------------------------- |
| `client_error`，或未命中规则的 HTTP `400`、`422`                      | `400 upstream_client_error` |
| `rate_limit`，或未命中规则的 HTTP `429`                               | `429 upstream_rate_limited` |
| `auth_error`，或未命中规则的 HTTP `401`、`402`、`403`                 | `502 upstream_auth_error`   |
| 未命中规则的 HTTP `408`、`504`，或网关判定上游超时                    | `504 upstream_timeout`      |
| `retryable`、其余未命中的非 `2xx`，或无法归类的上游 JSON 和流业务错误 | `502 upstream_error`        |
| 确认未派发的出站连接失败                                              | `503 upstream_unreachable`  |

命中规则时，按 Provider 分类优先映射。非 `2xx` JSON 错误体需要在尝试时限和读取上限内可用，无法解析时按原 HTTP 状态回退。公开错误状态取决于分类。已发布配置里的 `http_status` 与 WASM 失败结果里的 `status` 可保留在原配置和适配结果中。客户端消息由 Gateway 提供，已审核的具体指引仍可返回。规则中的原始消息仅用于受权的 Provider 预览。已经提交 SSE 响应头时，实际 HTTP 保持 `200`，错误帧使用同一 Gateway 错误码和对应协议错误类型，流在错误后结束。是否尝试备用渠道仍取决于执行证据、请求策略和路由条件。预扣释放和结算使用原来的执行及费用证据。

`length`、`max_tokens`、`max_output_tokens`、`MAX_TOKENS` 等属于停止原因。流终止正常且用量有效时，长度停止可以作为截断完成正常结算。供应商状态、停止原因和 HTTP 状态本身也不足以证明某笔费用是否发生。 [HTTP 映射](../apps/gateway/src/inference/attempt/execute.ts) · [可重试状态](../apps/gateway/src/inference/attempt/response/http.ts) · [Provider 规则](../packages/ai/src/provider/declarative.ts) · [协议停止原因](../packages/ai/src/protocol/finish.ts)

### 仓库里显式配置的业务码

数值型 `equals` 和 `in` 按源 JSON 的精确值判等。例如 `10e-1` 命中整数 1，`1.00000000000000001` 继续尝试后续规则。后者可命中 `not_equals: 0`，但不能记录为整数 1，也不能据此判定 `NOT_EXECUTED`。精度丢失时诊断仍保留失败来源。

业务码由供应商返回。生效的 Provider 版本、渠道、路由或 WASM 插件可以定义其他规则。声明式规则按 Provider、渠道、路由的顺序尝试，使用第一个匹配的规则。适用规则均未命中时才调用已配置的 WASM 响应钩子做分类。省略 `when_http_status` 的规则只匹配 HTTP `200`。先核对尝试的 Provider 与版本，再核对其生效配置。渠道或路由更新后，规则摘要仍可用于校验留存的历史配置。

| Provider 或插件     | 分到的类别                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| MiniMax 内置        | `1002` 为限流。`1004`、`1008` 为鉴权。`1000`、`1001`、`2013` 为可重试。                                                   |
| MiniMax OpenAI 插件 | `1002` 为限流。`1004`、`1008`、`2049` 为鉴权，规则声明 `NOT_EXECUTED`。`2013` 为客户端错误。其余非 `0` 按规则归为可重试。 |
| Qwen 内置           | `Throttling`、`Throttling.RateQuota`、`Throttling.AllocationQuota` 为限流。`InvalidApiKey`、`Arrearage` 为鉴权。          |
| 智谱内置            | `1302`、`1303`、`1305` 为限流。`1001`、`1002`、`1003`、`1004`、`1113` 为鉴权。                                            |
| KIE Anthropic 插件  | `429` 为限流。`401`、`402`、`403` 为鉴权。`500`、`502`、`503`、`504` 为可重试。其余非 `200` 按规则归为客户端错误。        |

MiniMax OpenAI 插件还为视频任务定义了轮询证据。`1000`、`1001`、`1002` 属于可退款系统错误候选，`1026`、`1027`、`2013` 属于不可退款错误。实际退款还要核对已计费证据、客户取消和账务记录。 [MiniMax 内置](../packages/plugin-engine/src/providers/builtins/minimax.ts) · [MiniMax OpenAI 插件](../plugins/minimax/minimax-openai.plugin.json) · [Qwen 内置](../packages/plugin-engine/src/providers/builtins/qwen.ts) · [智谱内置](../packages/plugin-engine/src/providers/builtins/zhipu.ts) · [KIE 插件](../plugins/kie/kie-anthropic.plugin.json)

### 视频轮询和取消

`GET /v1/videos/{taskId}` 使用提交任务时固定的 Provider 修订和当前渠道配置查询上游。已结束任务直接读取已存状态。一次进程内合并的查询共用一个上游轮询 ID，每个客户端请求仍有自己的 `x-request-id`。

- HTTP 查询失败、未确认任务终态的业务错误和响应读取失败使用上述 Gateway 错误码。非 `2xx` 查询结果和 HTTP `200` 的查询错误都保留原任务状态、结果、更新时间和退款资格。不能读取超过大小限制的成功响应时返回 `502 invalid_upstream`，无效 JSON 返回 `502 invalid_upstream_json`。
- Provider 的任务配置确认终态后，查询返回 HTTP `200` 和任务状态。`FAILED` 与 `CANCELLED` 的客户端 `result` 是空对象，按 `failure_category` 和 `refund_eligibility` 判断失败和退款结果。退款只使用成功查询中的终态和已校验费用证据。从另一字段识别出的查询错误优先于冲突的终态字段。用于描述任务失败的同一字段仍按任务配置解析。未识别的计费值转为人工复核。
- `POST /v1/videos/{taskId}/cancel` 在数据库锁定任务后，只取消 `QUEUED` 或 `PROCESSING` 状态。请求会返回锁定后所见的任务结果。重复取消或取消已结束的任务返回已存状态和时间。取消是 Gateway 内的任务状态操作，无供应商取消调用。若退款先提交，后续取消保留该退款。若取消先提交，之后的轮询不能触发退款。

## PostgreSQL 落库字段

### 请求摘要和逐次诊断

| 表或字段                                 | 保存内容                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inference_request_logs` 的普通列        | `request_id`、`billing_request_id`、`billing_account_id`、`api_key_id`、`enterprise_member_id`、`operation`、`model`、`channel`、`started_at`、`duration_ms`、`status`、`error_code`、`error_message`、`app_referer`、`app_title`、`tags`、`response_id`、`response_id_digest`。`status` 是网关终止状态。可安全保存的响应 ID 写入 `response_id`，需要脱敏且可用于 Generation 查找的 ID 写入摘要。 |
| `inference_request_logs.attempts`        | 简版尝试数组，包含 `id`、`channel`、`status`、`error_code`、`error_message`。同一尝试有供应商诊断码和网关码时，以详细诊断分别查看。                                                                                                                                                                                                                                                               |
| `inference_request_logs.diagnostics`     | `outcome` 为 `succeeded`、`truncated`、`failed` 或 `cancelled`。`client_http_status` 是对客户端提交的 HTTP 状态，尚未提交时可为空。`client_transport` 为 `http` 或 `sse`。`terminal_error_code` 用于核对客户端错误码，未写出 SSE 错误帧时可缺省。                                                                                                                                                 |
| `inference_attempt_diagnostics` 的普通列 | `attempt_id`、`request_id`、`write_version`、`details`。一次请求可有多次尝试。尝试诊断可随资金事务先落库，请求摘要随后批写。                                                                                                                                                                                                                                                                      |

| `inference_attempt_diagnostics.details` | 保存内容                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 尝试与派发                              | `order`、`channel`、`route_id`、`upstream_model`、`provider_name`、`provider_version`、`provider_plugin_id`。`dispatch` 为 `not_sent`、`uncertain` 或 `sent`。                                                                                                                                                                                                                                                                        |
| 上游身份和响应                          | `upstream_status`、`upstream_request_id`、`upstream_response_id`、`upstream_response_status`、`upstream_business_code`。诊断请求 ID 可来自配置的响应头、配置的正文路径或标准请求 ID 响应头。自动查单只使用配置指定的来源。                                                                                                                                                                                                            |
| 协议与读取                              | `terminal_event`、`upstream_protocol_complete`、`response_body_complete`、`finish_reasons`。停止原因包含 `reason`，适用时另有候选 `index` 和归一分类 `category`。WASM 适配后还可记录 `adapted_response_id`、`adapted_response_status`、`adapted_terminal_event`、`adapted_finish_reasons`。                                                                                                                                           |
| 上游与网关错误                          | `provider_error` 可含 `code`、`type`、`summary`、`source`、`retry_kind` 和从零开始的合并规则序号 `rule_index` 和命中规则的 SHA-256 `rule_digest`，来源为 `header`、`body` 或 `event`。`gateway_error` 可含 `code`、`stage` 和 `message`。命中映射的错误记录统一网关码。`adapted_provider_error` 保存适配后观察到的安全错误码、类型和来源。后台读取历史请求时，可能从简版尝试摘要补出 `legacy_error`。                                 |
| 限制和计量                              | `input_reservation` 记录可见输入估算、媒体近似值、可用的出站文本预扣候选值和两侧的价卡输入上限。`requested_output_tokens`、`sent_output_tokens`、`reserved_output_tokens`、`output_limit_source` 记录输出授权。确认派发后才记录已发送上限。`response_body_limit` 可含 `limit_bytes`、`observed_bytes_at_least`、`declared_bytes`。`billing_usage` 可含 `status`、`source` 和 `missing_dimensions`，分别表示证据状态、来源和缺失维度。 |
| 对账                                    | `reconciliation_reason` 保存该次尝试需要核对的原因。客户预扣的对账原因记录在 `billing_holds.reconciliation_reason`。                                                                                                                                                                                                                                                                                                                  |

普通推理日志保存结构化标识和允许记录的摘要。完整请求或响应正文、凭证、完整请求头和堆栈不进入这两张诊断表。未配置可用摘要、未读到字段、没有派发上游或历史记录缺乏采集能力时，对应字段可为空或缺省。自动查单另有已配置的请求 ID 及费用证据要求。 [请求日志表](../packages/ledger/src/schema.ts) · [请求日志类型及历史回读](../packages/ledger/src/inference-request-logs.ts) · [尝试诊断类型](../packages/ledger/src/inference-attempt-diagnostics.ts) · [上游字段提取](../apps/gateway/src/inference/ai.ts) · [自动查单](../packages/ledger/src/reconciliation-evidence.ts)

`inference_request_logs.diagnostics.client_parameters` 在 Chat、Responses、Messages、Gemini 和文本补全的 JSON 请求解析成功后，按[固定字段和取值白名单](../apps/gateway/src/inference/client-parameters.ts)提取客户端显式传入的参数。输出上限、采样参数和推理预算仅保留数值，流式及存储等开关仅保留布尔值，推理强度、思考模式、输出格式和服务等级仅保留已知枚举。嵌套字段用点分路径表示，例如 `reasoning.effort`。保留显式的 `0` 和 `false`。不采集消息、工具及调用、提示词、输入输出内容、停止词、格式定义、元数据、任意字符串或未知字段名。

摘要在补默认值、协议转换、路由和预扣前提取，随请求终态写入，包含未派发就失败的请求。它不表示上游实际接收的参数。无可记录项、未解析请求体或历史记录缺少采集时省略整个字段。

`inference_request_logs.diagnostics.video_task` 记录 `action`、已授权访问的 `task_id`、`submission_request_id` 和任务状态。提交请求的关联放在 `submission_request_id`，由管理端链接到原账务。真实轮询的 `poll` 可包含 `id`（共享轮询 ID）、渠道 ID、Provider 修订、原 HTTP 状态、允许存储的请求 ID 和业务错误，以及读取完成与规则摘要。查询失败不会更新 `async_tasks`。取消不写上游轮询证据。若客户端在轮询结束前断开，其日志仍记录共享轮询 ID 和断开前已观察的证据。共享轮询可以继续提交任务终态，后续浏览任务时读取已提交状态。

`inference_request_logs.diagnostics.gateway_http` 仅用于网关通用 HTTP 请求。它包含 `method`、`path` 和 `client`。常用 HTTP 方法以外的值统一为 `OTHER`。路径仅记录公开路由词汇和常用静态路径段，未知段替换为 `:redacted`，超过 12 段的部分合并为省略号。保留重复的版本前缀和斜杠以便排查拼接错误。客户端类型使用固定名称，无法识别时为 `Other`，未提供时为 `null`。不记录原始 User-Agent、主机、查询参数或片段，不反推历史请求。

### 账务和视频任务

| 表                                  | 保存内容                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `billing_holds`                     | 客户预扣金额、授信占用、状态、租约、期限、对账开始时间和原因。`supplier_holds` 按尝试保存供应商账户、渠道、预扣金额、币种、状态、可用于查单的 `provider_request_id`、超额及人工处理结果。                                                   |
| `billing_charges`、`ledger_entries` | 已落账的用量、价卡版本和价格快照、选中尝试、客户扣费、供应商成本、退款以及分录。入口拒绝可以只有请求日志，审计人员查询请求详情时获得 `hold: null`、`charge: null`、`entries: []` 和诊断。待对账时可以已有预扣和尝试诊断，同时尚无扣费记录。 |
| `async_tasks`                       | 视频任务 ID、供应商任务 ID、状态、失败分类、供应商是否已计费、退款资格和退款 ID。处理中和成功的任务结果保存在 `result_json`。新的终态失败只保存归一状态和允许保存的上游业务码。历史失败正文通过存量库保留。                                 |

[账务及任务表](../packages/ledger/src/schema.ts) · [逐次供应商预扣类型](../packages/ledger/src/types.ts) · [视频轮询读写](../apps/gateway/src/async-tasks.ts)

| 对账原因                      | 含义                                 |
| ----------------------------- | ------------------------------------ |
| `usage_missing`               | 缺少上游用量。                       |
| `usage_incomplete`            | 已取得部分用量，仍缺结算所需维度。   |
| `usage_invalid`               | 已取得的用量无法通过校验。           |
| `usage_conflict`              | 不同用量字段、别名或交付计数冲突。   |
| `response_body_limit`         | 上游响应超过网关字节上限。           |
| `upstream_outcome_unobserved` | 未确认上游终态。                     |
| `upstream_fee_unconfirmed`    | 已见上游状态或错误，费用尚不能确认。 |
| `ledger_commit_unconfirmed`   | 账务提交结果未确认。                 |
| `hold_expired`                | 预扣超期，Worker 将其转入待对账。    |

例如，实时 SSE 已提交 `200`，上游也返回 `200`，并发出 `length` 和 `[DONE]`，但最终用量缺少出账所需维度。若网关成功写出错误帧，日志可以同时看到 `client_http_status = 200`、`status = 502`、`terminal_error_code = invalid_upstream_usage`。尝试诊断保留原始停止原因和已确认的协议终态。若账务仍待对账，客户预扣为 `UNKNOWN`，对账原因为 `usage_incomplete`。 [对账原因定义](../packages/ledger/src/inference-attempt-diagnostics.ts) · [终止与对账判定](../apps/gateway/src/inference/telemetry.ts)

## 常见异常与处置

表中 HTTP 是网关对应的响应或终止状态。SSE 已提交响应头后，以「客户端 HTTP 状态」和「SSE 终止错误」为准。供应商自己的 HTTP 和业务错误码在调用详情里查看。

| 场景                               | 网关码与错误说明示例                                                                                                                                                                   | 怎么处理                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 模型达到长度限制且用量有效         | 通常 HTTP `200`，无请求错误码。显示「截断完成」「长度限制」和原始停止原因，例如 `length`、`max_output_tokens`、`max_tokens` 或 `MAX_TOKENS`。                                          | 按有效用量结算并释放多余预扣。需要确认是客户端上限、网关上限还是模型上下文限制时，对照原始停止原因和实际发送的参数。                                 |
| 用量缺失或不完整                   | `502 invalid_upstream_usage`。非流式可见 `Upstream omitted usage metadata`。流式错误帧可见 `Stream finished without usage metadata`。能识别时列出缺失维度。                            | 查上游最终用量和渠道用量映射。证据仍不足时，显示「缺少上游用量」`usage_missing` 或「上游用量不完整」`usage_incomplete`。                             |
| 用量无效                           | `502 invalid_upstream_usage`，例如 `Reasoning usage exceeds total output`。后台可记录「用量无效」及错误阶段。                                                                          | 核对上游计量值和适配器转换，取得可信用量前保留「上游用量无效」`usage_invalid`。                                                                      |
| 用量字段冲突                       | `502 usage_alias_conflict`，例如 `Provider usage aliases disagree` 或 `Provider cache write partitions disagree`。                                                                     | 取得最终用量并核对字段映射。证据不足时保留「上游用量存在冲突」`usage_conflict`。                                                                     |
| 上游响应体超过网关字节限制         | `502 invalid_upstream`，`Upstream response exceeds the configured size limit`。调用详情可见 `response_body_limit`，待对账时显示「上游响应超过网关字节上限」。                          | 网关停止读取。对照 `MAX_BODY_BYTES`、已知大小及出站输出参数排查。已发生的调用仍需用上游用量或账单确认实际费用。                                      |
| 客户端请求体超过入口限制           | `413 body_too_large`，`Payload exceeds the configured size limit`。                                                                                                                    | 缩小请求体。入口阶段未派发的拒绝不会产生上游费用。                                                                                                   |
| 上游限流                           | 通常 `429 upstream_rate_limited`，例如 `Upstream returned HTTP 429`。                                                                                                                  | 按渠道限流策略及 `Retry-After`（有值时）处理，允许且尚未开始交付时才可切换渠道。确认未执行或不计费时释放相应预扣。                                   |
| 上游鉴权或账户拒绝                 | `upstream_auth_error`，例如 `Upstream returned HTTP 401`。上游返回 `401`、`402`、`403` 的常规 HTTP 处理路径，网关返回 `502`。                                                          | 核对渠道凭证、模型权限和上游账户状态。依据上游执行或费用证据处理相应预扣。                                                                           |
| 其他上游 HTTP 或业务错误           | `upstream_client_error` 或 `upstream_error`，例如 `Upstream rejected request with HTTP 400`。已匹配的上游业务错误也可能出现在 HTTP `200` 响应里。                                      | 结合原始业务错误码修正参数、模型或渠道配置，按现有路由策略决定能否切换。终态已知但费用未确认时，可显示「未确认上游费用」`upstream_fee_unconfirmed`。 |
| 上游超时、连接中断或流缺少结束标记 | `504 upstream_timeout`，例如 `Upstream request timed out`，或 `502 upstream_error`，例如 `Upstream connection was interrupted`。流内可见 `stream_interrupted`、`stream_truncated` 等。 | 核对派发和结束标记。流已开始时结束当前流。可能已派发且终态未确认、费用证据不足时，显示「未确认上游终态」`upstream_outcome_unobserved`。              |
| 上游在流中明确返回错误             | 命中 Provider 规则时使用对应的 Gateway 错误码，未识别的业务失败归入 `upstream_error`。                                                                                                 | 保留上游终态和已取得的用量。还能写入错误帧时终止并记录实际写出的码。账务按费用证据处理。                                                             |
| 客户端断开                         | 请求交付为「客户端取消」，网关记录 `499 client_aborted`，`Client disconnected`。                                                                                                       | 未派发时释放预扣。已派发时按现有取消和结算规则处理，费用证据不足的一侧继续待对账。                                                                   |
| 账务提交结果未确认                 | `503 ledger_commit_failed`，例如 `Ledger could not confirm settlement`。显示「未确认账务提交结果」`ledger_commit_unconfirmed`。                                                        | 用原请求 ID 检查扣费、预扣和账本分录，确认原事务结果后再处理。                                                                                       |
| 预扣已超期，缺少结算记录           | Worker 记录 `hold_expired`，页面显示「预扣超期，缺少结算记录」。                                                                                                                       | 超期将未决账务转入待对账。按原请求补查上游凭证和账本，确认应结算或释放的金额。                                                                       |

[非流式响应与用量校验](../apps/gateway/src/inference/attempt/response/unary.ts) · [上游 HTTP 处理](../apps/gateway/src/inference/attempt/execute.ts) · [流式终止处理](../apps/gateway/src/inference/attempt/response/stream-attempt.ts) · [对账原因判定](../apps/gateway/src/inference/telemetry.ts)

## 待对账怎么处理

进入「财务对账 → 待处理异常 → 人工复核」，按请求 ID 查原请求。交付复核、等待达到 15 分钟的未决预扣和需复核的凭证都在此筛选内，同一请求只计一次。计时从进入对账开始，旧记录缺少开始时间时用预扣到期时间。时间本身不会触发扣款、放款或退款。非视频请求有入站日志，且终态缺失或状态码不小于 400，又没有已输出业务内容的记录时，Worker 在预扣到期清扫或已结算满 15 分钟后标记交付待复核。已按内容策略阻断的账单保留独立规则。缺少整条日志的历史请求仍需独立查证。

若原请求在清扫时仍在执行，暂记 `UNCONFIRMED`。当日志尚未结束，原调用携带诊断和匹配的冻结授权返回有效输出时，允许其在没有冲突回执的情况下完成结算，清除这条临时标记。已记录的人工决议优先。按字符计费时，复核用量中的 `characters` 来自原请求的输入字符数。

交付复核区分「未观察到业务输出」和「无法确认交付」。核对下行正文、调用诊断、供应商实际计量和客户侧证据。握手、SSE 心跳、仅计量的帧和上游 HTTP 200 都不能单独确认交付。音频、转录和翻译需有有效载荷，文件和批次创建需有资源标识，向量、审核和重排需有相应结果。HTML 错误页、空 JSON、纯空白音频增量、只有空白的转写或翻译文本及只有终止标记的媒体流均进入交付复核。已交付部分业务内容且用量有效时按实际用量结算。没有可信交付结论时保留待核。

网关日志显示成功而客户报告未收到响应时，财务在请求账务详情中核对请求 ID、时间、工单和下行记录。对尚未进入复核的普通已扣款请求，选择「发起交付复核」登记客户侧证据。仅填写工单编号和必要事实，不要复制密钥或原始请求内容。登记不改动费用。该记录随复核决定保留。视频任务和策略阻断按各自规则处理。

| 客户侧记录                 | 在「资金预扣 → 处理请求」选择 | 影响                                                       |
| -------------------------- | ----------------------------- | ---------------------------------------------------------- |
| 交付待复核，尚无账单       | 释放预扣，不收费              | 仅解除客户预扣。已确认供应商费用保留，未确认部分仍可查单。 |
| 交付待复核，核实有实际输出 | 按实际用量结算                | 按原价卡和授权校验。已存实测量和供应商成本必须一致。       |
| 交付待复核，已有账单       | 确认保留原扣款                | 留下复核决定，不生成新扣款。                               |
| 交付待复核，已有账单       | 退还剩余可退金额              | 按原退款规则扣除已退金额，保留原账单和供应商成本。         |

复核时记录依据。上游回执已单独核销供应商成本时，复核列表会补充相应尝试的客户用量。人工结算逐项比对该回执已提供的计量维度，已确认的量不可改写，缺失项需按原价卡补齐。其他尝试的回执不作为这笔客户结算的计量凭证。因写入失败重试时保持同一操作和结算参数。内容审核处置与异步视频任务仍按各自契约执行。

1. **先核对原请求及逐次调用。** 记录请求 ID、调用 ID、渠道、模型、发生时间、上游请求 ID、业务错误码和账本分录。先查是否已有扣费、释放、结算或回执。故障切换成功时，客户按选中的调用结算一次，前次未决供应商成本按对应调用单独核实。
2. **取得上游凭证。** 已配置回执查询且存在可用的上游请求 ID 时，符合条件的调用可由 Worker 自动查单。渠道或路由可配置原始响应体取值路径 `reconciliation_response_id_path`，例如 `metadata.receipt_id`。同时配置响应头时，合法响应头优先。流式连接在第一段内容前超时时，已读到的 ID 仍可用于查单。数字 ID 支持可精确记录的非负整数。没有该 ID 时，用渠道、调用 ID、时间和模型到供应商侧匹配，取得最终用量、已发生的费用或明确不计费的凭证。结束状态、输出上限和 HTTP 状态都不能单独证明应收金额。[自动回执查询条件](../packages/ledger/src/reconciliation-evidence.ts)
3. **处理客户及整条请求。** 请求处于「待对账」时，进入「资金预扣 → 处理请求」。未标记交付复核时，「释放预扣，不收费」会释放客户及该请求尚未结算的供应商预扣，提交前需确认两侧均可释放。应按实际用量结算时选「按实际用量结算」，填写请求发生时的客户价格版本、经核实的计费用量、以上游预扣币种计的实际成本及原因。按字符计费必须填写 `characters`。旧预扣缺少供应商成本版本时补填对应版本。仍处于「预扣中」的活跃请求会被账本拒绝人工处理。[整条请求处理规则](../packages/ledger/src/reconciliation.ts)
4. **只处理某次供应商费用。** 在「资金预扣」的上游预扣列表找到对应调用，点「处理」。客户预扣已离开「预扣中」且供应商租约已释放时，可以处理待对账的调用。预扣超期后，仍处于「预扣中」的供应商调用也可在客户预扣已进入「待对账」且供应商租约已释放时单独处理。选「未产生成本，释放预扣」或「已产生成本，按金额结算」，填写凭证编号、原因和适用的实际成本。提交后回查该次调用和账本分录。证据还不足时保留待对账。[供应商处理表单](../apps/front-admin/src/features/ledger/resolve-dialogs.tsx)

供应商超额复核确认后，请求账单的上游成本与毛利采用确认金额。确认金额有变化时，账单详情同时列出原始入账成本。

账本提交结果不明时，所有复查和对账都使用原请求 ID 或原调用 ID。重新发起一次推理会产生新调用，不能作为原请求的结算凭证。

## MiniMax 历史案例

2026-12-07 在本机 `stg_local` 只读核查，得到以下结果。[原请求详情](http://127.0.0.1:5173/requests/01a24c15-957d-7164-a412-10a63761eade)

| 字段                       | 数据库已记录的值                                              |
| -------------------------- | ------------------------------------------------------------- |
| 请求 ID                    | `01a24c15-957d-7164-a412-10a63761eade`                        |
| 调用 ID、渠道              | `01a24c15-958c-700e-9653-7b9f0d760995`、`minimax-openai`      |
| 上游 HTTP、网关终止日志    | `200`、`502 invalid_upstream_usage`                           |
| 客户及供应商预扣、扣费记录 | 两侧均为 `UNKNOWN`，无扣费记录                                |
| 历史记录中缺失的证据       | 错误详情、供应商请求 ID、停止原因、已提交给客户端的 HTTP 状态 |

这条请求的交付失败已经确定。旧数据只够确认网关无法取得可结算的用量，无法判断是否曾达到长度限制，也无法通过自动查单匹配供应商请求。下一步是用上述渠道和调用标识补查供应商凭证，再据凭证处理预扣。

## 部署和历史记录

核查该案例时，`stg_local` 的最新迁移为 `2026120606`，诊断表尚不存在。新字段和响应 ID 查询依赖 Gateway 数据库迁移 `2026120701` 与 `2026120702`、相应角色授权，以及 Gateway、Worker、Console API 和管理端的更新。新版可以回读旧记录已经保存的字段，历史停止原因和缺失的上游错误详情仍需要原始凭证。[诊断迁移](../packages/ledger/src/migrations/0040_inference_diagnostics.sql) · [响应 ID 摘要迁移](../packages/ledger/src/migrations/0041_generation_response_id_digest.sql) · [发布与验收](decisions/0015-inference-outcomes-and-reconciliation.md#发布和验收)

## 对话核费证据

显式要求缓存分区的 Chat 请求在 `/v1/generation` 中用 `tokens_prompt` 表示总提示量，`tokens_cached` 是其中的命中量。待核时已确认的提示、输出和思考量可查询，尚未确认的命中量及费用为 `null`。例如总提示 10、输出 5、思考 1，补齐命中 6 后总提示仍为 10，普通输入为 4。回执和人工结算不得遗漏或修改已知的思考量。对未按分区计价的历史协议保持原有口径。

仅有中途样本时不能据此按终态结算。启用输入上界的请求收到终态输入超界证据后停用该证明，即使输出缺失或随后断流。审核拦截有完整实报时继续使用审核计费策略，缺失终态证据时不按收紧后的预算猜测用量。
