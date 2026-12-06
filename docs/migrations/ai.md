# `@gateway/ai` 重构设计

2026-12-06 · 第四版，替代同日第三版 · 已实施（含 R14）· 包名同日由 `@gateway/model-sdk` 改为 `@gateway/ai`，目录为 `packages/ai`

`@gateway/ai` 是仓库最底层的模型能力库：模型词汇（操作、协议、用量）、四协议转换与流分帧、Provider 声明式适配、出站请求计划、响应与流解码的原语、签名与传输接口。它不依赖任何 `@gateway/*` 包，不认识数据库记录、资金、选路或审核策略，只接收数据、返回数据。四协议中文本所在的位置、审核时流事件的拆分与重组、引用标题、明文计数与默认推理强度字段也属于协议结构，由 `ai` 包提供；是否放行由宿主经 `TextReviewSession` 接口决定。Gateway 在它之上编排一次推理：选路、预扣、发送、审核决策、结算与日志。

## 第四版修订

第三版把 Gateway 的单次尝试执行器整体移入 `ai` 包，`ai` 包位于依赖栈顶部：

| 依赖            | 引用文件 | 符号 | 内容                                                                                         |
| --------------- | -------: | ---: | -------------------------------------------------------------------------------------------- |
| `plugin-engine` |       20 |   40 | Provider 解析、载荷组装、端点渲染、协议选择、响应变换、错误规则、媒体流、WASM 调用、审核管线 |
| `protocol`      |       22 |   38 | 四协议转换、SSE 解析、用量提取、精确数字                                                     |
| `ledger`        |       12 |   11 | 渠道、路由、快照记录，Provider 配置类型，结算类型 `CommitTerminalInput/Result`               |
| `contracts`     |       25 |   10 | `GatewayError`、传输类型、`RequestPolicy`                                                    |
| `kernel`        |       19 |    9 | `Operation`、`Protocol`、`Usage`、金额格式化                                                 |

问题：

1. 模型能力本身（协议转换、Provider 适配、流解析、用量提取）在 `protocol` 与 `plugin-engine`，`ai` 包只是编排它们的外壳。
2. `ai` 包以数据库记录为输入，Provider 配置类型归 `ledger` 所有。
3. 数据流方向相反：`host.ts` 约 19 处预扣、结算、选路探针、拨号失败与审核端口，由 `ai` 包在执行中回调 Gateway，等于由 `ai` 包决定扣费时序。
4. `ai` 包抛出 Gateway 的 HTTP 错误类型。

第三版这样做是为了在“行为等价、热路径零适配”的约束下不改动扣费时序。第四版保持同样的行为等价约束，但按职责重新分层：模型能力下沉到 `ai` 包，计费、选路、审核编排回到 Gateway。

## 1. 目标分层

Provider 预览、渠道推理探测与 Gateway 派发共用出站请求计划。预览以脱敏签名器提供认证占位，并直接使用已准备的请求体。渠道探测由宿主在选定 GET 或 POST 后签名。未绑定路由的插件发布验证请求适配，真实调用及绑定路由的校验还要求视频任务能按 ID 查询。预览和派发也共用上游非流式响应的插件适配、逻辑错误判定、响应变换、用量校验和客户端协议编码。Gateway 依据上游响应及 AI 层结果处理重试、审核、计费和交付。

管理端和开发者门户的 Playground 共用操作列表、请求入口和 HTTP、SSE 与媒体响应处理。Console 转发使用同一操作列表校验请求和签发临时 Key，`contracts/public-inference` 提供公开推理路径和 Playground 会话重试逻辑。两端页面负责状态展示和各自的交互，各自管理会话和权限。

```
apps/gateway        推理编排：选路与重试、预扣与结算、发送、审核、中断结算、日志
apps/console-api    客户与平台管理（不执行推理）
apps/worker         选主、清扫、投递
        │
plugin-engine       WASM 沙箱、插件记录解析为 Provider、内容审核管线、Tokenizer、业务插件
runtime             连接池、目的地校验、传输与签名算法
ledger              数据库、账本、目录
contracts           HTTP 契约与输入校验、GatewayError
kernel              金额、计价、预留
        │
ai                  模型词汇、协议、文本审阅结构、Provider 适配、请求计划、响应原语、接口
```

依赖规则（架构检查强制）：

