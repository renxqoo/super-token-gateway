import { expect, test } from "bun:test";
import { SmartRouter, type RoutableCandidate } from "../router.ts";
import { appendWeightedCandidates, pickWeighted } from "../weighted-candidate-order.ts";

const SEED = 20261207;
const ROUNDS = 2000;
const strategies = ["WEIGHTED", "ROUND_ROBIN", "LEAST_LATENCY"] as const;
const channelStates = ["healthy", "cooling", "open", "recovering"] as const;
const factorValues = [0.25, 0.5, 1, 3, 0, -1, Number.NaN, undefined];

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test.each(["configured", "adaptive"] as const)(
  `property: %s weighted draws select the remaining candidate at the sampled cumulative weight (seed ${SEED})`,
  (mode) => {
    const sample = makeRng(SEED);
    for (const size of [3, 7, 32, 129]) {
      for (let round = 0; round < 25; round++) {
        const candidates = Array.from({ length: size }, (_, i): RoutableCandidate => ({
          id: String(i),
          channel_id: String(i),
          account_id: "account",
          priority: 1,
          weight: 1 + Math.floor(sample() * 100),
          operations: ["chat"],
          enabled: true,
          channel_enabled: true,
          account_active: true,
        }));
        const factors = new Map(
          candidates.map((route) => [route.id, 1 + Math.floor(sample() * 4)]),
        );
        const draw = Array.from({ length: size }, (_, index) => (index % 5 === 0 ? 0 : sample()));
        const remaining = [...candidates];
        const expected = draw.map((fraction) => {
          const ends = remaining.map(
            ({ id, weight }) => weight * (mode === "adaptive" ? factors.get(id)! : 1),
          );
          for (let i = 1; i < ends.length; i++) ends[i] = ends[i]! + ends[i - 1]!;
          const index = ends.findIndex((end) => end >= fraction * ends.at(-1)!);
          return remaining.splice(index, 1)[0]!.id;
        });
        let draws = 0;
        const router = new SmartRouter({ random: () => draw[draws++]! });
        const adaptive =
          mode === "adaptive"
            ? { mode: "active" as const, factors: () => factors, compare: () => {} }
            : undefined;
        const selected = router.selectCandidates("m", candidates, "WEIGHTED", "chat", adaptive);
        expect(
          selected.map(({ route }) => route.id),
          `size ${size}, round ${round}`,
        ).toEqual(expected);
        expect(draws).toBe(size);
      }
    }
  },
);

test.each(strategies)(
  `property: %s orders every eligible route once by priority and protocol (seed ${SEED})`,
  (strategy) => {
    const random = makeRng(SEED);
    const pick = (max: number) => Math.floor(random() * max);
    const seen = { probes: 0, excluded: 0, mixedProtocol: 0, adaptive: 0 };
    for (let round = 0; round < ROUNDS; round++) {
      let now = 0;
      const router = new SmartRouter({
        failureThreshold: 1,
        baseOpenMs: 1000,
        now: () => now,
        random,
      });
      const channels = Array.from({ length: 1 + pick(4) }, (_, index) => ({
        id: `channel-${index}`,
        state: channelStates[pick(channelStates.length)]!,
        latency: 1 + pick(500),
      }));
      for (const { id, state } of channels)
        if (state === "recovering") router.recordFailure(id, "retryable");
      now = 5000;
      for (const { id, state, latency } of channels) {
        if (state === "healthy") router.recordSuccess(id, latency);
        else if (state === "cooling") router.recordFailure(id, "rate_limit", 60_000);
        else if (state === "open") router.recordFailure(id, "retryable");
      }
      const stateOf = new Map(channels.map((channel) => [channel.id, channel.state]));
      const latencyOf = new Map(channels.map((channel) => [channel.id, channel.latency]));
      const candidates = Array.from({ length: pick(8) }, (_, index): RoutableCandidate => {
        const channel = channels[pick(channels.length)]!;
        const protocol = pick(3);
        return {
          id: `route-${index}`,
          channel_id: channel.id,
          account_id: `account-${channel.id}`,
          priority: pick(3),
          weight: 1 + pick(5),
          operations: pick(6) ? ["chat"] : ["embeddings"],
          enabled: pick(8) > 0,
          channel_enabled: pick(8) > 0,
          account_active: pick(8) > 0,
          ...(protocol < 2 ? { same_protocol: protocol === 1 } : {}),
        };
      });
      const probed = new Set<string>();
      const expected = candidates.filter((route) => {
        const state = stateOf.get(route.channel_id);
        if (!route.enabled || !route.channel_enabled || !route.account_active) return false;
        if (!route.operations.includes("chat") || state === "cooling" || state === "open") {
          return false;
        }
        if (state !== "recovering") return true;
        if (probed.has(route.channel_id)) return false;
        probed.add(route.channel_id);
        return true;
      });
      const mode = (["off", "observe", "active"] as const)[pick(3)]!;
      const selected = router.selectCandidates(
        "model",
        candidates,
        strategy,
        "chat",
        mode === "off"
          ? undefined
          : {
              mode,
              compare: () => {},
              factors: (group) => {
                seen.adaptive++;
                return new Map(
                  group.flatMap(({ id }) => {
                    const factor = factorValues[pick(factorValues.length)];
                    return factor === undefined ? [] : [[id, factor] as const];
                  }),
                );
              },
            },
      );
      const label = `round ${round} ${mode}: ${JSON.stringify({ channels, candidates, selected })}`;
      const routes = selected.map(({ route }) => route);
      expect(routes.map(({ id }) => id).sort(), label).toEqual(expected.map(({ id }) => id).sort());
      for (const { route, probe } of selected) {
        expect(probe !== undefined, label).toBe(stateOf.get(route.channel_id) === "recovering");
      }
      for (let i = 1; i < routes.length; i++) {
        const [before, after] = [routes[i - 1]!, routes[i]!];
        expect(before.priority >= after.priority, label).toBe(true);
        if (before.priority !== after.priority) continue;
        const [beforeSame, afterSame] = [before, after].map((r) => r.same_protocol === true);
        expect(beforeSame || !afterSame, label).toBe(true);
        if (beforeSame !== afterSame) seen.mixedProtocol++;
        else if (
          strategy === "LEAST_LATENCY" &&
          [before, after].every((r) => stateOf.get(r.channel_id) === "healthy")
        ) {
          const [first, second] = [before, after].map((r) => latencyOf.get(r.channel_id)!);
          expect(first! <= second!, label).toBe(true);
        }
      }
      seen.probes += probed.size;
      seen.excluded += candidates.length - expected.length;
    }
    if (strategy !== "WEIGHTED") seen.adaptive = ROUNDS;
    for (const [name, count] of Object.entries(seen)) {
      expect(count, `${name} was never exercised`).toBeGreaterThan(50);
    }
  },
);

