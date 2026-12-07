import { expect, test } from "bun:test";
import { ClusterCoordinator } from "../cluster.ts";
import {
  SmartRouter,
  type ChannelRuntimeOverride,
  type CircuitTransition,
  type RoutableCandidate,
} from "../router.ts";

function makeCandidate(
  id: string,
  channelId: string,
  priority = 10,
  weight = 100,
): RoutableCandidate {
  return {
    id,
    channel_id: channelId,
    account_id: `acct-${channelId}`,
    priority,
    weight,
    operations: ["chat", "messages"],
    enabled: true,
    channel_enabled: true,
    account_active: true,
  };
}

test("SmartRouter keeps 429 rate-limit and funding cooldown tracks strictly independent from circuit OPEN state", () => {
  let clock = 10_000;
  const events: CircuitTransition[] = [];
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 2,
    onStateChange: (ev) => events.push(ev),
  });

  for (let i = 0; i < 6; i++) {
    router.recordFailure("ch-a", "rate_limit", 5_000);
    clock += 6_000;
  }
  const snapAfter429 = router.snapshotChannelById("ch-a")!;
  expect(snapAfter429.state).toBe("CLOSED");
  expect(snapAfter429.consecutive_failures).toBe(0);

  router.recordCooldown("ch-a", "funding_depleted", 30_000, "supplier_insufficient_balance");
  expect(router.peekAvailable("ch-a")).toBe(false);
  const snapFunding = router.snapshotChannelById("ch-a")!;
  expect(snapFunding.state).toBe("CLOSED");
  expect(snapFunding.cooldown_reason).toBe("funding_depleted");
  expect(snapFunding.cooldown_remaining_ms).toBe(30_000);

  const cleared = router.clearFundingCooldownForChannels(["ch-a", "ch-other"]);
  expect(cleared).toEqual(["ch-a"]);
  expect(router.peekAvailable("ch-a")).toBe(true);
  expect(events.at(-1)?.track).toBe("funding_cleared");
});

test("SmartRouter isolates upstream quota_depleted quarantine and supports background probe recovery into SLOW_START", () => {
  let clock = 50_000;
  const events: CircuitTransition[] = [];
  const peer = new SmartRouter({ now: () => clock });
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 2,
    baseOpenMs: 15_000,
    slowStartWindowMs: 60_000,
    onStateChange: (ev) => {
      events.push(ev);
      peer.applyRemoteEvent(ev);
    },
  });

  router.recordFailure("ch-q", "quota_depleted", 300_000);
  expect(router.peekAvailable("ch-q")).toBe(false);
  expect(peer.peekAvailable("ch-q")).toBe(false);
  expect(router.snapshotChannelById("ch-q")?.cooldown_reason).toBe("quota_quarantine");

  router.recordFailure("ch-cb", "retryable");
  router.recordFailure("ch-cb", "retryable");
  expect(router.snapshotChannelById("ch-cb")?.state).toBe("OPEN");
  expect(peer.snapshotChannelById("ch-cb")?.state).toBe("OPEN");

  const recovered = router.markProbeRecovered("ch-cb", 60_000);
  expect(recovered.state).toBe("SLOW_START");
  expect(recovered.slow_start_ratio).toBeCloseTo(0.1, 3);
  expect(router.isAvailable("ch-cb")).toEqual({ available: true });
  expect(peer.snapshotChannelById("ch-cb")?.state).toBe("SLOW_START");

  clock += 30_000;
  expect(router.snapshotChannelById("ch-cb")?.slow_start_ratio).toBeCloseTo(0.5, 3);

  clock += 30_001;
  expect(router.snapshotChannelById("ch-cb")?.state).toBe("CLOSED");
  expect(router.snapshotChannelById("ch-cb")?.slow_start_ratio).toBe(1);
});

test("SmartRouter peer-relative breaker trips a channel whose failure rate exceeds peer median by > 15%", () => {
  let clock = 1_000;
  const router = new SmartRouter({
    now: () => clock,
    windowSize: 20,
    failureThreshold: 10,
    errorRateThreshold: 0.9,
    peerRelativeMinSamples: 12,
    peerRelativeDelta: 0.15,
  });

  for (let i = 0; i < 12; i++) {
    router.recordSuccess("ch-good-1", 50);
    router.recordSuccess("ch-good-2", 60);
  }
  for (let i = 0; i < 9; i++) router.recordSuccess("ch-degraded", 80);
  for (let i = 0; i < 3; i++) router.recordFailure("ch-degraded", "retryable");

  expect(router.snapshotChannelById("ch-degraded")?.state).toBe("CLOSED");
  const tripped = router.checkPeerRelativeBreaker("ch-degraded", [
    "ch-good-1",
    "ch-good-2",
    "ch-degraded",
  ]);
  expect(tripped).toBe(true);
  expect(router.snapshotChannelById("ch-degraded")?.state).toBe("OPEN");
});

