import { readInferenceResponse, type BridgeCancellation } from "./stream-cancellation-fixture.ts";
import { publicInferencePaths, UpstreamPreDispatchError } from "@gateway/contracts";
import { createKey, SmartRouter } from "@gateway/runtime";
import type {
  AdapterOverrides,
  AcquireHoldInput,
  CommitTerminalInput,
  FxRateVersionRecord,
  PriceVersionRecord,
  PricingModifierRecord,
  RouteRecord,
} from "@gateway/ledger";
import {
  type DeclarativeProviderConfig,
  type WasmProviderConfig,
  parseGeminiActionPath,
} from "@gateway/ai";
import { getBuiltinProvider, PluginPipelineEngine } from "@gateway/plugin-engine";
import type { GatewayConfig } from "../config.ts";
import type { PricingSpec } from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import { handleInferenceRequest } from "../proxy.ts";
import type { ProxyDependencies } from "../inference/types.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makePublicRequestLogging,
  makeSnapshot,
} from "./proxy-fixture.ts";

export const jsonBody =
  '{"model":"test-chat","choices":[{"message":{"role":"assistant","content":"answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}';

export const geminiOkBody = JSON.stringify({
  candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
});

export const messagesOkBody = JSON.stringify({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "test-chat",
  content: [{ type: "text", text: "ok" }],
  stop_reason: "end_turn",
  usage: { input_tokens: 4, output_tokens: 2 },
});

