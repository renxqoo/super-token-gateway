import { requestLogWriterStub } from "./proxy-fixture.ts";
import { expect, test } from "bun:test";
import { Hono } from "hono";
import { prepareFlatProviderUsage } from "@gateway/kernel";
import type { PluginRecord } from "@gateway/ledger";
import {
  type DeclarativeProviderConfig,
  type WasmProviderConfig,
  parseClientJson,
  stringifyExact,
  previewProviderRequest,
  transformRequestTexts,
} from "@gateway/ai";
import {
  getBuiltinProvider,
  type WasmRuntimeExecutor,
  resolvePinnedProviderPlugin,
} from "@gateway/plugin-engine";
import { createKey } from "@gateway/runtime";
import { createGatewayRuntime } from "../app.ts";
import { createInternalApi } from "../internal-api.ts";
import { handleInferenceRequest } from "../proxy.ts";
import { chatStream, sourceFrames } from "./conversation-moderation-fixture.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";
import { providerHooks } from "../inference/provider-binding.ts";

const enc = new TextEncoder();
const wasmStub = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const wasmStubDigest = new Bun.CryptoHasher("sha256").update(wasmStub).digest("hex");

function encodeEventStreamHeader(name: string, value: string): Uint8Array {
  const nameBytes = enc.encode(name);
  const valBytes = enc.encode(value);
  const out = new Uint8Array(1 + nameBytes.length + 1 + 2 + valBytes.length);
  out[0] = nameBytes.length;
  out.set(nameBytes, 1);
  out[1 + nameBytes.length] = 7;
  new DataView(out.buffer).setUint16(2 + nameBytes.length, valBytes.length, false);
  out.set(valBytes, 4 + nameBytes.length);
  return out;
}

function encodeBedrockChunk(payload: Uint8Array, headers = new Uint8Array(0)): Uint8Array {
  const totalLen = 12 + headers.length + payload.length + 4;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, totalLen, false);
  view.setUint32(4, headers.length, false);
  out.set(headers, 12);
  out.set(payload, 12 + headers.length);
  view.setUint32(8, Bun.hash.crc32(out.subarray(0, 8)), false);
  view.setUint32(totalLen - 4, Bun.hash.crc32(out.subarray(0, totalLen - 4)), false);
  return out;
}

test("symptom: relayMediaStream omits authorizedHostedTools and silently bills 0 for missing hosted-tool usage", async () => {
  const upstreamConfig: DeclarativeProviderConfig = {
    base_dialect: "passthrough",
    usage_dialect: "openai",
    auth: { scheme: "none" },
    endpoints: { default: { path: "/v1/responses" } },
    usage_aliases: [{ target: "web_search_calls", source_path: "response.usage.web_search_calls" }],
    media_stream_terminal: { event: "response.completed" },
  };
  const wire = sourceFrames([
    { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "found" },
    {
      type: "response.completed",
      response: {
        status: "completed",
        output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "found" }] },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  ]);
  const rates = {
    input_tokens: { numerator: "1", denominator: "1" },
    output_tokens: { numerator: "1", denominator: "1" },
    web_search_calls: { numerator: "100", denominator: "1" },
  };
  const res = await invokeInference(wire, {
    operation: "responses",
    stream: true,
    upstreamConfig,
    fields: { input: "search", tools: [{ type: "web_search" }] },
    customerRates: rates,
    supplierRates: rates,
  });
  expect(res.settledUsages).toHaveLength(1);
  expect(res.settledUsages[0]?.web_search_calls).toBeUndefined();
  expect(() =>
    prepareFlatProviderUsage(res.settledUsages[0]!, {
      currency: "USD",
      rates,
    }),
  ).toThrow("Upstream omitted usage required by pricing");
});