- `ai` 的 `package.json` 没有 `@gateway/*` 依赖，源码不导入任何 `@gateway/*`。
- `ai` 的入口（`@gateway/ai`、`@gateway/ai/values`、`@gateway/ai/playground`）不使用 `export *`；两个再导出入口逐个列出导出名，每个名字须有包外生产代码导入，只服务包外测试的导出列在架构检查的 `testOnlyExports` 中，且须仍被测试导入、未被生产代码导入。包内模块之间直接按文件导入，包内测试可直接导入未公开的模块。
- 其余包可以依赖 `ai`。`console-api`、`worker` 与前端只能导入 `@gateway/ai/values`（模型词汇，纯值与类型），前端另可导入 `@gateway/ai/playground`。
- WASM Provider 钩子由 `plugin-engine` 的 `createWasmProviderHooks` 实现，应用中只有 `apps/gateway/src/inference/provider-binding.ts` 装配钩子；其余代码经 `ai` 包的 `WasmProviderHooks` 接口调用。
- 应用非测试源码不出现协议事件名与对象名字面量（`response.*`、`message_start|delta|stop`、`content_block_start|delta|stop`、`chat.completion.chunk`、`text_completion`），这些结构只在 `ai` 包中出现。
- Gateway 与 Console 非测试源码不写公开推理路径字面量，路径从 `contracts` 的 `publicInferencePaths` 取得。
- Gateway、Console 与 Worker 非测试源码不读取协议请求或响应体字段（推理强度与思考配置、`generationConfig`、`systemInstruction`、`choices`、`tool_calls` 等）；模型目录字段与插件配置字段不在此列。

## 2. 所有权

