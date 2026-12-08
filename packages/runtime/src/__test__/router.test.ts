import { expect, spyOn, test } from "bun:test";
import {
  LocalRateLimiter,
  SmartRouter,
  type CircuitTransition,
  type RoutableCandidate,
} from "../router.ts";
import { ChannelLoadTracker } from "../local-rate-limiter.ts";

function makeCandidate(
  id: string,
  channelId: string,
  priority: number,
  weight = 1,
): RoutableCandidate {
  return {
    id,
    channel_id: channelId,
    account_id: `acct-${channelId}`,
    priority,
    weight,
    operations: ["chat"],
    enabled: true,
    channel_enabled: true,
    account_active: true,
  };
}

test.each([1, 2, 3, 7])(
  "late failures after the threshold of %i do not extend the current open circuit",
  (failureThreshold) => {
    const durations: number[] = [];
    const router = new SmartRouter({
      now: () => 100,
      failureThreshold,
      onStateChange: (event) => durations.push(event.open_duration_ms),
    });
    for (let i = 0; i < 2 * failureThreshold + 3; i++) router.recordFailure("burst", "retryable");
    expect(durations).toEqual([15_000]);
  },
);

test("symptom: an expired newer remote OPEN leaves the channel blocked by an older deadline", () => {
  let clock = 100_000;
  const wallClock = spyOn(Date, "now").mockImplementation(() => clock);
  try {
    const router = new SmartRouter({ now: () => clock });
    const older: CircuitTransition = {
      channel_id: "ch1",
      state: "OPEN",
      circuit_id: "older",
      issued_at_ms: clock,
      open_duration_ms: 60_000,
      cooldown_duration_ms: 0,
    };
    const newer: CircuitTransition = {
      ...older,
      circuit_id: "newer",
      issued_at_ms: clock + 1_000,
      open_duration_ms: 15_000,
    };

    router.applyRemoteEvent(older);
    expect(router.isAvailable("ch1")).toEqual({ available: false });
    clock += 20_000;
    router.applyRemoteEvent(newer);
    router.applyRemoteEvent(older);

    const probe = router.isAvailable("ch1").probe;
    expect(probe).toBeDefined();
    expect(router.isAvailable("ch1")).toEqual({ available: false });
    expect(router.recordSuccess("ch1", 10, router.beginAttempt("ch1", probe))).toBe(true);
    expect(router.isAvailable("ch1")).toEqual({ available: true });
  } finally {
    wallClock.mockRestore();
  }
});

test("symptom: a reordered remote CLOSE allows a stale attempt to reopen the channel", () => {
  const open: CircuitTransition = {
    channel_id: "ch1",
    state: "OPEN",
    circuit_id: "remote",
    issued_at_ms: Date.now(),
    open_duration_ms: 60_000,
    cooldown_duration_ms: 0,
  };
  const close = { ...open, state: "CLOSED", open_duration_ms: 0 } as const;
  for (const events of [
    [open, close],
    [close, open],
  ]) {
    const router = new SmartRouter({ failureThreshold: 1 });
    const stale = router.beginAttempt("ch1");
    for (const event of events) router.applyRemoteEvent(event);
    router.recordFailure("ch1", "retryable", undefined, undefined, stale);
    expect(router.isAvailable("ch1"), events[0]!.state).toEqual({ available: true });

    router.recordFailure("ch1", "retryable", undefined, undefined, router.beginAttempt("ch1"));
    expect(router.isAvailable("ch1")).toEqual({ available: false });
  }
});

test("SmartRouter enforces priority tiers, LEAST_LATENCY, ROUND_ROBIN, and WEIGHTED ordering", () => {
  let clock = 1000;
  const router = new SmartRouter({ now: () => clock, random: () => 0.9 });
  const c1 = makeCandidate("r1", "ch1", 10, 1);
  const c2 = makeCandidate("r2", "ch2", 10, 9);
  const c3 = makeCandidate("r3", "ch3", 5, 1);

  router.recordSuccess("ch1", 300);
  router.recordSuccess("ch2", 40);
  const least = router.selectCandidates("m1", [c1, c2, c3], "LEAST_LATENCY", "chat");
  expect(least.map((x) => x.route.channel_id)).toEqual(["ch2", "ch1", "ch3"]);

  const rr1 = router.selectCandidates("m1", [c1, c2, c3], "ROUND_ROBIN", "chat");
  const rr2 = router.selectCandidates("m1", [c1, c2, c3], "ROUND_ROBIN", "chat");
  expect(rr1[0]!.route.channel_id).not.toBe(rr2[0]!.route.channel_id);
  expect(rr1[2]!.route.channel_id).toBe("ch3");

  const weighted = router.selectCandidates("m1", [c1, c2, c3], "WEIGHTED", "chat");
  expect(weighted[0]!.route.channel_id).toBe("ch2");
  expect(weighted[2]!.route.channel_id).toBe("ch3");
});

