import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { InferenceRequestLog } from "@gateway/ledger";
import { type DeclarativeProviderConfig, previewProviderRequest } from "@gateway/ai";
import {
  adapterOverridesSchema,
  declarativeProviderConfigSchema,
  wasmProviderConfigSchema,
} from "../internal-provider-schemas.ts";
import { pluginReleaseSchema, upsertPluginSchema } from "../internal-plugin-schemas.ts";
import { validatePluginRelease } from "../plugin-release-validation.ts";
import { makeSnapshot } from "./proxy-fixture.ts";
import {
  geminiOkBody,
  invokeInference,
  jsonBody,
  messagesOkBody,
} from "./proxy-response-harness.ts";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";

const thinkingAliases = [
  {
    source: "thinking",
    target: "reasoning_effort",
    when: { type: "disabled" },
    value: "none",
  },
] as const;

test("symptom: a declared Chat thinking alias fails before the Messages adapter can close thinking", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: { thinking: { type: "disabled" } },
    overrides: {
      model_profile: {
        request_aliases: { chat: [...thinkingAliases] },
        reasoning: { kind: "effort", values: ["none", "low"], adaptive: true },
      },
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toHaveLength(1);
  const sent = JSON.parse(result.dispatchedBodies[0]!);
  expect(sent.thinking).toEqual({ type: "disabled" });
  expect(sent.reasoning_effort).toBeUndefined();
  expect(result.finalized).toEqual(["SETTLED"]);
});

test("a configured sampling alias preserves exact values through a cross-protocol request", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    rawJsonBody:
      '{"model":"test-chat","messages":[{"role":"user","content":"hello"}],"sampling_temperature":0.10000000000000000001}',
    overrides: {
      model_profile: {
        request_aliases: { chat: [{ source: "sampling_temperature", target: "temperature" }] },
      },
    },
  });
  expect(result.status, result.wire).toBe(200);
  expect(result.dispatchedBodies).toHaveLength(1);
  expect(result.dispatchedBodies[0]).toContain('"temperature":0.10000000000000000001');
  expect(result.dispatchedBodies[0]).not.toContain("sampling_temperature");
});

test("conflicting canonical and alias inputs fail before upstream delivery or a hold", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: { temperature: 0, sampling_temperature: 1 },
    overrides: {
      model_profile: {
        request_aliases: {
          chat: [{ source: "sampling_temperature", target: "temperature" }],
        },
      },
    },
  });
  expect(result.status).toBe(400);
  expect(JSON.parse(result.wire).error.message).toContain(
    "Conflicting request parameter temperature",
  );
  expect([result.holds, result.dispatches]).toEqual([0, 0]);
});

test("an alias cannot bypass restrictions on the canonical inbound field", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: { sampling_temperature: 0.9 },
    requestPolicy: { parameter_ranges: { temperature: { maximum: 0.5 } } },
    overrides: {
      model_profile: {
        request_aliases: { chat: [{ source: "sampling_temperature", target: "temperature" }] },
      },
    },
  });
  expect(result.status).toBe(422);
  expect(JSON.parse(result.wire).error.code).toBe("unsupported_capability");
  expect([result.holds, result.dispatches]).toEqual([0, 0]);
});

test("a Provider transform cannot turn explicitly disabled reasoning back on", async () => {
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: { thinking: { type: "disabled" } },
    overrides: {
      request_transforms: [{ op: "force_set", path: "thinking.type", value: "adaptive" }],
      model_profile: {
        request_aliases: { chat: [...thinkingAliases] },
        reasoning: { kind: "effort", values: ["none", "low"], adaptive: true },
      },
    },
  });
  expect(result.status).toBe(422);
  expect(JSON.parse(result.wire).error.code).toBe("conversion_loss");
  expect([result.holds, result.dispatches]).toEqual([0, 0]);
});

