import { expect, test } from "bun:test";
import type { DeclarativeProviderConfig } from "@gateway/ai";
import type {
  AcquireHoldInput,
  AdapterOverrides,
  ChannelRecord,
  CommitTerminalInput,
  RouteRecord,
} from "@gateway/ledger";
import { createKey } from "@gateway/runtime";
import {
  describeKnownInferenceError,
  publicAdaptiveThinkingMessage,
} from "../inference/attempt/response/http.ts";
import { createInternalApi } from "../internal-api.ts";
import { validatePluginRelease } from "../plugin-release-validation.ts";
import { handleInferenceRequest } from "../proxy.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

function makeChannel(
  id: string,
  accountId: string,
  name: string,
  adapterVersionId: string,
  adapterConfig: AdapterOverrides = {},
  baseUrl = "https://provider.example",
): ChannelRecord {
  return {
    id,
    account_id: accountId,
    name,
    adapter_version_id: adapterVersionId,
    base_url: baseUrl,
    secret_ciphertext: "",
    adapter_config: adapterConfig,
    rpm: 1000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  };
}

function seedChatModelAndPrices(
  snap: ReturnType<typeof makeSnapshot>,
  modelName: string,
  priceId: string,
  costId: string,
) {
  const rates = {
    input_tokens: { numerator: "1", denominator: "1" },
    output_tokens: { numerator: "1", denominator: "1" },
  };
  const ceilings = { input_tokens: "1000", output_tokens: "1000" };
  snap.prices.set(priceId, {
    id: priceId,
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates,
    ceilings,
    source_digest: "c",
  });
  snap.prices.set(costId, {
    id: costId,
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates,
    ceilings,
    source_digest: "s",
  });
  snap.models.set(modelName, {
    name: modelName,
    operations: ["chat"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
}

function makeRoute(
  modelName: string,
  channelId: string,
  priceId: string,
  costId: string,
  overrides: Partial<RouteRecord> = {},
): RouteRecord {
  return {
    id: crypto.randomUUID(),
    model_name: modelName,
    channel_id: channelId,
    upstream_model: "m1",
    operation_allowlist: null,
    operations: ["chat"],
    billing_price_id: priceId,
    cost_version_id: costId,
    priority: 1,
    weight: 100,
    enabled: true,
    retry_policy: { max_attempts: 1 },
    request_policy: {},
    plugin_pipeline: [],
    adapter_overrides: {},
    ...overrides,
  };
}

test.each([
  { operation: "speech" as const, encoding: "hex" as const, format: "mp3", mime: "audio/mpeg" },
  { operation: "speech" as const, encoding: "base64" as const, format: "wav", mime: "audio/wav" },
  { operation: "music" as const, encoding: "hex" as const, format: "mp3", mime: "audio/mpeg" },
  { operation: "music" as const, encoding: "base64" as const, format: "wav", mime: "audio/wav" },
])(
  "property: binary_response on $operation ($encoding/$format) settles customer usage without NO_OUTPUT review or text moderation",
  async ({ operation, encoding, format, mime }) => {
    const raw = Buffer.from(`audio-payload-${operation}-${encoding}-${format}`);
    const encoded = encoding === "hex" ? raw.toString("hex") : raw.toString("base64");
    const upstreamConfig: DeclarativeProviderConfig = {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { [operation]: { path: `/v1/${operation}` } },
      binary_response: {
        operation,
        when_request_present: [operation === "speech" ? "input" : "prompt"],
        data_path: "data.audio",
        encoding,
        request_format_path: "response_format",
        default_format: "mp3",
        upstream_format_path: "audio_setting.format",
        upstream_encoding_path: "output_format",
        reported_format_path: "extra_info.audio_format",
        formats: { mp3: "audio/mpeg", wav: "audio/wav" },
      },
    };
    const result = await invokeInference(
      JSON.stringify({
        data: { audio: encoded },
        extra_info: { audio_format: format.toUpperCase() },
      }),
      {
        operation,
        upstreamConfig,
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
        outputPolicy: "on_response",
        fields:
          operation === "speech"
            ? { input: "hello world", response_format: format }
            : { prompt: "upbeat melody", response_format: format },
      },
    );
    expect(result.status).toBe(200);
    expect(result.responseHeaders.get("content-type")).toBe(mime);
    expect(Buffer.from(result.wire, "utf8")).toEqual(raw);
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.deliveryReviews).toEqual([]);
    const sent = JSON.parse(result.dispatchedBodies[0]!);
    expect(sent.audio_setting).toEqual({ format });
    expect(sent.output_format).toBe(encoding);
  },
);

test("symptom: canMutateClientBody with chat request_rules body_transforms and chat_disable_via does not fail blocked_parameters on pricing projection", async () => {
  const result = await invokeInference(jsonBody, {
    configOverrides: { minClampedOutputTokens: 0 },
    heldAtoms: "2000",
    fields: { reasoning_effort: "none", max_tokens: 32 },
    requestPolicy: { blocked_parameters: ["thinking"] },
    overrides: {
      model_profile: {
        reasoning_by_protocol: {
          chat: { kind: "effort", can_disable: true, chat_disable_via: "thinking_disabled" },
        },
      },
      request_rules: [
        {
          match: { operation: "chat" },
          body_transforms: [{ op: "set_default", path: "vendor_mode", value: "fast" }],
        },
      ],
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.dispatchedBodies).toHaveLength(1);
  const sent = JSON.parse(result.dispatchedBodies[0]!);
  expect(sent.thinking).toEqual({ type: "disabled" });
  expect(sent.reasoning_effort).toBeUndefined();
  expect(sent.vendor_mode).toBe("fast");
});

test("symptom: runtime auth-header override in request_rules fails over as 502 provider_adapter_failed instead of 422 billing_ceiling", async () => {
  const headerProviderConfig: DeclarativeProviderConfig = {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "header", header_name: "X-Vendor-Token" },
    endpoints: { chat: { path: "/v1/chat/completions" } },
  };
  const single = await invokeInference(jsonBody, {
    upstreamConfig: headerProviderConfig,
    overrides: {
      request_rules: [
        {
          match: { operation: "chat" },
          headers: { "x-vendor-token": "forged" },
        },
      ],
    },
  });
  expect(single.status, single.wire).toBe(502);
  expect(JSON.parse(single.wire).error.code).toBe("provider_adapter_failed");
  expect(single.dispatchedBodies).toHaveLength(0);

  const billingAccount = makeBillingAccount(crypto.randomUUID(), 10);
  const key = createKey();
  const apiKey = makeApiKey(key, billingAccount.id);
  const snap = makeSnapshot(1, [billingAccount], [apiKey]);
  const accountId = crypto.randomUUID();
  const pluginId = crypto.randomUUID();
  const badChannelId = crypto.randomUUID();
  const goodChannelId = crypto.randomUUID();
  const priceId = crypto.randomUUID();
  const costId = crypto.randomUUID();
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: "custom-header-auth",
    version: "1.0.0",
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: "d".repeat(64),
    wasm_bytes: null,
    webhook_config: null,
    provider_config: headerProviderConfig,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  });
  snap.accounts.set(accountId, { id: accountId, name: "acc", state: "ACTIVE", revision: "1" });
  snap.channels.set(
    badChannelId,
    makeChannel(
      badChannelId,
      accountId,
      "broken-primary",
      pluginId,
      {
        request_rules: [{ match: { operation: "chat" }, headers: { "X-Vendor-Token": "forged" } }],
      },
      "http://127.0.0.1",
    ),
  );
  snap.channels.set(
    goodChannelId,
    makeChannel(goodChannelId, accountId, "healthy-backup", pluginId, {}, "http://127.0.0.1"),
  );
  seedChatModelAndPrices(snap, "failover-model", priceId, costId);
  snap.routesByModel.set("failover-model", [
    makeRoute("failover-model", badChannelId, priceId, costId, {
      priority: 10,
      retry_policy: { max_attempts: 2 },
    }),
    makeRoute("failover-model", goodChannelId, priceId, costId, {
      retry_policy: { max_attempts: 2 },
    }),
  ]);

  const fake = makeFakeDeps(snap, makeConfig());
  const dispatchedUrls: string[] = [];
  let finalizedState: string | undefined;
  fake.ledger = {
    acquireHold: async (input: AcquireHoldInput) => ({
      ok: true,
      replayed: false,
      request_id: input.request_id,
      held_atoms: "2000",
    }),
    commitTerminal: async (_input: CommitTerminalInput) => {
      finalizedState = "SETTLED";
      return { ok: true, charge_id: "charge", supplier_cost_atoms: "5" };
    },
    switchSupplierAttempt: async () => ({ ok: true, next_cell: 0, held_atoms: "2000" }),
    releaseHold: async () => {
      finalizedState = "RELEASED";
    },
    markUnknown: async () => {
      finalizedState = "UNKNOWN";
    },
  } as unknown as typeof fake.ledger;
  fake.transport.fetchFast = async (url) => {
    dispatchedUrls.push(url.href);
    return {
      fast: true,
      status: 200,
      contentType: "application/json",
      headers: new Headers({ "content-type": "application/json" }),
      body: new TextEncoder().encode(jsonBody),
    };
  };
  fake.transport.prepareDispatch = async (url) => ({
    fetchFast: (init) => fake.transport.fetchFast(url, init, true),
    release() {},
  });
  const request = new Request("http://gw.local/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: "failover-model",
      messages: [{ role: "user", content: "hi" }],
    }),
  });
  const res = await handleInferenceRequest(
    {
      req: { raw: request, query: () => undefined },
      json: (value, status = 200, headers = {}) => Response.json(value, { status, headers }),
    },
    fake,
    "chat",
  );
  const bodyText = await res.text();
  expect(res.status, bodyText).toBe(200);
  expect(dispatchedUrls).toHaveLength(1);
  expect(finalizedState).toBe("SETTLED");
});