test("SmartRouter trips OPEN after failure threshold, isolates 429 cooldown and auth_error, and recovers via single HALF_OPEN probe", () => {
  let clock = 1000;
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 3,
    baseOpenMs: 10_000,
  });
  const c1 = makeCandidate("r1", "ch1", 10, 1);
  const c2 = makeCandidate("r2", "ch2", 5, 1);

  router.recordFailure("ch1", "retryable");
  router.recordFailure("ch1", "retryable");
  expect(router.isAvailable("ch1")).toEqual({ available: true });
  router.recordFailure("ch1", "retryable");
  expect(router.isAvailable("ch1")).toEqual({ available: false });

  const duringOpen = router.selectCandidates("m1", [c1, c2], "WEIGHTED", "chat");
  expect(duringOpen.map((x) => x.route.channel_id)).toEqual(["ch2"]);

  clock += 10_001;
  const probe = router.isAvailable("ch1").probe;
  expect(probe).toBeDefined();
  expect(router.isAvailable("ch1")).toEqual({ available: false });

  router.recordSuccess("ch1", 50, router.beginAttempt("ch1", probe));
  expect(router.isAvailable("ch1")).toEqual({ available: true });

  router.recordFailure("ch1", "rate_limit", 5000);
  expect(router.isAvailable("ch1")).toEqual({ available: false });
  clock += 5001;
  expect(router.isAvailable("ch1")).toEqual({ available: true });

  router.recordFailure("ch1", "auth_error");
  expect(router.isAvailable("ch1")).toEqual({ available: false });
});

test("shadow scoring preserves live draws and the half-open probe while active factors stay within priority and protocol", () => {
  let clock = 1000;
  let draws = 0;
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 1,
    baseOpenMs: 5000,
    random: () => {
      draws++;
      return 0.7;
    },
  });
  const candidates = [
    { ...makeCandidate("native-a", "half-open", 10), same_protocol: true },
    { ...makeCandidate("native-b", "native-closed", 10), same_protocol: true },
    makeCandidate("converted", "cross", 10, 1000),
    { ...makeCandidate("backup", "low", 1, 1000), same_protocol: true },
  ];
  router.recordFailure("half-open", "retryable");
  clock += 5001;
  let comparisons = 0;
  const adaptive = {
    factors: (group: readonly RoutableCandidate[]) => {
      expect(group.map(({ id }) => id)).toEqual(["native-a", "native-b"]);
      return new Map([
        ["native-a", 1],
        ["native-b", 0.25],
      ]);
    },
    compare: () => {
      comparisons++;
    },
  };
  const preview = router.selectCandidates("chat", candidates, "WEIGHTED", "chat", {
    ...adaptive,
    mode: "observe",
  });
  expect(draws).toBe(2);
  expect(comparisons).toBe(1);
  expect(preview.map(({ route }) => route.id)).toEqual([
    "native-b",
    "native-a",
    "converted",
    "backup",
  ]);
  const token = preview[1]?.probe;
  expect(token).toBeDefined();
  expect(router.peekAvailable("half-open", token)).toBeTrue();
  expect(router.peekAvailable("half-open")).toBeFalse();
  router.releaseProbe("half-open", token!);

  const active = router.selectCandidates("chat", candidates, "WEIGHTED", "chat", {
    ...adaptive,
    mode: "active",
  });
  expect(active.map(({ route }) => route.id)).toEqual([
    "native-a",
    "native-b",
    "converted",
    "backup",
  ]);
  expect(draws).toBe(4);
  expect(comparisons).toBe(1);
});