test("symptom: Gemini's alternate request spelling bypasses the canonical aliased sampling limit", async () => {
  const invoke = (samplingProbability: number) =>
    invokeInference(geminiOkBody, {
      operation: "gemini",
      upstreamKind: "gemini",
      fields: {
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
        generation_config: { temperature: 0 },
        sampling_probability: samplingProbability,
      },
      requestPolicy: { parameter_ranges: { "generationConfig.topP": { maximum: 0.2 } } },
      overrides: {
        model_profile: {
          request_aliases: {
            gemini: [{ source: "sampling_probability", target: "generationConfig.topP" }],
          },
        },
      },
    });
  const rejected = await invoke(0.9);
  expect(rejected.status).toBe(422);
  expect([rejected.holds, rejected.dispatches]).toEqual([0, 0]);
  const accepted = await invoke(0.1);
  expect(accepted.status, accepted.wire).toBe(200);
  expect(JSON.parse(accepted.dispatchedBodies[0]!).generation_config).toMatchObject({
    temperature: 0,
    topP: 0.1,
  });
});

test("symptom: a Provider transform silently rewrites zero and false from scalar aliases", async () => {
  const aliases = [
    { source: "sampling_temperature", target: "temperature" },
    { source: "allow_parallel", target: "parallel_tool_calls" },
  ];
  const normal = await invokeInference(jsonBody, {
    fields: { sampling_temperature: 0, allow_parallel: false },
    overrides: { model_profile: { request_aliases: { chat: aliases } } },
  });
  expect(normal.status, normal.wire).toBe(200);
  expect(JSON.parse(normal.dispatchedBodies[0]!)).toMatchObject({
    temperature: 0,
    parallel_tool_calls: false,
  });

  const changed = await invokeInference(jsonBody, {
    fields: { sampling_temperature: 0, allow_parallel: false },
    overrides: {
      model_profile: { request_aliases: { chat: aliases } },
      request_transforms: [{ op: "force_set", path: "parallel_tool_calls", value: true }],
    },
  });
  expect(changed.status).toBe(422);
  expect(JSON.parse(changed.wire).error.code).toBe("conversion_loss");
  expect([changed.holds, changed.dispatches]).toEqual([0, 0]);
});

test("symptom: converted Responses shutoff is overwritten after native Chat encoding", async () => {
  const changed = await invokeInference(jsonBody, {
    operation: "responses",
    fields: { input: "hello", reasoning: { effort: "none" } },
    overrides: {
      upstream_protocol: "chat",
      model_profile: {
        reasoning_by_protocol: {
          chat: { kind: "effort", values: ["none", "low"], chat_disable_via: "thinking_disabled" },
        },
      },
      request_transforms: [{ op: "force_set", path: "thinking.type", value: "enabled" }],
    },
  });
  expect(changed.status).toBe(422);
  expect(JSON.parse(changed.wire).error.code).toBe("conversion_loss");
  expect([changed.holds, changed.dispatches]).toEqual([0, 0]);
});

test("symptom: reasoning priced through an alias misses the selected price modifier", async () => {
  const pricingModifiers = [
    {
      id: "high-effort",
      layer: "PRODUCT",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 10,
      enabled: true,
      effective_from: null,
      effective_to: null,
      time_windows: null,
      match: { side: "CUSTOMER", attrs: { reasoning_effort: "high" } },
      multiplier_numerator: "2",
      multiplier_denominator: "1",
      rate_card_price_version_id: null,
    },
  ] satisfies import("@gateway/ledger").PricingModifierRecord[];
  const defaultPrice = await invokeInference(jsonBody, {});
  const high = await invokeInference(jsonBody, {
    fields: { provider_effort: "high" },
    pricingModifiers,
    overrides: {
      model_profile: {
        request_aliases: { chat: [{ source: "provider_effort", target: "reasoning_effort" }] },
      },
    },
  });
  expect(high.status, high.wire).toBe(200);
  expect(JSON.parse(high.dispatchedBodies[0]!).reasoning_effort).toBe("high");
  expect(BigInt(high.requestedCustomerAtoms!)).toBeGreaterThan(
    BigInt(defaultPrice.requestedCustomerAtoms!),
  );
  expect(high.settledInputs[0]?.customer_pricing_snapshot?.combined_multiplier).toEqual({
    numerator: "2",
    denominator: "1",
  });
});