| 位置            | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ai/values`     | `Operation`、`Protocol`、`Usage`、用量维度、`UsageDialect`、缓存分区、托管工具维度、计价属性值 `AttrValue`、精确数字规范化（`NumericLiteralError`）与计数解析、`ModelError`、JSON 对象解析辅助函数（含 `isPlainObject`）、对话操作判定 `isConversationalOperation` 与 HTTP 错误状态校验 `sanitizeHttpErrorStatus`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ai/provider`   | Provider 配置类型（原 `ledger/provider-types`）、模型档案与参数策略（原 `kernel/provider-model`）、`RequestPolicy`；声明式适配（原 `plugin-engine/providers` 的请求、兼容、别名、模型档案、守卫、流分帧、媒体、任务提取与查询、覆盖项合并、端点渲染、变换、错误规则、用量别名）；`ResolvedProvider`、`WasmProviderHooks` 接口及其输入输出类型、`ProviderCapacityError` 与 `ProviderPluginFaultError`；Provider 错误的客户端状态 `providerErrorStatus`、WASM 错误结果转换 `wasmProviderError` 与流中途 Provider 错误 `UpstreamStreamError`；对话流（`chat`、`messages`、`responses`、`gemini`）的唯一处理入口 `createProviderStream`：转换、直通与 WASM 三种来源都经 `StreamTranslator` 做协议校验、明文计数、计量与编码，在此叠加声明式错误规则、用量别名与 WASM 用量报告，产出结算证据 `billingEvidence`；非对话流（Completions 与媒体）的逐帧校验 `createProviderRelayStream`（`[DONE]` 顺序、尾随帧、失败事件、`media_stream_terminal`）与计量 `createProviderMediaStream`。                                                  |
| `ai/protocol`   | 原 `packages/protocol` 全部内容：四协议请求与响应转换、SSE 分帧与流转换（`StreamTranslator` 只做协调：按源协议的解码器 `stream-decode-*.ts` 负责校验、终止判定、明文计数与增量提取，`StreamConverter` 负责跨协议渲染状态，同协议帧由 `stream-passthrough.ts` 透传编码，上游注释与无数据事件不转发，计量由 `StreamUsage` 完成，WASM 来源关闭帧计量改用插件报告）、有界终止帧缓冲、精确 JSON、用量提取、协议原生错误渲染、Playground 流读取。文本审阅结构：请求文本替换 `transformRequestTexts`，响应文本提取与替换 `extractResponseText`、`replaceResponseText`、`hasGeneratedResponseOutput`，引用标题映射，流审阅 `createStreamTextReview`（按协议拆分文本、按审核结果重组事件、补发审核通知、限制挂起字节）。Completions 输出明文计数 `observeCompletionsPlaintext`，Responses 终止与失败事件判定，默认推理强度字段 `defaultReasoningFields`，显式推理判定 `requestsExplicitReasoning`，输入 Token 计数响应 `encodeTokenCount`。Playground 请求构造、响应与流文本读取（`@gateway/ai/playground`）。                            |
| `ai` 请求计划   | `compileProviderBinding`、`planDeclarativeRequest`、`prepareUpstreamRequest`、共用组装步骤、`previewProviderRequest`、`planChannelProbe`、`planTaskQuery`、计量信号与输入估算、参数诊断。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `ai` 接口       | `RequestSigner`、`WasmProviderHooks`、`TextReviewSession`。出站请求、传输结果类型与有界读取不属于模型能力，分别留在 Gateway 尝试编排与 `contracts`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `plugin-engine` | 由插件记录解析 Provider（`resolvePinnedProviderPlugin`、`resolveProviderPlugin`）；`createWasmProviderHooks` 以插件记录、运行时执行器与签名公钥实现 `WasmProviderHooks`；内置 Provider 预设（厂商数据，不进 `ai` 包）；WASM 运行时；审核管线；Tokenizer；业务插件。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `contracts`     | `GatewayError extends ModelError`；HTTP 契约与 zod 校验，`requestPolicySchema` 的输出类型对齐 `ai` 包的 `RequestPolicy`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `kernel`        | 金额、计价、预留、`DomainError`、`canonical`；用量与操作类型引用 `ai/values`。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/gateway`  | `inference/provider-binding.ts`：Provider 绑定缓存（按路由记录）、WASM 钩子缓存（按插件记录）、路由绑定校验、自适应路由档案、路由计价输入规范化；输出下限与托管工具判定经 `routeBinding` 读取同一份绑定缓存，路由写入时的 Tokenizer 协议校验经 `compileRouteBinding` 编译草稿绑定，应用代码不再自行合并覆盖项；单次尝试编排（`inference/attempt/`：执行、宿主端口、传输接口、`response/` 处理器；整包快速路径、对话流与非对话流三条流式路径共用 `response/stream-attempt.ts` 的流式尝试生命周期；对话流的转换、直通与 WASM 来源经 `response/provider-stream.ts` 的 `openProviderStream` 打开同一个 `createProviderStream`，帧来源只产出帧与用量证据；非流式与流式尝试共用线路结论端口 `ChannelOutcome`（`inference/channel-outcome.ts`：成功、失败或无结论，同时完成或归还半开探针，流式路径以 `holdChannel` 接管探针直到流结束），本地故障错误与客户端取消响应由 `attempt/outcome.ts` 统一给出）；审核决策（以插件审核管线创建 `TextReviewSession`，处理拦截、结算与错误输出）；流中断结算与 Tokenizer 估算；签名器与传输装配。 |

### 2.1 归属判定

新代码按以下顺序判定位置，先命中者为准：

1. 需要外部 I/O、数据库、共享缓存或宿主运行时（WASM 执行器、签名密钥），或涉及金额、预扣、结算、选路、日志、审核决策：放应用或对应的包，`ai` 包只声明最小接口（参照 `RequestSigner`、`WasmProviderHooks`、`TextReviewSession`）。
2. 依赖协议结构（请求与响应字段、事件名、帧顺序）或 Provider 配置（错误规则、别名、变换、模型档案）的处理放 `ai` 包。包内生成转换协议要求的响应标识和时间戳，并按绑定缓存纯派生的端点信息。
3. 只是模型词汇、纯值与类型：放 `ai/values`，供所有包与应用使用。
4. HTTP 路径、入参校验与内部 API 契约：放 `contracts`。

边界裁决：

| 场景                                 | 归属                                                         | 依据                                                       |
| ------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------- |
| Provider 错误映射为客户端状态        | `ai`（`providerErrorStatus`）                                | 只取决于错误规则判定；错误码命名与线路健康记录留在 Gateway |
| 输入量估算                           | `ai`                                                         | 三个函数契约不同，见下文，不合并                           |
| 对话流的协议校验、计数与用量证据     | `ai`（`createProviderStream`）                               | 转换、直通、WASM 共用；转发、挂起、审阅与结算留在 Gateway  |
| 非对话流（Completions、媒体）的校验  | `ai`（`createProviderRelayStream`）                          | 只看帧结构与媒体终止规则                                   |
| 前端 Playground 的协议请求与文本读取 | `ai/playground`                                              | 两个前端共用，与网关协议同源                               |
| 公开模型目录中的参数名列表           | Gateway                                                      | 属于目录数据，不读请求体                                   |
| Provider 诊断码对应的公开文案        | Gateway                                                      | 面向客户的文案，不做协议解析                               |
| 公开推理路径与原生密钥头             | `contracts`（`publicInferencePaths`、`publicApiKeyHeaders`） | Gateway 路由与 Console 转发共用的 HTTP 契约                |

`requestCharacters` 统计客户端文本字符数，用于入参策略与预扣。`estimateTextInputForProtocol` 按上游请求字节给支持的文本请求计算预留上界。`estimateRequestTokens` 为公开接口提供近似值，只在原生媒体内容位置计算附件，工具声明、参数和工具结果 JSON 按文本计数。当两种 Token 算法处理同一协议和同一份序列化请求，且文本预留算法返回上界时，预留上界覆盖公开估算。真实的供应商用量以供应商计量证据为准。 [性质测试](../../packages/ai/src/__test__/input-estimates.test.ts)

## 3. 数据流

```mermaid
flowchart TB
    A["客户端请求"] --> G["Gateway 鉴权、选候选、入参审核"]
    G --> B["Gateway 绑定缓存 · plugin-engine 解析 Provider → ai compileProviderBinding"]
    B --> P["ai planDeclarativeRequest · 同步计划"]
    P -->|兼容性拒绝| Y["Gateway 换候选或返回错误"]
    P --> Q["Gateway 报价、预留连接、预扣"]
    Q --> D["ai authorize 或 prepareUpstreamRequest · 宿主签名器"]
    D --> X["Gateway 尝试编排 · 准入、经传输发送一次"]
    X -->|未发送或可重试状态| Y
    X --> R["ai 原语 · 错误规则、响应变换、协议转换、流分帧、用量提取"]
    R --> M["Gateway 审核、用量换算、结算、任务落库"]
    M --> C["客户端响应"]

    classDef sdk fill:#e8f1ff,stroke:#3a68a8,color:#173458
    classDef gateway fill:#e9f5ee,stroke:#4a8264,color:#163d2a
    classDef error fill:#fff0e8,stroke:#bc7554,color:#5e3321
    class P,D,R sdk
    class G,B,Q,X,M gateway
    class Y error