test("shadow first-choice metrics use the live draw instead of an unrelated random sample", () => {
  const router = new SmartRouter({ random: () => 0.7 });
  const candidates = [makeCandidate("a", "ch-a", 10), makeCandidate("b", "ch-b", 10)];
  const compared: boolean[] = [];
  const random = spyOn(crypto, "getRandomValues").mockReturnValue(new Uint32Array([0]));
  try {
    const selected = router.selectCandidates("pilot", candidates, "WEIGHTED", "chat", {
      mode: "observe",
      factors: () =>
        new Map([
          ["a", 1],
          ["b", 0.25],
        ]),
      compare: (changed) => compared.push(changed),
    });
    expect(selected.map(({ route }) => route.id)).toEqual(["b", "a"]);
    expect(compared).toEqual([true]);
  } finally {
    random.mockRestore();
  }
});

test("single-candidate selection keeps the chosen half-open probe and releases the unused probes", () => {
  let clock = 0;
  let draws = 0;
  const router = new SmartRouter({
    failureThreshold: 1,
    baseOpenMs: 1000,
    now: () => clock,
    random: () => {
      draws++;
      return 0;
    },
  });
  const candidates = [
    makeCandidate("lower", "lower", 1, 100),
    makeCandidate("top-a", "top-a", 2),
    makeCandidate("top-b", "top-b", 2),
  ];
  for (const candidate of candidates) router.recordFailure(candidate.channel_id, "retryable");
  clock = 1001;
  const selected = router.selectCandidates("m", candidates, "WEIGHTED", "chat", undefined, {
    firstCandidateOnly: true,
  });
  expect(selected.map(({ route }) => route.id)).toEqual(["top-a"]);
  expect(draws).toBe(1);
  expect(router.snapshotChannelById("top-a")?.probe_in_flight).toBe(true);
  expect(router.peekAvailable("top-a", selected[0]?.probe)).toBe(true);
  expect(router.peekAvailable("top-b")).toBe(true);
  expect(router.peekAvailable("lower")).toBe(true);
});

test("a fractional weight boundary keeps the same first choice in preview and single-candidate selection", () => {
  const router = new SmartRouter({ random: () => 0.5 });
  const candidates = [
    makeCandidate("a", "a", 1, 0.1),
    makeCandidate("b", "b", 1, 0.2),
    makeCandidate("c", "c", 1, 0.3),
  ];
  const comparisons: boolean[] = [];
  const adaptive = {
    mode: "observe" as const,
    factors: () =>
      new Map([
        ["a", 1],
        ["b", 1],
        ["c", 1],
      ]),
    compare: (changed: boolean) => comparisons.push(changed),
  };
  const full = router.selectCandidates("m", candidates, "WEIGHTED", "chat", adaptive);
  const single = router.selectCandidates("m", candidates, "WEIGHTED", "chat", adaptive, {
    firstCandidateOnly: true,
  });
  expect(full[0]?.route.id).toBe("c");
  expect(single.map(({ route }) => route.id)).toEqual(["c"]);
  expect(comparisons).toEqual([false, false]);
});

test.each([1, 37, 10_000])(
  "late completions cannot release a successor after a %i ms probe lease",
  (probeTimeoutMs) => {
    let clock = 1000;
    const events: CircuitTransition[] = [];
    const router = new SmartRouter({
      now: () => clock,
      failureThreshold: 2,
      baseOpenMs: 5_000,
      probeTimeoutMs,
      onStateChange: (event) => events.push(event),
    });

    const prior = router.beginAttempt("ch1");
    router.recordFailure("ch1", "retryable");
    router.recordFailure("ch1", "retryable");
    router.recordSuccess("ch1", 50, prior);
    expect(router.isAvailable("ch1")).toEqual({ available: false });

    clock += 5_001;
    const first = router.isAvailable("ch1").probe!;
    const firstAttempt = router.beginAttempt("ch1", first);
    expect(router.isAvailable("ch1")).toEqual({ available: false });

    clock += probeTimeoutMs + 1;
    const successor = router.isAvailable("ch1").probe;
    expect(successor).toBeDefined();
    expect(successor).not.toBe(first);
    router.releaseProbe("ch1", first);
    router.recordSuccess("ch1", 50, firstAttempt);
    expect(router.isAvailable("ch1")).toEqual({ available: false });
    expect(router.peekAvailable("ch1", successor)).toBe(true);

    router.applyRemoteEvent({ ...events[0]!, state: "CLOSED", open_duration_ms: 0 });
    expect(router.snapshot().find((c) => c.channel_id === "ch1")).toMatchObject({
      state: "CLOSED",
      backoff_level: 0,
      probe_in_flight: false,
      consecutive_failures: 0,
    });
  },
);