const pluginFile = new URL("../../../../plugins/kie/kie-anthropic.plugin.json", import.meta.url);
function kieDraft() {
  const plugin = upsertPluginSchema.parse(JSON.parse(readFileSync(pluginFile, "utf8")));
  const providerConfig = declarativeProviderConfigSchema.parse(
    plugin.provider_config,
  ) as DeclarativeProviderConfig;
  return { plugin, providerConfig };
}

test.each([
  { upstreamModel: "claude-opus-5-5", maxTokens: 32, seed: 23 },
  { upstreamModel: "claude-haiku-4-5", maxTokens: 57, seed: 0 },
])(
  "registered $upstreamModel aliases agree across preview and a real outbound request",
  async ({ upstreamModel, maxTokens, seed }) => {
    const { plugin, providerConfig } = kieDraft();
    const id = crypto.randomUUID();
    const fields = {
      thinking: { type: "disabled" },
      seed,
      max_tokens: maxTokens,
      messages: [{ role: "user", content: "Hi" }],
    };
    const snapshot = makeSnapshot(1, [], []);
    snapshot.plugins.set(id, {
      id,
      name: plugin.name,
      version: plugin.version,
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      provider_config: providerConfig,
      digest: "test",
      enabled: true,
      wasm_bytes: null,
      signature: null,
      signing_key_id: null,
      webhook_config: null,
      manifest: {},
    });
    const preview = await previewProviderRequest({
      resolved: resolvePinnedProviderPlugin(id, snapshot)!,
      baseUrl: "https://upstream.example.test",
      operation: "chat",
      upstreamModel,
      stream: false,
      clientBody: fields,
      requestPolicy: { conversion_mode: "compat" },
    });
    expect(preview.parameter_compatibility).toEqual({
      client_protocol: "chat",
      upstream_protocol: "messages",
      aliases: [{ source: "thinking", target: "reasoning_effort" }],
      dropped_fields: ["seed"],
    });
    const requests: { path: string; body: unknown }[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        requests.push({ path: new URL(request.url).pathname, body: await request.json() });
        return Response.json(JSON.parse(messagesOkBody));
      },
    });
    try {
      const run = await invokeInference(messagesOkBody, {
        upstreamKind: "anthropic",
        upstreamModel,
        upstreamConfig: providerConfig,
        upstreamServer: { baseUrl: upstream.url.origin, secret: "fixture-only" },
        fields,
        requestPolicy: { conversion_mode: "compat" },
      });
      expect(run.status, run.wire).toBe(200);
      expect(run.responseHeaders.get("x-gateway-dropped-fields")).toBe("seed");
      expect(requests).toHaveLength(1);
      expect(requests[0]!.path).toBe(new URL(preview.prepared_request.url).pathname);
      expect(requests[0]!.body).toMatchObject({
        model: upstreamModel,
        thinking: { type: "disabled" },
        max_tokens: maxTokens,
      });
      expect(requests[0]!.body).not.toHaveProperty("seed");
      expect(preview.prepared_request.body).toMatchObject(requests[0]!.body as object);
    } finally {
      await upstream.stop(true);
    }
  },
);

test.each(["claude-haiku-4-5", "claude-opus-5-5"])(
  "symptom: the KIE Anthropic Chat alias rejects %s instead of preserving disabled thinking",
  async (upstreamModel) => {
    const { providerConfig } = kieDraft();
    const run = await invokeInference(messagesOkBody, {
      upstreamKind: "anthropic",
      upstreamModel,
      upstreamConfig: providerConfig,
      fields: { thinking: { type: "disabled" }, max_tokens: 32 },
      requestPolicy: { conversion_mode: "compat" },
    });
    expect(run.status, run.wire).toBe(200);
    expect(JSON.parse(run.dispatchedBodies[0]!)).toMatchObject({
      model: upstreamModel,
      thinking: { type: "disabled" },
    });
    expect(run.responseHeaders.get("x-gateway-dropped-fields")).toBeNull();
  },
);