test("symptom: input moderation bypasses Gemini system_instruction, Messages tool_result, Gemini functionResponse, speech text, and music lyrics", async () => {
  const redact = async (text: string) => ({
    blocked: false,
    text: text.replaceAll("secret", "[redacted]"),
  });

  const geminiSnake = await transformRequestTexts(
    parseClientJson(
      '{"system_instruction":{"parts":[{"text":"my secret"}]},"contents":[{"role":"user","parts":[{"functionResponse":{"name":"lookup","response":{"nested":[{"text":"fn secret","id":9007199254740993}]}}}]}]}',
    ) as Record<string, unknown>,
    "gemini",
    redact,
  );
  expect(stringifyExact(geminiSnake.body)).not.toContain("secret");
  expect(stringifyExact(geminiSnake.body)).toContain("9007199254740993");

  const messagesToolStr = await transformRequestTexts(
    {
      messages: [
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "tool secret" }],
        },
      ],
    },
    "messages",
    redact,
  );
  expect(JSON.stringify(messagesToolStr.body)).not.toContain("secret");
  expect(JSON.stringify(messagesToolStr.body)).toContain("[redacted]");

  const messagesToolArr = await transformRequestTexts(
    {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [{ type: "text", text: "nested secret" }],
            },
          ],
        },
      ],
    },
    "messages",
    redact,
  );
  expect(JSON.stringify(messagesToolArr.body)).not.toContain("secret");
  expect(JSON.stringify(messagesToolArr.body)).toContain("[redacted]");

  const speech = await transformRequestTexts({ text: "speak secret" }, "speech", redact);
  expect(speech.body.text).toBe("speak [redacted]");

  const music = await transformRequestTexts({ lyrics: "sing secret" }, "music", redact);
  expect(music.body.lyrics).toBe("sing [redacted]");
});

test.each([
  ["unary", "on_response", false],
  ["stream-chunk", "on_stream_chunk", true],
  ["stream-end", "on_stream_end", true],
] as const)(
  "symptom: Chat output moderation leaks reasoning_content in %s responses",
  async (_label, outputPolicy, stream) => {
    const wire = stream
      ? chatStream({ reasoning_content: "private secret", content: "public answer" })
      : JSON.stringify({
          id: "chatcmpl_1",
          object: "chat.completion",
          model: "test-chat",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                reasoning_content: "private secret",
                content: "public answer",
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 8, total_tokens: 13 },
        });
    const res = await invokeInference(wire, {
      operation: "chat",
      stream,
      outputPolicy,
      transformStreamContent: (text) => text.replaceAll("secret", "[hidden]"),
    });
    expect(res.finalized, res.wire).toEqual(["SETTLED"]);
    expect(res.wire).toContain("[hidden]");
    expect(res.wire).not.toContain("secret");
    expect(res.wire).toContain("public answer");
  },
);

