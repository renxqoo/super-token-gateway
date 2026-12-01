import { expect, test } from "bun:test";
import { AdaptiveRoutingStats, routingLatencySample } from "../adaptive-routing-stats.ts";
import { adaptiveOrdering } from "../inference/adaptive-routing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import { makeSnapshot } from "./proxy-fixture.ts";

test.each([
  ["/v1/chat/completions", "/v1/responses"],
  ["/v1/responses", "/v1/chat/completions"],
  ["/v1/chat/completions", "/v1/chat/completions"],
  ["/v1/responses", "/v1/responses"],
])("adaptive ranking checks the actual streaming protocols (%s and %s)", (first, second) => {
  const snapshot = makeSnapshot(1, [], []);
  const candidates = [first, second].map((stream_path, i) => {
    const id = `candidate-${i}`;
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
      channel: {
        kind: "fixture",
        provider_plugin_id: id,
        base_url: "https://example.invalid",
        account_id: id,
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
          defaultAttemptTimeoutMs: 1000,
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
  expect(rank(false)).toEqual({
    factors: new Map(candidates.map((c) => [c.id, 1])),
    observations: ["applied"],
  });
  expect(rank(true)).toEqual(
    first === second
      ? { factors: new Map(candidates.map((c) => [c.id, 1])), observations: ["applied"] }
      : { factors: undefined, observations: ["incompatible"] },
  );
});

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
