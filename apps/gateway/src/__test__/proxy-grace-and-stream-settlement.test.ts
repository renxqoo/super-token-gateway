import { expect, test } from "bun:test";
import { createKey } from "@gateway/runtime";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { handleInferenceRequest } from "../proxy.ts";
import type { ProxyDependencies } from "../inference/types.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";
import { chatStream, passthrough, sourceFrames } from "./conversation-moderation-fixture.ts";

test("symptom: Idempotency-Key unary abort cancels pre-dispatch before connection_ready and enters grace after connection_ready", async () => {
  const preDispatch = await invokeInference(jsonBody, {
    cancel: true,
    delayMs: 25,
    headers: { "idempotency-key": "idem-pre-dispatch" },
    skipPrepareDispatch: true,
    emitTiming: "pre_dispatch",
  });
  expect(preDispatch.status).toBe(499);
  expect(preDispatch.finalized).toEqual(["RELEASED"]);
  expect(preDispatch.transportCancelled).toBe(true);

  const postConnect = await invokeInference(jsonBody, {
    cancel: true,
    delayMs: 25,
    headers: { "idempotency-key": "idem-post-connect" },
    skipPrepareDispatch: true,
    emitTiming: "connection_ready",
  });
  expect(postConnect.status).toBe(499);
  expect(postConnect.finalized).toEqual(["UNKNOWN"]);
  expect(postConnect.transportCancelled).toBe(false);
  expect(postConnect.settledUsages).toEqual([]);
  expect(postConnect.deliveryReviews[0]).toMatchObject({
    reason: "NO_OUTPUT",
    measured: { usage: { input_tokens: "3", output_tokens: "2" } },
  });
});

test("symptom: non-fast chunked unary body read preserves usage for review within grace window and aborts when grace or attemptTimeoutMs expires", async () => {
  const settled = await invokeInference(jsonBody, {
    cancel: true,
    streamBody: true,
    delayMs: 20,
    configOverrides: { unaryClientAbortGraceMs: 200, attemptTimeoutMs: 500 },
  });
  expect(settled.status).toBe(499);
  expect(settled.finalized).toEqual(["UNKNOWN"]);
  expect(settled.settledUsages).toEqual([]);
  expect(settled.deliveryReviews[0]).toMatchObject({
    reason: "NO_OUTPUT",
    measured: { usage: { input_tokens: "3", output_tokens: "2" } },
  });

  const expiredGrace = await invokeInference(jsonBody, {
    cancel: true,
    streamBody: true,
    delayMs: 80,
    configOverrides: { unaryClientAbortGraceMs: 15, attemptTimeoutMs: 500 },
  });
  expect(expiredGrace.status).toBe(499);
  expect(expiredGrace.finalized).toEqual(["UNKNOWN"]);

  const cappedByAttempt = await invokeInference(jsonBody, {
    cancel: true,
    delayMs: 80,
    configOverrides: { unaryClientAbortGraceMs: 500, attemptTimeoutMs: 20 },
  });
  expect(cappedByAttempt.status).toBe(499);
  expect(cappedByAttempt.finalized).toEqual(["UNKNOWN"]);
  expect(cappedByAttempt.transportCancelled).toBe(true);
});

test.each([
  [30000, 300000, 60000, 330000],
  [120000, 6000, 3000, 120000],
  [30000, 1800000, 0, 1830000],
  [30000, 5000, 60000, 35000],
])(
  "symptom: unary hold expires_at must cover the effective attempt for base %i, attempt %i, grace %i",
  async (holdTtlMs, attemptTimeoutMs, unaryClientAbortGraceMs, expectedTtl) => {
    const before = Date.now();
    const response = await invokeInference(jsonBody, {
      configOverrides: { holdTtlMs, attemptTimeoutMs, unaryClientAbortGraceMs },
    });
    const after = Date.now();
    expect(response.status).toBe(200);
    const expires = new Date(response.holdExpiresAt!).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + expectedTtl);
    expect(expires).toBeLessThanOrEqual(after + expectedTtl + 100);
  },
);

