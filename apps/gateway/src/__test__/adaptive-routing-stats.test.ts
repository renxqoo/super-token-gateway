import { expect, test } from "bun:test";
import { AdaptiveRoutingStats, routingLatencySample } from "../adaptive-routing-stats.ts";
import { adaptiveOrdering } from "../inference/adaptive-routing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import { makeSnapshot } from "./proxy-fixture.ts";

const protocolPairs = [
  ["/v1/chat/completions", "/v1/responses"],
  ["/v1/responses", "/v1/chat/completions"],
  ["/v1/chat/completions", "/v1/chat/completions"],
  ["/v1/responses", "/v1/responses"],
] as const;

function adaptiveFixture(first: string, second: string) {
  const snapshot = makeSnapshot(1, [], []);
  const candidates = [first, second].map((stream_path, i) => {
    const id =
      i === 0 ? "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" : "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    const accountId =
      i === 0 ? "dddddddd-eeee-4aaa-8bbb-cccccccccccc" : "eeeeeeee-ffff-4aaa-8bbb-cccccccccccc";
    snapshot.plugins.set(id, {
      id,
      name: "fixture",
      version: "1",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      digest: id,
      wasm_bytes: null,
      webhook_config: null,
      signature: null,
      signing_key_id: null,
      manifest: {},
      enabled: true,
      provider_config: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { chat: { path: "/v1/chat/completions", stream_path } },
      },
    });
    return {
      id,
      enabled: true,
      channel_enabled: true,
      account_active: true,
      operations: ["chat"],
      account: { id: accountId },
      channel: {
        id,
        kind: "fixture",
        provider_plugin_id: id,
        base_url: "https://example.invalid",
        account_id: accountId,
        adapter_config: {},
      },
      route: {
        upstream_model: "fixture",
        adapter_overrides: {},
        request_policy: {},
        plugin_pipeline: [],
      },
      billingPrice: { id: "customer" },
      costPrice: {
        basis: "REQUEST_COMPLETION",
        currency: "USD",
        rates: { requests: { numerator: "1", denominator: "1" } },
      },
    } as unknown as HydratedCandidate;
  });
  const rank = (isStream: boolean) => {
    const observations: string[] = [];
    const stats = new AdaptiveRoutingStats();
    try {
      const adaptive = adaptiveOrdering(
        {
          policy: {
            mode: "active",
            first_content_target_ms: 1500,
            requireUniformRetryPolicy: false,
          },
          snapshot,
          model: { name: "fixture", routing_strategy: "WEIGHTED" },
          operation: "chat",
          isStream,
          outputBound: 32,
          clientBody: {},
          timeoutConfig: { attemptTimeoutMs: 1000 },
          stats,
          observe: (result) => observations.push(result),
        },
        candidates,
      );
      for (const c of candidates)
        for (let i = 0; i < 12; i++) adaptive.feedback(c.id, true, true, 5);
      return { factors: adaptive.ordering.factors(candidates), observations };
    } finally {
      stats.close();
    }
  };
  return { snapshot, candidates, rank };
}

test.each(protocolPairs)(
  "adaptive ranking checks the actual streaming protocols (%s and %s)",
  (first, second) => {
    const { candidates, rank } = adaptiveFixture(first, second);
    expect(rank(false)).toEqual({
      factors: new Map(candidates.map((c) => [c.id, 1])),
      observations: ["applied"],
    });
    expect(rank(true)).toEqual(
      first === second
        ? { factors: new Map(candidates.map((c) => [c.id, 1])), observations: ["applied"] }
        : { factors: undefined, observations: ["incompatible"] },
    );
  },
);

test.each(["channel_id", "upstream_account_id"] as const)(
  "symptom: changing UUID case in a %s price modifier enables incompatible cost ranking",
  (scope) => {
    const { snapshot, candidates, rank } = adaptiveFixture(
      "/v1/chat/completions",
      "/v1/chat/completions",
    );
    const { channel, account } = candidates[0]!;
    const id = scope === "channel_id" ? channel.id : account.id;
    for (const value of [
      id,
      id.toUpperCase(),
      id.replace(/[bd]/g, (letter) => letter.toUpperCase()),
      scope === "channel_id" ? account.id : channel.id,
    ]) {
      snapshot.pricingModifiers = [
        {
          id: "modifier",
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 0,
          enabled: true,
          effective_from: null,
          effective_to: null,
          time_windows: null,
          match: { side: "CUSTOMER", model: "fixture", operation: "chat", [scope]: value },
          multiplier_numerator: "2",
          multiplier_denominator: "1",
          rate_card_price_version_id: null,
        },
      ];
      const result = rank(false);
      if (value.toLowerCase() === id) {
        expect(result).toEqual({ factors: undefined, observations: ["incompatible"] });
      } else expect(result.observations).toEqual(["applied"]);
    }
  },
);