test("property: ROUND_ROBIN puts each route first exactly once per cycle for every group size up to 8", () => {
  for (let size = 1; size <= 8; size++) {
    const router = new SmartRouter();
    const candidates = Array.from({ length: size }, (_, index): RoutableCandidate => ({
      id: `route-${index}`,
      channel_id: `channel-${index}`,
      account_id: "account",
      priority: 0,
      weight: 1,
      operations: ["chat"],
      enabled: true,
      channel_enabled: true,
      account_active: true,
    }));
    const firsts = candidates.map(
      () => router.selectCandidates("model", candidates, "ROUND_ROBIN", "chat")[0]!.route.id,
    );
    expect(firsts.sort(), `group size ${size}`).toEqual(candidates.map(({ id }) => id));
  }
});

test.each([
  { name: "zero", factor: 0, sameOrder: true },
  { name: "negative", factor: -1, sameOrder: true },
  { name: "NaN", factor: Number.NaN, sameOrder: true },
  { name: "infinite", factor: Number.POSITIVE_INFINITY, sameOrder: true },
  { name: "missing", factor: undefined, sameOrder: true },
  { name: "valid", factor: 100, sameOrder: false },
])(
  `property: a $name adaptive factor leaves the weighted order unchanged: $sameOrder (seed ${SEED})`,
  ({ factor, sameOrder }) => {
    const candidates = ["a", "b", "c"].map((id, index): RoutableCandidate => ({
      id,
      channel_id: id,
      account_id: "account",
      priority: 0,
      weight: index + 1,
      operations: ["chat"],
      enabled: true,
      channel_enabled: true,
      account_active: true,
    }));
    const factors = new Map(
      [["a", factor] as const, ["b", 1] as const, ["c", 1] as const].flatMap(([id, value]) =>
        value === undefined ? [] : [[id, value] as const],
      ),
    );
    const orders = [
      undefined,
      { mode: "active" as const, compare: () => {}, factors: () => factors },
    ].map((adaptive) => {
      const router = new SmartRouter({ random: makeRng(SEED) });
      return Array.from({ length: 200 }, () =>
        router
          .selectCandidates("model", candidates, "WEIGHTED", "chat", adaptive)
          .map(({ route }) => route.id)
          .join(""),
      );
    });
    expect(Bun.deepEquals(orders[0], orders[1])).toBe(sameOrder);
  },
);

test("symptom: zero-weight candidates are picked on draw=0 in pickWeighted and appendWeightedCandidates", () => {
  expect(pickWeighted([0, 20], 0)).toBe(1);
  expect(pickWeighted([0, 0, 5, 10], 0)).toBe(2);

  const sample = makeRng(SEED + 1);
  for (let round = 0; round < 100; round++) {
    const size = 2 + (round % 9);
    const weights = Array.from({ length: size }, (_, i) =>
      i % 2 === 0 ? 0 : 1 + Math.floor(sample() * 50),
    );
    const group = weights.map((_, i): { route: RoutableCandidate } => ({
      route: {
        id: `r-${i}`,
        channel_id: `c-${i}`,
        account_id: "acct",
        priority: 1,
        weight: weights[i]!,
        operations: ["chat"],
        enabled: true,
        channel_enabled: true,
        account_active: true,
      },
    }));
    const draws = Array.from({ length: size }, (_, i) => (i % 2 === 0 ? 0 : sample()));
    let drawIdx = 0;
    const ordered: { route: RoutableCandidate; probe?: symbol | undefined }[] = [];
    appendWeightedCandidates(group, weights, () => draws[drawIdx++]!, ordered, undefined, false);

    const remaining = group.map((entry, idx) => ({ id: entry.route.id, weight: weights[idx]! }));
    const expected: string[] = [];
    for (const draw of draws) {
      const idx = pickWeighted(
        remaining.map((r) => r.weight),
        draw,
      );
      expected.push(remaining.splice(idx, 1)[0]!.id);
    }

    const positiveCount = weights.filter((w) => w > 0).length;
    const positivePrefix = ordered.slice(0, positiveCount).map((e) => e.route.weight);
    expect(
      positivePrefix.every((w) => w > 0),
      `round ${round} weights=${weights.join(",")}`,
    ).toBe(true);
    expect(ordered.map((e) => e.route.id)).toEqual(expected);
  }
});
