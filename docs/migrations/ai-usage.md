# `@gateway/ai` 接入手册

2026-12-06 · 与实现同步 · 第四版，替代同日第三版

本手册说明如何在仓库内调用 `@gateway/ai`：Gateway 的推理、预览、发布校验、渠道探测与任务查询，`plugin-engine` 的 Provider 解析与 WASM 钩子，以及其他包对模型词汇的引用。设计取舍见[重构设计](ai.md)。示例摘自现有调用方，函数名均可在仓库中查到。

## 1. 入口

| 导入路径                 | 内容                                                                                                   | 使用方                                                                                                                                                                         |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@gateway/ai`            | 协议转换与流解析、文本审阅结构、Provider 配置类型与声明式适配、Binding、请求计划、预览、探测、任务查询 | `apps/gateway`、`plugin-engine`、`ledger`（Provider 配置类型与 `supportsProviderTaskQuery`）、`contracts`（Provider 配置类型与字段/模板/请求头/参数校验原语）、`kernel` 的测试 |
| `@gateway/ai/values`     | `Operation`、`Protocol`、`Usage`、用量维度、`AttrValue`、精确数字规范化、`ModelError`                  | 所有包与应用，包括 `console-api`、`worker` 与前端                                                                                                                              |
| `@gateway/ai/playground` | Playground 请求构造、cURL 生成、响应与流文本读取、流读取                                               | `console-api` 与前端                                                                                                                                                           |

`ai` 包的 `package.json` 没有依赖，源码不导入任何 `@gateway/*`。公开接口以 [index.ts](../../packages/ai/src/index.ts) 的显式导出为准。

## 2. 接入项

| 调用方                                                                                                                                                                 | 使用的 `ai` 包接口                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Provider 绑定](../../apps/gateway/src/inference/provider-binding.ts)                                                                                                  | `compileProviderBinding`、`plannedProtocol`、`ProviderBinding`、`WasmProviderHooks`                                                                                                                                                                    |
| [候选准备](../../apps/gateway/src/inference/upstream-attempt.ts)                                                                                                       | `planDeclarativeRequest`、`PrepareUpstreamOptions`、`MeteredRequestError`                                                                                                                                                                              |
| [许可后准备](../../apps/gateway/src/inference/dispatch.ts)                                                                                                             | `prepareUpstreamRequest`                                                                                                                                                                                                                               |
| [尝试编排](../../apps/gateway/src/inference/attempt/execute.ts)与[响应处理](../../apps/gateway/src/inference/attempt/response/)                                        | `evaluateErrorRules`、`providerErrorStatus`、`wasmProviderError`、`UpstreamStreamError`、`decodeResponse`、`encodeResponse`、`createProviderStream`、`createProviderRelayStream`、`createProviderMediaStream`、`extractFinalUsage`、`requireWasmHooks` |
| [签名装配](../../apps/gateway/src/inference/ai.ts)                                                                                                                     | `RequestSigner`、`StaticAuthHeader`                                                                                                                                                                                                                    |
| [入参审核](../../apps/gateway/src/inference/policy.ts)、[非流式审核](../../apps/gateway/src/inference/attempt/response/unary.ts)                                       | `transformRequestTexts`、`extractResponseText`、`replaceResponseText`、`hasGeneratedResponseOutput`、引用标题映射                                                                                                                                      |
| [流式审核](../../apps/gateway/src/inference/attempt/response/stream-review.ts)                                                                                         | `createStreamTextReview`、`TextReviewSession`                                                                                                                                                                                                          |
| [输出下限](../../apps/gateway/src/inference/output-clamping.ts)、[托管工具计价](../../apps/gateway/src/pricing.ts)                                                     | 经 `routeBinding` 读取 `ProviderBinding` 的覆盖项与 `plannedProtocol`                                                                                                                                                                                  |
| [路由写入校验](../../apps/gateway/src/internal-api.ts)                                                                                                                 | 经 `compileRouteBinding` 编译草稿绑定后调用 `plannedProtocol`                                                                                                                                                                                          |
| [Token 计数](../../apps/gateway/src/public-metadata.ts)                                                                                                                | `estimateRequestTokens`、`encodeTokenCount`                                                                                                                                                                                                            |
| [选路扩展](../../apps/gateway/src/inference/routing-extensions.ts)                                                                                                     | `defaultReasoningFields`                                                                                                                                                                                                                               |
| [输出下限](../../apps/gateway/src/inference/output-clamping.ts)                                                                                                        | `requestsExplicitReasoning`                                                                                                                                                                                                                            |
| [管理端](../../apps/front-admin/src/features/playground/playground-page.tsx)与[客户端](../../apps/front-client/src/features/playground/playground-page.tsx) Playground | `buildPlaygroundRequest`、`readPlaygroundResponse`、`readPlaygroundDelta`、`playgroundImageUrls`、`readPlaygroundStream`                                                                                                                               |
| [内部插件路由](../../apps/gateway/src/internal-plugin-routes.ts)、[发布校验](../../apps/gateway/src/plugin-release-validation.ts)                                      | `previewProviderRequest`                                                                                                                                                                                                                               |
| [渠道探测](../../apps/gateway/src/channel-probe.ts)                                                                                                                    | `planChannelProbe`                                                                                                                                                                                                                                     |
| [视频任务](../../apps/gateway/src/async-tasks.ts)                                                                                                                      | `planTaskQuery`、`interpretAsyncTaskPoll`                                                                                                                                                                                                              |
| [Provider 解析与 WASM 钩子](../../packages/plugin-engine/src/providers/)                                                                                               | `DeclarativeProvider`、`WasmProvider`、`WasmProviderHooks`、`ProviderCapacityError`、`ProviderPluginFaultError`                                                                                                                                        |

## 3. Provider 与 Binding

`plugin-engine` 把插件记录解析为 Provider；返回值是 `ai` 包 `ResolvedProvider` 的超集，附带插件记录或内置预设：

```ts
const resolved = resolvePinnedProviderPlugin(channel.adapter_version_id, snapshot);
const builtinOrPinned = resolveProviderPlugin("openai", undefined, snapshot);
```

`ai` 包把 Provider 与渠道、路由的适配数据编译为 Binding。Binding 预先合并覆盖项、选好流分帧并缓存端点与协议选择，是请求计划的唯一输入：

```ts
const binding = compileProviderBinding(resolved, {
  baseUrl: channel.base_url,
  upstreamModel: route.upstream_model,
  channelAdapterConfig: channel.adapter_config,
  routeAdapterOverrides: route.adapter_overrides,
  requestPolicy: route.request_policy,
});
const upstreamProtocol = plannedProtocol(binding, "responses", false);
```

Gateway 推理路径不直接编译，而是经 `inference/provider-binding.ts` 的缓存：

```ts
const binding = bindProvider(snap, cand.channel, cand.route);
const wasmHooks = providerHooks(binding.resolved, {
  executor: deps.wasmExecutor,
  signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem,
});
```

- `bindProvider` 以路由记录为键缓存 Binding，快照或渠道对象变化时重建；渠道没有可用的固定插件修订时抛出 503 `provider_plugin_unavailable`。
- `providerHooks` 对声明式 Provider 返回 `undefined`；对 WASM Provider 以插件记录为键缓存 `createWasmProviderHooks` 的结果，执行器或签名公钥变化时重建。钩子在每次调用时校验插件完整性。
- 路由校验（`validateRouteBinding`）、自适应路由档案、路由计价输入规范化也在该模块，基于 Binding 计算。

`ResolvedProvider` 只含数据。厂商差异统一表达为 `DeclarativeProviderConfig` 或 `ProviderAdapterOverrides` 的声明式配置项（如 `messages_compat`、`binary_response`、`error_diagnostics.ok_values` 与条件 `request_rules`），`plugin-engine` 与 `ai` 包均不按 Provider 名称判断厂商。

### 3.1 配置覆盖和请求证据

- `model_list_probe` 只在 Provider 和渠道上配置。渠道整项替换 Provider 的探测配置，未指定探测认证时使用主认证。路由覆盖中原先被忽略的该字段现在会被拒绝，升级时应将需要的探测配置移至渠道。
- `error_diagnostics` 按 Provider、渠道、路由逐层覆盖。只改诊断头时保留业务码判断。更换 `code_path` 时需为新路径重新声明成功值和摘要。查询异步任务时，独立业务错误优先于可退款的任务失败。
- 通过 `parseClientJson` 和 `parseProviderJson` 保留数字精度。条件匹配、错误码和媒体终帧按十进制值判等。不能用舍入后的整数作为上游错误码或未执行证据。`coerce_integer` 仅接受安全整数范围内的数值，默认就近取整且半值向正无穷方向取整，`round: false` 向零截断。
- 输出预留按条件改写后的上游字段查找路由和模型的最低限制。Messages 清单版本必须精确等于 1。写入思考历史的 `reasoning_field` 必须为单段扩展字段或 `reasoning_content`，不得覆盖正文、角色或工具信息。
- `binary_response` 仅用于语音和音乐。格式与编码的写入路径不能相同或互为祖先，响应数据与报告格式的读取路径同理。条件改写后仍须满足协商结果，已有标量不能被换成嵌套对象。格式表只接受 `audio/*` 或 `application/octet-stream`。预览、推理探测和线上响应都通过 `createProviderUnaryBody` 校验编码与报告格式，Playground 按响应类型读取音频或 JSON。

## 4. 签名器

签名器只在 `inference/ai.ts` 中用 `runtime` 的 `applyAuthToRequest` 实现。推理路径按渠道缓存：

```ts
const signer = channelSigner(
  cand.channel,
  deps.snapshot.decryptChannelSecret(cand.channel),
  deps.vertexTokens,
);
```

低频调用（探测、任务查询）直接创建，不进缓存：

```ts
await createChannelSigner(secret, vertexTokens).sign(
  auth,
  { method: "GET", url, headers, body: new Uint8Array(0) },
  signal,
);
```

`staticHeader(auth)` 为 bearer 和 header 认证返回同步静态头和合法性判定，计划据此保持 `headersValidated`；其余方案经 `sign()` 异步签名。

## 5. 推理：一次候选尝试

### 5.1 预扣前计划

声明式 JSON 请求在报价前同步得到计划，出站字节已确定，供连接预留使用：

```ts
const plan = planDeclarativeRequest({
  binding,
  signer,
  operation,
  clientBody: body,
  outputBound,
  isStream,
  canMutateClientBody,
  alreadyValidated: true,
  ...(wasmHooks ? { wasmHooks } : {}),
  tenantId: billingAccount.id,
  estimateInputTokens,
});
```

`planDeclarativeRequest` 返回 `null` 时，multipart、WASM 或无法同步完成的请求在许可后由 `prepareUpstreamRequest({ ...opts, signal })` 准备；计划带 `authorize` 时，许可后调用 `plan.authorize(signal)` 完成异步签名。兼容性错误（`MeteredRequestError`、`conversion_loss`、`unsupported_capability`、400 `invalid_request`）用 Gateway 的 `isRouteCompatibilityError` 判定并换候选。

### 5.2 WASM 钩子

WASM Provider 的 `adapt_request` 在 `prepareUpstreamRequest` 内调用，钩子随请求计划返回（`prepared.wasmHooks`），响应与流处理复用同一组钩子：

```ts
const out = await requireWasmHooks(prepared.wasmHooks).adaptResponse(
  {
    operation,
    upstream_model: cand.route.upstream_model,
    client_protocol: isConversationalOperation(operation) ? operation : null,
    status,
    headers,
    body,
  },
  { tenantId: billingAccount.id, signal },
);
```

缺少钩子时 `requireWasmHooks` 抛出 `ProviderCapacityError("wasm_queue_full")`，与执行器缺失时的结果一致。错误映射：

| 钩子错误                   | 推理返回                            |
| -------------------------- | ----------------------------------- |
| `ProviderCapacityError`    | 503 `provider_capacity_unavailable` |
| `ProviderPluginFaultError` | 502 `provider_plugin_fault`         |
| 其他异常                   | 502 `provider_adapter_failed`       |

`plugin-engine` 的 `WasmCapacityError`、`WasmPluginFaultError` 继承这两个类，调用方只判断 `ai` 包的基类。

### 5.3 尝试编排

发送、准入、预扣收尾、换候选与结算都在 Gateway 的 `inference/attempt/`：`dispatch.ts` 完成许可后准备与 Console 准入后调用 `executeAttempt`，宿主端口类型在 `attempt/host.ts`，传输接口 `ModelTransport` 在 `attempt/transport.ts`，由 `gatewayModelTransport(deps)` 提供。`ai` 包在这条路径上只提供纯计算：错误规则匹配、响应变换、协议转换、流分帧与转换、用量提取与校验、流式结算证据，以及审核时的文本拆分与重组。

| 情况                               | 尝试结果                                                                       | 后续处理                     |
| ---------------------------------- | ------------------------------------------------------------------------------ | ---------------------------- |
| 准入抛出 `no_route`                | `RetryAttempt`，`FAILED`，释放探针，不发送                                     | 换候选                       |
| `UpstreamPreDispatchError`         | `FAILED`，按发送前错误分类；连接、TLS、DNS 失败记拨号失败                      | 换候选                       |
| 其他发送异常                       | `UNKNOWN`，完成探针，路由记可重试失败                                          | 按执行证据策略决定是否换候选 |
| 客户端中断                         | 抛出准入错误；按发送状态以 `release`、`release_customer` 或 `unknown` 收尾预扣 | 渲染错误                     |
| 可重试 HTTP 状态                   | `RetryAttempt`，带 `Retry-After` 冷却，错误规则可确认未执行                    | 换候选或结束                 |
| 不可重试 HTTP 状态                 | 客户端协议错误响应，`finishFailedRequest`                                      | 交付                         |
| 非流式审核操作收到非 JSON 成功响应 | 抛出 `502 invalid_upstream`，取消正文                                          | 渲染错误                     |

非流式请求发出后，客户端断开不会立即中止上游：宽限期由 `unaryClientAbortGraceMs` 控制。

流式响应由 `attempt/response/stream.ts` 分派：对话操作在没有审核管线、非 WASM、文本分帧且上游返回整包时走缓冲快速路径，一次转换后返回完整 Body；其余经 `createStreamRelay` 逐块转发，对话流（转换、直通或 WASM）由 `conversation-stream.ts` 处理，Completions 与媒体流由 `media-stream.ts` 处理。快速路径与对话流都经 `provider-stream.ts` 的 `openProviderStream` 打开 `ai` 包的 `createProviderStream`：

```ts
const stream = openProviderStream(context, clientProtocol, wasmStream);
const frame = wasmStream
  ? stream.consumePluginChunk(chunk, waitingForRoutingContent)
  : stream.consume(event, waitingForRoutingContent);
const closing = stream.reportPluginUsage(usage, done);
stream.assertComplete();
const evidence = stream.billingEvidence();
const terminalChunks = stream.finalize(settledUsage);
```

`frame` 给出客户端帧、`terminal`、首文本与选路首内容信号，`holdTerminal` 表示协议已完成、其后的帧须挂起到结算之后。三条路径的结局都交给 `stream-attempt.ts` 的 `StreamAttempt`，帧来源只负责产出帧、内容信号与用量证据：

| 方法                        | 职责                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openBufferedStreamAttempt` | 快速路径：结束交换、取探针、移交请求资源、计入活跃流                                                                                                                          |
| `openRelayedStreamAttempt`  | 逐块路径：另外关联客户端与插件信号、登记中断通知、安排流时长上限；`read` 在等待上游时超时记选路 `failed`，`cancel` 处理客户端取消，`abortedFrame` 给出网关中止时的错误帧      |
| `confirmProbe`、`succeed`   | 首个输出帧或结局成功时确认探针并记录线路成功                                                                                                                                  |
| `settle`                    | 结算守卫：客户端已断开时只在插件与网关未中断时结算，否则在流信号中止时拒绝结算                                                                                                |
| `complete`                  | 选路记 `complete`、按 `CHARGE_CUSTOMER` 结算、标记估算用量、记录线路成功                                                                                                      |
| `failMissingUsage`          | 记录 `missing_usage`、线路可重试失败、`UNKNOWN` 收尾、`502 invalid_upstream_usage` 错误帧                                                                                     |
| `concludeCancelled`         | 客户端取消：可估算时按已观测用量结算，否则 `UNKNOWN` 收尾，访问日志 499                                                                                                       |
| `stopFrame`                 | 插件撤销或网关中断时的 503 错误帧与访问日志                                                                                                                                   |
| `fail`                      | 统一失败处理：已结算时只写日志并关闭；否则可估算的错误码先尝试估算结算，再按判定记录线路健康（排除客户端断开、网关中止、本地故障、账本失败与 `client_error`），写日志与错误帧 |
| `end`                       | 活跃流计数、释放未用探针、归还请求资源，逐块路径另取消时长上限并解除信号关联                                                                                                  |

线路结论由路由端口 `channel` 给出，非流式与流式共用同一套规则：

| 调用                                | 含义                                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `channel.succeed(latencyMs)`        | 记录线路成功（同一尝试只记一次），完成半开探针                                                     |
| `channel.fail(kind, retryAfter, l)` | 记录 `retryable`、`rate_limit` 或 `auth_error` 失败，完成半开探针                                  |
| `channel.release()`                 | 无结论（本地故障、客户端取消、网关中断、客户端错误）：归还探针，不记录健康                         |
| `holdChannel()`                     | 流式路径接管探针，候选集清理不再释放它；首个输出帧确认探针，流结束时未下结论则归还，已下结论则不动 |

`attempt/outcome.ts` 的 `localFaultError` 把 `ProviderCapacityError`、`ProviderPluginFaultError` 映射为 `503 provider_capacity_unavailable` 与 `502 provider_plugin_fault`，`respondClientAborted` 写 499 访问日志并返回空响应；新的结局分支复用它们，不另写映射。

### 5.4 审核

Gateway 用插件审核管线创建会话，协议结构交给 `ai` 包：

```ts
const openSession = () =>
  deps.pluginEngine.createStreamSession(steps, snap.plugins, meta, onBlocked, streamSignal);
const review = createStreamTextReview(operation, openSession, {
  requestId,
  model: model.name,
  reasoningPath: prepared.mergedOverrides.chatReasoningPath,
});
const { output, chars, blocked } = await review.consume(chunk, terminal);
```

`consume` 一次接收一个客户端协议 SSE 事件，返回可立即发送的帧；终止帧在 `finalize` 之后由 `prepareTerminal` 交出。`finalize` 返回宿主会话的最终结果（含审计），被拦截时由 Gateway 计价、结算并输出协议错误。Responses 的审阅另有 `holdTerminal`：流转换器结束时补出的终止事件不经 `consume`，直接挂起到 `prepareTerminal`。非流式请求与响应使用 `transformRequestTexts`、`extractResponseText`、`replaceResponseText`。

## 6. 预览、探测与任务查询

预览由调用方解析 Provider，Provider 不存在时自行返回 404：

```ts
const resolved = resolveProviderPlugin(body.provider ?? "", body.adapter_version_id, snap);
if (!resolved) {
  throw new ModelError(404, "unknown_provider", `Provider plugin not found: ${body.provider}`);
}
const wasmHooks = providerHooks(resolved, {
  executor: deps.wasmExecutor,
  signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem,
});
const preview = await previewProviderRequest({
  resolved,
  ...(wasmHooks ? { wasmHooks } : {}),
  baseUrl: body.base_url,
  operation,
  upstreamModel: body.upstream_model,
  stream: body.stream,
  clientBody,
});
```

返回的 `prepared_request` 中认证信息已脱敏。预览与执行共用同一组组装步骤（载荷、端点、WASM `adapt_request`、出站校验），除认证外，URL、请求头和载荷与执行发送的一致；端点渲染和 WASM 失败保留原始错误，不映射为执行路径的 `provider_*` 错误码。发布校验对样例调用预览；对话操作在路由允许流式时再以流式调用一次，参数样例逐个调用。

渠道探测只需要渠道的 `base_url` 与 `adapter_config`：

```ts
const probe = planChannelProbe(channel, resolved, body.upstream_model, body.operation);
await createChannelSigner(secret, vertexTokens).sign(
  probe.auth,
  { method: probe.method, url: probe.url, headers: probe.headers, body: bodyBytes },
  signal,
);
```

任务查询：

```ts
const { method, url, headers } = planTaskQuery({
  baseUrl: channel.base_url,
  query: config.async_task_config,
  providerHeaders: config.extra_headers,
  channelHeaders: channel.adapter_config.extra_headers,
  upstreamTaskId: task.upstream_task_id,
});
```

`planTaskQuery` 拒绝无法安全放入路径的任务 ID（`invalid_upstream_task`）和逃出渠道 origin 的查询地址（`invalid_provider_config`）。

## 7. 错误

- `ai` 包只抛出 `ModelError(status, code, message, options)` 及其子类。`contracts` 的 `GatewayError` 继承它，Gateway 的错误判断统一使用 `instanceof ModelError`。
- 精确数字规范化抛出 `NumericLiteralError`（`numeric_limit` 或 `invalid_numeric_literal`），`ai` 包解析上游 JSON 时转为同码的 502。
- `ProviderCapacityError` 与 `ProviderPluginFaultError` 由 WASM 钩子抛出，映射见 5.2。
- 错误规则或 WASM 钩子提供 Provider 分类。Gateway 在 HTTP、JSON 和 SSE 使用同一组公开状态和错误码。已提交 SSE 的 HTTP 状态保持 200，错误帧使用归一后的错误码。`UpstreamStreamError` 将原始判定交给 Gateway，供线路健康及冷却逻辑使用。 [推理错误映射](../inference-errors-and-reconciliation.md#上游错误映射)

## 8. 扩展

- **新增 Provider**：通过声明式配置或 WASM 插件，不改 `ai` 包。内置预设放在 `plugin-engine/src/providers/builtins/`。
- **新增厂商差异**：统一表达为 `DeclarativeProviderConfig` 的声明式配置项（如 `request_rules`、`binary_response`、`messages_compat`、`error_diagnostics`）或 WASM 插件；`plugin-engine/src/providers/resolve.ts` 与 `ai` 包均不按 Provider 名称、厂商字段名或渠道类型分支，由架构检查拦截。
- **新增操作**：在 `ai/values` 的 `operations`、`contracts` 的入参校验和 Gateway 公开入口之外，`ai` 包侧在 `payload.ts`（请求形态）、`metering.ts`（计量信号）与对话协议转换补充分支，Gateway 侧在 `attempt/response/unary.ts` 或 `attempt/response/stream.ts`（响应形态）与 `usage.ts`（按操作归一化用量）补充分支，并为新操作补公开入口用例。新的流式帧来源只产出帧与用量证据，结局调用 `StreamAttempt`，不另写探针、结算与失败记录；对话协议的新来源接入 `createProviderStream`，不另写协议校验与明文计数。
- **新增对话协议**：在 `ai/protocol` 增加该协议的流解码器 `stream-decode-<protocol>.ts`（校验、终止判定、明文计数、增量提取）并登记到 `stream.ts` 的解码器表，跨协议渲染在 `StreamConverter` 与 `stream-encode.ts` 补充目标分支。
- **新增宿主能力**：在 `ai` 包声明最小接口（参照 `RequestSigner`、`WasmProviderHooks`），由 `plugin-engine` 或 Gateway 实现并按调用传入；`ai` 包不导入任何 `@gateway/*` 包。

## 9. 测试

- `ai` 包单测放在 `packages/ai/src/__test__` 与 `packages/ai/src/protocol/__test__`，只用 `ai` 包自身的类型构造输入。[预览一致性用例](../../packages/ai/src/__test__/preview.test.ts)手工构造 `DeclarativeProvider` 并用 `compileProviderBinding` 得到 Binding，比较预览与执行计划的请求。
- 插件记录解析与 WASM 钩子在 `plugin-engine` 测试，[Provider 用例](../../packages/plugin-engine/src/__test__/providers.test.ts)用真实编译的 Rust WASM 经 `createWasmProviderHooks` 验证三个钩子。
- 涉及 Gateway 装配的行为（计价、结算、日志、选路）用 Gateway 的 [invokeInference 装置](../../apps/gateway/src/__test__/proxy-response-harness.ts)端到端验证。
- 文本审阅的纯函数用例在 `ai` 包（[请求文本](../../packages/ai/src/protocol/__test__/review-request.test.ts)、[输出明文计数](../../packages/ai/src/protocol/__test__/stream-plaintext.test.ts)）；对话流的来源无关契约（插件帧事件名、终止挂起、尾随拒绝、插件用量、错误规则与别名、直通校验）在 [Provider 流用例](../../packages/ai/src/__test__/provider-stream.test.ts)；流审阅与非流式审核的可观察行为（放行、改写、拦截、通知补发、结算）由 Gateway 的审核用例经插件管线端到端验证。

## 10. 架构规则

[架构检查](../../tests/unit/architecture.test.ts)强制以下规则：

- `ai` 的 `package.json` 没有 `@gateway/*` 依赖，源码与测试不导入任何 `@gateway/*`。
- `ai` 的入口不使用 `export *`；`@gateway/ai` 与 `@gateway/ai/values` 逐个列出导出名，每个名字须有包外生产代码导入，只服务包外测试的名字登记在 `testOnlyExports`。新增导出时同时新增生产调用方；调用方不再使用某个导出时从入口删除。
- `kernel` 的非测试代码不导入 `ai` 包主入口；`worker` 只能导入 `@gateway/ai/values`，`console-api` 与前端另可导入 `@gateway/ai/playground`。
- 应用代码中，`applyAuthToRequest` 只出现在 `inference/ai.ts`，`createWasmProviderHooks` 只出现在 `inference/provider-binding.ts`；Provider 载荷组装与端点渲染不出现在应用代码中。
- `ai` 包的非测试源码不出现具体模型名或厂商域名，`ai` 包源码不比较 `channel.kind`。
- 应用非测试源码不出现协议事件名与对象名字面量（`response.*`、`message_*`、`content_block_*`、`chat.completion.chunk`、`text_completion`）。
- Gateway 与 Console 非测试源码不写公开推理路径字面量，从 `contracts` 的 `publicInferencePaths` 取得。
- Gateway、Console 与 Worker 非测试源码不读取协议体字段（推理与思考配置、`generationConfig`、`systemInstruction`、`choices`、`tool_calls` 等）。

## 11. 测试与验证

结果记录于 2026-12-06 R11 至 R14 完成后（基线提交 `8f70039` 加本次未提交改动），命令以根目录 `package.json` 和各前端工作区的 `package.json` 为准。

| 检查                            | 结果                                                                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run verify`                | 通过：类型检查（766 个文件）、lint、格式、OpenAPI、单测、集成测试、构建、产物校验与持久性校验。之后只合并了 `provider/stream.ts` 的一条重复导入、改了一个用例名并修改文档，类型检查、lint、格式、`ai` 包与 `tests/unit` 单测复跑通过。                                                |
| 单测 `bun run test`             | 2256 通过，0 失败。                                                                                                                                                                                                                                                                   |
| 集成 `bun run test:integration` | 1254 通过，0 失败，使用本地 PostgreSQL、Redis、HTTP 上游和 WASM。输出中的 `error: connection lost` 是视频任务用例有意制造的上游断连。                                                                                                                                                 |
| 前端                            | R12 收窄了 `@gateway/ai/values` 的导出，前端只用其中的 `isConversationalOperation`、`operations`、`dimensions`。`front-admin` 与 `front-client` 的 `tsc -b`、ESLint、Prettier 和 Vitest（234、42 个用例）通过；`front-admin` 的 3 条 ESLint 警告来自已被忽略的 `coverage/` 报告目录。 |
| 回归用例                        | R11：同协议流转发 SSE 注释与无数据事件（`ai` 包与 Gateway 各一例；声明式 Chat 路径在基线提交即有此问题，直通路径由 R11 合并引入）；直通 Chat 流不校验 choice 序号（基线提交可复现：序号 1 被结算并带出上游模型名）。两例修复前失败，修复后通过。R7 至 R10 的回归用例保持通过。        |
| 行为用例                        | `ai` 包 `provider-stream.test.ts`（15 例）覆盖三种帧来源共用的校验、模型名改写、终止哨兵、结束后输出、错误规则、用量别名、插件用量与路由内容信号。Gateway `channel-outcome.test.ts`（6 例）以真实 `SmartRouter` 验证线路结论与探针归还；把 `holdChannel` 改为不接管探针时用例失败。   |
| 架构检查                        | `tests/unit` 15 项通过，其中 R12 新增入口导出规则：入口不得 `export *`，每个导出名须有包外生产消费者，仅供测试的 21 个名称逐一登记且不得有生产消费者；分别植入星号导出、无消费者导出和未登记的测试专用名时该规则失败。                                                                |

### 3000 RPS 混合验收

`BENCH_SYNC_STANDBY=1 BENCH_BILLING_ACCOUNTS=1000 BENCH_GATEWAY_NODES=2 BENCH_SOAK_SECONDS=60 BENCH_SOAK_RPS=3000 BENCH_VERIFY_OUTBOX_ACK=1 bun run bench:prod --mixed-soak`，Bun 1.4.6，单机，PostgreSQL 主库加同步备库（`sync_state = sync`）。当前产物 `dist/manifest.json` SHA-256 前缀 `dde21df394a7`；基线产物由临时工作树在 `8f70039` 构建（前缀 `a4b41898aa67`），用同一压测脚本与夹具经 `BENCH_DIST_DIR` 运行。Gateway CPU 为两个 Gateway 进程的累计 CPU 时间（`ps`，含启动与预热）除以完成请求数。

| 轮次 | 产物 | 计划 / 完成       | 错误 | 未发出 |     RPS | P99 ms（服务） | 调度滞后 P99 | 最大欠账 |     ACK | 租约归零 ms | Gateway CPU µs / 请求 | 结论 |
| ---- | ---- | ----------------- | ---: | -----: | ------: | -------------- | -----------: | -------: | ------: | ----------: | --------------------: | ---- |
| 1    | 当前 | 180,000 / 179,603 |  397 |    397 | 2,984.8 | 456（315）     |        85 ms |    1,089 | 179,803 |     2,573.6 |                     — | 失败 |
| 2    | 当前 | 180,000 / 179,482 |  518 |    518 | 2,976.4 | 471（446）     |        45 ms |      713 | 179,682 |     2,563.9 |                     — | 失败 |
| 3    | 基线 | 180,000 / 180,000 |    0 |      0 | 2,996.5 | 240（239）     |         2 ms |       74 | 180,200 |     2,554.5 |                 353.4 | 通过 |
| 4    | 当前 | 180,000 / 180,000 |    0 |      0 | 2,995.4 | 364（278）     |        19 ms |      656 | 180,200 |     2,544.4 |                 357.9 | 通过 |
| 5    | 当前 | 180,000 / 180,000 |    0 |      0 | 2,997.2 | 1,448（330）   |     1,110 ms |    4,204 | 180,200 |     2,443.9 |                 350.0 | 通过 |
| 6    | 基线 | 180,000 / 180,000 |    0 |      0 | 2,997.0 | 162（161）     |         2 ms |       13 | 180,200 |     2,554.4 |                 351.3 | 通过 |

第 4、5 轮（当前产物）连续通过[容量契约](../performance/capacity-contract.md)第 1 节的 60 s 门槛：0 错误、0 未发出，逐笔用量、金额与插件审计误差为 0，钱包与供应资金单元无差异，守恒通过，重复扣款、排空后在途和空闲活跃租约为 0，Outbox 积压为 0，`pg_checkpointer_delta` 全零，WAL 约 6.5 KiB / 请求。第 5 轮端到端 P99 为 1,448 ms，接近 1,500 ms 门槛：四条通道（包括不经过 R11 至 R14 代码的非流式 JSON 通道）同步升到约 1.45 s，调度滞后 P99 为 1,110 ms，服务端 P99 为 330 ms。

性能对照按基线、当前、当前、基线交替运行，每轮启动前等待 1 分钟负载低于 2.5。当前产物 Gateway CPU 均值 354.0 µs / 请求，基线 352.4 µs / 请求，差 +0.4%，小于同一产物两轮之间的差（基线 0.6%，当前 2.2%），未见 CPU 回退。

第 1、2 轮未通过，失败项只有 `unsent_at_deadline`：压测端在 60.05 s 截止时仍未发出的计划请求。Gateway 没有返回错误，守恒、ACK、排空与租约检查均通过。未发出量 397 和 518 约为最后 0.13 s 和 0.17 s 的计划量；第 5 轮中途欠账 4,204 但在截止前补齐。可见这类失败取决于压测端在截止前是否停顿。同类失败在 R10 验收（R11 之前的代码）的第 2、4 轮也出现过，未发出量分别为 2,442 和 5,213。所有轮次运行中 1 分钟负载都升到 4.8–6.0，同机桌面应用约占 50% CPU。现有数据不能把第 1、2 轮归因于本次改动；在专用压测环境复核与 60 分钟长测未执行。