test("symptom: unary WASM adapt_response double-converts client-protocol responses on cross-protocol declared-dialect plugins", async () => {
  const pluginId = "11111111-1111-4111-8111-111111111111";
  const proj = makeBillingAccount("22222222-2222-4222-8222-222222222222", 10);
  const rawKey = createKey();
  const snap = makeSnapshot(1, [proj], [makeApiKey(rawKey, proj.id)]);
  const wasmConfig: WasmProviderConfig = {
    base_dialect: "openai_chat",
    usage_dialect: "openai",
    auth: { scheme: "none" },
    hooks: ["adapt_request", "adapt_response"],
    grants: ["extract_usage"],
    request_input: "client",
  };
  const plugin: PluginRecord = {
    id: pluginId,
    name: "wasm-cross",
    version: "1.0.0",
    capability: "PROVIDER",
    kind: "WASM",
    digest: wasmStubDigest,
    wasm_bytes: wasmStub,
    webhook_config: null,
    provider_config: wasmConfig,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  };
  snap.plugins.set(pluginId, plugin);
  const accountId = crypto.randomUUID();
  snap.accounts.set(accountId, {
    id: accountId,
    name: "acc",
    state: "ACTIVE",
    revision: "1",
  });
  const channelId = crypto.randomUUID();
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "wasm-ch",
    adapter_version_id: pluginId,
    base_url: "https://provider.invalid",
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 1000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  });
  const custId = crypto.randomUUID();
  const supId = crypto.randomUUID();
  for (const [id, side] of [
    [custId, "CUSTOMER"],
    [supId, "SUPPLIER"],
  ] as const) {
    snap.prices.set(id, {
      id,
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "1000" },
      source_digest: "test",
    });
  }
  snap.models.set("wasm-model", {
    name: "wasm-model",
    operations: ["messages"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("wasm-model", [
    {
      id: crypto.randomUUID(),
      model_name: "wasm-model",
      channel_id: channelId,
      upstream_model: "upstream-chat",
      operation_allowlist: null,
      operations: ["messages"],
      billing_price_id: custId,
      cost_version_id: supId,
      priority: 10,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);

  const finalized: string[] = [];
  const deps = makeFakeDeps(snap, makeConfig());
  deps.wasmExecutor = {
    runtimeKind: "worker",
    compile: async () => undefined,
    async invoke(_pluginId: string, hook: string) {
      if (hook === "adapt_request") {
        return enc.encode(
          JSON.stringify({
            path: "/v1/chat/completions",
            body: { model: "upstream-chat", messages: [{ role: "user", content: "hi" }] },
          }),
        );
      }
      return enc.encode(
        JSON.stringify({
          body: {
            id: "msg_wasm",
            type: "message",
            role: "assistant",
            model: "wasm-model",
            content: [{ type: "text", text: "from wasm" }],
            stop_reason: "end_turn",
            usage: { input_tokens: 4, output_tokens: 3 },
          },
          usage: { input_tokens: "4", output_tokens: "3" },
        }),
      );
    },
  } as unknown as WasmRuntimeExecutor;
  deps.ledger = {
    acquireHold: async () => ({
      ok: true,
      replayed: false,
      request_id: "req_wasm",
      held_atoms: "1000",
    }),
    commitTerminal: async () => {
      finalized.push("SETTLED");
      return { ok: true, charge_id: "chg_wasm", supplier_cost_atoms: "7" };
    },
    markUnknown: async () => {
      finalized.push("UNKNOWN");
    },
    releaseHold: async () => {
      finalized.push("RELEASED");
    },
    rememberProviderRequestId: async () => undefined,
  } as unknown as typeof deps.ledger;
  deps.transport = {
    fetchFast: async () => ({
      fast: true as const,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      body: enc.encode(JSON.stringify({ custom_text: "hello" })),
    }),
    prepareDispatch: async () => null,
    close: () => undefined,
  } as unknown as typeof deps.transport;

  const app = new Hono();
  app.post("/v1/messages", (c) => handleInferenceRequest(c, deps, "messages"));
  const resp = await app.fetch(
    new Request("http://gw.local/v1/messages", {
      method: "POST",
      headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "wasm-model",
        max_tokens: 32,
        messages: [{ role: "user", content: "hi" }],
      }),
    }),
  );
  const body = await resp.json();
  expect(resp.status, JSON.stringify(body)).toBe(200);
  expect(finalized).toEqual(["SETTLED"]);
  expect(body).toMatchObject({ type: "message", content: [{ type: "text", text: "from wasm" }] });
});

test("symptom: WASM stream usage merge skips cross-frame invariant validation and omits Responses SSE event names", async () => {
  const frames = sourceFrames([{ step: 1 }, { step: 2 }]);
  const res = await invokeInference(frames, {
    operation: "responses",
    stream: true,
    fields: { input: "hi" },
    wasmConfig: {
      base_dialect: "passthrough",
      usage_dialect: "custom",
      auth: { scheme: "none" },
      hooks: ["adapt_request", "adapt_stream_event"],
      grants: ["extract_usage"],
    },
    wasmRequestTransform: (body) => body,
    wasmStreamEvent(data) {
      const parsed = JSON.parse(data) as { step: number };
      if (parsed.step === 1) {
        return {
          chunks: [
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
          ],
          usage: { input_tokens: "10", output_tokens: "5" },
          done: false,
          state: "1",
        };
      }
      return {
        chunks: [{ type: "response.completed", response: { status: "completed", output: [] } }],
        usage: { reasoning_tokens: "50" },
        done: true,
        state: "2",
      };
    },
  });
  expect(res.finalized, res.wire).toEqual(["UNKNOWN"]);
  expect(res.settledUsages).toEqual([]);
  expect(res.wire).toContain("event: response.output_text.delta\n");
});

test("symptom: fast-buffered SSE leaks HTTP 200 terminal response after post-settlement plugin revocation", async () => {
  const proj = makeBillingAccount("33333333-3333-4333-8333-333333333333", 10);
  const rawKey = createKey();
  const snap = makeSnapshot(1, [proj], [makeApiKey(rawKey, proj.id)]);
  const preset = getBuiltinProvider("openai")!;
  const pluginId = crypto.randomUUID();
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: preset.name,
    version: preset.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: preset.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: preset.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  const accountId = crypto.randomUUID();
  snap.accounts.set(accountId, {
    id: accountId,
    name: "acc",
    state: "ACTIVE",
    revision: "1",
  });
  const channelId = crypto.randomUUID();
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "ch",
    adapter_version_id: pluginId,
    base_url: "https://provider.invalid",
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 1000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  });
  const custId = crypto.randomUUID();
  const supId = crypto.randomUUID();
  for (const [id, side] of [
    [custId, "CUSTOMER"],
    [supId, "SUPPLIER"],
  ] as const) {
    snap.prices.set(id, {
      id,
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "1000" },
      source_digest: "test",
    });
  }
  snap.models.set("rev-model", {
    name: "rev-model",
    operations: ["chat"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("rev-model", [
    {
      id: crypto.randomUUID(),
      model_name: "rev-model",
      channel_id: channelId,
      upstream_model: "gpt-4o",
      operation_allowlist: null,
      operations: ["chat"],
      billing_price_id: custId,
      cost_version_id: supId,
      priority: 10,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);

  const pluginAbort = new AbortController();
  const deps = makeFakeDeps(snap, makeConfig());
  deps.snapshot = {
    ...deps.snapshot,
    isNoopPluginSignal: () => false,
    pluginSignal: () => pluginAbort.signal,
  } as unknown as typeof deps.snapshot;
  deps.ledger = {
    acquireHold: async () => ({
      ok: true,
      replayed: false,
      request_id: "req_rev",
      held_atoms: "1000",
    }),
    commitTerminal: async () => {
      pluginAbort.abort(new Error("Plugin revoked during commit"));
      return { ok: true, charge_id: "chg_rev", supplier_cost_atoms: "7" };
    },
    markUnknown: async () => undefined,
    releaseHold: async () => undefined,
    rememberProviderRequestId: async () => undefined,
  } as unknown as typeof deps.ledger;
  const sseBody = chatStream({ content: "hello" });
  deps.transport = {
    fetchFast: async () => ({
      fast: true as const,
      status: 200,
      headers: new Headers({ "content-type": "text/event-stream" }),
      body: enc.encode(sseBody),
    }),
    prepareDispatch: async () => null,
    close: () => undefined,
  } as unknown as typeof deps.transport;

  const app = new Hono();
  app.post("/v1/chat/completions", (c) => handleInferenceRequest(c, deps, "chat"));
  const resp = await app.fetch(
    new Request("http://gw.local/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "rev-model",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    }),
  );
  const wire = await resp.text();
  expect(wire).toContain("plugin_revoked");
  expect(wire).not.toContain("[DONE]");
});

test("symptom: Bedrock mid-stream exception frame triggers estimated customer settlement instead of upstream_error UNKNOWN", async () => {
  const startFrame = encodeBedrockChunk(
    enc.encode(
      JSON.stringify({
        bytes: Buffer.from(
          JSON.stringify({
            type: "message_start",
            message: { id: "m1", usage: { input_tokens: 10, output_tokens: 1 } },
          }),
        ).toString("base64"),
      }),
    ),
  );
  const deltaFrame = encodeBedrockChunk(
    enc.encode(
      JSON.stringify({
        bytes: Buffer.from(
          JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "partial output" },
          }),
        ).toString("base64"),
      }),
    ),
  );
  const exceptionHeaders = Buffer.concat([
    encodeEventStreamHeader(":message-type", "exception"),
    encodeEventStreamHeader(":exception-type", "throttlingException"),
  ]);
  const exceptionFrame = encodeBedrockChunk(
    enc.encode(JSON.stringify({ message: "Too many requests" })),
    exceptionHeaders,
  );
  const bedrockPreset = getBuiltinProvider("bedrock")!;
  const res = await invokeInference("", {
    operation: "messages",
    stream: true,
    upstreamConfig: { ...bedrockPreset.provider_config, auth: { scheme: "none" } },
    responseContentType: "application/vnd.amazon.eventstream",
    streamChunks: [startFrame, deltaFrame, exceptionFrame],
  });
  expect(res.finalized).toEqual(["UNKNOWN"]);
  expect(res.settledUsages).toEqual([]);
  expect(res.wire).toContain("upstream_error");
});

test("symptom: Gemini ingress throws 500 on invalid percent-encoding and misroutes unknown methods as generateContent", async () => {
  const app = createGatewayRuntime({
    requestLogWriter: requestLogWriterStub,
    db: {} as never,
    config: makeConfig(),
  });
  const badEncoding = await app.publicApp.fetch(
    new Request("http://gw.local/v1beta/models/%ZZ:generateContent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
    }),
  );
  expect(badEncoding.status).toBe(400);

  const badMethod = await app.publicApp.fetch(
    new Request("http://gw.local/v1beta/models/gemini-2.5-pro:embedContent", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
    }),
  );
  expect(badMethod.status).toBe(400);
  await app.close();
});

