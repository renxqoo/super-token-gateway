import { expect, test } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import { makeCandidate } from "./proxy-fixture.ts";
import {
  applyRoutingExtensions,
  parseProviderPreferences,
  stripRoutingExtensionFields,
} from "../inference/routing-extensions.ts";

test("OpenRouter percentile thresholds and object sort deprioritize tail-degraded channels", () => {
  const router = new SmartRouter();
  for (let i = 0; i < 17; i++) router.recordSuccess("ch-spiky", 30);
  router.recordSuccess("ch-spiky", 1000);
  router.recordSuccess("ch-spiky", 1200);
  router.recordSuccess("ch-spiky", 1500);
  for (let i = 0; i < 20; i++) router.recordSuccess("ch-steady", 80);

  for (let i = 0; i < 17; i++) router.recordThroughput("ch-spiky", 80, 1000);
  router.recordThroughput("ch-spiky", 15, 1000);
  router.recordThroughput("ch-spiky", 12, 1000);
  router.recordThroughput("ch-spiky", 10, 1000);
  for (let i = 0; i < 20; i++) router.recordThroughput("ch-steady", 60, 1000);

  const spiky = makeCandidate("spiky", "spiky-provider", "openai", "1000", 100);
  const steady = makeCandidate("steady", "steady-provider", "openai", "1000", 100);

  const prefsLatency = parseProviderPreferences({
    provider: {
      sort: { by: "latency", partition: "none" },
      preferred_max_latency: { p50: 0.2, p90: 0.25 },
    },
  });
  expect(prefsLatency?.sort).toBe("latency");
  expect(prefsLatency?.preferredMaxLatency).toEqual({ p50: 0.2, p90: 0.25 });
  const orderedByLatency = applyRoutingExtensions([spiky, steady], prefsLatency, undefined, router);
  expect(orderedByLatency.map((c) => c.channel_id)).toEqual(["ch-steady", "ch-spiky"]);

  const prefsLatencyOnly = parseProviderPreferences({
    provider: {
      preferred_max_latency: { p50: 0.2, p90: 0.25 },
    },
  });
  const orderedByLatencyBound = applyRoutingExtensions(
    [spiky, steady],
    prefsLatencyOnly,
    undefined,
    router,
  );
  expect(orderedByLatencyBound.find((c) => c.channel_id === "ch-steady")!.priority).toBeGreaterThan(
    orderedByLatencyBound.find((c) => c.channel_id === "ch-spiky")!.priority,
  );

  const prefsTps = parseProviderPreferences({
    provider: {
      preferred_min_throughput: { p50: 50, p90: 35 },
    },
  });
  expect(prefsTps?.preferredMinThroughput).toEqual({ p50: 50, p90: 35 });
  const orderedByTps = applyRoutingExtensions([spiky, steady], prefsTps, undefined, router);
  expect(orderedByTps.find((c) => c.channel_id === "ch-steady")!.priority).toBeGreaterThan(
    orderedByTps.find((c) => c.channel_id === "ch-spiky")!.priority,
  );

  const stripped = stripRoutingExtensionFields({
    model: "m",
    messages: [],
    context_window_fallbacks: ["m-long"],
    content_policy_fallbacks: ["m-alt"],
  });
  expect(stripped).toEqual({ model: "m", messages: [] });
});

test("property: symptom applyRoutingExtensions dropped stickyChannelId when preferredMaxLatency or preferredMinThroughput was set", () => {
  let seed = 20261209;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let trial = 0; trial < 200; trial++) {
    const count = 2 + Math.floor(next() * 5);
    const priorities = Array.from({ length: count }, () => Math.floor(next() * 21) - 10);
    const latPenalties = Array.from({ length: count }, () => Math.floor(next() * 3));
    const tpsPenalties = Array.from({ length: count }, () => Math.floor(next() * 2));
    const stickyIdx = Math.floor(next() * count);
    const candidates = priorities.map((priority, i) =>
      makeCandidate(String(i), `ch-${i}`, "openai", "1", priority),
    );
    const snapshots = candidates.map((c, i) => ({
      channel_id: c.channel_id,
      latency_p50_ms: latPenalties[i]! >= 1 ? 5000 : 100,
      latency_p95_ms: latPenalties[i]! >= 2 ? 9000 : 200,
      latency_p99_ms: latPenalties[i]! >= 2 ? 9000 : 200,
      ewma_latency_ms: 100,
      tps_p50: tpsPenalties[i]! >= 1 ? 10 : 80,
      ewma_tokens_per_sec: tpsPenalties[i]! >= 1 ? 10 : 80,
    }));
    const fakeRouter = { snapshot: () => snapshots } as unknown as SmartRouter;
    const result = applyRoutingExtensions(
      candidates,
      {
        preferredMaxLatency: { p50: 2, p99: 4 },
        preferredMinThroughput: { p50: 40 },
      },
      `ch-${stickyIdx}`,
      fakeRouter,
    );
    const totalPenalty = (i: number) => latPenalties[i]! + tpsPenalties[i]!;
    const byId = new Map(result.map((c) => [c.channel_id, c.priority]));
    const stickyPrio = byId.get(`ch-${stickyIdx}`)!;
    const stickyPen = totalPenalty(stickyIdx);
    for (let i = 0; i < count; i++) {
      const prioI = byId.get(`ch-${i}`)!;
      const penI = totalPenalty(i);
      if (i !== stickyIdx && penI === stickyPen) {
        expect(stickyPrio, `trial ${trial} sticky vs ch-${i}`).toBeGreaterThan(prioI);
      }
      for (let j = 0; j < count; j++) {
        if (totalPenalty(i) < totalPenalty(j)) {
          expect(byId.get(`ch-${i}`)!, `trial ${trial} ch-${i} vs ch-${j}`).toBeGreaterThan(
            byId.get(`ch-${j}`)!,
          );
        }
      }
    }
  }
});