test.each([3, 4, 8])(
  "a burst of %i local connection failures only cools the observing node",
  (burst) => {
    let clock = 10;
    const peer = new SmartRouter({ now: () => clock });
    const local = new SmartRouter({
      now: () => clock,
      onStateChange: (event) => peer.applyRemoteEvent(event),
    });
    for (let i = 0; i < burst; i++)
      local.recordDialFailure("channel", local.beginAttempt("channel"));
    expect(local.peekAvailable("channel")).toBe(false);
    expect(peer.peekAvailable("channel")).toBe(true);
    clock += 251;
    expect(local.peekAvailable("channel")).toBe(true);
  },
);

test("symptom: reordered circuit events make peers disagree or reopen a completed probe", () => {
  const at = Date.now();
  const event: CircuitTransition = {
    channel_id: "channel",
    state: "OPEN",
    circuit_id: "a",
    issued_at_ms: at,
    open_duration_ms: 15_000,
    cooldown_duration_ms: 0,
  };
  const parallel = { ...event, circuit_id: "b" };
  const done: CircuitTransition = { ...parallel, state: "CLOSED", open_duration_ms: 0 };
  const first = new SmartRouter();
  const second = new SmartRouter();
  [event, parallel, done].forEach((item) => first.applyRemoteEvent(item));
  [parallel, event, done].forEach((item) => second.applyRemoteEvent(item));
  expect(first.peekAvailable("channel")).toBe(true);
  expect(second.peekAvailable("channel")).toBe(true);

  const late = new SmartRouter();
  [done, parallel].forEach((item) => late.applyRemoteEvent(item));
  expect(late.peekAvailable("channel")).toBe(true);
});

test("symptom: a completed newer circuit delivered before an older open leaves the channel unavailable", () => {
  const at = Date.now();
  const older: CircuitTransition = {
    channel_id: "channel",
    state: "OPEN",
    circuit_id: "older",
    issued_at_ms: at,
    open_duration_ms: 15_000,
    cooldown_duration_ms: 0,
  };
  const newer = { ...older, circuit_id: "newer", issued_at_ms: at + 1 };
  const newerClosed: CircuitTransition = {
    ...newer,
    state: "CLOSED",
    issued_at_ms: at + 2,
    open_duration_ms: 0,
  };
  const router = new SmartRouter();
  [newerClosed, older, newer].forEach((event) => router.applyRemoteEvent(event));
  expect(router.peekAvailable("channel")).toBe(true);
});

test("LocalRateLimiter enforces RPM, TPM, and active concurrency accurately", () => {
  let clock = 0;
  const limiter = new LocalRateLimiter(() => clock);
  const p1 = limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 60);
  expect(p1.ok).toBe(true);
  expect(limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 10)).toEqual({
    ok: false,
    reason: "concurrency",
  });
  if (p1.ok) p1.release();

  expect(limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 50)).toEqual({
    ok: false,
    reason: "tpm",
  });
  const p2 = limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 40);
  expect(p2.ok).toBe(true);
  if (p2.ok) p2.release();

  expect(limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 0)).toEqual({
    ok: false,
    reason: "rpm",
  });
  clock += 60_001;
  const p3 = limiter.acquire("proj:1", { rpm: 2, tpm: 100, concurrency: 1 }, 10);
  expect(p3.ok).toBe(true);
  if (p3.ok) p3.release();
});

test("SmartRouter prefers same-protocol routes within the same priority tier while preserving cross-protocol fallback", () => {
  const router = new SmartRouter({ random: () => 0.9 });
  const crossHighPriority: RoutableCandidate = {
    ...makeCandidate("r-hi", "ch-hi", 20, 1),
    same_protocol: false,
  };
  const crossSameTier: RoutableCandidate = {
    ...makeCandidate("r-cross", "ch-cross", 10, 100),
    same_protocol: false,
  };
  const nativeSameTier: RoutableCandidate = {
    ...makeCandidate("r-native", "ch-native", 10, 1),
    same_protocol: true,
  };

  const selected = router.selectCandidates(
    "m-proto",
    [crossSameTier, nativeSameTier],
    "WEIGHTED",
    "chat",
  );
  expect(selected.map((x) => x.route.channel_id)).toEqual(["ch-native", "ch-cross"]);

  const withHigherPriority = router.selectCandidates(
    "m-proto",
    [crossSameTier, nativeSameTier, crossHighPriority],
    "WEIGHTED",
    "chat",
  );
  expect(withHigherPriority.map((x) => x.route.channel_id)).toEqual([
    "ch-hi",
    "ch-native",
    "ch-cross",
  ]);
});