test("symptom: a long upstream attempt can expire the hold before the stream has time to finish", async () => {
  const before = Date.now();
  const response = await invokeInference("", {
    stream: true,
    responseContentType: "text/event-stream",
    configOverrides: {
      holdTtlMs: 60_000,
      attemptTimeoutMs: 1_800_000,
      streamMaxDurationMs: 1_800_000,
    },
  });
  expect(response.holdExpiresAt).toBeDefined();
  const expires = Date.parse(response.holdExpiresAt!);
  expect(expires).toBeGreaterThanOrEqual(before + 3_630_000);
});

test("symptom: non-Anthropic route with cache_write_tokens pricing falls back to ceiling reservation", async () => {
  const response = await invokeInference(jsonBody, {
    operation: "chat",
    customerRates: {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
      cache_write_tokens: { numerator: "2", denominator: "1" },
    },
  });
  expect(response.status).toBe(200);
  expect(response.requestedCustomerAtoms).toBe("3100");
});

test("symptom: interrupted stream with complete observed usage settles without tagging estimated metric", async () => {
  const sseBody =
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"done"}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n' +
    'data: {"truncated":true';
  const response = await invokeInference(sseBody, { stream: true, fast: true });
  expect(response.status).toBe(200);
  expect(response.finalized).toEqual(["SETTLED"]);
  expect(response.settledUsages).toEqual([{ input_tokens: "3", output_tokens: "2" }]);
  expect(response.estimatedStreamSettlements).toBe(0);
});

test.each([true, false])(
  "symptom: no business output with final usage requires review after truncation with estimation=%s",
  async (streamEstimatedSettlement) => {
    const body =
      'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n';
    const result = await invokeInference(body, {
      stream: true,
      fast: true,
      configOverrides: { streamEstimatedSettlement },
    });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.deliveryReviews[0]?.reason).toBe("NO_OUTPUT");
    expect(result.settledUsages).toEqual([]);
    expect(result.estimatedStreamSettlements).toBe(0);
  },
);

test("symptom: temporary zero reported with observed output does not bill zero on truncation", async () => {
  const body =
    'data: {"choices":[{"index":0,"delta":{"content":"abcdefghijkl"},"finish_reason":null}],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n';
  const result = await invokeInference(body, { stream: true, fast: true });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "3" }]);
  expect(result.estimatedStreamSettlements).toBe(1);
});

test("completion with no final output usage cannot promote an early zero to a confirmed charge", async () => {
  const body =
    'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n' +
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
    "data: [DONE]\n\n";
  const result = await invokeInference(body, {
    stream: true,
    fast: true,
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(result.settledUsages).toEqual([]);
});

test.each([
  [
    "a placeholder input zero followed by a final output-only report",
    [
      { choices: [{ index: 0, delta: { role: "assistant" } }], usage: { prompt_tokens: 0 } },
      { choices: [{ index: 0, finish_reason: "stop" }] },
      { choices: [], usage: { completion_tokens: 0 } },
    ],
  ],
  [
    "an explicit final zero after generated content",
    [
      { choices: [{ index: 0, delta: { content: "generated text" }, finish_reason: "stop" }] },
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 0 } },
    ],
  ],
  [
    "a final cumulative output count below an earlier report",
    [
      {
        choices: [{ index: 0, delta: { content: "generated text" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 7, completion_tokens: 8 },
      },
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
    ],
  ],
] as const)("symptom: %s retains the hold for reconciliation", async (_name, frames) => {
  const result = await invokeInference(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
    { stream: true, fast: true, configOverrides: { streamEstimatedSettlement: false } },
  );
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(result.settledUsages).toEqual([]);
});

test("symptom: final aliased output usage replaces an earlier native placeholder zero", async () => {
  const body =
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"}}],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n' +
    'data: {"choices":[{"index":0,"finish_reason":"stop"}]}\n\n' +
    'data: {"choices":[],"billing":{"output":5}}\n\n';
  const result = await invokeInference(body, {
    stream: true,
    fast: true,
    overrides: { usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }] },
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "5" }]);
  expect(result.estimatedStreamSettlements).toBe(0);
});

