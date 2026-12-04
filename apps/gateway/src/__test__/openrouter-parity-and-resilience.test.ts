import { describe, expect, test } from "bun:test";
import type { ConfigSnapshot, PriceVersionRecord } from "@gateway/ledger";
import { SmartRouter } from "@gateway/runtime";
import { selectInferenceRoutes } from "../inference/candidates.ts";
import { resolveInferenceRoutingPolicy } from "../inference/routing-policy.ts";
import type { InferenceRequest } from "../inference/types.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";
import { parseOrCreateTrace } from "../observability.ts";
import { isRetryableStatus, parseGeminiCountTokensModel } from "../inference/http.ts";
import {
  applyRoutingExtensions,
  extractFallbackModels,
  extractStickyAffinityKey,
  parseOpenRouterModelSuffix,
  parseProviderPreferences,
  stripRoutingExtensionFields,
} from "../inference/routing-extensions.ts";
import { ProxyRuntimeState, type HydratedCandidate } from "../proxy-state.ts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

function makeCandidate(
  id: string,
  channelName: string,
  kind: string,
  inputRate: string,
  priority = 100,
): HydratedCandidate {
  const price: PriceVersionRecord = {
    id: `price-${id}`,
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: inputRate, denominator: "1" },
      output_tokens: { numerator: inputRate, denominator: "1" },
    },
    ceilings: {},
    pricing_spec: null,
    source_digest: "digest-test",
  };
  return {
    id,
    channel_id: `ch-${id}`,
    account_id: `acc-${id}`,
    priority,
    weight: 100,
    operations: ["chat"],
    enabled: true,
    channel_enabled: true,
    account_active: true,
    same_protocol: true,
    route: {} as HydratedCandidate["route"],
    channel: {
      id: `ch-${id}`,
      name: channelName,
      kind,
      routing_policy: {},
    } as HydratedCandidate["channel"],
    account: { id: `acc-${id}`, state: "ACTIVE" } as HydratedCandidate["account"],
    billingPrice: price,
    costPrice: price,
  };
}

function withSelection(candidates: HydratedCandidate[], run: (request: InferenceRequest) => void) {
  const billingAccount = makeBillingAccount("account", 4);
  const snap = makeSnapshot(1, [billingAccount], []);
  const model = {
    name: "fixture-model",
    operations: ["chat"],
    routing_strategy: "ROUND_ROBIN",
    enabled: true,
    max_output_tokens: 100,
  } as const satisfies InferenceRequest["model"];
  const deps = makeFakeDeps(snap, makeConfig());
  const { state } = deps;
  state.getHydratedCandidates(
    snap,
    model.name,
    "chat",
    billingAccount.currency,
    false,
    () => candidates,
  );
  try {
    run({
      c: {
        req: { raw: new Request("http://fixture.test"), query: () => undefined },
        json: (data, status = 200, headers = {}) => Response.json(data, { status, headers }),
      },
      requestId: crypto.randomUUID(),
      requestStart: performance.now(),
      trace: parseOrCreateTrace(undefined),
      key: makeApiKey("route-key", billingAccount.id),
      clientBody: {},
      multipartEntries: undefined,
      isMultipartOp: false,
      isStream: false,
      includeChatUsage: false,
      outputBound: 100,
      initialChars: 0,
      firstByteDeadlineMs: null,
      maxStreamDurationMs: 1000,
      deps,
      state,
      snap,
      model,
      operation: "chat",
      billingAccount,
      routing: resolveInferenceRoutingPolicy(model, "chat"),
    });
  } finally {
    state.close();
    deps.transport.close();
  }
}

test("symptom: an unavailable ordered provider admits a provider outside the order with fallback disabled", () => {
  const disabled = {
    ...makeCandidate("disabled", "approved", "openai", "4"),
    channel_enabled: false,
  };
  const unlisted = makeCandidate("other", "elsewhere", "openai", "3");
  withSelection([disabled, unlisted], (request) => {
    request.providerPrefs = parseProviderPreferences({
      provider: { order: ["approved"], allow_fallbacks: false },
    });
    expect(() => selectInferenceRoutes(request)).toThrow(
      expect.objectContaining({ code: "no_route" }),
    );
    request.providerPrefs = parseProviderPreferences({
      provider: { order: ["approved"], allow_fallbacks: true },
    });
    const routes = selectInferenceRoutes(request);
    expect(routes.selected.map(({ route }) => route.channel_id)).toEqual([unlisted.channel_id]);
    routes.releaseAllPendingProbes();
  });
});