test("SmartRouter enforces runtime overrides (DRAINED/DEWEIGHTED), exploration floor, and All-Open fail-open", () => {
  let clock = 10_000;
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 1,
    baseOpenMs: 20_000,
    random: () => 0.005,
  });
  const c1 = makeCandidate("r1", "ch-1", 10, 100);
  const c2 = makeCandidate("r2", "ch-2", 10, 100);
  const c3 = makeCandidate("r3", "ch-3", 10, 100);

  const overrides = new Map<string, ChannelRuntimeOverride>([
    ["ch-1", { mode: "DRAINED", weight_factor: 0 }],
    ["ch-2", { mode: "DEWEIGHTED", weight_factor: 0.25 }],
  ]);

  const filtered = router.selectCandidates("m1", [c1, c2, c3], "WEIGHTED", "chat", undefined, {
    runtimeOverrides: overrides,
    nowEpochMs: Date.now(),
  });
  expect(filtered.map((x) => x.route.channel_id).sort()).toEqual(["ch-2", "ch-3"]);

  const explored = router.selectCandidates(
    "m1",
    [c2, c3],
    "WEIGHTED",
    "chat",
    {
      mode: "active",
      compare: () => {},
      factors: () =>
        new Map([
          ["r2", 0.0001],
          ["r3", 1],
        ]),
    },
    { explorationRate: 0.02 },
  );
  expect(explored[0]?.route.id).toBe("r2");

  router.recordFailure("ch-2", "retryable");
  clock += 5_000;
  router.recordFailure("ch-3", "retryable");
  expect(router.selectCandidates("m1", [c2, c3], "WEIGHTED", "chat")).toEqual([]);

  const failOpen = router.selectCandidates("m1", [c2, c3], "WEIGHTED", "chat", undefined, {
    allowAllOpenFailOpen: true,
  });
  expect(failOpen).toHaveLength(1);
  expect(failOpen[0]?.route.channel_id).toBe("ch-2");
  expect(failOpen[0]?.probe).toBeDefined();

  router.resetChannel("ch-2");
  router.resetChannel("ch-3");
  router.recordFailure("ch-2", "auth_error");
  router.recordFailure("ch-3", "quota_depleted", 300_000);
  const hardQuarantined = router.selectCandidates("m1", [c2, c3], "WEIGHTED", "chat", undefined, {
    allowAllOpenFailOpen: true,
  });
  expect(hardQuarantined).toEqual([]);
});

test("SmartRouter cold-start replay restores active anomalies and manual_reset clears remote peer", () => {
  let clock = 5_000;
  const emitted: CircuitTransition[] = [];
  const source = new SmartRouter({
    now: () => clock,
    failureThreshold: 1,
    baseOpenMs: 25_000,
    onStateChange: (ev) => emitted.push(ev),
  });
  source.recordFailure("ch-open", "retryable");
  source.recordCooldown("ch-fund", "funding_depleted", 30_000);

  const coldNode = new SmartRouter({ now: () => clock });
  coldNode.applyActiveAnomalySnapshot(emitted);
  expect(coldNode.peekAvailable("ch-open")).toBe(false);
  expect(coldNode.peekAvailable("ch-fund")).toBe(false);

  emitted.length = 0;
  source.resetChannel("ch-open");
  coldNode.applyActiveAnomalySnapshot(emitted);
  expect(coldNode.peekAvailable("ch-open")).toBe(true);
});

test("ClusterCoordinator hourly subsidy budget enforces local hourly cap when Redis is not configured", async () => {
  const cluster = new ClusterCoordinator();
  const t0 = Date.UTC(2026, 11, 7, 1, 10, 0);
  const first = await cluster.consumeHourlySubsidyBudget("global", 800n, 1000n, t0);
  expect(first).toEqual({
    allowed: true,
    used_atoms: 800n,
    limit_atoms: 1000n,
    ratio: 0.8,
    previous_ratio: 0,
  });
  const second = await cluster.consumeHourlySubsidyBudget("global", 250n, 1000n, t0);
  expect(second.allowed).toBe(false);
  expect(second.used_atoms).toBe(800n);

  const nextHour = await cluster.consumeHourlySubsidyBudget("global", 250n, 1000n, t0 + 3_600_000);
  expect(nextHour.allowed).toBe(true);
  expect(nextHour.used_atoms).toBe(250n);
});