export async function invokeInference(
  body: string,
  {
    stream = false,
    fast = false,
    cancel = false,
    cancelBeforeDispatch = false,
    delayMs = 0,
    operation = "chat",
    fields = {},
    requestPolicy = {},
    attemptTimeoutMs,
    backupRequestPolicy,
    backupCustomerPrice,
    fxRateVersions,
    pricingModifiers,
    wasmRequestTransform,
    wasmResponse,
    wasmStreamEvent,
    wasmConfig,
    overrides = {},
    configOverrides = {},
    heldAtoms = "1000",
    headers = {},
    customerRates,
    customerCurrency = "USD",
    customerPricingSpec,
    supplierRates,
    customerBasis = "PROVIDER_USAGE",
    supplierBasis = "PROVIDER_USAGE",
    skipPrepareDispatch = false,
    upstreamServer,
    mockBaseUrl,
    inputTokenCeiling = 1000,
    emitTiming = "connection_ready",
    streamBody = false,
    streamBodyEnd,
    headerFailure,
    circuitFailures,
    channelLatencies,
    streamChunks,
    cancelAfterChunks,
    cancelResponseReader = false,
    cancelBridgeAt,
    upstreamKind,
    upstreamConfig,
    upstreamModel,
    modelMaxOutputTokens = 100,
    multipartBody,
    rawJsonBody,
    responseContentType,
    upstreamStatus = 200,
    maxAttempts = 1,
    checkConsoleAdmission,
    outputPolicy,
    streamPolicyWindowBytes = 128,
    transformStreamContent,
    outputCapacity = true,
    failSettlement = false,
    beforeSettlementAck,
    beforeUnknownAck,
    recordRequest,
    repeatBody,
    repeatHeaders,
    fallbackUnroutedModel,
    fallbackModel,
    fallbackHasPrimary = false,
    fallbackUsesBackup = false,
    revokedBackup = false,
    fallbackMaxOutputTokens,
    accountTpm,
    keyTpm,
    channelTpm,
  }: {
    stream?: boolean;
    fast?: boolean;
    cancel?: boolean;
    cancelBeforeDispatch?: boolean;
    delayMs?: number;
    operation?: Operation;
    fields?: Record<string, unknown>;
    requestPolicy?: Record<string, unknown>;
    attemptTimeoutMs?: number;
    backupRequestPolicy?: Record<string, unknown>;
    backupCustomerPrice?: Partial<Pick<PriceVersionRecord, "currency" | "rates" | "pricing_spec">>;
    fxRateVersions?: FxRateVersionRecord[];
    pricingModifiers?: PricingModifierRecord[];
    wasmRequestTransform?: (body: Record<string, unknown>) => Record<string, unknown>;
    wasmConfig?: WasmProviderConfig;
    wasmResponse?: (status: number, body: Record<string, unknown>) => Record<string, unknown>;
    wasmStreamEvent?: (data: string) => unknown;
    overrides?: AdapterOverrides;
    configOverrides?: Partial<GatewayConfig>;
    heldAtoms?: string;
    headers?: Record<string, string>;
    customerRates?: Record<string, { numerator: string; denominator: string }>;
    customerCurrency?: string;
    customerPricingSpec?: PricingSpec;
    supplierRates?: Record<string, { numerator: string; denominator: string }>;
    customerBasis?: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
    supplierBasis?: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
    skipPrepareDispatch?: boolean;
    upstreamServer?: { baseUrl: string; secret: string };
    mockBaseUrl?: string;
    inputTokenCeiling?: number;
    emitTiming?: "none" | "pre_dispatch" | "connection_ready" | "response_headers";
    streamBody?: boolean;
    streamBodyEnd?: Error | "stall";
    headerFailure?: Error;
    circuitFailures?: number;
    channelLatencies?: Record<string, number>;
    streamChunks?: readonly Uint8Array[];
    cancelAfterChunks?: number;
    cancelResponseReader?: boolean;
    cancelBridgeAt?: BridgeCancellation;
    upstreamKind?: "openai" | "anthropic" | "gemini" | "deepseek";
    upstreamConfig?: DeclarativeProviderConfig;
    upstreamModel?: string;
    modelMaxOutputTokens?: number;
    multipartBody?: FormData;
    rawJsonBody?: string;
    responseContentType?: string;
    upstreamStatus?: number;
    maxAttempts?: number;
    checkConsoleAdmission?: ProxyDependencies["checkConsoleAdmission"];
    outputPolicy?: "disabled" | "on_request" | "on_response" | "on_stream_chunk" | "on_stream_end";
    streamPolicyWindowBytes?: number;
    transformStreamContent?: (text: string) => string | null;
    outputCapacity?: boolean;
    failSettlement?: boolean;
    beforeSettlementAck?: (abortClient: () => void) => Promise<void>;
    beforeUnknownAck?: (abortClient: () => void, responseReady: Promise<void>) => Promise<void>;
    recordRequest?: ProxyDependencies["recordInferenceRequest"];
    repeatBody?: string;
    repeatHeaders?: Record<string, string>;
    fallbackUnroutedModel?: string;
    fallbackModel?: string;
    fallbackHasPrimary?: boolean;
    fallbackUsesBackup?: boolean;
    revokedBackup?: boolean;
    fallbackMaxOutputTokens?: number;
    accountTpm?: number;
    keyTpm?: number;
    channelTpm?: number;
  } = {},
) {
  const billingAccount = makeBillingAccount(crypto.randomUUID(), 10);
  if (accountTpm !== undefined) billingAccount.tpm = accountTpm;
  const key = createKey();
  const apiKey = makeApiKey(key, billingAccount.id);
  if (keyTpm !== undefined) apiKey.tpm = keyTpm;
  const snap = makeSnapshot(1, [billingAccount], [apiKey]);
  if (pricingModifiers) snap.pricingModifiers = pricingModifiers;
  if (fxRateVersions) snap.fxRateVersions = fxRateVersions;
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const pluginId = crypto.randomUUID();
  const model = "test-chat";
  const kind =
    upstreamKind ??
    (operation === "gemini" ? "gemini" : operation === "messages" ? "anthropic" : "openai");
  const provider = getBuiltinProvider(kind)!;
  const wasmBytes =
    wasmRequestTransform || wasmResponse || wasmStreamEvent
      ? new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])
      : null;
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: provider.name,
    version: provider.version,
    capability: "PROVIDER",
    kind: wasmBytes ? "WASM" : "DECLARATIVE",
    digest: wasmBytes
      ? new Bun.CryptoHasher("sha256").update(wasmBytes).digest("hex")
      : provider.digest,
    wasm_bytes: wasmBytes,
    webhook_config: null,
    provider_config: wasmBytes
      ? (wasmConfig ?? {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          hooks: [
            "adapt_request",
            ...(wasmStreamEvent ? ["adapt_stream_event" as const] : []),
            ...(wasmResponse ? ["adapt_response" as const] : []),
          ],
          ...(wasmStreamEvent ? { grants: ["extract_usage"] } : {}),
        })
      : (upstreamConfig ?? provider.provider_config),
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  snap.accounts.set(accountId, {
    id: accountId,
    name: "chat-upstream",
    state: "ACTIVE",
    revision: "1",
  });
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "chat-channel",
    adapter_version_id: pluginId,
    base_url: upstreamServer?.baseUrl ?? mockBaseUrl ?? "http://127.0.0.1",
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 1000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: channelTpm === undefined ? {} : { tpm_limit: channelTpm },
    config_revision: 1,
  });
  const [customerPrice, supplierPrice] = (["CUSTOMER", "SUPPLIER"] as const).map((side) => {
    const basis = side === "CUSTOMER" ? customerBasis : supplierBasis;
    const explicitRates = side === "CUSTOMER" ? customerRates : supplierRates;
    const unit = { numerator: "1", denominator: "1" };
    const ten = { numerator: "10", denominator: "1" };
    const inputLimit = String(inputTokenCeiling);
    const outputLimit = String(Math.max(1000, modelMaxOutputTokens));
    const [defaults, ceilings]: [NonNullable<typeof explicitRates>, Record<string, string>] =
      basis === "INPUT_CHARACTERS"
        ? [{ characters: unit }, { characters: "10000" }]
        : basis === "REQUEST_COMPLETION"
          ? [{ requests: ten }, { requests: "1" }]
          : operation === "images" || operation === "image_edits"
            ? [{ images: ten }, { images: "10" }]
            : [
                { input_tokens: unit, output_tokens: unit },
                { input_tokens: inputLimit, output_tokens: outputLimit },
              ];
    const rates = explicitRates ?? defaults;
    for (const dimension of [
      "video_input_tokens",
      "audio_input_tokens",
      "image_input_tokens",
      "search_units",
      "pages",
      "audio_ms",
      "video_ms",
      "audio_seconds",
      "video_seconds",
    ]) {
      if (explicitRates?.[dimension]) ceilings[dimension] = "50";
    }
    if (rates.cache_write_tokens) ceilings.cache_write_tokens = inputLimit;
    if (rates.cache_write_5m_tokens) ceilings.cache_write_5m_tokens = inputLimit;
    if (rates.cache_write_1h_tokens) ceilings.cache_write_1h_tokens = inputLimit;
    if (rates.cached_input_tokens) ceilings.cached_input_tokens = inputLimit;
    if (rates.web_search_calls) ceilings.web_search_calls = "10";
    if (rates.code_interpreter_sessions) ceilings.code_interpreter_sessions = "10";
    if (rates.file_search_calls) ceilings.file_search_calls = "10";
    const price = {
      id: crypto.randomUUID(),
      side,
      currency: side === "CUSTOMER" ? customerCurrency : "USD",
      basis,
      rates,
      ceilings,
      ...(side === "CUSTOMER" && customerPricingSpec ? { pricing_spec: customerPricingSpec } : {}),
      source_digest: "test",
    };
    snap.prices.set(price.id, price);
    return price.id;
  });
  snap.models.set(model, {
    name: model,
    operations: [operation],
    routing_strategy: "WEIGHTED",
    max_output_tokens: modelMaxOutputTokens,
    enabled: true,
  });
  const primary: RouteRecord = {
    id: crypto.randomUUID(),
    model_name: model,
    channel_id: channelId,
    upstream_model: upstreamModel ?? model,
    operation_allowlist: null,
    operations: [operation],
    billing_price_id: customerPrice!,
    cost_version_id: supplierPrice!,
    priority: 10,
    weight: 100,
    enabled: true,
    retry_policy: {
      max_attempts: maxAttempts,
      ...(attemptTimeoutMs && { first_content_timeout_ms: attemptTimeoutMs }),
    },
    request_policy: requestPolicy,
    plugin_pipeline: [],
    adapter_overrides: overrides,
  };
  const contentBytes = transformStreamContent ? Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0) : null;
  if (outputPolicy) {
    const id = crypto.randomUUID();
    snap.plugins.set(id, {
      id,
      name: "fixture-content",
      version: "1",
      kind: contentBytes ? "WASM" : "WEBHOOK",
      capability: "CONTENT",
      digest: contentBytes ? new Bun.CryptoHasher("sha256").update(contentBytes).digest("hex") : "",
      wasm_bytes: contentBytes,
      webhook_config: contentBytes ? null : { url: "http://fixture.invalid/unused" },
      provider_config: null,
      signature: null,
      signing_key_id: null,
      manifest: {
        hooks: [outputPolicy === "disabled" ? "on_stream_end" : outputPolicy],
        ...(contentBytes ? { window_bytes: streamPolicyWindowBytes } : {}),
      },
      enabled: true,
    });
    primary.plugin_pipeline = [
      { plugin_id: id, priority: 1, enabled: outputPolicy !== "disabled" },
    ];
  }
  const routes = [primary];
  if (backupRequestPolicy || backupCustomerPrice) {
    const backupId = crypto.randomUUID();
    snap.channels.set(backupId, {
      ...snap.channels.get(channelId)!,
      id: backupId,
      name: "backup-channel",
    });
    const base = snap.prices.get(customerPrice!)!;
    const priceId = backupCustomerPrice ? crypto.randomUUID() : base.id;
    if (backupCustomerPrice)
      snap.prices.set(priceId, { ...base, ...backupCustomerPrice, id: priceId });
    routes.push({
      ...primary,
      id: crypto.randomUUID(),
      channel_id: backupId,
      billing_price_id: priceId,
      upstream_model: "backup-model",
      priority: 1,
      request_policy: backupRequestPolicy ?? {},
    });
  }
  snap.routesByModel.set(
    model,
    fallbackUnroutedModel || fallbackUsesBackup
      ? routes.slice(0, 1)
      : fallbackModel && !fallbackHasPrimary
        ? []
        : routes,
  );
  if (fallbackUnroutedModel) {
    snap.models.set(fallbackUnroutedModel, {
      ...snap.models.get(model)!,
      name: fallbackUnroutedModel,
      max_output_tokens: fallbackMaxOutputTokens ?? modelMaxOutputTokens,
    });
  }
  if (fallbackModel) {
    snap.models.set(fallbackModel, {
      ...snap.models.get(model)!,
      name: fallbackModel,
      max_output_tokens: fallbackMaxOutputTokens ?? modelMaxOutputTokens,
    });
    snap.routesByModel.set(
      fallbackModel,
      (fallbackUnroutedModel || fallbackUsesBackup ? routes.slice(1) : routes).map((route) => ({
        ...route,
        model: fallbackModel,
      })),
    );
  }
  const deps = makeFakeDeps(snap, { ...makeConfig(), ...configOverrides });
  if (revokedBackup) {
    const backup = [...snap.channels.values()].find((channel) => channel.name === "backup-channel");
    if (!backup) throw new Error("Missing fixture backup channel");
    const revokedRevision = crypto.randomUUID();
    backup.adapter_version_id = revokedRevision;
    snap.revokedPlugins = new Set([...snap.revokedPlugins, revokedRevision]);
    const revoked = AbortSignal.abort(new Error("Provider plugin was revoked"));
    const pluginSignal = deps.snapshot.pluginSignal.bind(deps.snapshot);
    deps.snapshot.pluginSignal = (route, channel) =>
      channel.adapter_version_id === revokedRevision ? revoked : pluginSignal(route, channel);
  }
  if (cancelBridgeAt === "committed" || cancelBridgeAt === "delivered")
    deps.recordInferenceRequest = () => atDisconnect.resolve();
  else if (recordRequest) deps.recordInferenceRequest = recordRequest;
  if (circuitFailures !== undefined)
    deps.router = new SmartRouter({ failureThreshold: circuitFailures });
  if (channelLatencies)
    for (const channel of snap.channels.values()) {
      const latency = channelLatencies[channel.name];
      if (latency !== undefined) deps.router.recordSuccess(channel.id, latency);
    }
  if (wasmBytes) {
    deps.wasmExecutor = {
      runtimeKind: "mock",
      compile() {},
      async invoke(_id, hook, bytes) {
        const { body, data, status } = JSON.parse(new TextDecoder().decode(bytes)) as {
          body: Record<string, unknown>;
          data: string;
          status: number;
        };
        if (hook === "adapt_response" && wasmResponse) {
          return new TextEncoder().encode(JSON.stringify(wasmResponse(status, body)));
        }
        if (hook === "adapt_stream_event" && wasmStreamEvent) {
          return new TextEncoder().encode(JSON.stringify(wasmStreamEvent(data)));
        }
        return new TextEncoder().encode(
          JSON.stringify({
            path: "/v1/chat/completions",
            body: wasmRequestTransform ? wasmRequestTransform(body) : body,
          }),
        );
      },
      close() {},
    };
  }
  if (transformStreamContent) {
    deps.pluginEngine = new PluginPipelineEngine({
      wasmExecutor: {
        runtimeKind: "mock",
        compile() {},
        acceptsEgress: () => outputCapacity,
        async invoke(_id, _hook, input) {
          const payload = JSON.parse(new TextDecoder().decode(input)) as { text: string };
          const text = transformStreamContent(payload.text);
          return new TextEncoder().encode(
            JSON.stringify(
              text === null
                ? { action: "BLOCK", rule_code: "fixture_block" }
                : { action: "TRANSFORM", text },
            ),
          );
        },
        close() {},
      },
    });
  }
  if (upstreamServer) deps.snapshot.decryptChannelSecret = () => upstreamServer.secret;
  if (checkConsoleAdmission) deps.checkConsoleAdmission = checkConsoleAdmission;
  const controller = new AbortController();
  let transportCancelled = false;
  const finalized: string[] = [];
  const deliveryReviews: NonNullable<Parameters<ProxyDependencies["ledger"]["markUnknown"]>[5]>[] =
    [];
  const settledInputs: CommitTerminalInput[] = [];
  let dispatches = 0;
  let holds = 0;
  let requestedCustomerAtoms: string | undefined;
  let requestedSupplierAtoms: string | undefined;
  let holdAuthorization: AcquireHoldInput["usage_authorization"];
  let priorHold: { key: string; fingerprint: string; requestId: string } | undefined;
  let checkedIdentity: { account: string; fingerprint: string } | undefined;
  let holdExpiresAt: string | undefined;
  const dispatchedBodies: string[] = [];
  deps.ledger = {
    async acquireHold(input: AcquireHoldInput) {
      holdAuthorization = input.usage_authorization;
      if (input.idempotency_key)
        priorHold = {
          key: input.idempotency_key,
          fingerprint: input.fingerprint,
          requestId: input.request_id,
        };
      holds++;
      requestedCustomerAtoms = input.customer_atoms;
      requestedSupplierAtoms = input.supplier_atoms;
      holdExpiresAt = input.expires_at;
      if (cancelBeforeDispatch) controller.abort(new Error("Client disconnected before dispatch"));
      return {
        ok: true,
        replayed: false,
        request_id: "req",
        held_atoms: heldAtoms,
        conversation_settlement: !!holdAuthorization?.conversation_v1,
      };
    },
    async findIdempotentHold(
      account: string,
      _operation: string,
      _key: string,
      fingerprint: string,
    ) {
      checkedIdentity = { account, fingerprint };
      return priorHold?.key === _key
        ? {
            matches: priorHold.fingerprint === fingerprint,
            requestId: priorHold.requestId,
            state: "SETTLED",
          }
        : null;
    },
    async commitTerminal(input: CommitTerminalInput) {
      if (failSettlement) throw new Error("Settlement unavailable");
      finalized.push("SETTLED");
      settledInputs.push(input);
      if (cancelBridgeAt === "settlement") {
        atDisconnect.resolve();
        await resumeUpstream.promise;
      }
      await beforeSettlementAck?.(() =>
        controller.abort(new Error("Client disconnected during settlement")),
      );
      return { ok: true, charge_id: "charge", supplier_cost_atoms: "5" };
    },
    async markUnknown(...args: Parameters<ProxyDependencies["ledger"]["markUnknown"]>) {
      if (args[5]) deliveryReviews.push(args[5]);
      if (!finalized.includes("SETTLED")) finalized.push("UNKNOWN");
      await beforeUnknownAck?.(
        () => controller.abort(new Error("Client disconnected during reconciliation")),
        responseReady.promise,
      );
      return true;
    },
    pendingDeliverySequence: async () => 1,
    confirmDelivery: async () => true,
    async switchSupplierAttempt() {
      return { ok: true, next_cell: 0, held_atoms: heldAtoms };
    },
    async releaseHold(_requestId: string, scope: string) {
      finalized.push(scope === "CUSTOMER" ? "CUSTOMER_RELEASED" : "RELEASED");
    },
  } as unknown as ProxyDependencies["ledger"];
  const contentType = responseContentType ?? (stream ? "text/event-stream" : "application/json");
  const bytes = new TextEncoder().encode(body);
  const upstreamClosed = Promise.withResolvers<void>();
  const atDisconnect = Promise.withResolvers<void>();
  const resumeUpstream = Promise.withResolvers<void>();
  const responseReady = Promise.withResolvers<void>();
  let upstreamCancelled = false;
  const disconnectingUpstream = (chunks: readonly Uint8Array[], limit: number) => {
    let sent = 0;
    return new ReadableStream<Uint8Array>(
      {
        async pull(source) {
          if (sent < limit) {
            source.enqueue(chunks[sent++]!);
            return;
          }
          if (cancelResponseReader || cancelBridgeAt) atDisconnect.resolve();
          else controller.abort(new Error("Client disconnected between upstream chunks"));
          await upstreamClosed.promise;
        },
        cancel() {
          upstreamCancelled = true;
          upstreamClosed.resolve();
        },
      },
      { highWaterMark: 0 },
    );
  };
  const fetchFast: typeof deps.transport.fetchFast = async (_url, init) => {
    dispatches++;
    if (typeof init.body === "string") {
      dispatchedBodies.push(init.body);
    } else if (init.body instanceof Uint8Array) {
      dispatchedBodies.push(new TextDecoder().decode(init.body));
    }
    if (headerFailure) throw headerFailure;
    if (cancelBridgeAt && cancelBridgeAt !== "settlement") await resumeUpstream.promise;
    if (stream && !fast) {
      let sentChunks = 0;
      const response = new Response(
        streamChunks
          ? cancelAfterChunks === undefined
            ? new ReadableStream<Uint8Array>(
                {
                  pull(source) {
                    const chunk = streamChunks[sentChunks++];
                    if (chunk) source.enqueue(chunk);
                    else if (streamBodyEnd instanceof Error) source.error(streamBodyEnd);
                    else source.close();
                  },
                },
                { highWaterMark: 0 },
              )
            : disconnectingUpstream(streamChunks, cancelAfterChunks)
          : bytes,
        { status: upstreamStatus, headers: { "content-type": contentType } },
      );
      return { fast: false, response };
    }
    if (streamBody) {
      init.onTiming?.("response_headers", performance.now());
      const response = new Response(
        new ReadableStream<Uint8Array>({
          async start(streamCtrl) {
            if (cancel) {
              controller.abort(new Error("Client disconnected during chunked body read"));
            }
            if (delayMs > 0) await Bun.sleep(delayMs);
            streamCtrl.enqueue(streamBodyEnd ? bytes.subarray(0, 20) : bytes);
            if (streamBodyEnd instanceof Error) streamCtrl.error(streamBodyEnd);
            else if (!streamBodyEnd) streamCtrl.close();
          },
        }),
        { headers: { "content-type": contentType } },
      );
      return { fast: false, response };
    }
    const result = {
      fast: true as const,
      status: upstreamStatus,
      contentType,
      headers: { "content-type": contentType },
      body: bytes,
    };
    if (!cancel) return result;
    const cancelled = Promise.withResolvers<never>();
    const detach = init.onCancelRegister?.((reason) => {
      transportCancelled = true;
      cancelled.reject(
        emitTiming === "pre_dispatch"
          ? new UpstreamPreDispatchError(
              "upstream_not_dispatched",
              "Upstream request cancelled before dispatch",
            )
          : reason,
      );
    });
    try {
      if (emitTiming === "pre_dispatch") {
        init.onTiming?.("dns_start", performance.now());
      } else if (emitTiming !== "none") {
        init.onTiming?.(emitTiming, performance.now());
      }
      controller.abort(new Error("Client disconnected during upstream work"));
      const finish = delayMs > 0 ? Bun.sleep(delayMs).then(() => result) : Promise.resolve(result);
      return await Promise.race([cancelled.promise, finish]);
    } finally {
      detach?.();
    }
  };
  if (!upstreamServer && !skipPrepareDispatch) {
    deps.transport.prepareDispatch = async (url) => ({
      fetchFast: (init) => fetchFast(url, init, true),
      release() {},
    });
  }
  if (!upstreamServer) deps.transport.fetchFast = fetchFast;
  const { model: clientModel, ...geminiFields } = fields;
  const geminiAction =
    encodeURIComponent(typeof clientModel === "string" ? clientModel : model) +
    (stream ? ":streamGenerateContent" : ":generateContent");
  const path =
    operation === "gemini" ? `/v1beta/models/${geminiAction}` : publicInferencePaths[operation];
  const raw = multipartBody
    ? new Request(`http://gateway.test${path}`, {
        method: "POST",
        signal: controller.signal,
        headers: { authorization: `Bearer ${key}`, ...headers },
        body: multipartBody,
      })
    : new Request(`http://gateway.test${path}`, {
        method: "POST",
        signal: controller.signal,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
        body:
          rawJsonBody ??
          JSON.stringify({
            ...(operation === "gemini" ? {} : { model }),
            ...(operation === "gemini" ||
            operation === "images" ||
            operation === "image_edits" ||
            operation === "speech"
              ? {}
              : { stream }),
            ...(operation === "chat" || operation === "messages"
              ? { messages: [{ role: "user", content: "Hi" }] }
              : {}),
            ...(operation === "gemini" ? geminiFields : fields),
          }),
      });
  try {
    const log = makePublicRequestLogging(deps);
    const invoke = (request: Request) =>
      log(request, { operation, protocol: operation }, () =>
        handleInferenceRequest(
          {
            req: { raw: request, query: () => undefined },
            json: (value, status = 200, headers = {}) => Response.json(value, { status, headers }),
          },
          deps,
          operation,
          operation === "gemini" ? parseGeminiActionPath(geminiAction)! : undefined,
        ),
      );
    const response = await invoke(raw);
    responseReady.resolve();
    const repeat =
      repeatBody === undefined
        ? undefined
        : await invoke(
            new Request(raw.url, {
              method: raw.method,
              headers: { ...Object.fromEntries(raw.headers), ...repeatHeaders },
              body: repeatBody,
            }),
          );
    const repeatResult = repeat
      ? {
          status: repeat.status,
          body: await repeat.json(),
          requestId: repeat.headers.get("x-request-id"),
        }
      : undefined;
    const wire = await readInferenceResponse(
      response,
      controller,
      cancelResponseReader,
      cancelBridgeAt,
      atDisconnect.promise,
      resumeUpstream.resolve,
    );
    const drained =
      cancelAfterChunks === undefined && !cancelBridgeAt
        ? undefined
        : await deps.lifecycle.drain(2000, 0);
    return {
      status: response.status,
      drained,
      repeatResult,
      upstreamCancelled,
      responseHeaders: response.headers,
      wire,
      finalized,
      deliveryReviews,
      settledUsages: settledInputs.map((input) => input.usage),
      settledInputs,
      transportCancelled,
      dispatches,
      holds,
      requestedCustomerAtoms,
      requestedSupplierAtoms,
      holdAuthorization,
      checkedIdentity,
      holdExpiresAt,
      dispatchedBodies,
      estimatedStreamSettlements: deps.metrics.estimatedStreamSettlements,
      channelAvailable: deps.router.peekAvailable(channelId),
    };
  } finally {
    deps.transport.close();
    deps.state?.close();
  }
}