test("symptom: a standalone final usage frame supersedes an inline zero at the Chat sentinel", async () => {
  const body =
    'data: {"choices":[{"index":0,"delta":{"content":"generated text"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":5}}\n\n' +
    "data: [DONE]\n\n";
  const result = await invokeInference(body, {
    stream: true,
    fast: true,
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "5" }]);
});

test("symptom: final alias output does not promote an inline input placeholder into free usage", async () => {
  const body =
    'data: {"choices":[{"index":0,"finish_reason":"stop"}],"billing":{"input":0,"output":0}}\n\n' +
    'data: {"choices":[],"billing":{"output":0}}\n\n';
  const result = await invokeInference(body, {
    stream: true,
    fast: true,
    overrides: {
      usage_aliases: [
        { source_path: "billing.input", target: "input_tokens" },
        { source_path: "billing.output", target: "output_tokens" },
      ],
    },
    configOverrides: { streamEstimatedSettlement: false },
  });
  expect(result.finalized).toEqual(["UNKNOWN"]);
  expect(result.settledUsages).toEqual([]);
});

test.each([false, true])(
  "symptom: Gemini final candidate counts require updated thinking usage after another thought chunk (%s)",
  async (reportsThinking) => {
    const body = [
      {
        candidates: [{ content: { parts: [{ text: "first thought", thought: true }] } }],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 0, thoughtsTokenCount: 12 },
      },
      {
        candidates: [{ content: { parts: [{ text: "second thought", thought: true }] } }],
        usageMetadata: { candidatesTokenCount: 0 },
      },
      {
        candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
        usageMetadata: {
          candidatesTokenCount: 2,
          ...(reportsThinking ? { thoughtsTokenCount: 15 } : {}),
        },
      },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");
    const result = await invokeInference(body, {
      operation: "gemini",
      stream: true,
      fast: true,
      configOverrides: { streamEstimatedSettlement: false },
    });
    expect(result.finalized).toEqual([reportsThinking ? "SETTLED" : "UNKNOWN"]);
    if (reportsThinking)
      expect(result.settledUsages).toEqual([
        { input_tokens: "7", output_tokens: "17", reasoning_tokens: "15" },
      ]);
    else expect(result.settledUsages).toEqual([]);
  },
);