test.each(["claude-sonnet-5-5", "claude-fable-5"])(
  "the shared KIE Anthropic Chat alias preserves the capability check for %s",
  async (upstreamModel) => {
    const { providerConfig } = kieDraft();
    const run = await invokeInference(messagesOkBody, {
      upstreamKind: "anthropic",
      upstreamModel,
      upstreamConfig: providerConfig,
      fields: { thinking: { type: "disabled" }, max_tokens: 32 },
      requestPolicy: { conversion_mode: "compat" },
    });
    expect(run.status, run.wire).toBe(422);
    expect(JSON.parse(run.wire).error.code).toBe("unsupported_capability");
    expect(run.dispatchedBodies).toHaveLength(0);
  },
);

test("a release evaluates parameter cases against the actual model and streaming mode", async () => {
  const { plugin, providerConfig } = kieDraft();
  const id = crypto.randomUUID();
  const draft = {
    id,
    name: plugin.name,
    version: plugin.version,
    capability: "PROVIDER" as const,
    kind: "DECLARATIVE" as const,
    provider_config: {
      ...providerConfig,
      model_profiles: {
        "claude-opus-5-5": {
          reasoning_by_protocol: { messages: { kind: "effort", can_disable: true } },
          request_aliases: { chat: [...thinkingAliases] },
        },
      },
    } satisfies DeclarativeProviderConfig,
    digest: "test",
    enabled: false,
    wasm_bytes: null,
    signature: null,
    signing_key_id: null,
    webhook_config: null,
    manifest: {},
  };
  const preflight = (upstreamModel: string, expectedAliases: string[]) => {
    const request = pluginReleaseSchema.parse({
      id: crypto.randomUUID(),
      expected_epoch: 1,
      targets: [{ plugin_id: id }],
      samples: {
        [id]: {
          parameter_cases: [
            {
              operation: "chat",
              upstream_model: upstreamModel,
              stream: true,
              request: {
                messages: [{ role: "user", content: "Hi" }],
                thinking: { type: "disabled" },
              },
              expected_aliases: expectedAliases,
            },
          ],
        },
      },
    });
    return validatePluginRelease({
      snapshot: makeSnapshot(1, [], []),
      targets: [{ plugin_id: id, available: true }],
      getPlugin: async () => draft,
      decrypt: () => "",
      executor: null,
      signingPublicKeyPem: undefined,
      samples: request.samples,
    });
  };
  expect(await preflight("claude-opus-5-5", ["thinking"])).toHaveLength(1);
  await expect(preflight("claude-opus-5-5", [])).rejects.toThrow("expected aliases");
  await expect(preflight("other-model", ["thinking"])).rejects.toThrow("cannot preserve thinking");
});

test("registered aliases cannot replace protected semantics or bypass WASM's client input contract", () => {
  const profile = (source: string, target: string) => ({
    request_aliases: { chat: [{ source, target }] },
  });
  const overrides = (source: string, target: string) => ({
    model_profile: profile(source, target),
  });
  expect(
    adapterOverridesSchema.safeParse(overrides("sampling_temperature", "temperature")).success,
  ).toBe(true);
  for (const [source, target] of [
    ["model", "temperature"],
    ["service_tier", "top_p"],
    ["previous_response_id", "temperature"],
    ["vendor_limit", "max_tokens"],
    ["vendor_tools", "tools"],
  ] as const) {
    expect(adapterOverridesSchema.safeParse(overrides(source, target)).success).toBe(false);
  }
  expect(
    wasmProviderConfigSchema.safeParse({
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "none" },
      request_input: "client",
      hooks: ["adapt_request"],
      model_profiles: { "*": profile("sampling_temperature", "temperature") },
    }).success,
  ).toBe(false);
});

