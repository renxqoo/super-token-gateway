import { describe, expect, test } from "bun:test";
import { type DeclarativeProviderConfig, parseGeminiCountTokensModel } from "@gateway/ai";
import minimaxOpenai from "../../../../plugins/minimax/minimax-openai.plugin.json";
import { isRetryableStatus } from "../inference/attempt/response/http.ts";
import type { ConfigSnapshot } from "@gateway/ledger";
import { SmartRouter } from "@gateway/runtime";
import { makeCandidate, makeConfig, requestLogWriterStub } from "./proxy-fixture.ts";
import { createGatewayRuntime } from "../app.ts";
import {
  applyMiddleOutTransform,
  applyRoutingExtensions,
  extractFallbackModels,
  extractRequestTags,
  extractStickyAffinityKey,
  mergeAccountRoutingPreferences,
  parseOpenRouterModelSuffix,
  parseProviderPreferences,
  parseUsageIncludeFlag,
  preferencesForModel,
  stripRoutingExtensionFields,
} from "../inference/routing-extensions.ts";
import { ProxyRuntimeState } from "../proxy-state.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

describe("Gateway OpenRouter/LiteLLM parity and resilience", () => {
  test("symptom: upstream HTTP 402, 408, and 520-524 did not trigger failover", () => {
    expect(isRetryableStatus(402)).toBe("auth_error");
    expect(isRetryableStatus(408)).toBe("retryable");
    expect(isRetryableStatus(520)).toBe("retryable");
    expect(isRetryableStatus(522)).toBe("retryable");
    expect(isRetryableStatus(524)).toBe("retryable");
    expect(isRetryableStatus(400)).toBeNull();
  });

  test("parseGeminiCountTokensModel parses encoded and plain model names", () => {
    expect(parseGeminiCountTokensModel("gemini-2.5-flash:countTokens")).toBe("gemini-2.5-flash");
    expect(parseGeminiCountTokensModel("google%2Fgemini-2.5-pro:countTokens")).toBe(
      "google/gemini-2.5-pro",
    );
    expect(parseGeminiCountTokensModel("gemini-2.5-flash:generateContent")).toBeNull();
  });

  test("OpenRouter model suffixes :floor and :nitro resolve cleanly without overriding exact model names", () => {
    const snap = {
      models: new Map([
        ["gpt-4o", { name: "gpt-4o" }],
        ["special:floor", { name: "special:floor" }],
      ]),
    } as unknown as ConfigSnapshot;

    expect(parseOpenRouterModelSuffix("gpt-4o:floor", snap)).toEqual({
      modelName: "gpt-4o",
      suffixSort: "price",
    });
    expect(parseOpenRouterModelSuffix("gpt-4o:nitro", snap)).toEqual({
      modelName: "gpt-4o",
      suffixSort: "throughput",
    });
    expect(parseOpenRouterModelSuffix("gpt-4o:thinking", snap)).toEqual({
      modelName: "gpt-4o",
      enableThinking: true,
    });
    expect(parseOpenRouterModelSuffix("special:floor", snap)).toEqual({
      modelName: "special:floor",
    });
  });

  test("provider preferences filter, order by latency, and respect sticky channel affinity", () => {
    const router = new SmartRouter();
    router.recordSuccess("ch-fast", 40);
    router.recordSuccess("ch-slow", 900);
    const expensive = makeCandidate("fast", "openai-direct", "openai", "5000");
    const cheap = makeCandidate("slow", "openrouter-econ", "openrouter", "500");

    const byLatency = applyRoutingExtensions(
      [cheap, expensive],
      preferencesForModel(undefined, { modelName: "test-chat", suffixSort: "latency" }),
      undefined,
      router,
    );
    expect(byLatency[0]?.channel_id).toBe("ch-fast");

    const filtered = applyRoutingExtensions(
      [expensive, cheap],
      parseProviderPreferences({ provider: { only: ["openrouter"], allow_fallbacks: false } }),
      undefined,
      router,
    );
    expect(filtered.map((c) => c.channel_id)).toEqual(["ch-slow"]);

    const sticky = applyRoutingExtensions([expensive, cheap], undefined, "ch-slow", router);
    expect(sticky.find((c) => c.channel_id === "ch-slow")!.priority).toBeGreaterThan(
      sticky.find((c) => c.channel_id === "ch-fast")!.priority,
    );
  });

  test("property: request preferences cannot bypass the account provider or data retention policy", () => {
    const router = new SmartRouter();
    const allowed = makeCandidate("allowed", "approved-zdr", "openai", "5000");
    allowed.channel.routing_policy = { tags: ["openai"], zdr: true };
    const retaining = makeCandidate("retaining", "approved-retaining", "openai", "1");
    const unapproved = makeCandidate("unapproved", "other-zdr", "anthropic", "1");
    unapproved.channel.routing_policy = { tags: ["anthropic"], zdr: true };
    for (const candidates of [
      [allowed, retaining, unapproved],
      [unapproved, retaining, allowed],
    ]) {
      for (const zdr of [undefined, false, true]) {
        for (const only of [undefined, ["openai"], ["APPROVED-ZDR"], ["other-zdr"]]) {
          const prefs = mergeAccountRoutingPreferences(
            parseProviderPreferences({ provider: { only, zdr, sort: "price" } }),
            { allowed_providers: ["openai"], zdr_only: true },
          );
          expect(
            applyRoutingExtensions(candidates, prefs, unapproved.channel_id, router).map(
              (candidate) => candidate.channel.name,
            ),
          ).toEqual(only?.[0] === "other-zdr" ? [] : ["approved-zdr"]);
        }
      }
    }
  });

  test("property: allowed-origin preflight and inference errors expose CORS on fast and Hono routes", async () => {
    const origin = "https://client.example";
    const runtime = createGatewayRuntime({
      requestLogWriter: requestLogWriterStub,
      db: {} as never,
      config: makeConfig({ publicCorsOrigins: [origin] }),
    });
    try {
      for (const path of [
        "/v1/chat/completions",
        "/v1/responses",
        "/v1/messages",
        "/v1/models/m:generateContent",
      ]) {
        const preflight = await runtime.fetchPublic(
          new Request("http://gw.local" + path, { method: "OPTIONS", headers: { origin } }),
        );
        expect(preflight.status).toBe(204);
        for (const requestOrigin of [origin, "https://denied.example"]) {
          const denied = await runtime.fetchPublic(
            new Request("http://gw.local" + path, {
              method: "POST",
              headers: { origin: requestOrigin, "content-type": "application/json" },
              body: "{}",
            }),
          );
          expect(denied.status).toBeGreaterThanOrEqual(400);
          expect(denied.headers.get("access-control-allow-origin")).toBe(
            requestOrigin === origin ? origin : null,
          );
        }
      }
    } finally {
      await runtime.close();
    }
  });

  test("property: an idempotent fallback settles once and the replay identifies the settled request", async () => {
    for (const model of ["backup-one", "backup-two"]) {
      const body = JSON.stringify({
        model: "test-chat",
        models: [model],
        messages: [{ role: "user", content: "hi" }],
      });
      const outcome = await invokeInference(jsonBody, {
        fallbackModel: model,
        rawJsonBody: body,
        repeatBody: body,
        headers: { "idempotency-key": "replay" },
      });
      expect(outcome.status).toBe(200);
      expect(outcome.responseHeaders.get("x-gateway-routed-model")).toBe(model);
      expect(outcome.repeatResult).toMatchObject({
        status: 409,
        requestId: outcome.responseHeaders.get("x-request-id"),
        body: { error: { code: "idempotency_replayed" } },
      });
      expect(outcome.dispatches).toBe(1);
      expect(outcome.finalized).toEqual(["SETTLED"]);
    }
  });

  test("symptom: model fallback dispatches an output bound omitted from the account or key TPM estimate", async () => {
    const fallbackModel = "larger";
    for (const [limits, code] of [
      [{ accountTpm: 40 }, "rate_limit_tpm"],
      [{ keyTpm: 40 }, "key_rate_limit_tpm"],
    ] as const) {
      for (const fallbackMaxOutputTokens of [41, 80, 120]) {
        const options = {
          ...limits,
          fallbackModel,
          modelMaxOutputTokens: 1,
          fallbackMaxOutputTokens,
          fields: { models: [fallbackModel] },
        };
        const denied = await invokeInference(jsonBody, options);
        expect(denied.status).toBe(429);
        expect(JSON.parse(denied.wire).error.code).toBe(code);
        expect(denied.holds).toBe(0);
        expect(denied.dispatches).toBe(0);
        const allowed = await invokeInference(jsonBody, {
          ...options,
          fields: { ...options.fields, max_tokens: 30 },
        });
        expect(allowed.status, allowed.wire).toBe(200);
        expect(allowed.responseHeaders.get("x-gateway-routed-model")).toBe(fallbackModel);
        expect(allowed.dispatches).toBe(1);
      }
    }
  });

  test("property: idempotency distinguishes changes to raw routing controls", async () => {
    const base = { model: "test-chat", messages: [{ role: "user", content: "hi" }] };
    for (const provider of [{ sort: "price" }, { sort: "latency" }]) {
      const result = await invokeInference(jsonBody, {
        rawJsonBody: JSON.stringify({ ...base, provider }),
        repeatBody: JSON.stringify({ ...base, provider: { ...provider, allow_fallbacks: false } }),
        headers: { "idempotency-key": "routing" },
      });
      expect(result.status).toBe(200);
      expect(result.checkedIdentity?.fingerprint).toMatch(/^v2:[0-9a-f]{64}$/);
      expect(result.repeatResult).toMatchObject({
        status: 409,
        body: { error: { code: "idempotency_conflict" } },
      });
      expect(result.dispatches).toBe(1);
    }
  });

  test.each([
    ["test-chat", "test-chat", "idempotency_replayed"],
    ["other-model", "other-model", "idempotency_replayed"],
    ["test-chat", "other-model", "idempotency_conflict"],
    ["other-model", "test-chat", "idempotency_conflict"],
  ] as const)(
    "property: batch requested as %s and replayed as %s returns %s with one dispatch",
    async (firstModel, repeatModel, expectedCode) => {
      const body = JSON.stringify({ input_file_id: "file_1", usage: { include: true } });
      const result = await invokeInference("{}", {
        operation: "batches",
        rawJsonBody: body,
        repeatBody: body,
        headers: { "idempotency-key": "batch", "x-gateway-model": firstModel },
        repeatHeaders: { "x-gateway-model": repeatModel },
        fallbackHasPrimary: true,
        fallbackModel: "other-model",
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
      });
      expect(result.status, result.wire).toBe(200);
      expect(result.repeatResult).toMatchObject({
        status: 409,
        body: { error: { code: expectedCode } },
      });
      if (expectedCode === "idempotency_replayed") {
        expect(result.repeatResult?.requestId).toBe(result.responseHeaders.get("x-request-id"));
      }
      expect(result.holds).toBe(1);
      expect(result.dispatches).toBe(1);
    },
  );

  test("property: fallback keeps searching after a configured model cannot serve hosted tools", async () => {
    const result = await invokeInference(
      JSON.stringify({
        id: "resp_ok",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "answer" }],
          },
        ],
        usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
      }),
      {
        operation: "responses",
        fallbackModel: "last-model",
        fallbackUnroutedModel: "unrouted-model",
        backupRequestPolicy: {},
        customerRates: { web_search_calls: { numerator: "1", denominator: "1" } },
        supplierRates: { web_search_calls: { numerator: "1", denominator: "1" } },
        fields: {
          input: "hi",
          tools: [{ type: "web_search" }],
          models: ["unrouted-model", "last-model"],
          provider: { only: ["backup-channel"] },
        },
      },
    );
    expect(result.status, result.wire).toBe(200);
    expect(result.responseHeaders.get("x-gateway-routed-model")).toBe("last-model");
    expect(result.dispatches).toBe(1);
    expect(result.holds).toBe(1);
  });

  test("property: cross-model routing never creates a second hold after an ambiguous dispatch", async () => {
    for (const operation of ["chat", "responses"] as const) {
      for (const idempotencyKey of [undefined, "ambiguous"]) {
        const result = await invokeInference(jsonBody, {
          operation,
          fallbackModel: "another-model",
          fallbackHasPrimary: true,
          fields: {
            models: ["another-model"],
            ...(operation === "responses" ? { input: "hi" } : {}),
          },
          ...(idempotencyKey ? { headers: { "idempotency-key": idempotencyKey } } : {}),
          headerFailure: new Error("Connection lost after dispatch"),
        });
        expect(result.status).toBe(502);
        expect(result.dispatches).toBe(1);
        expect(result.holds).toBe(1);
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.responseHeaders.get("x-gateway-routed-model")).toBeNull();
      }
    }
  });

  test("property: cache directives cannot bypass idempotency or reuse another request's output", async () => {
    for (const headers of [{ "idempotency-key": "same" }, {}]) {
      const body = JSON.stringify({
        model: "test-chat",
        cache: { enabled: true },
        messages: [{ role: "user", content: "hi" }],
      });
      const outcome = await invokeInference(jsonBody, {
        rawJsonBody: body,
        repeatBody: body,
        headers,
      });
      expect(outcome.status).toBe(200);
      const idempotent = Boolean(headers["idempotency-key"]);
      expect(outcome.repeatResult?.status).toBe(idempotent ? 409 : 200);
      expect(outcome.dispatches).toBe(idempotent ? 1 : 2);
      expect(outcome.finalized).toEqual(idempotent ? ["SETTLED"] : ["SETTLED", "SETTLED"]);
    }
  });

  test("property: middle-out never retains a tool result after discarding its call", () => {
    for (const operation of ["chat", "messages"] as const) {
      const call =
        operation === "chat"
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "lookup", type: "function", function: { name: "lookup", arguments: "{}" } },
              ],
            }
          : {
              role: "assistant",
              content: [{ type: "tool_use", id: "lookup", name: "lookup", input: {} }],
            };
      const result =
        operation === "chat"
          ? { role: "tool", tool_call_id: "lookup", content: "42" }
          : {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: "lookup", content: "42" }],
            };
      for (const budget of [128, 256, 512]) {
        const first = { role: "user", content: "Start" };
        const latest = { role: "user", content: "Last turn" };
        const final = { role: "assistant", content: "x".repeat(800) };
        const body = {
          transforms: ["middle-out"],
          messages: [
            first,
            { role: "assistant", content: "y".repeat(2400) },
            latest,
            call,
            result,
            final,
          ],
        };
        expect(applyMiddleOutTransform(operation, body, budget).messages).toEqual([
          first,
          latest,
          call,
          result,
          final,
        ]);
      }
    }
  });

  const wrappedSpeechOverrides = {
    binary_response: (minimaxOpenai.provider_config as unknown as DeclarativeProviderConfig)
      .binary_response!,
  };

  test("property: wrapped binary speech never settles invalid audio as a successful download", async () => {
    const options = {
      operation: "speech" as const,
      overrides: wrappedSpeechOverrides,
      customerBasis: "REQUEST_COMPLETION" as const,
      supplierBasis: "REQUEST_COMPLETION" as const,
      customerRates: { requests: { numerator: "1", denominator: "1" } },
      supplierRates: { requests: { numerator: "1", denominator: "1" } },
    };
    for (const [response_format, contentType] of [
      ["mp3", "audio/mpeg"],
      ["wav", "audio/wav"],
      ["flac", "audio/flac"],
    ] as const) {
      const fields = { input: "hello", response_format };
      const success = await invokeInference(JSON.stringify({ data: { audio: "4142" } }), {
        ...options,
        fields,
      });
      expect(success.status).toBe(200);
      expect(success.wire).toBe("AB");
      expect(success.responseHeaders.get("content-type")).toBe(contentType);
      expect(success.finalized).toEqual(["SETTLED"]);
      for (const data of [
        null,
        { audio: "1" },
        { audio: "GG" },
        { audio: "https://example.invalid/audio" },
      ]) {
        const failure = await invokeInference(JSON.stringify({ data }), { ...options, fields });
        expect(failure.status).toBe(502);
        expect(JSON.parse(failure.wire)).toMatchObject({ error: { code: "invalid_upstream" } });
        expect(failure.finalized).toEqual(["UNKNOWN"]);
      }
    }
  });

  test("property: wrapped binary speech rejects unsupported audio formats before dispatch or authorization", async () => {
    for (const response_format of ["aac", "opus", "__proto__", 42]) {
      const result = await invokeInference(JSON.stringify({ data: { audio: "4142" } }), {
        operation: "speech",
        fields: { input: "hello", response_format },
        overrides: wrappedSpeechOverrides,
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
        customerRates: { requests: { numerator: "1", denominator: "1" } },
        supplierRates: { requests: { numerator: "1", denominator: "1" } },
      });
      expect(result.status).toBe(422);
      expect(result.dispatches).toBe(0);
      expect(result.holds).toBe(0);
    }
  });

  test("property: performance preferences retain an eligible backup if the preferred channel is unavailable", () => {
    const fast = makeCandidate("fast-pref", "fast", "openai", "1");
    const slow = makeCandidate("slow-pref", "slow", "openai", "1");
    for (const provider of [{ preferred_min_throughput: 10 }, { preferred_max_latency: 0.4 }]) {
      const router = new SmartRouter({ failureThreshold: 1 });
      router.recordSuccess(fast.channel_id, 10);
      router.recordThroughput(fast.channel_id, 100, 1000);
      router.recordSuccess(slow.channel_id, 10000);
      router.recordThroughput(slow.channel_id, 1, 1000);
      const candidates = () =>
        router.selectCandidates(
          "test",
          applyRoutingExtensions(
            [slow, fast],
            parseProviderPreferences({ provider }),
            undefined,
            router,
          ),
          "WEIGHTED",
          "chat",
        );
      expect(candidates().map(({ route }) => route.channel_id)).toEqual([
        fast.channel_id,
        slow.channel_id,
      ]);
      router.recordFailure(fast.channel_id, "retryable");
      expect(candidates().map(({ route }) => route.channel_id)).toEqual([slow.channel_id]);
    }
  });

  test("property: max_price is checked against effective rates before a hold", async () => {
    for (const multiplier of ["2", "3"]) {
      const options = {
        customerRates: { input_tokens: { numerator: "1000000000000", denominator: "1" } },
        pricingModifiers: [
          {
            id: "product-test",
            layer: "PRODUCT" as const,
            kind: "MULTIPLIER" as const,
            stacking: "MULTIPLY" as const,
            priority: 1,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: null,
            match: { side: "CUSTOMER" as const },
            multiplier_numerator: multiplier,
            multiplier_denominator: "1",
            rate_card_price_version_id: null,
          },
        ],
      };
      const atCap = await invokeInference(jsonBody, {
        ...options,
        fields: { provider: { max_price: { prompt: multiplier } } },
      });
      expect(atCap.status).toBe(200);
      expect(atCap.holds).toBe(1);
      const belowCap = await invokeInference(jsonBody, {
        ...options,
        fields: {
          provider: {
            max_price: {
              prompt: multiplier === "2" ? "1.9999999999999999999" : "2.9999999999999999999",
            },
          },
        },
      });
      expect(belowCap.status).toBe(422);
      expect(JSON.parse(belowCap.wire)).toMatchObject({ error: { code: "price_limit_exceeded" } });
      expect(belowCap.holds).toBe(0);
      expect(belowCap.dispatches).toBe(0);
    }
  });

  test("symptom: max_price rejects an inactive base rate shadowed by cliff tiers or progressive bands", async () => {
    for (const numerator of ["1000000000000", "2000000000000", "5000000000000"]) {
      const rate = { numerator, denominator: "1" };
      for (const pricingSpec of [
        {
          progressive: {
            input_tokens: [
              { up_to: "10", rate },
              { up_to: null, rate },
            ],
          },
        },
        {
          cliff: {
            driver: ["input_tokens"],
            tiers: [
              { min_driver: "0", rates: { input_tokens: rate } },
              { min_driver: "10", rates: { input_tokens: rate } },
            ],
          },
        },
      ] as const) {
        const options = {
          customerRates: {
            input_tokens: { numerator: "9000000000000", denominator: "1" },
          },
          customerPricingSpec: structuredClone(pricingSpec),
        };
        const cap = Number(numerator) / 1e12;
        const accepted = await invokeInference(jsonBody, {
          ...options,
          fields: { provider: { max_price: { prompt: cap } } },
        });
        expect(accepted.status, accepted.wire).toBe(200);
        expect(accepted.holds).toBe(1);
        const denied = await invokeInference(jsonBody, {
          ...options,
          fields: { provider: { max_price: { prompt: cap - 0.25 } } },
        });
        expect(denied.status, denied.wire).toBe(422);
        expect(JSON.parse(denied.wire).error.code).toBe("price_limit_exceeded");
        expect(denied.holds).toBe(0);
        expect(denied.dispatches).toBe(0);
      }
    }
  });

  test("property: disabling provider fallback still selects an endpoint below the effective price cap", async () => {
    for (const prompt of [1, 2]) {
      const options = {
        customerRates: { input_tokens: { numerator: "3000000000000", denominator: "1" } },
        backupCustomerPrice: {
          rates: { input_tokens: { numerator: "1000000000000", denominator: "1" } },
        },
        fields: { provider: { allow_fallbacks: false, max_price: { prompt } } },
      };
      const result = await invokeInference(jsonBody, options);
      expect(result.status, result.wire).toBe(200);
      expect(result.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual([
        "backup-model",
      ]);

      const failure = await invokeInference(jsonBody, {
        ...options,
        fields: { provider: { allow_fallbacks: false, max_price: { prompt: 3 } } },
        upstreamStatus: 500,
      });
      expect(failure.status).toBe(502);
      expect(failure.dispatches).toBe(1);
      expect(failure.holds).toBe(1);
    }
  });

  test("extractFallbackModels deduplicates primary model and strips routing extensions", () => {
    const body = {
      model: "primary",
      models: ["primary", "backup-1", "backup-2", "backup-1"],
      route: "fallback",
      provider: { sort: "price" },
      messages: [{ role: "user", content: "hi" }],
    };
    expect(extractFallbackModels(body, "primary")).toEqual(["backup-1", "backup-2"]);
    expect(stripRoutingExtensionFields(body)).toEqual({
      model: "primary",
      messages: [{ role: "user", content: "hi" }],
    });
  });

  test("sticky affinity key and TTL cache expire cleanly", () => {
    const key = extractStickyAffinityKey(
      "acct-1",
      "gpt-4o",
      { prompt_cache_key: "agent-sess-42" },
      new Headers(),
    );
    expect(key).toBe("acct-1:gpt-4o:agent-sess-42");
    const state = new ProxyRuntimeState(64);
    state.setStickyChannel(key!, "ch-1", 100, 1000);
    expect(state.getStickyChannel(key!, 1050)).toBe("ch-1");
    expect(state.getStickyChannel(key!, 1101)).toBeUndefined();
    state.close();
  });

  test.each([
    [["missing-primary", "test-chat:floor"], true],
    [["missing-secondary", "missing-primary", "test-chat:floor"], true],
    [["test-chat:floor", "missing-primary", "missing-secondary"], true],
    [["missing-primary", "missing-secondary"], false],
  ] as const)(
    "property: an unknown primary opens exactly one hold only when models[] %p contains a routable model",
    async (models, routable) => {
      const fallback = await invokeInference(jsonBody, {
        fields: {
          model: "missing-primary",
          models,
        },
        upstreamModel: "fallback-provider-model",
      });

      expect(fallback.holds).toBe(Number(routable));
      expect(fallback.dispatchedBodies).toHaveLength(Number(routable));
      if (!routable) {
        expect(fallback.status).toBe(404);
        expect(fallback.settledUsages).toEqual([]);
        return;
      }
      expect(fallback.status).toBe(200);
      expect(JSON.parse(fallback.wire).choices[0].message.content).toBe("answer");
      const sent = JSON.parse(fallback.dispatchedBodies[0]!);
      expect(sent.model).toBe("fallback-provider-model");
      expect(sent).not.toHaveProperty("models");
      expect(fallback.settledUsages).toEqual([
        expect.objectContaining({ input_tokens: "3", output_tokens: "2" }),
      ]);
    },
  );

  test("symptom: sticky affinity fails when preferred equal-priority channel is at index 0 or uses session_id/user", () => {
    const router = new SmartRouter();
    const chA = makeCandidate("a", "minimax", "minimax", "1000", 100);
    const chB = makeCandidate("b", "deepseek", "deepseek", "1000", 100);
    const boosted = applyRoutingExtensions([chA, chB], undefined, "ch-a", router);
    expect(boosted.find((c) => c.channel_id === "ch-a")!.priority).toBeGreaterThan(
      boosted.find((c) => c.channel_id === "ch-b")!.priority,
    );
    expect(
      extractStickyAffinityKey("acct-1", "agent-pro", { session_id: "sess-9" }, new Headers()),
    ).toBe("acct-1:agent-pro:sess-9");
    expect(extractStickyAffinityKey("acct-1", "agent-pro", { user: "user-7" }, new Headers())).toBe(
      "acct-1:agent-pro:user-7",
    );
  });

  test("account routing preferences, ZDR, throughput sort, middle-out, usage include, and circuit reset work end-to-end", () => {
    const router = new SmartRouter({ failureThreshold: 1 });
    router.recordFailure("ch-zdr", "retryable");
    expect(router.snapshot().find((s) => s.channel_id === "ch-zdr")?.state).toBe("OPEN");
    const reset = router.resetChannel("ch-zdr");
    expect(reset.state).toBe("CLOSED");

    router.recordThroughput("ch-fast-tps", 500, 1000);
    router.recordThroughput("ch-slow-tps", 50, 1000);
    const fast = makeCandidate("fast-tps", "fast-provider", "openai", "2000");
    fast.channel.routing_policy = { zdr: true, quantization: "fp16" };
    const slow = makeCandidate("slow-tps", "slow-provider", "deepseek", "1000");
    slow.channel.routing_policy = { zdr: false, quantization: "int8" };

    const byThroughput = applyRoutingExtensions(
      [slow, fast],
      parseProviderPreferences({ provider: { sort: "throughput" } }),
      undefined,
      router,
    );
    expect(byThroughput[0]?.channel_id).toBe("ch-fast-tps");

    const mergedAccountPrefs = mergeAccountRoutingPreferences(undefined, {
      zdr_only: true,
      ignored_providers: ["slow-provider"],
      default_provider_sort: "price",
    });
    const zdrOnly = applyRoutingExtensions([slow, fast], mergedAccountPrefs, undefined, router);
    expect(zdrOnly.map((c) => c.channel_id)).toEqual(["ch-fast-tps"]);

    const usageBody = {
      model: "m",
      usage: { include: true },
      session_id: "s1",
      tags: ["prod"],
      messages: [],
    };
    expect(parseUsageIncludeFlag(usageBody)).toBe(true);
    expect(extractRequestTags(usageBody, new Headers({ "x-tags": "team-a" }), ["key-tag"])).toEqual(
      ["key-tag", "prod", "team-a"],
    );
    expect(stripRoutingExtensionFields(usageBody)).toEqual({ model: "m", messages: [] });

    const longMsgs = [
      { role: "system", content: "sys" },
      { role: "user", content: "first" },
      ...Array.from({ length: 12 }, (_, i) => ({
        role: i % 2 === 0 ? "assistant" : "user",
        content: "x".repeat(500),
      })),
      { role: "user", content: "latest" },
    ];
    const compacted = applyMiddleOutTransform(
      "chat",
      {
        transforms: ["middle-out"],
        messages: longMsgs,
      },
      1500,
    );
    const compactedMsgs = compacted.messages as Array<{ content: string }>;
    expect(compactedMsgs.length).toBeLessThan(longMsgs.length);
    expect(compactedMsgs[0]?.content).toBe("sys");
    expect(compactedMsgs.at(-1)?.content).toBe("latest");
  });

  test("symptom: Google GenAI SDK v3 default /v1/models/* actions return 404 instead of matching /v1beta/models/*", async () => {
    const app = createGatewayRuntime({
      requestLogWriter: requestLogWriterStub,
      db: {} as never,
      config: makeConfig(),
    });
    try {
      const v1BetaGenerate = await app.publicApp.fetch(
        new Request("http://gw.local/v1beta/models/agent-pro:generateContent", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
        }),
      );
      const v1Generate = await app.publicApp.fetch(
        new Request("http://gw.local/v1/models/agent-pro:generateContent", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
        }),
      );
      expect(v1Generate.status).toBe(v1BetaGenerate.status);
      expect(v1Generate.status).not.toBe(404);

      const v1BetaCount = await app.publicApp.fetch(
        new Request("http://gw.local/v1beta/models/agent-pro:countTokens", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
        }),
      );
      const v1Count = await app.publicApp.fetch(
        new Request("http://gw.local/v1/models/agent-pro:countTokens", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
        }),
      );
      expect(v1Count.status).toBe(v1BetaCount.status);
      expect(v1Count.status).not.toBe(404);

      const v1BadMethod = await app.publicApp.fetch(
        new Request("http://gw.local/v1/models/agent-pro:embedContent", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
        }),
      );
      expect(v1BadMethod.status).toBe(400);
    } finally {
      await app.close();
    }
  });
});