test("symptom: stream already settled before terminal frame client disconnect neither double-settles nor tags estimated", async () => {
  const billingAccount = makeBillingAccount(crypto.randomUUID(), 10);
  const key = createKey();
  const snap = makeSnapshot(1, [billingAccount], [makeApiKey(key, billingAccount.id)]);
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const pluginId = crypto.randomUUID();
  const provider = getBuiltinProvider("openai")!;
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: provider.name,
    version: provider.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: provider.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: provider.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  snap.accounts.set(accountId, { id: accountId, name: "u", state: "ACTIVE", revision: "1" });
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "ch",
    adapter_version_id: pluginId,
    base_url: "http://127.0.0.1",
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
  const [cp, sp] = (["CUSTOMER", "SUPPLIER"] as const).map((side) => {
    const p = {
      id: crypto.randomUUID(),
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE" as const,
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "1000" },
      source_digest: "test",
    };
    snap.prices.set(p.id, p);
    return p.id;
  });
  snap.models.set("test-chat", {
    name: "test-chat",
    operations: ["chat"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("test-chat", [
    {
      id: crypto.randomUUID(),
      model_name: "test-chat",
      channel_id: channelId,
      upstream_model: "test-chat",
      operation_allowlist: null,
      operations: ["chat"],
      billing_price_id: cp!,
      cost_version_id: sp!,
      priority: 1,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);
  const deps = makeFakeDeps(snap, makeConfig());
  const reqCtrl = new AbortController();
  let commitCalls = 0;
  let unknownCalls = 0;
  const settledGate = Promise.withResolvers<void>();
  deps.ledger = {
    async acquireHold() {
      return { ok: true, replayed: false, request_id: "req", held_atoms: "1000" };
    },
    async commitTerminal() {
      commitCalls++;
      reqCtrl.abort(new Error("Client disconnected right after settlement"));
      settledGate.resolve();
      return { ok: true, charge_id: "charge", supplier_cost_atoms: "5" };
    },
    async markUnknown() {
      unknownCalls++;
    },
    async releaseHold() {},
  } as unknown as ProxyDependencies["ledger"];
  const sse =
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"hello"}}]}\n\n' +
    'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n' +
    "data: [DONE]\n\n";
  const fetchFast: typeof deps.transport.fetchFast = async () => ({
    fast: false,
    response: new Response(new TextEncoder().encode(sse), {
      headers: { "content-type": "text/event-stream" },
    }),
  });
  deps.transport.prepareDispatch = async (url) => ({
    fetchFast: (init) => fetchFast(url, init, true),
    release() {},
  });
  deps.transport.fetchFast = fetchFast;
  try {
    const res = await handleInferenceRequest(
      {
        req: {
          raw: new Request("http://gateway.test/v1/chat/completions", {
            method: "POST",
            signal: reqCtrl.signal,
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            body: JSON.stringify({
              model: "test-chat",
              stream: true,
              messages: [{ role: "user", content: "Hi" }],
            }),
          }),
          query: () => undefined,
        },
        json: (value, status = 200, headers = {}) => Response.json(value, { status, headers }),
      },
      deps,
      "chat",
    );
    const reader = res.body!.getReader();
    await reader.read();
    await settledGate.promise;
    await reader.cancel().catch(() => undefined);
    await Bun.sleep(20);
    expect(commitCalls).toBe(1);
    expect(unknownCalls).toBe(0);
    expect(deps.metrics.estimatedStreamSettlements).toBe(0);
  } finally {
    deps.transport.close();
    deps.state?.close();
  }
});