test("symptom: selecting only the primary leaves a discarded backup probe occupied", () => {
  const primary = makeCandidate("primary", "first", "openai", "5", 20);
  const backup = makeCandidate("backup", "both", "openai", "4", 10);
  withSelection([primary, backup], (request) => {
    let time = 0;
    request.deps.router = new SmartRouter({ failureThreshold: 1, baseOpenMs: 1, now: () => time });
    request.deps.router.recordFailure(backup.channel_id, "retryable");
    expect(request.deps.router.peekAvailable(backup.channel_id)).toBe(false);
    time = 2;
    request.providerPrefs = parseProviderPreferences({ provider: { allow_fallbacks: false } });
    const routes = selectInferenceRoutes(request);
    expect(routes.selected.map(({ route }) => route.channel_id)).toEqual([primary.channel_id]);
    routes.releaseAllPendingProbes();
    expect(request.deps.router.peekAvailable(backup.channel_id)).toBe(true);
  });
});

test("symptom: round robin ignores sticky affinity when the remembered channel is first in the catalog", () => {
  const first = makeCandidate("first", "first", "openai", "4");
  const second = makeCandidate("second", "second", "openai", "4");
  withSelection([first, second], (request) => {
    const initial = selectInferenceRoutes(request);
    expect(initial.selected[0]?.route.channel_id).toBe(first.channel_id);
    initial.releaseAllPendingProbes();
    request.stickyKey = "fixture-session";
    request.state.setStickyChannel(request.stickyKey, first.channel_id);
    const overAgain = selectInferenceRoutes(request);
    expect(overAgain.selected[0]?.route.channel_id).toBe(first.channel_id);
    overAgain.releaseAllPendingProbes();
  });
});

test("symptom: requesting ZDR can select a channel with no declared retention policy", () => {
  const unverified = makeCandidate("unverified", "untagged", "openai", "1", 20);
  const verified = makeCandidate("verified", "tagged", "openai", "4", 10);
  verified.channel.routing_policy = { zdr: true };
  withSelection([unverified, verified], (request) => {
    request.providerPrefs = parseProviderPreferences({ provider: { zdr: true } });
    const selection = selectInferenceRoutes(request);
    expect(selection.selected.map(({ route }) => route.channel_id)).toEqual([verified.channel_id]);
    selection.releaseAllPendingProbes();
  });
});

test("symptom: throughput sorting picks the channel with the fastest first byte instead of highest token rate", () => {
  const lowDelay = makeCandidate("quick-start", "quick-start", "openai", "4");
  const highRate = makeCandidate("fast-generation", "fast-generation", "openai", "4");
  withSelection([lowDelay, highRate], (request) => {
    const { model, operation, deps, state } = request;
    deps.router.recordSuccess(lowDelay.channel_id, 10);
    deps.router.recordSuccess(highRate.channel_id, 500);
    state.recordProviderThroughput(model.name, operation, lowDelay.channel_id, 10, 1000);
    state.recordProviderThroughput(model.name, operation, highRate.channel_id, 100, 1000);
    for (const [sort, selected] of [
      ["latency", lowDelay],
      ["throughput", highRate],
    ] as const) {
      request.providerPrefs = parseProviderPreferences({ provider: { sort } });
      const routes = selectInferenceRoutes(request);
      expect(routes.selected[0]?.route.channel_id).toBe(selected.channel_id);
      routes.releaseAllPendingProbes();
    }
  });
});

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
    expect(parseOpenRouterModelSuffix("special:floor", snap)).toEqual({
      modelName: "special:floor",
    });
  });

  test("provider preferences filter, order, sort by price/latency, and respect sticky channel affinity", () => {
    const router = new SmartRouter();
    router.recordSuccess("ch-fast", 40);
    router.recordSuccess("ch-slow", 900);
    const expensive = makeCandidate("fast", "openai-direct", "openai", "5000");
    const cheap = makeCandidate("slow", "openrouter-econ", "openrouter", "500");

    const byPrice = applyRoutingExtensions(
      [expensive, cheap],
      parseProviderPreferences({ provider: { sort: "price" } }),
      undefined,
      router,
    );
    expect(byPrice[0]?.channel_id).toBe("ch-slow");
    expect(byPrice[0]!.priority).toBeGreaterThan(byPrice[1]!.priority);

    const byLatency = applyRoutingExtensions(
      [cheap, expensive],
      parseProviderPreferences({}, "latency"),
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

  test("symptom: models[] fallback fails with 404 when primary model is missing from catalog", async () => {
    const fallback = await invokeInference(jsonBody, {
      fields: {
        model: "missing-primary",
        models: ["missing-primary", "test-chat:floor"],
      },
      upstreamModel: "fallback-provider-model",
    });

    expect(fallback.status).toBe(200);
    expect(JSON.parse(fallback.wire).choices[0].message.content).toBe("answer");
    expect(fallback.dispatchedBodies).toHaveLength(1);
    const sent = JSON.parse(fallback.dispatchedBodies[0]!);
    expect(sent.model).toBe("fallback-provider-model");
    expect(sent).not.toHaveProperty("models");
    expect(fallback.settledUsages).toEqual([
      expect.objectContaining({ input_tokens: "3", output_tokens: "2" }),
    ]);
  });
});