test("local waits that can overlap arrival do not manufacture a fast or slow latency sample", () => {
  expect(routingLatencySample(108, 100, 5, 50)).toBeUndefined();
  expect(routingLatencySample(48, 38, 5, 50)).toBe(true);
  expect(routingLatencySample(108, 25, 5, 50)).toBe(false);
  expect(routingLatencySample(108, 52, 80, 70)).toBe(false);
});

test("route quality needs recent route and mode samples and distinguishes slow and incomplete responses", () => {
  let now = 0;
  const stats = new AdaptiveRoutingStats(() => now);
  try {
    const record = (key: string, complete: boolean, latencyMs: number, outputTokens?: number) =>
      stats.observe({
        routeKey: key,
        modelKey: "same-model-stream",
        complete,
        onTime: latencyMs <= 120,
        ...(outputTokens === undefined ? {} : { outputTokens }),
      });
    for (let i = 0; i < 11; i++) record("healthy-stream-version-1", true, 30, 20);
    expect(stats.quality("healthy-stream-version-1")).toBeUndefined();
    record("healthy-stream-version-1", true, 30, 20);
    for (let i = 0; i < 12; i++) record("slow-stream-version-1", true, 150);
    for (let i = 0; i < 12; i++) record("partial-stream-version-1", i < 6, 30);
    expect(stats.quality("healthy-stream-version-1")).toBe(1);
    expect(stats.quality("slow-stream-version-1")).toBe(0.4);
    expect(stats.quality("partial-stream-version-1")).toBe(0.2);
    expect(stats.quality("healthy-unary-version-1")).toBeUndefined();
    expect(stats.quality("healthy-stream-version-2")).toBeUndefined();
    expect(stats.outputEstimate("same-model-stream", 15)).toBe(15);
    expect(stats.outputEstimate("same-model-unary", 25)).toBeUndefined();
    now = 60_000;
    expect(stats.quality("healthy-stream-version-1")).toBeUndefined();
    expect(stats.outputEstimate("same-model-stream", 15)).toBeUndefined();
  } finally {
    stats.close();
  }
});

test.each([1, 6, 11])(
  "property: the twelfth recent routing sample enables scoring when %i samples precede a bucket boundary",
  (beforeBoundary) => {
    let now = 9999;
    const stats = new AdaptiveRoutingStats(() => now);
    try {
      const sample = () =>
        stats.observe({ routeKey: "route", modelKey: "model", complete: true, onTime: true });
      for (let index = 0; index < 11; index++) {
        if (index === beforeBoundary) now = 10000;
        sample();
      }
      expect(stats.quality("route")).toBeUndefined();
      now = 10000;
      sample();
      expect(stats.quality("route")).toBe(1);
    } finally {
      stats.close();
    }
  },
);

test("AdaptiveRoutingStats degrades route quality on severe P95 tail latency spikes even when 95% of samples are on time", () => {
  let now = 0;
  const stats = new AdaptiveRoutingStats(() => now);
  try {
    for (let i = 0; i < 19; i++) {
      stats.observe({
        routeKey: "tail-route",
        modelKey: "tail-model",
        complete: true,
        onTime: true,
        latencyMs: 50,
        targetMs: 200,
      });
    }
    stats.observe({
      routeKey: "tail-route",
      modelKey: "tail-model",
      complete: true,
      onTime: false,
      latencyMs: 8000,
      targetMs: 200,
    });
    now += 10_000;
    stats.observe({
      routeKey: "tail-route",
      modelKey: "tail-model",
      complete: true,
      onTime: true,
      latencyMs: 50,
      targetMs: 200,
    });
    expect(stats.quality("tail-route")).toBeLessThan(1);
  } finally {
    stats.close();
  }
});