test("symptom: client disconnect at upstream step.done boundary settles observed output instead of marking UNKNOWN", async () => {
  const billingAccount = makeBillingAccount(crypto.randomUUID(), 10);
  const key = createKey();
  const snap = makeSnapshot(1, [billingAccount], [makeApiKey(key, billingAccount.id)]);
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const pluginId = crypto.randomUUID();
  const provider = getBuiltinProvider("openai")!;
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: provider.name,
    version: provider.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: provider.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: provider.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });
  snap.accounts.set(accountId, { id: accountId, name: "u", state: "ACTIVE", revision: "1" });
  snap.channels.set(channelId, {
    id: channelId,
    account_id: accountId,
    name: "ch",
    adapter_version_id: pluginId,
    base_url: "http://127.0.0.1",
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
  const [cp, sp] = (["CUSTOMER", "SUPPLIER"] as const).map((side) => {
    const p = {
      id: crypto.randomUUID(),
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE" as const,
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "1", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "1000" },
      source_digest: "test",
    };
    snap.prices.set(p.id, p);
    return p.id;
  });
  snap.models.set("test-chat", {
    name: "test-chat",
    operations: ["chat"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("test-chat", [
    {
      id: crypto.randomUUID(),
      model_name: "test-chat",
      channel_id: channelId,
      upstream_model: "test-chat",
      operation_allowlist: null,
      operations: ["chat"],
      billing_price_id: cp!,
      cost_version_id: sp!,
      priority: 1,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);
  const deps = makeFakeDeps(snap, makeConfig());
  const reqCtrl = new AbortController();
  const finalized: string[] = [];
  const doneGate = Promise.withResolvers<void>();
  deps.ledger = {
    async acquireHold() {
      return { ok: true, replayed: false, request_id: "req", held_atoms: "1000" };
    },
    async commitTerminal() {
      finalized.push("SETTLED");
      doneGate.resolve();
      return { ok: true, charge_id: "charge", supplier_cost_atoms: "5" };
    },
    async markUnknown() {
      finalized.push("UNKNOWN");
      doneGate.resolve();
    },
    async releaseHold() {},
  } as unknown as ProxyDependencies["ledger"];
  const encoder = new TextEncoder();
  const chunkDelivered = Promise.withResolvers<void>();
  let pullCount = 0;
  const fetchFast: typeof deps.transport.fetchFast = async () => ({
    fast: false,
    response: new Response(
      new ReadableStream<Uint8Array>({
        async pull(ctrl) {
          pullCount++;
          if (pullCount === 1) {
            ctrl.enqueue(
              encoder.encode(
                'data: {"id":"c1","object":"chat.completion.chunk","model":"test-chat","choices":[{"index":0,"delta":{"content":"partial answer"}}]}\n\n',
              ),
            );
            return;
          }
          await chunkDelivered.promise;
          ctrl.close();
          Promise.resolve().then(() => {
            reqCtrl.abort(new Error("Client disconnected at EOF boundary"));
          });
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    ),
  });
  deps.transport.prepareDispatch = async (url) => ({
    fetchFast: (init) => fetchFast(url, init, true),
    release() {},
  });
  deps.transport.fetchFast = fetchFast;
  try {
    const res = await handleInferenceRequest(
      {
        req: {
          raw: new Request("http://gateway.test/v1/chat/completions", {
            method: "POST",
            signal: reqCtrl.signal,
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            body: JSON.stringify({
              model: "test-chat",
              stream: true,
              messages: [{ role: "user", content: "Hi" }],
            }),
          }),
          query: () => undefined,
        },
        json: (value, status = 200, headers = {}) => Response.json(value, { status, headers }),
      },
      deps,
      "chat",
    );
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("partial answer");
    chunkDelivered.resolve();
    await doneGate.promise;
    await reader.cancel().catch(() => undefined);
    expect(finalized).toEqual(["SETTLED"]);
    expect(deps.metrics.estimatedStreamSettlements).toBe(1);
  } finally {
    deps.transport.close();
    deps.state?.close();
  }
});

test.each([true, false])(
  "symptom: normalizing an Anthropic model mutates the source of a metering alias (fast=%s)",
  async (fast) => {
    for (const sourceInput of ["0", "1", "7", "31"]) {
      const output = (Number(sourceInput) % 3) + 1;
      const frames = [
        { type: "message_start", message: { id: "fixture", model: sourceInput, content: [] } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn" },
          usage: { output_tokens: output },
        },
        { type: "message_stop" },
      ];
      const result = await invokeInference(
        frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
        {
          operation: "messages",
          stream: true,
          fast,
          overrides: { usage_aliases: [{ source_path: "message.model", target: "input_tokens" }] },
          configOverrides: { streamEstimatedSettlement: false },
        },
      );
      if (sourceInput === "0") {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("invalid_upstream_usage");
        expect(result.settledUsages).toEqual([]);
      } else {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          { input_tokens: sourceInput, output_tokens: String(output) },
        ]);
      }
      expect(result.wire).toContain('"model":"test-chat"');
      expect(result.wire).not.toContain(`"model":"${sourceInput}"`);
    }
  },
);

test.each([true, false])(
  "a provider error after a successful prelude cannot be billed as a valid completion (buffered upstream=%s)",
  async (fast) => {
    const response = await invokeInference(
      'data: {"choices":[{"index":0,"delta":{"content":"a"}}]}\n\n' +
        'data: {"vendor_code":"quota_hit","choices":[{"index":0,"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":1}}\n\ndata: [DONE]\n\n',
      {
        stream: true,
        fast,
        overrides: {
          error_rules: [{ path: "vendor_code", equals: "quota_hit", retry_kind: "rate_limit" }],
        },
      },
    );
    expect(response.wire).toContain("upstream_rate_limited");
    expect(response.settledUsages).toEqual([]);
  },
);

test.each([false, true])(
  "property: a passthrough stream sends a success terminal after its deadline during settlement (buffered=%s)",
  async (fast) => {
    const records: Parameters<NonNullable<ProxyDependencies["recordInferenceRequest"]>>[0][] = [];
    const streamMaxDurationMs = 100;
    const result = await invokeInference(
      sourceFrames([
        { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
        {
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: "ok" }],
              },
            ],
            usage: { input_tokens: 10, output_tokens: 5 },
          },
        },
      ]),
      {
        operation: "responses",
        stream: true,
        fast,
        upstreamConfig: {
          base_dialect: "passthrough",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/v1/responses" } },
          media_stream_terminal: { event: "response.completed" },
        },
        configOverrides: { streamMaxDurationMs },
        beforeSettlementAck: () => Bun.sleep(streamMaxDurationMs * 3),
        recordRequest: (record) => records.push(record),
      },
    );
    expect(result.settledUsages).toEqual([{ input_tokens: "10", output_tokens: "5" }]);
    expect(result.wire).toContain('"delta":"ok"');
    expect(result.wire).not.toContain("response.completed");
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ error_code: "stream_interrupted" });
  },
);