test("symptom: previewProviderRequest diverges from live runtime on origin escape and WASM adapt_response error+usage", async () => {
  const wasmId = "44444444-4444-4444-8444-444444444444";
  const plugin: PluginRecord = {
    id: wasmId,
    name: "wasm-preview",
    version: "1.0.0",
    capability: "PROVIDER",
    kind: "WASM",
    digest: wasmStubDigest,
    wasm_bytes: wasmStub,
    webhook_config: null,
    provider_config: {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "none" },
      hooks: ["adapt_request", "adapt_response"],
    },
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: false,
  };
  const resolved = resolvePinnedProviderPlugin(wasmId, { plugins: new Map([[wasmId, plugin]]) })!;

  const originEscapeExecutor = {
    compile: async () => undefined,
    async invoke() {
      return enc.encode(
        JSON.stringify({
          path: "/@evil.invalid/steal",
          body: { model: "m", messages: [] },
        }),
      );
    },
  } as unknown as WasmRuntimeExecutor;
  await expect(
    previewProviderRequest({
      resolved,
      wasmHooks: providerHooks(resolved, { executor: originEscapeExecutor })!,
      baseUrl: "https://api.example.com",
      operation: "chat",
      upstreamModel: "m",
      stream: false,
      clientBody: { model: "m", messages: [{ role: "user", content: "hi" }] },
    }),
  ).resolves.toBeDefined();

  const errorWithBadUsageExecutor = {
    compile: async () => undefined,
    async invoke(_pluginId: string, hook: string) {
      if (hook === "adapt_request") {
        return enc.encode(
          JSON.stringify({ path: "/v1/chat/completions", body: { model: "m", messages: [] } }),
        );
      }
      return enc.encode(
        JSON.stringify({
          retry_kind: "rate_limit",
          http_status: 429,
          error_message: "slow down",
        }),
      );
    },
  } as unknown as WasmRuntimeExecutor;
  const previewed = await previewProviderRequest({
    resolved,
    wasmHooks: providerHooks(resolved, { executor: errorWithBadUsageExecutor })!,
    baseUrl: "https://api.example.com",
    operation: "chat",
    upstreamModel: "m",
    stream: false,
    clientBody: { model: "m", messages: [{ role: "user", content: "hi" }] },
    mockUpstreamResponse: {
      status: 200,
      body: { error: { code: "rate_limit" }, usage: { prompt_tokens: "not-a-number" } },
    },
  });
  expect(previewed.decoded_response).toMatchObject({
    retry_kind: "rate_limit",
    extracted_usage: null,
  });
});

