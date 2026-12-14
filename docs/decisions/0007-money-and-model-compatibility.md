# 0007 金额契约与模型兼容边界

## 决定

保留 10^-18 币种单位、NUMERIC(38,0)、十进制整数字符串和 BigInt 有理数计算，不新增计算依赖。供应商成本、客户报价和实际收费均按各自捕获的不可变费率，对一个计价对象的全部维度求和后一次向上取整；不得提前按 token、维度或展示位数舍入。该规则不改变历史账单。单次原子化误差小于一个 atom。修改舍入契约需要新的显式迁移决定。

Gateway 是技术钱包，启用币种以已配置的对应币种费率为准，不提供换汇、支付或发票接口。业务系统须维护实际支持的币种和渠道规则；充值传入已确认的整数 atoms。展示金额不能反向覆盖账本。对外收付款在业务系统按币种和渠道最小单位统一量化，记录原始 atoms、实际支付金额及尾差的去向；不得逐次把微计费舍入到分。Gateway 不猜测支付渠道的舍入规则。

缓存写入保留供应商合计 cache_write_tokens，并新增 cache_write_5m_tokens、cache_write_1h_tokens。合计用于总 token 统计和已有合计费率；明细用于不同 TTL 的差异费率，同一费率禁止同时定价合计和任一明细。只有收到的明细可用于计费，缺失值不按零处理，不从历史合计猜测 TTL。完整明细之和必须等于合计，缺少合计但明细完整时可精确求和。实际用量同时报告合计和单项明细时，该项明细不得超过合计。协议解析和账本结算均校验这些约束。Gateway 遇到冲突时返回 `usage_alias_conflict`，预扣进入 `UNKNOWN`。新合计快照不得沿用旧明细。

按供应商用量终结结算时，客户或供应商的非零 TTL 费率需要对应的明细。非零合计费率需要明确的合计，或同时提供 5 分钟和 1 小时明细供账本精确求和。上游报告了缓存写入计数但证据不全时，非流式响应返回 HTTP 502，已开始的流通过 SSE 错误事件报告 `invalid_upstream_usage`。两种响应使用相同错误码，预扣保留为 `UNKNOWN` 待对账。完全省略缓存写入字段的响应可照常结算。明确报告总写入量为零且明细无非零计数时，该响应的缓存写入成本为零。

OpenAI Responses 的 `input_tokens_details.cache_write_tokens` 和兼容 Chat 的 `prompt_tokens_details.cache_write_tokens` 都表示纳入总输入的缓存写入。未命中输入量等于总输入量扣除缓存命中和写入。同一响应同时报告标准字段和插件配置的写入合计时，各值必须相等。合计用于按总量计费，按 TTL 计费仍要求对应的明细。Responses 同一事件的外层 `usage` 和内层 `response.usage` 属于同一份快照。输入、输出、缓存命中、未命中、写入合计、TTL 分项、推理和多模态 token、工具计数、搜索单元、页数与媒体时长可分置两层，秒和毫秒按精确值核对，重复证据必须一致，冲突时保留预扣待对账。

Responses 只在外层报告用量时，仍须结合内层 `response.output` 和 `response.tool_usage` 核对托管工具计数。外层和内层的搜索请求回执具有同等效力，同时出现时必须一致。已有生成的正文、推理、函数调用、自定义工具调用或客户端工具搜索调用时，最终输出 token 为零会触发 `usage_alias_conflict`，保留 `UNKNOWN`。原生 Chat 音频和 Gemini 媒体可由对应的正数媒体用量单独计量。流式和非流式使用相同判据。

## 适配与扩展