test("request logs retain bounded alias rejection diagnostics without a physical attempt", async () => {
  const records: InferenceRequestLog[] = [];
  const result = await invokeInference(messagesOkBody, {
    upstreamKind: "anthropic",
    fields: { thinking: { type: "disabled" } },
    overrides: {
      model_profile: {
        request_aliases: { chat: [...thinkingAliases] },
        reasoning_by_protocol: { messages: { kind: "effort", can_disable: false } },
      },
    },
    recordRequest: (record) => records.push(record),
  });
  expect(result.status).toBe(422);
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ error_code: "unsupported_capability", attempts: [] });
  expect(records[0]?.error_message).toMatch(
    /source=chat; target=messages; revision=[a-f0-9-]{36}; stage=request_prepare; field=thinking/,
  );
});

test("the DeepSeek profile maps canonical reasoning off to the original native request shape", async () => {
  const result = await invokeInference(jsonBody, {
    upstreamKind: "deepseek",
    upstreamModel: "deepseek-flash",
    fields: { reasoning_effort: "none", max_tokens: 32 },
  });
  expect(result.status, result.wire).toBe(200);
  const sent = JSON.parse(result.dispatchedBodies[0]!);
  expect(sent.thinking).toEqual({ type: "disabled" });
  expect(sent.reasoning_effort).toBeUndefined();
});

test("symptom: activating and binding together replays parameter cases against a synthetic route", async () => {
  const { plugin, providerConfig } = kieDraft();
  const id = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const draft = {
    id,
    name: plugin.name,
    version: plugin.version,
    capability: "PROVIDER" as const,
    kind: "DECLARATIVE" as const,
    provider_config: providerConfig,
    digest: "test",
    enabled: false,
    wasm_bytes: null,
    signature: null,
    signing_key_id: null,
    webhook_config: null,
    manifest: {},
  };
  const snapshot = makeSnapshot(1, [], []);
  snapshot.channels.set(channelId, {
    id: channelId,
    account_id: crypto.randomUUID(),
    name: "fixture-kie",
    adapter_version_id: crypto.randomUUID(),
    base_url: "https://upstream.example.test",
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 10,
    concurrency: 1,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  });
  snapshot.routesByModel.set("public-claude", [
    {
      id: crypto.randomUUID(),
      model_name: "public-claude",
      channel_id: channelId,
      upstream_model: "claude-opus-5-5",
      operation_allowlist: null,
      operations: ["chat"],
      billing_price_id: crypto.randomUUID(),
      cost_version_id: crypto.randomUUID(),
      priority: 1,
      weight: 1,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: { conversion_mode: "compat" },
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);
  const bind = { channel_id: channelId, adapter_version_id: id };
  const activate = { plugin_id: id, available: true };
  const samples = pluginReleaseSchema.parse({
    id: crypto.randomUUID(),
    expected_epoch: snapshot.epoch,
    targets: [bind],
    samples: {
      [id]: {
        parameter_cases: [
          {
            operation: "chat",
            upstream_model: "claude-opus-5-5",
            request: {
              messages: [{ role: "user", content: "Hi" }],
              thinking: { type: "disabled" },
              seed: 3,
            },
            expected_aliases: ["thinking"],
            expected_dropped_fields: ["seed"],
          },
        ],
      },
    },
  }).samples;
  for (const targets of [
    [bind, activate],
    [activate, bind],
  ]) {
    const changes = await validatePluginRelease({
      snapshot,
      targets,
      getPlugin: async () => draft,
      decrypt: () => "fixture-bearer",
      executor: null,
      signingPublicKeyPem: undefined,
      samples,
    });
    expect(changes.map(({ after }) => after)).toEqual(targets);
  }
});
