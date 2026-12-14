# 路由、重试与流式完成

公开推理在 Gateway 进程内完成编排，账务由 `@gateway/ledger` 提交 PostgreSQL。[系统架构](architecture.md) · [ADR 0009 推理请求数据流](docs/decisions/0009-enterprise-gateway-worker-architecture.md#34-网关推理请求的数据流)

## 从准入到发出

1. 入口检查节点容量、可选 IP 限额和请求体预算。验证 Key、计费账户和模型权限后获取账户 RPM、TPM 及并发许可。使用共享 Redis 时由其原子处理配额，未配置时可用节点内限流。
2. 使用同一个目录快照加载候选。按渠道状态、熔断、冷却、优先级和模型策略排序。支持 `WEIGHTED`、`ROUND_ROBIN` 与 `LEAST_LATENCY`。默认自适应规则和兼容判定见 [自适应路由](docs/adaptive-provider-routing.md#3-选路策略与配置)。
3. 按候选执行内容策略并准备上游请求，核对原生字段、允许的计量维度、报价和输出上界。供应商插件决定协议适配，Gateway 负责真实传输、鉴权与安全出站。
4. Ledger 创建客户预扣与首次物理尝试。带幂等键的重放根据账户、操作及请求指纹判定，返回已有请求状态或冲突。支持预建连接的路径可在预扣前取得连接，实际请求在预扣后发送。派发前核对渠道许可及插件状态。

## 切换与完成

重试沿已排序的候选向后选择，按第一条实际预留的路由预算收口。路由 `retry_policy.max_attempts` 默认 3，可设为 1 至 10。实际次数受候选、期限、限流、策略及已交付内容约束。显式自适应策略可进一步收紧切换边界。

确定未执行的尝试可释放其供应商预扣。结果不明时保留旧尝试，只有路由允许且满足额外限制时才切换。备选重新执行自己的输入策略和报价，账本以原请求 ID 转换供应商尝试，并在需要时补足客户预扣。已收到输出的流沿同一尝试结束。路由器与发布扩展见 [ADR 0010](docs/decisions/0010-provider-plugin-architecture.md) 和 [ADR 0012](docs/decisions/0012-plugin-revisions-and-provider-verification.md)。

OpenRouter 风格的 `models` 备选沿用请求 ID、幂等身份和首包时间预算。已有预扣时，只有明确失败且没有未决尝试的请求可以换模型。账本在同一事务按新模型重新分配客户预扣并切换供应商预扣。账户和 API Key 各对公开请求做一次限流，TPM 使用输入估算加上具备活动、插件版本有效且符合币种和供应商偏好的路由的候选模型中的最大输出预算。输出估算沿用 4096 token 上限，显式请求上限仍约束各备选的实际输出。账户允许的渠道和请求允许的渠道同时生效，两侧屏蔽规则合并，账户要求零数据留存时所有候选都须满足。性能偏好排列备选优先级。价格上限按账单币种比较实际费率，提示和完成按每百万 token，单次请求和图片按单位。

`provider.sort: "price"` 和 `:floor` 使用同一个请求时点的有效客户价，以计费账户币种和整数原子单位对预计预扣排序。排序使用入站请求的字数、图片数量和输出上限，适用汇率、账户价格条件与分段价卡。客户价暂时无法报价的候选位于已报价候选之后。当前模型缺少有效汇率时，可按同一请求时点尝试允许回退的候选模型。派发前按最终上游请求重新计算实际预扣，结算按供应商用量和冻结价卡执行。

非流式响应在受限缓冲内验证并提取用量。对话 SSE 与媒体 SSE 使用各自的终态识别、背压和计量路径。成功 JSON 和 SSE 成功终态等待 PostgreSQL 结算确认。事件认领和确认属于结算后的 Outbox 投递。断流、取消、超时和停机触发资源清理，按可信用量、估算规则或 `UNKNOWN` 收口。详见 [资金链路](funds-and-billing.md#请求链路)。

## 协议与请求策略

Messages 客户端可在自定义工具上设置布尔字段 `eager_input_streaming`。使用 Chat 或 Responses 上游时，网关将已开启工具的参数分片转换为 `input_json_delta`，客户端可以在参数 JSON 完整前收到分片。Chat 的工具名可能分帧到达，网关等到收到调用 ID、匹配的工具名和首段非空参数后才开始交付。已经开始交付的工具若改变身份，网关中止转换。并行调用按 Messages 内容块顺序交付。未开启的工具在参数收齐并通过 JSON 校验后交付。Responses 上游明确因输出限额截断工具时，Messages 流保留参数前缀，结束原内容块，并发送 `stop_reason: "max_tokens"`。非流式请求忽略该设置。Gemini 上游的流式转换暂不支持开启此选项。

需要保留 `cache_control` 时应配置原生 Messages 渠道。转至 Chat 时，严格模式会拒绝无法保留的缓存控制，兼容模式会在 `x-gateway-dropped-fields` 中报告省略的缓存字段。工具参数的提前交付在两种模式下均可用。

Provider 计划在出站编码前解析目标协议和型号能力，并按当前目录快照复用。声明式 `model_profiles` 以实际 `upstream_model` 选择配置，`*` 声明该插件的通用配置。优先级依次是插件通用配置、插件型号配置、渠道 `adapter_config.model_profile`、路由 `adapter_overrides.model_profile`。`reasoning` 整体替换，`parameters` 与 `conditional_parameters` 按出站协议覆盖。两者使用与路由出站策略相同的字段与数值约束。条件规则通过 `path` 和 `values` 匹配最终载荷，再执行 `policy`，例如 GPT‑5.2 开启思考时拒绝采样参数。已发布的插件和渠道绑定继续走现有目录发布流程。预览校验入站和出站请求，可传 `output_bound` 和 `request_policy`。发布预检从绑定的型号和路由取得这些约束，并检查声明式对话路由允许的普通和流式模式。预览与发布样例保留精确数字。

`model_profiles.request_aliases` 按入口协议声明已知参数的别名。每条规则使用 `source` 和 `target` 复制已有标量参数，或用 `when` 和 `value` 匹配明确的值并替换。例如 Chat 的 `{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}`。对象匹配要求字段和值全部相同。首批目标为入口协议已有的采样、并行工具和推理档位标量。别名源须为扩展字段，Chat 的 `thinking` 可通过显式匹配声明。模型、输出上限、工具、会话引用和收费参数由原生协议和 Gateway 校验。

服务同一系列模型的插件可以在 `model_profiles["*"]` 声明共享规则，并按上游型号覆盖例外。KIE Anthropic 的 Claude 模型共享 Chat 参数别名，推理能力仍按上游型号和协议配置。参数转换成功只说明请求保留了原语义，上游仍可能拒绝该参数值。

别名在共享解码前应用。原始请求和归一化请求均受入口策略约束，入口白名单须允许原字段及对应规范字段。冲突值返回 `400 invalid_request`。已提供的别名形态不匹配规则时，按该路由原有规则处理。新增的跨协议关闭思考映射要求目标能力已显式声明。既有 `reasoning` 作为型号默认值，`reasoning_by_protocol` 可按实际出站协议覆盖；Chat 出站配置可使用 `chat_disable_via: "thinking_disabled"` 生成原生开关。别名归一化后的字段参与客户与供应商定价，最终载荷必须保留编码后的别名值。Provider Preview 使用相同的准备和校验流程，通过 `parameter_compatibility` 返回入站、出站协议、应用过的别名和兼容模式省略的字段。配置 `request_input: "client"` 的 WASM 插件负责自己的输入变换，发布预检拒绝将共享别名绑定到这类路由。

插件发布可在 `samples[修订 UUID].parameter_cases` 提供按 `operation`、可选 `upstream_model` 和 `stream` 选择的请求样例。预检核对 `expected_aliases`（源字段名）和 `expected_dropped_fields`（默认空数组），并拒绝未匹配到发布目标的样例。DeepSeek 内置预设和 [KIE Claude 声明式修订](plugins/kie/kie-anthropic.plugin.json) 可作为参考，已绑定渠道通过独立的插件发布切换到新修订。

已声明出站协议的 WASM 插件可设置 `request_input: "client"`，直接接收客户端协议的请求体并自行编码。配置的 `request_transforms` 作用于该插件返回的出站载荷。宿主按声明的出站协议检查最终请求、限制输出 token 并负责鉴权、传输与结算。已有 WASM 修订继续接收转换后的请求体。

协议转换覆盖 Chat、Responses、Messages 和 Gemini 已支持的文本、图像、工具、采样和结构化输出字段。严格模式拒绝不可表达的语义，兼容模式按字段策略标记省略。原生请求继续服从上游字段和计量规则。Messages 格式可用于 Bedrock 适配，Vertex 使用 Gemini 适配。当前可用协议和公开路径见 [API 契约](api-contracts.md)。

跨协议请求无法保留非空推理历史时，严格模式返回 `422/conversion_loss`，兼容模式报告 `reasoning_history`。目标为 Messages 时可保留带签名的思考块。配置了 Chat 推理文本字段的目标可以收下文本，签名丢失会在 strict 下返回 `422/conversion_loss`，在 compat 下以 `reasoning_history.signature` 报告。跨协议解码 Gemini 工具结果时必须提供对象形态的 `functionResponse.response`。Responses 非流式转换要求上游提供 `output` 数组。转成 Chat 时，URL 引用随正文保留并按合并后的正文调整字符位置。目标协议无法表达的引用返回 `502/conversion_loss`。正文被审核改写时移除原引用位置。

跨协议 `compat` 模式按源协议读取对话消息外层，只转换协议认识的字段。Chat 和 Messages 的 `messages[]`、Responses 的消息类 `input[]` 和 Gemini 的 `contents[]` 可以直接携带客户端扩展字段，例如数字 `stepSeq`、历史消息的 `id` 和 `model` 标签、或对象形式的界面上下文。工具调用 ID 和 Responses 项目引用由协议自身校验。网关按字段所在的位置判断语义。消息中的历史型号标签会省略，请求顶层的 `model` 用于路由。预览及 `x-gateway-dropped-fields` 最多记录 16 个可安全表示的扩展字段路径，超出或无法安全表示的路径用该消息位置的通配路径归并。指标按协议及消息位置汇总。

入口策略先检查原请求。协议语义字段按各自的角色、类型和目标能力校验，顶层参数、内容块、工具对象及非消息类 Responses 输入项继续执行原有校验。原生请求由目标端点和插件处理。严格模式在发现无法表达的字段时返回带路径的 `422/conversion_loss`。独有参数通过插件映射或编码。可提前生成出站请求时按出站内容估算预扣。共享跨协议转换需要在生成出站请求前估算时，也排除将省略的消息扩展。账户及 API Key 的 TPM 入站估算在全部候选都采用该转换时应用同一规则。路由通过现有的 `conversion_mode` 使用这套规则。

OpenAI Chat 和 Responses 历史文本块中的 `annotations` 和 `logprobs`、Chat 助手消息外层的同类字段，以及 Messages 历史文本块中的 `citations` 属于显示元数据。跨协议 `compat` 接受空值或对象数组，也接受 Chat 助手消息外层以 `content` 和 `refusal` 分组的 `logprobs` 对象。转换保留正文并报告省略的字段。共享转换的入站 TPM 和预扣估算采用同一边界。非文本块的结构、引用输出和原生转发继续按各自协议处理。

跨协议转换会保留用户内联 WAV 或 MP3 音频的字节和顺序。Chat 和声明支持该形态的 Responses 目标使用 `input_audio`，Gemini 使用 `inlineData`。目标能力可通过插件的 `model_profiles.<upstream_model>`、渠道的 `adapter_config.model_profile` 或路由的 `adapter_overrides.model_profile` 声明。配置示例 `"input_audio_formats": {"gemini": ["wav", "mp3"]}`，上层配置按出站协议覆盖，空数组可禁用该协议的跨协议音频转换。未经声明的目标、Messages 目标、远程音频和不支持的格式在派发前返回 `422/conversion_loss`。原生音频请求由目标协议处理。TPM 和上下文准入按 PCM WAV 音频数据块的时长估算音频 Token，压缩或无法取得时长的内容按字节数估算。客户和供应商的最终扣款仍使用上游实际用量。

Responses 工具参数的完整快照只补充未收到的后缀，已收到的增量只计量一次。Gemini 省略值为零的候选 token 数时，使用同次响应已收到的输入和思考计数以及终态总量核对零值。总量与思考计数可分别出现在终止帧和用量尾帧。

Responses 和 Messages 的工具结果均可同时携带文本和图片。转换到 Messages 或 Responses 时，文本和图片均保留在对应工具结果块内。Messages 无法表达显式的 `low` 或 `high` 图片细节，`compat` 会保留图片并标记细节省略。转换到 Chat 时，`compat` 在连续工具结果之后附加带来源说明的图片用户消息，并用 `function_call_output.image_role` 标记语义变化。目标模型需要支持图片输入。严格模式保留对这一 Chat 转换的拒绝。原生 Responses 和 Messages 保留客户端工具结果。Gemini 的跨协议图片工具结果返回 `conversion_loss`。OpenAI 兼容渠道使用生效的普通、流式或覆盖地址判定标准 Chat 和 Responses 路径。

Responses 工具结果跨协议转换时需要可关联的 `call_id` 和 `output`，缺失时返回 `422/conversion_loss`。自定义 Chat 和 Responses 地址只有在路径及有效查询参数相同的情况下才视为同一端点。原生和插件生成的 Gemini 请求禁止同时设置 `thinkingLevel` 与 `thinkingBudget`，预算必须是精确的 32 位整数。Gemini 4 使用级别，Claude Opus 5.5 使用自适应推理。

每条路由可配置 `request_policy`。内容策略处理后的请求体在协议转换和供应商请求改写前接受检查。其中 `allowed_parameters` 检查顶层字段，`blocked_parameters` 禁止指定点分路径，`parameter_ranges` 校验数值范围。路径中的 `*` 展开一层。白名单以传入此阶段的请求字段为准。路由更新替换整个策略，`{}` 清空。权限与插件修订变化按 [配置快照和撤销规则](docs/decisions/0012-plugin-revisions-and-provider-verification.md) 生效。

`request_policy.upstream` 按出站协议 `chat`、`responses`、`messages` 或 `gemini` 配置该路由目标模型的字段约束。可使用同样的白名单、禁止路径与数值范围，也可通过 `parameter_values` 为指定路径列出接受的字符串。只检查实际存在的字段。网关在协议转换、供应商改写及输出上限处理后校验出站载荷，声明出站协议的 WASM 路由在插件返回载荷后校验。违反该约束返回 `422/unsupported_capability`，仍可尝试兼容的备选路由。同步准备路径在预扣前完成校验。数字范围使用实际转发的精确十进制值，例如跨协议转换后的 `topP`。可由网关校验的出站载荷必须保留已参与报价的 `service_tier`，否则以 `422/conversion_loss` 拒绝该候选。

Chat 或 Responses 的推理等级 `none` 转换为 Messages 的 `thinking.type: disabled`。若路由目标模型不支持关闭思考，可在 `upstream.messages.parameter_values` 为 `thinking.type` 声明该模型接受的值。

Messages 的 `thinking.type: "adaptive"` 省略 `output_config.effort` 时，网关不会为跨协议请求补写推理等级。已验证上游默认会进行自适应推理的部署可设置 `reasoning.adaptive_by_default: true`。该设置放在插件的 `model_profiles.<upstream_model>`、渠道的 `adapter_config.model_profile` 或路由的 `adapter_overrides.model_profile` 中，并沿用推理配置的整体覆盖顺序。没有声明时，严格模式拒绝不能保留显式自适应启用语义的候选，兼容模式采用上游默认并将 `thinking.type` 记入 `x-gateway-dropped-fields`。原生 Messages 路由透传显式的 `adaptive`。客户端既未指定思考模式也未指定等级时，网关沿用上游默认。

Messages 的 `thinking.display` 单独控制推理摘要是否可见。`summarized` 请求 Responses 的 `reasoning.summary: "auto"` 或 Gemini 的 `includeThoughts: true`，可独立于等级或预算发送。`omitted`（以及 Gemini 显式 `includeThoughts: false`）通过网关的共享 JSON 和 SSE 转换器隐藏上游发回的推理内容，结算使用原始用量。Responses 省略 `reasoning.summary`，已有 Gemini 推理配置时显式发送 `includeThoughts: false`。Chat 可以通过网关隐藏推理内容，显式 `summarized` 需要支持摘要的上游；Chat 启用内容审核时，`reasoning_content` 与已声明的 `reasoning_field` 会一并经过一元与流式审核。若渠道支持 Responses，可在 Messages 路由的 `adapter_overrides` 中设置 `path_override: "/v1/responses"` 和 `upstream_protocol: "responses"`。原生 Messages 路由透传该字段；声明 `request_input: "client"` 的跨协议 WASM 插件也会由宿主保留该显示选项和 `eager_input_streaming`。

转发至 Gemini 时，Gemini 3 和 4 的插件模型配置声明 `thinkingLevel`，Gemini 2.5 的配置声明 `thinkingBudget`。预算型模型通过 `reasoning.budgets` 指定可转换的等级，`minimal` 默认取该配置的最低预算。正数预算至少留出一个 token 给回答，适配器改写造成预算占满最终输出上限时拒绝该候选。`none` 可用于 2.5 Flash 和 2.5 Flash-Lite。不支持的型号、等级或关闭思考请求返回 `422/conversion_loss`。反向转换保留 Gemini 的明确等级和零预算，兼容模式会报告省略无法转换的正数预算。Responses 可以通过 `reasoning.summary` 表达 Gemini 的摘要请求。

Chat 转 Responses 时，函数工具的 `strict: true` 和 `strict: false` 随 schema 一并保留。Chat 省略 `strict` 时，转换后写入 `strict: false`，保留 Chat 的默认行为。Responses 转 Chat 时保留显式的布尔值。转换到无法落实严格校验的目标协议时返回 `422/conversion_loss`。

Chat 和 Responses 之间转换会保留 `prompt_cache_key`。目标协议无法表示该提示时，严格模式拒绝字符串值，兼容模式记录字段省略。Chat 的 `tool_calls` 独立于消息正文。源协议在工具调用之后插入同一回合的文字或图片时，严格模式返回 `422/conversion_loss`，兼容模式在转换记录中标出 `tool_calls.content_order`。来源为 Responses 的拒绝正文跨协议流式输出时返回 `conversion_loss`，原生 Responses 流保留该事件。 拒绝正文出现在增量、内容块或完成快照时执行同一规则。Responses 成功终止帧提供嵌套状态时，该状态必须与帧类型一致，嵌套失败状态或错误会终止请求。

声明式插件可为端点指定 `protocol`，另有流式路径时可用 `stream_protocol` 声明它的协议。渠道或路由覆盖路径时，可通过 `upstream_protocol` 明确指定协议。升级会将已登记的旧 MiniMax Chat 端点和路径覆盖转换为显式配置。供应商的模型能力由插件 `model_profiles` 声明。Gemini 和 Vertex 内置插件均声明已支持的型号及资源名，名称相同的自定义插件使用自己的配置。供应商额外报告缓存命中与未命中量时，可用 `usage_cache_partition` 声明用量对象内的字段名。解析器校验完整分项与总量，即使三项来自不同流帧。提示与未命中已知时，缓存命中取两者之差。仅有未命中时，该计数仍约束总量与后继终态。DeepSeek 内置插件声明其缓存分项字段。已有自定义插件或渠道仅在显式声明缓存分项或旧命中别名时识别该私有格式，依赖历史隐式识别的渠道需要补齐配置以沿用原计费分项。Chat 上游可以通过 `reasoning_field` 声明消息和增量内的推理文本路径，客户端协议使用自己的标准字段。Chat 历史中的私有 `reasoning` 若交给共享跨协议转换器，会收到 `422/conversion_loss`。自定义用量方言只采用插件提供的用量。Azure 请求的 API 版本取出站 URL、渠道凭证或插件配置。

MiniMax 提供 [Messages 渠道配置](plugins/minimax/minimax-anthropic.plugin.json) 和 [OpenAI 兼容文本及媒体渠道配置](plugins/minimax/minimax-openai.plugin.json)。两个配置均可直接登记为声明式供应商插件。渠道地址、型号、价格及 API Key 由目录单独管理。真实接口、缓存分项和账本算例见 [2026-12-01 验证记录](docs/reviews/2026-12-01-minimax-gateway.md)。

旧版 MiniMax Chat 端点 `/v1/text/chatcompletion_v2` 由插件的 `openai_chat` 方言和端点配置决定。`reasoning_split` 可随原生 Chat 请求透传，含该扩展的请求跳过通用文本输入估算。跨协议请求若交给共享转换器处理该扩展，会收到 `422/conversion_loss`。依赖 `base_resp.status_code` 判定视频失败类别的插件须在 `async_task_config.error_code_path` 中声明该字段。