Gemini 和 Vertex 的标准模型路径接受短名和 `models/{model}`，生成和计数均只加入一次资源前缀。自定义部署路径保留完整的部署标识。原生零预算表示关闭思考，已声明推理能力的型号须明确支持关闭。Gemini 2.5 Flash 和 Flash-Lite 允许零预算，2.5 Pro 和按等级配置的型号拒绝零预算。目标型号明确禁止关闭推理时，Chat 的 `thinking.type=disabled` 和 `reasoning_effort=none` 都在派发前拒绝。出站 Chat 的 `include_stream_usage_option=false` 禁止自动附加用量选项，原生请求显式携带的字段仍按请求策略处理。

Provider 执行器选择协议和目标型号配置，再调用共享编解码器。OpenAI、Claude 和 Gemini 的内置型号能力归属 Provider 适配层。插件修订可通过 `model_profiles` 为上游型号声明推理映射和按出站协议约束的参数。渠道和路由的 `model_profile` 按优先级覆盖这些配置。模型能力随修订固定。Gemini 和 Vertex 内置修订声明型号与资源名，已有自定义配置通过修订迁移固化原默认语义。普通请求复用同步计划，私有协议和需接管完整客户端请求的插件使用 WASM。新增线协议须覆盖响应、流终态和计量验收。