test("symptom: /internal/v1/plugins/:pluginId/test returns 503 instead of 422 for PROVIDER plugins", async () => {
  const providerId = "55555555-5555-4555-8555-555555555555";
  const preset = getBuiltinProvider("openai")!;
  const snap = makeSnapshot(1, [], []);
  snap.plugins.set(providerId, {
    id: providerId,
    name: preset.name,
    version: preset.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: preset.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: preset.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  const fake = makeFakeDeps(snap, makeConfig());
  const adminToken = "a".repeat(48);
  const internal = createInternalApi({
    db: (async () => []) as never,
    onAuditFailure: () => undefined,
    config: makeConfig({
      internalCredentials: [
        {
          id: "admin",
          token_sha256: new Bun.CryptoHasher("sha256").update(adminToken).digest("hex"),
          roles: ["security"],
          consumers: [],
        },
      ],
    }),
    catalog: {
      recordAdminAudit: async () => undefined,
    } as never,
    ledger: fake.ledger,
    queries: {} as never,
    asyncTasks: {} as never,
    snapshot: { isLoaded: () => true, get: () => snap, refresh: async () => snap } as never,
    router: fake.router,
    cluster: fake.cluster,
    pluginEngine: fake.pluginEngine,
    wasmExecutor: null,
  });
  const resp = await internal.app.fetch(
    new Request(`http://gw.local/internal/v1/plugins/${providerId}/test`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ hook: "on_request", text: "hello", model: "m", operation: "chat" }),
    }),
  );
  const testBody = await resp.json();
  expect(resp.status, JSON.stringify(testBody)).toBe(422);
  expect(testBody).toMatchObject({ error: { code: "validation_error" } });
});