test.each([false, true])(
  "property: a passthrough stream sends a success terminal after the client disconnects during settlement (buffered=%s)",
  async (fast) => {
    for (const disconnect of [false, true]) {
      const records: Parameters<NonNullable<ProxyDependencies["recordInferenceRequest"]>>[0][] = [];
      const result = await invokeInference(chatStream({ content: "answer" }), {
        stream: true,
        fast,
        upstreamConfig: passthrough,
        async beforeSettlementAck(abortClient) {
          if (disconnect) abortClient();
        },
        recordRequest: (record) => records.push(record),
      });
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([{ input_tokens: "11", output_tokens: "8" }]);
      expect(result.wire.includes("data: [DONE]")).toBe(!disconnect);
      expect(result.deliveryReviews).toEqual(fast && disconnect ? [{ reason: "UNCONFIRMED" }] : []);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ error_code: disconnect ? "client_aborted" : null });
    }
  },
);

test.each([false, true])(
  "cancellation before connection_ready can still dispatch during unary grace with prepared dispatch=%s",
  async (prepared) => {
    const result = await invokeInference(jsonBody, {
      cancel: true,
      emitTiming: "pre_dispatch",
      skipPrepareDispatch: !prepared,
      headers: prepared ? {} : { "idempotency-key": "before-ready" },
      configOverrides: { unaryClientAbortGraceMs: 500 },
    });
    expect(result.status).toBe(499);
    expect(result.transportCancelled).toBe(true);
    expect(result.finalized).toEqual(["RELEASED"]);
  },
);

test.each([true, false])(
  "property: terminal accounting frames without business output bill the customer (fast=%s)",
  async (fast) => {
    for (const completion_tokens of [0, 3]) {
      const usage = { prompt_tokens: 7, completion_tokens };
      const response = await invokeInference(
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: ' +
          JSON.stringify({ choices: [], usage }) +
          "\n\ndata: [DONE]\n\n",
        { stream: true, fast },
      );
      expect(response.status).toBe(200);
      expect(response.wire).toContain("[DONE]");
      expect(response.finalized).toEqual(["UNKNOWN"]);
      expect(response.deliveryReviews[0]).toMatchObject({
        reason: "NO_OUTPUT",
        measured: { usage: { input_tokens: "7", output_tokens: String(completion_tokens) } },
      });
    }
  },
);
