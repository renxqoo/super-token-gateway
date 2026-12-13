import { expect, spyOn, test } from "bun:test";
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

test("SmartRouter keeps 429 rate-limit cooldown strictly independent from circuit OPEN state", () => {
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

  expect(router.peekAvailable("ch-a")).toBe(true);
  expect(events.at(-1)?.track).toBe("rate_limit");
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

test.each([
  { peers: ["peer-a", "peer-a"], opens: false },
  { peers: ["peer-a", "peer-b"], opens: true },
  { peers: ["peer-b", "peer-a", "peer-b", "peer-a"], opens: true },
])("property: peer breaker counts distinct channels among $peers", ({ peers, opens }) => {
  const router = new SmartRouter({
    failureThreshold: 10,
    errorRateThreshold: 0.9,
    peerRelativeMinSamples: 12,
    peerRelativeDelta: 0.15,
  });
  for (let i = 0; i < 12; i++) {
    router.recordSuccess("peer-a", 50);
    router.recordSuccess("peer-b", 50);
    if (i < 8) router.recordSuccess("primary", 50);
    else router.recordFailure("primary", "retryable");
  }
  expect(router.checkPeerRelativeBreaker("primary", peers)).toBe(opens);
  expect(router.snapshotChannelById("primary")?.state).toBe(opens ? "OPEN" : "CLOSED");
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
  source.recordCooldown("ch-quota", "quota_quarantine", 30_000);

  const coldNode = new SmartRouter({ now: () => clock });
  coldNode.applyActiveAnomalySnapshot(emitted);
  expect(coldNode.peekAvailable("ch-open")).toBe(false);
  expect(coldNode.peekAvailable("ch-quota")).toBe(false);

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

test("SmartRouter keeps 300s default auth quarantine unclamped and applies remote execution_probe_recovered across differing circuit IDs", () => {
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

test("symptom: all-open sends a request before the rate-limit cooldown ends", () => {
  let clock = 10_000;
  const router = new SmartRouter({ now: () => clock });
  const candidate = makeCandidate("route", "channel");
  const select = () =>
    router.selectCandidates("model", [candidate], "WEIGHTED", "chat", undefined, {
      allowAllOpenFailOpen: true,
    });
  router.recordFailure("channel", "rate_limit", 5_000);
  expect(select()).toEqual([]);
  clock += 5_000;
  expect(select().map((entry) => entry.route.id)).toEqual(["route"]);
});

test("an all-open dial probe remains blocked by a later quota rejection", () => {
  const router = new SmartRouter({ now: () => 10_000 });
  const candidate = makeCandidate("route", "channel");
  const select = () =>
    router.selectCandidates("model", [candidate], "WEIGHTED", "chat", undefined, {
      allowAllOpenFailOpen: true,
    });
  router.recordCooldown("channel", "dial_backoff", 30_000);
  const [entry] = select();
  expect(entry?.probe).toEqual(expect.any(Symbol));
  expect(router.peekAvailable("channel", entry!.probe)).toBe(true);
  expect(select()).toEqual([]);
  router.recordCooldown("channel", "quota_quarantine", 60_000);
  expect(router.peekAvailable("channel", entry!.probe)).toBe(false);
  router.releaseProbe("channel", entry!.probe!);
  expect(select()).toEqual([]);
});

test.each(["reset", "probe"] as const)(
  "symptom: same-millisecond health updates ignore the final %s",
  (last) => {
    const clock = spyOn(Date, "now").mockReturnValue(1_790_000_000_000);
    try {
      const events: CircuitTransition[] = [];
      const peer = new SmartRouter();
      const cold = new SmartRouter();
      const source = new SmartRouter({
        onStateChange(event) {
          events.push(event);
          peer.applyRemoteEvent(event);
        },
      });
      source.recordCooldown("ch", "quota_quarantine", 30_000);
      if (last === "reset") {
        source.markProbeRecovered("ch");
        source.resetChannel("ch");
      } else {
        source.resetChannel("ch");
        source.markProbeRecovered("ch");
      }
      cold.applyActiveAnomalySnapshot([...events].reverse());
      const expected = last === "reset" ? "CLOSED" : "SLOW_START";
      for (const router of [source, peer, cold])
        expect(router.snapshotChannelById("ch")?.state).toBe(expected);
    } finally {
      clock.mockRestore();
    }
  },
);

test("symptom: resetting locally lowers the clearance and replays an older quota quarantine", () => {
  const now = Date.now();
  const router = new SmartRouter();
  const base = {
    channel_id: "ch",
    circuit_id: null,
    open_duration_ms: 0,
    cooldown_duration_ms: 0,
  };
  router.applyRemoteEvent({
    ...base,
    track: "execution_probe_recovered",
    state: "CLOSED",
    issued_at_ms: now + 2000,
  });
  router.resetChannel("ch");
  router.applyRemoteEvent({
    ...base,
    track: "quota_quarantine",
    state: "HALF_OPEN",
    issued_at_ms: now + 1000,
    cooldown_duration_ms: 9000,
  });
  expect(router.peekAvailable("ch")).toBe(true);
});

test("symptom: eager backup probe claim starves recovering backup while primary is healthy — deferBackupProbes claims backup probe on demand", () => {
  let clock = 10_000;
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 1,
    baseOpenMs: 5_000,
    probeTimeoutMs: 10_000,
  });
  const primary = makeCandidate("r-primary", "ch-primary", 20, 100);
  const backup = makeCandidate("r-backup", "ch-backup", 10, 100);

  router.recordFailure("ch-backup", "retryable");
  expect(router.snapshotChannelById("ch-backup")?.state).toBe("OPEN");

  clock += 5_001;
  for (let i = 0; i < 20; i++) {
    const selected = router.selectCandidates(
      "m",
      [primary, backup],
      "WEIGHTED",
      "chat",
      undefined,
      {
        deferBackupProbes: true,
      },
    );
    expect(selected.map((item) => item.route.id)).toEqual(["r-primary", "r-backup"]);
    expect(selected[0]!.probe).toBeUndefined();
    expect(selected[1]!.probe).toBeUndefined();
    expect(router.snapshotChannelById("ch-backup")?.state).toBe("OPEN");
  }

  const soloSelect = router.selectCandidates("m", [backup], "WEIGHTED", "chat", undefined, {
    deferBackupProbes: true,
  });
  expect(soloSelect.length).toBe(1);
  expect(soloSelect[0]!.probe).toBeDefined();
  expect(router.snapshotChannelById("ch-backup")?.state).toBe("HALF_OPEN");
  expect(router.claimProbeIfNeeded("ch-backup")).toEqual({ available: false });
  router.releaseProbe("ch-backup", soloSelect[0]!.probe!);

  const claimed = router.claimProbeIfNeeded("ch-backup");
  expect(claimed.available).toBe(true);
  expect(claimed.probe).toBeDefined();
  expect(router.snapshotChannelById("ch-backup")?.state).toBe("HALF_OPEN");
  expect(router.claimProbeIfNeeded("ch-backup")).toEqual({ available: false });
  router.releaseProbe("ch-backup", claimed.probe!);

  const reclaimed = router.claimProbeIfNeeded("ch-backup");
  expect(reclaimed.available).toBe(true);
  expect(reclaimed.probe).toBeDefined();
});

test.each(["WEIGHTED", "ROUND_ROBIN", "LEAST_LATENCY"] as const)(
  "property: recovering routes keep native protocol preference in either input order under %s",
  (strategy) => {
    const native = { ...makeCandidate("native", "recovering"), same_protocol: true };
    const converted = { ...makeCandidate("converted", "recovering"), same_protocol: false };
    const healthy = makeCandidate("healthy", "healthy", 1);
    for (const routes of [
      [native, converted],
      [converted, native],
    ]) {
      let clock = 10_000;
      const router = new SmartRouter({ now: () => clock, failureThreshold: 1, baseOpenMs: 1_000 });
      router.recordFailure("recovering", "retryable");
      clock += 1_001;

      const select = () =>
        router.selectCandidates("model", [...routes, healthy], strategy, "chat", undefined, {
          deferBackupProbes: true,
        });
      const selected = select();
      expect(selected.map(({ route }) => route.id)).toEqual(["native", "converted", "healthy"]);
      expect(typeof selected[0]!.probe).toBe("symbol");
      expect(selected[1]!.probe).toBeUndefined();
      expect(select().map(({ route }) => route.id)).toEqual(["healthy"]);
      router.releaseProbe("recovering", selected[0]!.probe!);
      expect(select()[0]!.route.id).toBe("native");
    }
  },
);