test("SmartRouter peekAvailable reflects live OPEN, cooldown, and HALF_OPEN ownership without mutating probe state", () => {
  let clock = 1000;
  const router = new SmartRouter({
    now: () => clock,
    failureThreshold: 2,
    baseOpenMs: 5_000,
    probeTimeoutMs: 10_000,
  });

  expect(router.peekAvailable("ch-new")).toBe(true);
  router.recordFailure("ch-1", "retryable");
  expect(router.peekAvailable("ch-1")).toBe(true);
  router.recordFailure("ch-1", "retryable");
  expect(router.peekAvailable("ch-1")).toBe(false);

  clock += 5_001;
  expect(router.peekAvailable("ch-1")).toBe(true);
  expect(router.snapshot().find((s) => s.channel_id === "ch-1")?.state).toBe("OPEN");
  const probe = router.isAvailable("ch-1").probe;
  expect(probe).toBeDefined();
  expect(router.peekAvailable("ch-1")).toBe(false);
  expect(router.peekAvailable("ch-1", probe)).toBe(true);

  router.recordFailure("ch-1", "rate_limit", 4_000, undefined, router.beginAttempt("ch-1", probe));
  expect(router.peekAvailable("ch-1")).toBe(false);
  expect(router.peekAvailable("ch-1", probe)).toBe(false);
  clock += 4_001;
  expect(router.peekAvailable("ch-1")).toBe(true);
  expect(router.peekAvailable("ch-1", probe)).toBe(false);
});

test.each([1, 3, 17])(
  "local admission windows reset at sixty seconds independently for keys first used %i ms apart",
  (offset) => {
    let now = 491;
    const firstStart = now;
    const limiter = new LocalRateLimiter(() => now);
    const limits = { rpm: 1, tpm: 5, concurrency: 1 };
    const take = (key: string) => {
      const permit = limiter.acquire(key, limits, 5);
      if (!permit.ok) throw new Error(key + " should have a full request and token allowance");
      permit.release();
    };
    take("first");
    now += offset;
    take("second");
    now = firstStart + 59_999;
    expect(limiter.acquire("first", limits, 0)).toEqual({ ok: false, reason: "rpm" });
    now++;
    take("first");
    expect(limiter.acquire("second", limits, 0)).toEqual({ ok: false, reason: "rpm" });
    now += offset;
    take("second");
    expect(limiter.acquire("first", limits, 0)).toEqual({ ok: false, reason: "rpm" });
  },
);

test("local admission retains active permits across a window rollover and releases only the owning permit once", () => {
  let now = 300;
  const limiter = new LocalRateLimiter(() => now);
  const limits = { rpm: 2, tpm: 8, concurrency: 2 };
  const acquire = (tokens: number) => limiter.acquire("account", limits, tokens);
  const first = acquire(3);
  const retained = acquire(5);
  if (!first.ok || !retained.ok) throw new Error("Both initial permits should fit");
  first.release();
  now += 60_001;
  const next = acquire(8);
  if (!next.ok) throw new Error("A released slot should admit the new window's full allowance");
  first.release();
  expect(acquire(0)).toEqual({ ok: false, reason: "concurrency" });
  retained.release();
  expect(acquire(1)).toEqual({ ok: false, reason: "tpm" });
  const zero = acquire(0);
  if (!zero.ok) throw new Error("Refused requests should leave one request allowance available");
  zero.release();
  next.release();
  expect(acquire(0)).toEqual({ ok: false, reason: "rpm" });
});