test("symptom: internal channels, routes (enabled and disabled), and provider preview reject incompatible request_rules auth overrides, messages_compat, and model_list_probe credentials", async () => {
  const headerPluginId = "11111111-1111-4111-8111-111111111111";
  const accountId = "22222222-2222-4222-8222-222222222222";
  const channelId = "33333333-3333-4333-8333-333333333333";
  const priceId = "44444444-4444-4444-8444-444444444444";
  const costId = "55555555-5555-4555-8555-555555555555";
  const snap = makeSnapshot(1, [], []);
  const headerConfig: DeclarativeProviderConfig = {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "header", header_name: "X-Vendor-Token" },
    endpoints: { chat: { path: "/v1/chat/completions" } },
  };
  snap.plugins.set(headerPluginId, {
    id: headerPluginId,
    name: "header-provider",
    version: "1.0.0",
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: "a".repeat(64),
    wasm_bytes: null,
    webhook_config: null,
    provider_config: headerConfig,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  });
  snap.accounts.set(accountId, { id: accountId, name: "acc", state: "ACTIVE", revision: "1" });
  snap.channels.set(channelId, makeChannel(channelId, accountId, "ch", headerPluginId));
  seedChatModelAndPrices(snap, "m-route", priceId, costId);

  const fake = makeFakeDeps(snap, makeConfig());
  const catalogToken = "c".repeat(48);
  let upsertChannelCalls = 0;
  let upsertRouteCalls = 0;
  let refreshToCalls = 0;
  const internal = createInternalApi({
    db: (async () => []) as never,
    onAuditFailure: () => undefined,
    config: makeConfig({
      internalCredentials: [
        {
          id: "cat",
          token_sha256: new Bun.CryptoHasher("sha256").update(catalogToken).digest("hex"),
          roles: ["catalog"],
          consumers: [],
        },
      ],
    }),
    catalog: {
      recordAdminAudit: async () => undefined,
      getEpochStamp: async () => ({ version: snap.epoch, lineageToken: snap.lineageToken }),
      getChannelAdapterVersionId: async () => headerPluginId,
      upsertChannel: async (input: Record<string, unknown>) => {
        upsertChannelCalls++;
        return { ...input, config_epoch: snap.epoch + 1 };
      },
      upsertRoute: async (input: Record<string, unknown>, validate?: (r: unknown) => void) => {
        upsertRouteCalls++;
        validate?.({
          ...input,
          id: input.id ?? crypto.randomUUID(),
          operations: ["chat"],
        });
        throw new Error("should not pass validateRouteWrite");
      },
    } as never,
    ledger: fake.ledger,
    queries: {} as never,
    asyncTasks: {} as never,
    snapshot: {
      isLoaded: () => true,
      get: () => snap,
      load: async () => snap,
      refresh: async () => snap,
      refreshTo: async () => {
        refreshToCalls++;
        return snap;
      },
      decryptChannelSecret: () => "plain-key",
      pluginSignal: () => new AbortController().signal,
    } as never,
    router: fake.router,
    cluster: fake.cluster,
    pluginEngine: fake.pluginEngine,
    wasmExecutor: null,
  });

  const post = (method: "PUT" | "POST", path: string, payload: unknown) =>
    internal.app.fetch(
      new Request(`http://gw.local${path}`, {
        method,
        headers: {
          authorization: `Bearer ${catalogToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      }),
    );

  const authOverrideRule = [
    { match: { operation: "chat" }, headers: { "x-vendor-token": "forged" } },
  ];
  const incompatibleCompat = {
    envelope_field: "acme_packages",
    effort_values: ["high"],
    prefix_reasoning_history: true,
  };

  for (const badAdapterConfig of [
    { request_rules: authOverrideRule },
    { messages_compat: incompatibleCompat },
  ]) {
    const res = await post("PUT", "/internal/v1/channels", {
      account_id: accountId,
      name: "bad-ch",
      adapter_version_id: headerPluginId,
      base_url: "https://provider.example",
      api_key: "sk-plain-not-aws-json",
      adapter_config: badAdapterConfig,
    });
    expect(res.status, JSON.stringify(badAdapterConfig)).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "validation_error" } });
  }
  const awsProbeConfig = {
    model_list_probe: { path: "/models", auth: { scheme: "aws_sigv4", service: "bedrock" } },
  };
  const badProbeRes = await post("PUT", "/internal/v1/channels", {
    account_id: accountId,
    name: "bad-probe-ch",
    adapter_version_id: headerPluginId,
    base_url: "https://provider.example",
    api_key: "sk-plain-not-aws-json",
    adapter_config: awsProbeConfig,
  });
  expect(badProbeRes.status).toBe(422);
  expect(await badProbeRes.json()).toMatchObject({ error: { code: "invalid_cloud_credentials" } });

  const badUpdateProbeRes = await post("PUT", "/internal/v1/channels", {
    id: channelId,
    account_id: accountId,
    name: "ch",
    base_url: "https://provider.example",
    adapter_config: awsProbeConfig,
  });
  expect(badUpdateProbeRes.status).toBe(422);
  expect(await badUpdateProbeRes.json()).toMatchObject({
    error: { code: "invalid_cloud_credentials" },
  });
  expect(refreshToCalls).toBeGreaterThanOrEqual(1);
  expect(upsertChannelCalls).toBe(0);

  const validAwsProbeRes = await post("PUT", "/internal/v1/channels", {
    account_id: accountId,
    name: "valid-probe-ch",
    adapter_version_id: headerPluginId,
    base_url: "https://provider.example",
    api_key: JSON.stringify({
      accessKeyId: "AKIAEXAMPLE123",
      secretAccessKey: "secretExampleKey123",
      region: "us-east-1",
    }),
    adapter_config: awsProbeConfig,
  });
  expect(validAwsProbeRes.status).toBe(200);
  expect(upsertChannelCalls).toBe(1);

  for (const enabled of [true, false]) {
    for (const badOverrides of [
      { request_rules: authOverrideRule },
      { messages_compat: incompatibleCompat },
    ]) {
      const res = await post("PUT", "/internal/v1/routes", {
        model_name: "m-route",
        channel_id: channelId,
        upstream_model: "m1",
        billing_price_id: priceId,
        cost_version_id: costId,
        enabled,
        adapter_overrides: badOverrides,
      });
      expect(res.status, `enabled=${enabled} ${JSON.stringify(badOverrides)}`).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "validation_error" } });
    }
  }
  expect(upsertRouteCalls).toBe(4);

  for (const previewBody of [
    {
      adapter_version_id: headerPluginId,
      base_url: "https://provider.example",
      upstream_model: "m1",
      probe_sample: true,
      channel_adapter_config: { request_rules: authOverrideRule },
    },
    {
      adapter_version_id: headerPluginId,
      base_url: "https://provider.example",
      upstream_model: "m1",
      probe_sample: true,
      adapter_overrides: { messages_compat: incompatibleCompat },
    },
  ]) {
    const res = await post("POST", "/internal/v1/providers/preview", previewBody);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "validation_error" } });
  }
});

function makeReleaseContext(options: {
  candidateConfig: DeclarativeProviderConfig;
  channelAdapterConfig?: AdapterOverrides;
  routeAdapterOverrides?: AdapterOverrides;
  secret?: string;
  operation?: "speech" | "chat";
}) {
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const routeId = crypto.randomUUID();
  const oldPluginId = crypto.randomUUID();
  const candidatePluginId = crypto.randomUUID();
  const priceId = crypto.randomUUID();
  const costId = crypto.randomUUID();

  const operation = options.operation ?? "chat";
  const snap = makeSnapshot(1, [], []);
  snap.accounts.set(accountId, { id: accountId, name: "acc", state: "ACTIVE", revision: "1" });
  snap.channels.set(
    channelId,
    makeChannel(channelId, accountId, "bound-ch", oldPluginId, options.channelAdapterConfig),
  );
  snap.models.set("m1", {
    name: "m1",
    operations: [operation],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("m1", [
    makeRoute("m1", channelId, priceId, costId, {
      id: routeId,
      operations: [operation],
      adapter_overrides: options.routeAdapterOverrides ?? {},
    }),
  ]);
  const draft = {
    id: candidatePluginId,
    name: "candidate",
    version: "2.0.0",
    capability: "PROVIDER" as const,
    kind: "DECLARATIVE" as const,
    digest: "e".repeat(64),
    wasm_bytes: null,
    webhook_config: null,
    provider_config: options.candidateConfig,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  };
  return validatePluginRelease({
    snapshot: snap,
    targets: [{ channel_id: channelId, adapter_version_id: candidatePluginId }],
    getPlugin: async () => draft,
    decrypt: () => options.secret ?? "sk-plain-key",
    executor: null,
    signingPublicKeyPem: undefined,
    samples: {},
  });
}

test("channel probe replacement must discard the previous probe's auth when validating a release", async () => {
  const candidateConfig: DeclarativeProviderConfig = {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "bearer" },
    model_list_probe: { path: "/old", auth: { scheme: "aws_sigv4", service: "bedrock" } },
    endpoints: { chat: { path: "/chat" } },
  };
  for (const probe of [{ path: "/new", auth: { scheme: "bearer" as const } }, { path: "/new" }]) {
    const result = await makeReleaseContext({
      candidateConfig,
      channelAdapterConfig: { model_list_probe: probe },
    });
    expect(result).toHaveLength(1);
  }
});

test("automatic speech release samples must use the configured format for single-format providers", async () => {
  for (const format of ["mp3", "wav", "flac"]) {
    const result = await makeReleaseContext({
      operation: "speech",
      candidateConfig: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { speech: { path: "/speak" } },
        binary_response: {
          operation: "speech",
          encoding: "hex",
          data_path: "audio",
          default_format: format,
          formats: { [format]: format === "mp3" ? "audio/mpeg" : "audio/" + format },
          request_format_path: "response_format",
          upstream_format_path: "audio.format",
        },
      },
    });
    expect(result).toHaveLength(1);
  }
});

test("symptom: validatePluginRelease rejects incompatible model_list_probe credentials, auth-header rule overrides, and messages_compat on bound channels and routes", async () => {
  await expect(
    makeReleaseContext({
      candidateConfig: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        model_list_probe: { path: "/models", auth: { scheme: "aws_sigv4", service: "bedrock" } },
        endpoints: { chat: { path: "/v1/chat/completions" } },
      },
      secret: "sk-plain-not-aws-json",
    }),
  ).rejects.toThrow("Cloud credential configuration is invalid");

  await expect(
    makeReleaseContext({
      candidateConfig: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "header", header_name: "X-Vendor-Token" },
        endpoints: { chat: { path: "/v1/chat/completions" } },
      },
      routeAdapterOverrides: {
        request_rules: [{ match: { operation: "chat" }, headers: { "x-vendor-token": "forged" } }],
      },
    }),
  ).rejects.toThrow("Conditional request rules cannot change the provider authentication headers");

  await expect(
    makeReleaseContext({
      candidateConfig: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "bearer" },
        endpoints: { chat: { path: "/v1/chat/completions" } },
      },
      channelAdapterConfig: {
        messages_compat: {
          envelope_field: "acme_packages",
          effort_values: ["high"],
          prefix_reasoning_history: true,
        },
      },
    }),
  ).rejects.toThrow("messages_compat requires a declarative provider");

  const validRelease = await makeReleaseContext({
    candidateConfig: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      reasoning_field: "reasoning_content",
      model_list_probe: { path: "/models", auth: { scheme: "bearer" } },
      endpoints: { chat: { path: "/v1/chat/completions" } },
    },
    channelAdapterConfig: {
      messages_compat: {
        envelope_field: "acme_packages",
        effort_values: ["high"],
        prefix_reasoning_history: true,
      },
    },
    routeAdapterOverrides: {
      request_rules: [{ match: { operation: "chat" }, headers: { "x-feature": "on" } }],
    },
  });
  expect(validRelease).toHaveLength(1);
});

test("symptom: Gateway describeKnownInferenceError and publicAdaptiveThinkingMessage localize known protocol errors accurately", () => {
  const adaptiveMsg =
    "model-x requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort";
  const detail = describeKnownInferenceError({ error: { message: adaptiveMsg } }, "model-x");
  expect(detail).toEqual({ code: "adaptive_thinking_required", summary: adaptiveMsg });
  expect(publicAdaptiveThinkingMessage(detail, "model-x")).toContain(
    "This model requires adaptive thinking",
  );
  expect(publicAdaptiveThinkingMessage(detail, "other-model")).toBeUndefined();
  expect(
    publicAdaptiveThinkingMessage({ code: "upstream_internal_error", summary: "x" }, "model-x"),
  ).toBeUndefined();
  expect(
    describeKnownInferenceError(
      { error: { message: "Internal error, please try again later" } },
      "model-x",
    ),
  ).toEqual({
    code: "upstream_internal_error",
    summary: "Internal error, please try again later",
  });
});