Messages 显式指定 `adaptive` 时，推理等级仍可交由上游决定。共享跨协议转换在 `reasoning.adaptive_by_default` 已确认目标行为时保留默认推理模式，否则严格模式拒绝候选，兼容模式报告省略 `thinking.type` 后采用上游默认。摘要显示和实际推理用量独立处理。配置位置见[路由与执行](../../routing-and-execution.md#协议与请求策略)。

路由 `request_policy` 的顶层字段约束使用客户端协议。`request_policy.upstream` 可以按出站协议声明目标模型的 `allowed_parameters`、`blocked_parameters`、`parameter_ranges` 和 `parameter_values`，在供应商载荷改写后检查。模型版本、部署与地域用独立路由管理，策略变更审计沿用配置审计。仅按指定字段路径执行检查。空策略保留原生透传，具体型号的兼容性以已验证的路由配置和联调结果为准。

跨协议转换只能处理已声明的字段及嵌套语义，不可表达的 effort、严格模式、缓存控制、未知嵌套字段及非图片媒体返回 422/conversion_loss。原生请求保留符合计量限制的扩展字段。在线推理对客户端请求及适配后载荷校验计量限制。同步准备的候选在预扣前检查适配后载荷，动态适配在发送前按已声明的目标协议检查最终载荷。签名插件使用私有线协议时负责其转发参数的语义。请求多个候选或包含多份旧版 Completions 提示词时返回 `422/billing_ceiling`。Responses 的托管会话、存储条目或模板引用，Gemini 的托管缓存及 Anthropic 的容器续用返回 `422/unmetered_context`。无计量维度的服务端工具返回 `422/unmetered_tool`。同步准备路径在候选预留报价和 PG 预扣前完成转换与策略校验，动态准备路径在派发前校验并释放不兼容候选的预扣或切换备选。故障切换复用本次路由快照。

Provider 兼容层负责校验 `messages_compat` 指定的诊断字段和插件清单。字段必须是请求自身的单段安全字段，且不能与已知协议参数重名。公共协议解码器只接收已验证的可省略字段和本次请求允许的思考转换能力。

从 Messages 转换到声明了 `messages_compat` 的 Chat 路由（内置 DeepSeek 修订默认配置 `envelope_field="dsh_plugin_packages"`、`effort_values=["low","high","max"]`、`prefix_reasoning_history=true`）时，Gateway 可以省略该版本 1 插件包诊断元数据字段，省略时通过 `x-gateway-dropped-fields` 报告。原生 Messages 请求保留该字段。目标声明单段 `reasoning_field`、请求携带有效清单且 `output_config.effort` 在配置允许的取值中时，未携带预算和显示选项的 `thinking.type=enabled` 可与该 effort 一起转为 Chat 的 `reasoning_effort`。助手轮开头的无签名思考历史经请求审核后映射到同轮的 `reasoning_field`，保留与工具调用的对应关系。畸形清单、无法表示的思考预算和签名历史仍按严格转换契约返回 `422/conversion_loss`。显式关闭推理仍沿用 Provider 型号配置所选的 `thinking.type=disabled`。

Chat 与 Responses 之间保留 `developer` 角色、JSON 模式以及目标可表达的 schema 名称、描述和严格性。模型是否支持这些字段由出站路由的能力和参数策略约束。Responses 和 Chat 的原生拒答以及 URL 引用按目标协议编码。流式引用使用目标文本的字符位置，并在内容被审核改写时清除过期位置。已配置输出审核时，引用标题也经过审核。

Responses 转换到其他会话协议时省略仅供客户端追踪的 `client_metadata`，通过 `x-gateway-dropped-fields` 报告。命名空间中的客户端工具使用稳定且无冲突的出站名称，响应恢复原工具名称与命名空间，沿用原调用 ID 和工具种类关联后续工具结果。别名分配保留当前声明和历史中的顶层名称，同一组工具的声明顺序不影响别名。强制选择的工具必须已经加载，不能用出站别名冒充客户端工具名。客户端工具搜索通过函数调用返回客户端，客户端提交搜索结果后才向上游提供其中的延迟加载工具。原生 Responses 保留原结构。服务端工具仍需经过计量校验。

Gemini 跨协议请求可读取 `generationConfig.responseFormat.text` 以及原有的 MIME 与 schema 字段。JSON MIME 需配合唯一的 schema，以保留顶层值类型。旧版 `responseSchema` 的类型枚举、可空类型和 ProtoJSON 整数计数转换为标准 JSON Schema，同时识别驼峰和蛇形字段名。旧版 `propertyOrdering` 需要目标支持特定字段顺序，跨协议时返回 `422/conversion_loss`。向 Gemini 转换 `json_object` 时，使用兼容的 MIME 与对象 schema 约束顶层对象。向 Claude Messages 转换 `json_object` 时，strict 要求能保留结构约束并返回 `422/conversion_loss`。compat 使用系统指令请求 JSON，并报告 `response_format.json_object` 降级。模型或渠道的额外限制仍由 Provider 配置和路由策略声明。

重放 Chat 和 Responses 助手历史时保留拒答类型及正文，拒答文字纳入输入审核和字符计量。转换为 Chat 时，单独的拒答使用 `content` 中的拒答片段。兼容模式下同一助手轮的拒答、正文和工具调用一起编码，调用结果紧跟调用。其他消息打断同一批调用结果时返回 `422/conversion_loss`。跨协议读取合法的历史 URL 引用、词元分数和助手阶段时，保留正文和拒答，省略这些响应元数据。畸形的上游拒答导致转换失败。

固定回归样例取自 OpenAI OpenAPI 2.3.0、Gemini v1beta Discovery 修订 20261130，并以 Claude 的结构化输出文档为依据验证其对象限制。运行测试不访问供应商，样例涵盖 JSON 对象、schema、历史重放和 SSE。 [固定样例](../../tests/fixtures/protocol-json.json) · [OpenAI OpenAPI](https://github.com/openai/openai-openapi) · [Gemini Discovery](https://generativelanguage.googleapis.com/$discovery/rest?version=v1beta) · [Claude 结构化输出](https://platform.claude.com/docs/en/build-with-claude/structured-outputs#objects-with-arbitrary-keys)

跨协议强制选择函数时，函数必须已声明且选择器名称唯一。Chat、Messages 和 Responses 的历史记录中，一次调用至多接受一次结果。调用和结果的 ID 必须非空且不能全是空白字符。有待答调用时必须按 ID 配对。输出受长度或内容过滤限制时，Responses 的函数调用标记为 `incomplete` 并保留已生成的参数前缀。正文改写后移除失效的 Chat 引用偏移，原文不变时保留引用。

转换工具调用时，结果必须对应到原调用：

- **请求中的 ID**：Gemini 调用缺少 ID 时，按出现顺序生成请求内唯一的 ID，保持历史前缀稳定。显式 ID 与已分配的出站 ID 冲突时，只重命名后来的调用及其结果。结果优先按源 ID 匹配。没有 ID 时先匹配最早一个同样省略 ID 的未应答同名调用，其次按原来的同名顺序匹配。仍无 ID 的结果转换到 Chat、Messages 或 Responses 时返回 `422/conversion_loss`。
- **响应中的 ID**：上游未提供 ID 时，随机生成，避免与后续轮次重复。Gemini 签名工具调用跨协议时，客户端工具调用 ID 携带不透明的续轮数据。下次发往 Gemini 时，在原调用部位恢复签名及原生 ID（如有），并在对应结果中使用同一原生 ID。
- **结果内容**：Chat 工具结果的文本段用换行连接，内容缺失或为 `null` 时转为空文本，图片在 Messages 和 Responses 中保留为图片。Gemini 的对象结果转换为 JSON 文本。无法表达的内容返回 `422/conversion_loss`。

Chat 流中的文本段数组按原顺序转换，无法表达的内容段返回 `conversion_loss`，与非流式响应一致。跨协议生成的 Chat SSE 共享同一个创建时间。原生转发及跨协议生成的 Chat SSE 均按客户端原始 `stream_options.include_usage` 决定是否发送用量。供应商用量的采集和账本结算独立于此选项。用量尾帧采用用于本次结算的用量，其中可包含路由已启用的估算。

Gemini 跨协议响应可略过独立的思考签名元数据。媒体或其他无法表示的响应内容附有签名时返回 `conversion_loss`，已开始的流通过 SSE 错误事件结束。原生 Gemini 响应保留媒体及其签名。

数值范围按实际转发的精确十进制字面量比较，不允许二进制舍入跨过边界。

## 迁移与验收

schema 2026111201 增加路由 request_policy 并更新数字维度校验；由既有离线 --upgrade --quiesced 路径升级，包括 2026111102。升级不改写费率、历史用量、账单或余额。新增 TTL 费率只能在新版本应用与 worker 全部部署后启用；回退旧应用前必须停用新维度费率并排空新维度作业，不支持旧版本读取新维度。

回归覆盖嵌套参数丢失、媒体误转换、混合 TTL 精确计价和缺证保留预扣、合计明细重复收费、路由筛选与策略变更、历史 schema 升级。厂商真实账号验收另按模型版本维护请求、响应、流终态和用量样例；mock 通过不宣称全模型兼容。运行项目全部规定门禁并独立审查。

## 外部依据

- [Anthropic effort](https://platform.claude.com/docs/en/build-with-claude/effort)
- [LiteLLM 支持的参数和省略策略](https://docs.litellm.ai/docs/completion/input#translated-openai-params)
- [DeepSeek Harness 插件包清单](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/llm/plugin-package-inventory-deepseek/README.md)
- [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/)
- [Gemini 思考签名](https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures)
- [Google 生成内容的思考设置](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking)
- [OpenAI 函数调用严格模式](https://developers.openai.com/api/docs/guides/function-calling#strict-mode)
- [Anthropic 缓存明细与差异价格](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)
- [支付渠道金额单位示例](https://docs.stripe.com/currencies)

## Messages 流中的计量与工具调用

同一帧同时出现 `usage` 与 `message.usage` 时，按计量维度核实一致性。相同字段只计一次，互补字段合并，缓存写入总量还必须符合各有效期分量。计量冲突时不据此自动扣款，留待对账。工具调用的首帧可包含完整参数，空对象可作为后续增量的占位符。到内容块结束时仍没有参数增量，则将空对象交付给目标协议。启用估算且缺少终态计量时，原生与转换路径均按一次空对象计入工具参数。完整对象与非空增量同时出现时拒绝有歧义的转换。