```

`ai` 处理 `ProviderBinding`、客户端请求和上游响应，产出请求计划、解码结果、流事件与用量证据。Gateway 调用时可提供签名器、WASM 钩子、文本审阅会话与字段事件回调。预扣、结算、换候选、审核决策和日志的状态由 Gateway 管理。

### 3.1 流式响应

```mermaid
flowchart TB
    U["上游字节"] --> F["Gateway 流分帧 · SSE 事件"]
    F --> K{"操作"}
    K -->|对话协议| W{"WASM adapt_stream_event"}
    W -->|是| H["插件返回客户端协议块与用量报告"]
    W -->|否| S
    H --> S["ai createProviderStream · 解码器校验、终止判定、明文计数 · 错误规则 · 用量别名 · 转换或同协议编码"]
    K -->|Completions、媒体| L["ai createProviderRelayStream · 逐帧校验 · 媒体计量"]
    S --> E["Gateway 批量发送、终止帧挂起、流审阅"]
    L --> E
    S -->|上游结束| B["assertComplete → billingEvidence → finalize 补出终止帧"]
    L -->|上游结束| B2["assertComplete → 媒体用量"]
    B --> T["Gateway StreamAttempt · 结算、选路结局、访问日志"]
    B2 --> T
    E --> C["客户端"]
    T --> C

    classDef sdk fill:#e8f1ff,stroke:#3a68a8,color:#173458
    classDef gateway fill:#e9f5ee,stroke:#4a8264,color:#163d2a
    class S,L,B,B2 sdk
    class F,E,T,H gateway
```

对话流不区分来源：转换（上游协议与客户端协议不同）、直通（`passthrough` 或上游协议相同）与 WASM 都由 `createProviderStream` 处理客户端可见的协议帧，同一组解码器负责帧校验、终止判定、尾随帧拒绝、明文计数与 Tokenizer 序列。用量证据二选一：上游帧经 `StreamUsage` 计量，或 WASM 插件经 `reportPluginUsage` 报告。整包快速路径也经同一入口转换，只是一次读完上游再返回。

WASM 对话流完成需要插件报告 `done: true` 与客户端协议结束两个条件。Chat 的 `[DONE]` 由插件确认完成后生成。协议结束后只接收对应协议允许的尾帧，WASM 尾帧也不能更新已发出的结束原因。原生和直通对话流的显式 `event: error` 即使数据为空也会中止。Gateway 在完成校验和结算成功后才发送挂起的终帧。整包 SSE 与逐块转发共用流截止、客户端连接和共享许可的生命周期，结算返回后再次检查这些条件。 [审查与验证](../reviews/2026-12-06-ai-review.md)

所有对话流先识别 SSE 具名错误，错误事件不能充当成功标记、用量尾帧或心跳。具名错误带有数据时可由声明规则或 WASM 钩子映射错误。结束原因一经确认，后续帧不能改写。最终用量须覆盖新增输出。新增内容会使此前的输出样本失去最终性，但累计样本仍是估算及跨表示校验的下界。媒体需要通用输出或对应的媒体计量证据，缺失证据时无法用明文补估。Gemini 对话的工具调用快照去重状态受每条流的累计字节预算约束。

## 4. 接口

### 4.1 Provider 与 Binding

```ts
type ResolvedProvider = DeclarativeProvider | WasmProvider;
type DeclarativeProvider = ProviderIdentity & {
  kind: "DECLARATIVE";
  config: DeclarativeProviderConfig;
  deepSeekMessages: boolean;
};
type WasmProvider = ProviderIdentity & { kind: "WASM"; config: WasmProviderConfig };
type WasmProviderHooks = {
  adaptRequest(
    input: WasmProviderRequestInput,
    context: WasmCallContext,
  ): Promise<WasmProviderRequestOutput>;
  adaptResponse(
    input: WasmProviderResponseInput,
    context: WasmCallContext,
  ): Promise<WasmProviderResponseOutput>;
  adaptStreamEvent(
    input: WasmProviderStreamInput,
    context: WasmCallContext,
  ): Promise<WasmProviderStreamOutput>;
};
type WasmCallContext = { tenantId?: string; signal?: AbortSignal };