test("SmartRouter tracks rolling latency and OpenRouter-direction throughput quantiles and penalizes P95 tail spikes in LEAST_LATENCY", () => {
  const router = new SmartRouter();
  for (let i = 1; i <= 10; i++) {
    router.recordThroughput("ch-a", i * 10, 1000);
  }
  const snapA = router.snapshotChannelById("ch-a")!;
  expect(snapA.tps_p50).toBe(55);
  expect(snapA.tps_p75).toBeCloseTo(32.5, 5);
  expect(snapA.tps_p90).toBeCloseTo(19, 5);
  expect(snapA.tps_p99).toBeCloseTo(10.9, 5);
  expect(snapA.tps_p50!).toBeGreaterThanOrEqual(snapA.tps_p75!);
  expect(snapA.tps_p75!).toBeGreaterThanOrEqual(snapA.tps_p90!);
  expect(snapA.tps_p90!).toBeGreaterThanOrEqual(snapA.tps_p99!);

  for (let i = 0; i < 18; i++) router.recordSuccess("ch-spiky", 20);
  router.recordSuccess("ch-spiky", 2400);
  router.recordSuccess("ch-spiky", 2600);
  for (let i = 0; i < 20; i++) router.recordSuccess("ch-steady", 80);

  const spikySnap = router.snapshotChannelById("ch-spiky")!;
  expect(spikySnap.latency_p50_ms).toBe(20);
  expect(spikySnap.latency_p95_ms!).toBeGreaterThan(2000);
  expect(spikySnap.latency_p99_ms!).toBeGreaterThanOrEqual(spikySnap.latency_p95_ms!);

  const selected = router.selectCandidates(
    "m-tail",
    [makeCandidate("r-spiky", "ch-spiky", 10, 1), makeCandidate("r-steady", "ch-steady", 10, 1)],
    "LEAST_LATENCY",
    "chat",
  );
  expect(selected.map((s) => s.route.channel_id)).toEqual(["ch-steady", "ch-spiky"]);
});

test("SmartRouter proactively sheds load from busy channels and demotes saturated peers before channel_saturated", () => {
  let draw = 0;
  const router = new SmartRouter({ random: () => draw });
  const cA = makeCandidate("r-a", "ch-a", 10, 10);
  const cB = makeCandidate("r-b", "ch-b", 10, 10);

  for (const strategy of ["WEIGHTED", "LEAST_LATENCY", "ROUND_ROBIN"] as const) {
    router.recordSuccess("ch-a", 10);
    router.recordSuccess("ch-b", 50);
    const ordered = router.selectCandidates("m-sat", [cA, cB], strategy, "chat", undefined, {
      channelLoad: (id) => (id === "ch-a" ? 1 : 0.2),
    });
    expect(
      ordered.map((x) => x.route.channel_id),
      strategy,
    ).toEqual(["ch-b", "ch-a"]);
  }

  let picksB = 0;
  for (let i = 0; i < 100; i++) {
    draw = (i + 0.5) / 100;
    const picked = router.selectCandidates("m-shed", [cA, cB], "WEIGHTED", "chat", undefined, {
      channelLoad: (id) => (id === "ch-a" ? 0.9 : 0.1),
    });
    if (picked[0]?.route.channel_id === "ch-b") picksB++;
  }
  expect(picksB).toBeGreaterThanOrEqual(85);
});

test("LocalRateLimiter.getLoad and ChannelLoadTracker reflect concurrency, RPM, TPM, and saturation hints", () => {
  let now = 1_000;
  const limiter = new LocalRateLimiter(() => now);
  const limits = { rpm: 10, tpm: 1_000, concurrency: 2 };
  const p1 = limiter.acquire("ch:1", limits, 600);
  if (!p1.ok) throw new Error("expected permit");
  const load1 = limiter.getLoad("ch:1", limits);
  expect(load1.active).toBe(1);
  expect(load1.concurrencyUtilization).toBe(0.5);
  expect(load1.rpmUtilization).toBe(0.1);
  expect(load1.tpmUtilization).toBe(0.6);
  expect(load1.pressure).toBe(0.6);
  p1.release();
  expect(limiter.getLoad("ch:1", limits).concurrencyUtilization).toBe(0);
  now += 60_001;
  expect(limiter.getLoad("ch:1", limits).pressure).toBe(0);

  const tracker = new ChannelLoadTracker(() => now);
  tracker.onPermitRegistered("ch:r");
  tracker.onGranted("ch:r", 800);
  expect(tracker.getLoad("ch:r", { rpm: 10, tpm: 1000, concurrency: 4 }).pressure).toBe(0.8);
  tracker.onDenied("ch:r", "concurrency");
  expect(tracker.getLoad("ch:r", { rpm: 10, tpm: 1000, concurrency: 4 }).pressure).toBe(1);
  tracker.onRelease("ch:r");
  expect(tracker.getLoad("ch:r", { rpm: 10, tpm: 1000, concurrency: 4 }).pressure).toBe(0.8);
});