test("ClusterCoordinator fails closed on hourly subsidy budget when Redis is configured but disconnected", async () => {
  const cluster = new ClusterCoordinator({ redisUrl: "redis://127.0.0.1:1" });
  const res = await cluster.consumeHourlySubsidyBudget("model:m:USD", 100n, 1000n);
  expect(res.allowed).toBe(false);
  expect(res.limit_atoms).toBe(1000n);
});

test("SmartRouter keeps 300s default auth quarantine unclamped and applies remote probe_recovered across differing circuit IDs", () => {
  let clock = 10_000;
  const router = new SmartRouter({ now: () => clock, maxOpenMs: 60_000, failureThreshold: 1 });
  router.recordFailure("ch-auth", "auth_error");
  const authSnap = router.snapshotChannelById("ch-auth")!;
  expect(authSnap.cooldown_reason).toBe("auth_quarantine");
  expect(authSnap.cooldown_remaining_ms).toBe(300_000);

  const peerA = new SmartRouter({ now: () => clock, failureThreshold: 1, baseOpenMs: 60_000 });
  const peerB = new SmartRouter({ now: () => clock, failureThreshold: 1, baseOpenMs: 60_000 });
  peerA.recordFailure("ch-split", "retryable");
  peerB.recordFailure("ch-split", "retryable");
  expect(peerA.snapshotChannelById("ch-split")?.state).toBe("OPEN");
  expect(peerB.snapshotChannelById("ch-split")?.state).toBe("OPEN");

  let recoveredEv: CircuitTransition | undefined;
  const notifier = new SmartRouter({
    now: () => clock,
    onStateChange: (ev) => {
      recoveredEv = ev;
    },
  });
  notifier.markProbeRecovered("ch-split", 60_000);
  expect(recoveredEv).toBeDefined();
  peerB.applyRemoteEvent(recoveredEv!);
  expect(peerB.snapshotChannelById("ch-split")?.state).toBe("SLOW_START");
});

test.each([250, 1_000, 5_000])(
  "all-open fallback skips a %i ms rate limit and keeps the early probe exclusive",
  (cooldownMs) => {
    const router = new SmartRouter({ now: () => 10_000, failureThreshold: 1, baseOpenMs: 20_000 });
    const open = makeCandidate("open-route", "open");
    const limited = makeCandidate("limited-route", "limited");
    const candidates = [limited, open];
    const select = () =>
      router.selectCandidates("m", candidates, "WEIGHTED", "chat", undefined, {
        allowAllOpenFailOpen: true,
      });
    router.recordFailure("open", "retryable");
    router.recordCooldown("limited", "rate_limit", cooldownMs);
    const [early] = select();
    expect(early?.route.id).toBe(open.id);
    const probe = early!.probe!;
    expect(router.peekAvailable("open", probe)).toBe(true);
    expect(select()).toEqual([]);
    router.releaseProbe("open", probe);
    expect(router.peekAvailable("open")).toBe(false);
    expect(select()[0]?.route.id).toBe(open.id);
    expect(router.peekAvailable("limited")).toBe(false);
  },
);

test.each(["auth_quarantine", "quota_quarantine"] as const)(
  "a delayed recovery cannot erase a newer %s",
  (track) => {
    let recovered!: CircuitTransition;
    let quarantined!: CircuitTransition;
    const original = new SmartRouter({
      onStateChange: (event) => {
        recovered = event;
      },
    });
    const moreRecent = new SmartRouter({
      onStateChange: (event) => {
        quarantined = event;
      },
    });
    original.markProbeRecovered("ch");
    recovered.issued_at_ms -= 1_000;
    moreRecent.recordCooldown("ch", track, 300_000);
    for (const events of [
      [recovered, quarantined],
      [quarantined, recovered],
    ]) {
      const node = new SmartRouter();
      for (const event of events) node.applyRemoteEvent(event);
      expect(node.peekAvailable("ch")).toBe(false);
      expect(node.snapshotChannelById("ch")?.cooldown_reason).toBe(track);
    }
  },
);