const binding = compileProviderBinding(resolved, {
  baseUrl,
  upstreamModel,
  channelAdapterConfig,
  routeAdapterOverrides,
  requestPolicy,
});
```

`ResolvedProvider` 是纯数据，不携带运行时对象，Binding 因此可以长期缓存。`plugin-engine` 把插件记录解析为 `ResolvedProvider` 的超集（附带插件记录或内置预设），并计算 `deepSeekMessages`（内置 DeepSeek 修订为真），`ai` 包据此决定是否使用 DeepSeek 消息兼容规则，不再按名称判断厂商。

WASM 钩子按调用传入：`prepareUpstreamRequest` 与 `previewProviderRequest` 接收可选的 `wasmHooks`，WASM Provider 缺少钩子时抛出 `ProviderCapacityError("wasm_queue_full")`，与执行器缺失时的行为一致。`prepareUpstreamRequest` 把钩子随请求计划返回，响应与流处理复用同一组钩子。钩子抛出的容量不足与插件故障错误继承 `ai` 包的 `ProviderCapacityError`、`ProviderPluginFaultError`，执行入口映射为 503 `provider_capacity_unavailable` 与 502 `provider_plugin_fault`，预览保留原始错误。

Gateway 在 `inference/provider-binding.ts` 中以路由记录为键缓存 Binding，快照或渠道对象变化时重建；以插件记录为键缓存钩子，执行器或签名公钥变化时重建。

### 4.2 请求计划

`planDeclarativeRequest({ binding, operation, clientBody, isStream, signer, wasmHooks, … })` 与 `prepareUpstreamRequest({ …, signal })` 的语义与第三版相同，输入由渠道、路由、快照记录与执行器改为 `binding` 与 `wasmHooks`。`previewProviderRequest` 接收 `resolved` 与 `wasmHooks`，Provider 不存在时由调用方返回 404 `unknown_provider`。预览与执行共用组装步骤 `draftProviderPayload`、`declarativeEndpointUrl`、`invokeWasmRequest`、`applyWasmRequest`、`validateProviderDraft`。

### 4.3 错误

`ModelError(status, code, message, options)` 是带 HTTP 状态与稳定错误码的错误，`ai` 包只抛出它与它的子类。`contracts` 的 `GatewayError` 继承它；Gateway 的错误判断统一使用 `instanceof ModelError`，Console 只处理自身抛出的 `GatewayError`，判断不变。精确数字规范化抛出不带状态码的 `NumericLiteralError`，`ai` 包解析上游 JSON 时按原规则转为 502。除下一段的有意差异外，错误的状态码、错误码与消息保持不变。

错误规则或 WASM 钩子判定的 Provider 错误，客户端状态只由 `providerErrorStatus` 决定：规则给出 400–599 的 `http_status` 时使用它，否则 `client_error` 为 400、`rate_limit` 为 429、其余为 502，与非流式、流首帧、流中途或所走的转换路径无关。WASM 结果先经 `wasmProviderError` 转为同一结构。流中途命中时抛出 `UpstreamStreamError`（错误码 `upstream_stream_error`），它携带原始判定，Gateway 据此记录线路健康：`client_error` 不计入，`rate_limit` 按 `retry_after` 冷却，其余记为失败。发送前的错误码由 Gateway 的 `upstreamRejectionCode` 按判定映射为 `upstream_client_error`、`upstream_rate_limited`、`upstream_auth_error` 或 `upstream_error`。

### 4.4 文本审阅

审核策略属于宿主，文本在协议中的位置属于 `ai` 包。宿主实现 `TextReviewSession`（`push`、`finalize`、`isBlocked`、`cancelPending`、`preservesTextPositions`），`ai` 包负责其余结构：

- 非流式：`transformRequestTexts(body, operation, transform)` 按协议遍历请求文本并返回替换后的请求；`extractResponseText`、`replaceResponseText`、`hasGeneratedResponseOutput` 处理响应体，审核结果不对齐时按字符边界映射；引用标题由 `createCitationTitleRewrites`、`mapChatResponseCitationTitles` 与 `mapResponsesCitationTitles` 改写。
- 流式：`createStreamTextReview(operation, openSession, { requestId, model, reasoningPath })` 返回 `consume`、`finalize`、`prepareTerminal` 等方法。它把对话三协议、Completions 与 Responses 的事件拆成文本通道，按会话返回的文本重组事件，挂起终止帧直到审核完成，并在没有文本时补发审核通知。
- 结构错误以 `ModelError` 抛出，状态码、错误码与消息沿用迁移前的 `GatewayError`。拦截后的计价、结算、日志与协议错误输出由 Gateway 完成。

## 5. 行为等价

本次重分层不改变外部行为：公开与内部 API 的响应、错误码与状态码、请求日志字段、扣费与结算时序、发送一次的保证。第三版已记录的有意差异（预览对渠道 `content-type` 头的修正）保留。R7 的有意差异：转换路径与 WASM 路径在流中途命中 `client_error` 时，SSE 错误帧状态由 502 改为 400，且不再计入线路健康；两条路径在流中途命中 `rate_limit` 时按冷却处理，不再记为普通失败；Provider 预览命中错误规则时，`decoded_response.status` 显示客户端实际收到的状态，不再回显模拟上游状态。管理端 Playground 的 Responses 请求 `input` 由字符串改为与客户端 Playground 相同的消息数组，两种形式在协议中等价。R8 的有意差异：经 `passthrough` Provider 直通的 Chat 流开始记录选路首内容时延，成功交付记为 `complete` 并反馈给自适应选路（此前只记失败）；直通与 WASM 路径对不带 `args` 的 Gemini 工具调用按 `{}` 计入输出明文，与转换路径一致。R9 统一流式尝试生命周期后，直通与媒体流向对话流看齐，有意差异如下：等待上游时超过流时长上限，选路尝试记为 `failed`（此前未分类）；结算完成后被截止时间、插件撤销或网关中断打断时写访问日志与请求记录并关闭流（此前不写）；缺用量的错误消息由 “Media stream completed without usage” 改为 “Stream finished without usage metadata”，`gateway_upstream_errors_total` 的 `kind` 标签由 `invalid_upstream_usage` 改为 `missing_usage`、流中途失败由 `media_stream_error` 改为 `stream_interrupted`，失败时延从尝试开始计；上游已完成、结算前客户端取消时按完整用量结算（此前结算被中止，预扣标记为 `UNKNOWN`）。流被网关侧中止时补发的错误帧（插件撤销以外的中断）也会写访问日志，访问日志只写一次，已写过时不变。R10 拆分 `StreamTranslator` 不改变行为。R12 至 R14 不改变外部行为。R11 合并对话流的三种来源，直通与 WASM 对话流改为与转换路径相同的协议校验，有意差异如下：直通流的帧改写为公开模型名，Chat 用量只在 `stream_options.include_usage` 时返回（与转换路径相同），`media_stream_terminal` 只对非对话操作生效，未命中错误规则的上游错误帧错误码为 `provider_stream_error`（此前为 `upstream_stream_error`、消息 “Upstream reported a media stream error”），直通流可走整包快速路径；直通与 WASM 流中越界的 Chat `choices` 序号、协议完成前的 `[DONE]`、非 Chat 协议的 `[DONE]` 返回 `502 invalid_upstream`，协议完成后的新输出返回 `unexpected_trailing_event`（WASM Responses 此前为 `invalid_upstream`），未完成协议的流返回 `stream_truncated`（WASM 此前为 `stream_interrupted`）；WASM 对话流开始批量发送、改写公开模型名、按 `include_usage` 追加 Chat 用量帧、在路由配置 Tokenizer 时采集输出序列，并记录首文本与选路首内容；WASM 用量在出现新明文或非终止输出帧时丢弃已报告的输出量，Responses 终止快照中的输出计入明文，因此插件对含输出的流报告输出量为 0 时返回 `usage_alias_conflict`。上游 SSE 注释与无数据事件不再转发给客户端：此前同协议转换路径原样转发，开启流审阅时可绕过审阅。验证依据：全部单测与集成测试、`bun run verify`、3000 RPS 混合固定到达验收。

## 6. 实施阶段

| 阶段 | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 完成标准                                                                                                                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1   | 尝试编排、宿主端口、响应处理器、审核接入、流中断结算与 Tokenizer 估算从 `ai` 包移回 `apps/gateway/src/inference/attempt/`；`ai` 包只保留请求计划与预览相关模块。                                                                                                                                                                                                                                                                                                                                                                                                            | 类型检查、lint、单测通过；`ai` 包不再引用审核管线、Tokenizer 与结算类型。                                                                                                                                                    |
| R2   | 模型词汇、`ModelError`、解析辅助函数与模型档案类型移入 `ai` 包；`GatewayError` 继承 `ModelError`；`kernel`、`contracts`、`ledger`、`runtime` 及应用改为从 `ai` 包引用。                                                                                                                                                                                                                                                                                                                                                                                                     | 同上；`kernel` 与 `contracts` 只经 `ai/values` 引用模型词汇。                                                                                                                                                                |
| R3   | `packages/protocol` 并入 `ai/protocol`，删除原包，前端改用 `@gateway/ai/playground-stream`（R7 改名为 `@gateway/ai/playground`）。                                                                                                                                                                                                                                                                                                                                                                                                                                          | 同上；前端检查通过；原 `protocol` 测试随迁并全部通过。                                                                                                                                                                       |
| R4   | Provider 配置类型、模型档案、`RequestPolicy`、`AttrValue` 与声明式适配移入 `ai` 包；插件记录解析与 `createWasmProviderHooks` 留在 `plugin-engine`；路由记录相关的绑定缓存、钩子缓存、路由校验与自适应档案移到 Gateway。                                                                                                                                                                                                                                                                                                                                                     | 同上；`ai` 包的 `package.json` 与源码无 `@gateway/*` 依赖。                                                                                                                                                                  |
| R5   | 架构检查、文档、`bun run verify`、3000 RPS 混合验收。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | 全部门禁通过，验收两轮通过。                                                                                                                                                                                                 |
| R6   | 审核与计量中的协议结构移入 `ai/protocol`：请求与响应文本替换、流审阅、引用标题映射、终止帧缓冲、客户端流明文计数、Responses 终止与失败判定、默认推理强度字段、输入 Token 计数响应；Gateway 只保留审核会话创建、拦截结算与错误输出。`output-clamping`、`pricing` 与路由写入校验改用同一绑定编译。                                                                                                                                                                                                                                                                            | 全部门禁通过；架构检查拦截 Gateway 中的协议流事件名；验收两轮通过。                                                                                                                                                          |
| R7   | 归属收敛：Provider 错误状态由 `providerErrorStatus` 统一（非流式、流首帧、三条流中途路径与 Provider 预览），WASM 错误结果统一经 `wasmProviderError` 转换，流中途错误携带判定，线路健康按判定记录；显式推理判定移入 `ai` 并与参数校验共用字段读取；WASM 客户端帧编码与直通逐帧校验移入 `ai`；两个前端的 Playground 协议逻辑合并到 `@gateway/ai/playground`；`isConversationalOperation`、`isPlainObject` 与 `sanitizeHttpErrorStatus` 各留一份；架构检查扩展到全部应用。                                                                                                     | 全部门禁通过；流中途 `client_error`、`rate_limit` 与预览状态的回归用例在修复前失败、修复后通过；架构检查能拦截植入的违规。                                                                                                   |
| R8   | 遗留项收敛：公开推理路径与原生密钥头移入 `contracts`（`publicInferencePaths`、`publicInferencePath`、`publicApiKeyHeaders`、`nativeApiKeyHeaders`），Gateway 路由注册、密钥读取与 Console 的 Playground 转发、SDK 示例共用；直通 Chat 流按 `hasChatChunkContent` 记录首内容并上报 `complete`，三条流路径的选路反馈一致；两种输出明文计数以属性用例约束一致，修正 Gemini 无参工具调用的口径差异。                                                                                                                                                                            | 全部门禁通过；直通首内容与完成结局、Gemini 无参调用两条回归用例在修复前失败、修复后通过；新增架构检查能拦截植入的路径字面量。                                                                                                |
| R9   | 流式尝试生命周期统一：`response/stream-attempt.ts` 的 `StreamAttempt` 持有探针、活跃流计数、请求资源移交、结算守卫、成功结局（`complete`）、缺用量结局、客户端取消、网关中断帧与统一的失败处理（估算结算或 `UNKNOWN` 收尾、线路健康门控、访问日志、错误帧）；整包快速路径、对话流（转换与 WASM）、直通与媒体流只产出帧、内容信号与用量证据。删除 `host.ts` 的 `StreamContext`。                                                                                                                                                                                             | 全部门禁通过；直通流超时的选路结局、媒体流结算后中断的请求记录两条回归用例在修复前失败、修复后通过；验收连续两轮通过（同一产物六轮中第 2、4 轮因宿主机负载失败，分析见[接入手册](ai-usage.md#11-测试与验证)）。              |
| R12  | 公开接口收敛：`index.ts` 的 10 处 `export *` 与 `values/index.ts` 的 3 处改为逐个列出的导出，主入口保留 148 个名字（包外生产代码导入的 127 个，只服务包外测试的 21 个），`values` 入口保留 20 个；`ai` 包内测试改为直接导入未公开的模块；架构检查新增入口规则。                                                                                                                                                                                                                                                                                                             | 全部门禁通过；架构检查对植入的 `export *`、无人导入的导出、未登记的测试专用导出均失败。                                                                                                                                      |
| R14  | 尝试结局收敛：路由端口的 `releaseProbe`、`completeProbe`、`takeProbe`、`observeAttemptSuccess`、`observeAttemptFailure` 五个函数合并为 `ChannelOutcome`（`succeed`、`fail`、`release`）与 `holdChannel`，由 `inference/channel-outcome.ts` 实现；派发、执行、非流式响应、流前导与流式生命周期改用同一端口，不再成对调用健康记录与探针完成；`ProviderCapacityError`、`ProviderPluginFaultError` 的错误映射（原有三处）与客户端取消的 499 响应（原有五处）收敛到 `attempt/outcome.ts`。非流式响应体处理（解码、审核、结算、异步任务）与流式逐帧处理的输入形态不同，各自保留。 | 全部门禁通过；线路结论用例以真实 `SmartRouter` 验证：流接管的探针不被候选集清理释放、无结论时归还、失败后不重复归还、非接管结论完成探针；把 `holdChannel` 改回不接管时用例失败。                                             |
| R13  | 审阅重复解析评估：流审阅按客户端帧字节再做一次 SSE 与 JSON 解析。实测同协议 Chat 流（403 帧，混合中英文）重复解析每帧 0.44 µs（每秒 1 万个审阅帧约占单核 0.44%），占审阅自身 CPU 的 19%（空审核会话）、转换加审阅的 14%；审阅的主要开销在审核会话本身（WASM 或 Webhook 调用）。审阅以实际发送的字节为输入，保证审阅内容与客户端收到的一致；改为传递已解析对象需要每条编码路径同时产出字节与对象两种表示，存在不一致风险，因此不改。                                                                                                                                         | 测量脚本对同一流各跑 7 轮取中位数；不改代码。                                                                                                                                                                                |
| R11  | 对话流单一管线：新增 `ai/provider/stream.ts` 的 `createProviderStream`，转换、直通、WASM 三种来源共用 `StreamTranslator` 的解码器、计量与编码，错误规则、用量别名、WASM 用量报告与结算证据（原 Gateway 的 `readStreamBillingEvidence`）随之移入；删除 `createClientChunkStream`、`hasChatChunkContent`、`observeClientChunkPlaintext` 与第二套明文计数；`createProviderRelayStream` 只处理 Completions 与媒体；`StreamTranslator` 不再转发上游注释与无数据事件。                                                                                                            | 全部门禁通过；直通 Chat 越界序号与模型名、同协议审阅流转发注释两类回归用例以基线提交的 Gateway 运行时失败、修复后通过；`ai` 包契约用例覆盖插件帧事件名、终止挂起、尾随拒绝、插件用量重置、回退与零输出冲突、错误规则与别名。 |
| R10  | `StreamTranslator` 拆分：按源协议的解码器（`stream-decode-chat/responses/messages/gemini.ts`，Messages 解码从 `stream-passthrough.ts` 移出）、跨协议转换器 `StreamConverter`（目标块序号、工具与文本累积、有序输出、聚合上限、起止帧）、协调器（尾随帧、`[DONE]`、通用失败判定、计量、编码分派），公开接口不变。                                                                                                                                                                                                                                                            | 全部门禁通过；以冻结的旧实现做影子对照，`ai` 包、Gateway 单测与集成测试中的全部翻译调用逐次比较输出字节、返回字段、错误与状态，无差异。                                                                                      |

## 7. 后续

B 线行为变更不变，在重分层之后逐项提交：公开错误统一出口；公开身份投影；用量证据入库；可选的 WASM 报价前适配。第三版评估后不实施的 `OperationSpec`、取消信号拆分、探测与任务查询走传输端口，结论不变。

R7 列出的三项遗留在 R8 处理：

- 公开推理路径由 `contracts` 定义，Gateway 与 Console 都从这里取，架构检查禁止两处源码再写路径字面量。前端的协议标签与示例代码只是展示文本，前端也不能导入 `contracts`，因此不在此列。
- 选路首内容：R7 记录的“其他协议的 WASM 流不记录”不是缺口。自适应选路的契约只覆盖 `chat`（`adaptiveRoutingSchema` 的 `operations` 固定为 `["chat"]`，遥测也只为 `chat` 建立选路尝试），WASM 路径的 `clientProtocol === "chat"` 判断与此一致。真正的缺口是 `passthrough` Provider 承载的 Chat 流：它走直通路径，既不记录首内容，成功时也不上报 `complete`，自适应选路对这类线路只收到失败反馈。R8 已修正。
- 输出明文计数（R11 已合并，以下为 R8 的历史结论）：转换路径在解码上游帧时计数，负责 Responses 快照对账、Gemini 重复调用快照去重与 Tokenizer 序列；直通与 WASM 路径不解码上游，按客户端协议帧的增量字段计数（`observeClientChunkPlaintext`）。两者在增量流上的一致性由属性用例 `plaintext-paths-properties.test.ts` 约束。合并为一个实现需要把快照对账（含 sha256 校验与 `thinkingDisplay` 相关的分道规则）带进直通与 WASM 路径，会增加这两条路径的开销，也会改动转换路径的计费估算口径，因此不合并。已知仍不同的输入：只发快照不发增量的 Responses 流、Gemini 重复下发同一工具调用快照、非规范的 `function_call` 蛇形字段，三种情况直通与 WASM 路径的估算与转换路径不同。R11 让直通与 WASM 对话流也经解码器计数，三种输入的口径与转换路径一致，属性用例随第二套实现删除；开销由 3000 RPS 混合验收复核。

## 8. 性能验收

`bun run bench:prod --mixed-soak`，1000 钱包、3000 RPS、两个 Gateway 节点、同步备库、在线 Outbox ACK，按[容量契约](../performance/capacity-contract.md)判定。结果见[接入手册](ai-usage.md#11-测试与验证)。
