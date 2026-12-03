import { describe, expect, test } from "bun:test";
import type { ConfigSnapshot, PriceVersionRecord } from "@gateway/ledger";
import { SmartRouter } from "@gateway/runtime";
import { createGatewayRuntime } from "../app.ts";
import { isRetryableStatus, parseGeminiCountTokensModel } from "../inference/http.ts";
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
  stripRoutingExtensionFields,
} from "../inference/routing-extensions.ts";
import { ProxyRuntimeState, type HydratedCandidate } from "../proxy-state.ts";
import { makeConfig } from "./proxy-fixture.ts";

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
    channel: { id: `ch-${id}`, name: channelName, kind } as HydratedCandidate["channel"],
    account: { id: `acc-${id}`, state: "ACTIVE" } as HydratedCandidate["account"],
    billingPrice: price,
    costPrice: price,
  };
}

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

  test("symptom: models[] fallback fails with 404 when primary model is missing from catalog", () => {
    const snap = {
      models: new Map([["claude-sonnet-4", { name: "claude-sonnet-4", enabled: true }]]),
    } as unknown as ConfigSnapshot;
    const rawCandidates = ["missing-primary", "claude-sonnet-4:floor"];
    const firstAvailable = rawCandidates
      .map((c) => parseOpenRouterModelSuffix(c, snap))
      .find((p) => snap.models.has(p.modelName));
    expect(firstAvailable).toEqual({ modelName: "claude-sonnet-4", suffixSort: "price" });
  });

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
