import { expect, test } from "bun:test";
import { SmartRouter, type CircuitTransition } from "../router.ts";

type Circuit = { id: string; openedAt: number; closedAt?: number };
type Delivery = { at: number; event: CircuitTransition };

function deliveries(circuits: Circuit[]): Delivery[] {
  return circuits.flatMap(({ id, openedAt, closedAt }) => [
    {
      at: openedAt,
      event: {
        channel_id: "channel",
        state: "OPEN",
        circuit_id: id,
        issued_at_ms: openedAt,
        open_duration_ms: 60_000,
        cooldown_duration_ms: 0,
      },
    },
    ...(closedAt === undefined
      ? []
      : [
          {
            at: closedAt,
            event: {
              channel_id: "channel",
              state: "CLOSED",
              circuit_id: id,
              issued_at_ms: closedAt,
              open_duration_ms: 0,
              cooldown_duration_ms: 0,
            } satisfies CircuitTransition,
          },
        ]),
  ]);
}

function availableAfter(events: CircuitTransition[]): boolean {
  const router = new SmartRouter();
  for (const event of events) router.applyRemoteEvent(event);
  return router.peekAvailable("channel");
}

function* permutations<T>(items: T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i++) {
    for (const rest of permutations([...items.slice(0, i), ...items.slice(i + 1)])) {
      yield [items[i]!, ...rest];
    }
  }
}

function circuitSets(base: number): Circuit[][] {
  const sets: Circuit[][] = [];
  const ids = ["a", "b", "c"];
  for (let count = 1; count <= ids.length; count++) {
    for (let mask = 0; mask < 4 ** count; mask++) {
      sets.push(
        ids.slice(0, count).map((id, i) => {
          const bits = (mask >> (2 * i)) & 3;
          const openedAt = base + (bits & 1);
          return { id, openedAt, ...(bits & 2 ? { closedAt: openedAt + 2 + i } : {}) };
        }),
      );
    }
  }
  return sets;
}

function describe(circuits: Circuit[], order: Delivery[], base: number) {
  const shape = circuits
    .map(
      ({ id, openedAt, closedAt }) =>
        `${id}@${openedAt - base}${closedAt === undefined ? "" : `-${closedAt - base}`}`,
    )
    .join(" ");
  return `${shape} delivered ${order.map(({ event }) => `${event.state}:${event.circuit_id}`).join(" ")}`;
}

test("property: every delivery order of the same circuit events converges to the issue-order state (exhaustive up to 3 circuits)", () => {
  const base = Date.now();
  let orders = 0;
  for (const circuits of circuitSets(base)) {
    const all = deliveries(circuits);
    const issued = [...all].sort(
      (x, y) => x.at - y.at || x.event.circuit_id!.localeCompare(y.event.circuit_id!),
    );
    const expected = availableAfter(issued.map(({ event }) => event));
    for (const order of permutations(all)) {
      orders++;
      if (availableAfter(order.map(({ event }) => event)) !== expected) {
        throw new Error(`expected available=${expected} for ${describe(circuits, order, base)}`);
      }
    }
  }
  expect(orders).toBe(9422);
});

test("property: the newest issued circuit decides availability when events arrive in issue order", () => {
  const base = Date.now();
  for (const circuits of circuitSets(base)) {
    const newest = [...circuits].sort(
      (x, y) => y.openedAt - x.openedAt || y.id.localeCompare(x.id),
    )[0]!;
    const issued = deliveries(circuits).sort(
      (x, y) => x.at - y.at || x.event.circuit_id!.localeCompare(y.event.circuit_id!),
    );
    expect(availableAfter(issued.map(({ event }) => event)), JSON.stringify(circuits)).toBe(
      newest.closedAt !== undefined,
    );
  }
});

test("symptom: a later short 429 reopens a channel before an earlier longer cooldown ends in some arrival order", () => {
  const limits = [1_000, 5_000, 60_000];
  const failures: string[] = [];
  for (const retryAfters of permutations(limits)) {
    for (const gap of [0, 1, 400]) {
      const label = `${retryAfters.join(",")} every ${gap} ms`;
      let clock = 1_000;
      const local = new SmartRouter({ now: () => clock });
      for (const retryAfter of retryAfters) {
        local.recordFailure("channel", "rate_limit", retryAfter);
        clock += gap;
      }
      const deadline = 1_000 + retryAfters.indexOf(60_000) * gap + 60_000;
      clock = deadline - 1;
      if (local.peekAvailable("channel")) failures.push(`${label} reopened early`);
      clock = deadline;
      if (!local.peekAvailable("channel")) failures.push(`${label} stayed closed`);
    }
  }
  expect(failures).toEqual([]);
});

test("symptom: credentials probe recovery after an expired auth_quarantine closes a later 5xx inference circuit", () => {
  for (const authMs of [5_000, 30_000, 60_000]) {
    let clock = 1_000;
    const emitted: CircuitTransition[] = [];
    const local = new SmartRouter({
      failureThreshold: 2,
      baseOpenMs: 60_000,
      authQuarantineMs: authMs,
      slowStartWindowMs: 30_000,
      now: () => clock,
      onStateChange: (event) => emitted.push(event),
    });
    const remote = new SmartRouter({
      failureThreshold: 2,
      baseOpenMs: 60_000,
      authQuarantineMs: authMs,
      slowStartWindowMs: 30_000,
      now: () => clock,
    });
    local.recordFailure("channel", "auth_error", authMs);
    for (const event of emitted.splice(0)) remote.applyRemoteEvent(event);
    expect(local.snapshotChannelById("channel")?.state).toBe("OPEN");

    clock += authMs + 1_000;
    const probe = local.isAvailable("channel");
    expect(probe.available).toBe(true);
    const attempt = local.beginAttempt("channel", probe.probe);
    local.recordSuccess("channel", 50, attempt);
    for (const event of emitted.splice(0)) remote.applyRemoteEvent(event);

    clock += 35_000;
    local.recordFailure("channel", "retryable");
    local.recordFailure("channel", "retryable");
    for (const event of emitted.splice(0)) remote.applyRemoteEvent(event);
    expect(local.snapshotChannelById("channel")?.state).toBe("OPEN");
    expect(remote.snapshotChannelById("channel")?.state).toBe("OPEN");

    local.markProbeRecovered("channel", "credentials");
    const recoveryEvents = emitted.splice(0);
    for (const event of recoveryEvents) remote.applyRemoteEvent(event);

    expect(local.snapshotChannelById("channel")?.state).toBe("OPEN");
    expect(remote.snapshotChannelById("channel")?.state).toBe("OPEN");
    expect(recoveryEvents.every((event) => event.circuit_id === null)).toBe(true);
  }
});

test("property: every arrival permutation of auth quarantine, credentials recovery, and 5xx inference circuit preserves circuit isolation", () => {
  const base = Date.now();
  const events: CircuitTransition[] = [
    {
      channel_id: "channel",
      state: "OPEN",
      circuit_id: "c-auth",
      issued_at_ms: base,
      open_duration_ms: 60_000,
      cooldown_duration_ms: 0,
      track: "auth_quarantine",
    },
    {
      channel_id: "channel",
      state: "CLOSED",
      circuit_id: "c-auth",
      issued_at_ms: base + 10,
      open_duration_ms: 0,
      cooldown_duration_ms: 0,
      track: "auth_recovered",
    },
    {
      channel_id: "channel",
      state: "OPEN",
      circuit_id: "c-5xx",
      issued_at_ms: base + 20,
      open_duration_ms: 60_000,
      cooldown_duration_ms: 0,
      track: "circuit",
    },
  ];
  for (const order of permutations(events)) {
    const router = new SmartRouter();
    for (const event of order) router.applyRemoteEvent(event);
    const snap = router.snapshotChannelById("channel")!;
    expect(snap.state, order.map((e) => `${e.track}:${e.circuit_id}`).join(" -> ")).toBe("OPEN");
    expect(snap.cooldown_reason).toBeNull();
  }

  const authPair = events.slice(0, 2);
  for (const order of permutations(authPair)) {
    const router = new SmartRouter();
    for (const event of order) router.applyRemoteEvent(event);
    const snap = router.snapshotChannelById("channel")!;
    expect(snap.state, order.map((e) => `${e.track}:${e.circuit_id}`).join(" -> ")).toBe("CLOSED");
    expect(snap.cooldown_reason).toBeNull();
  }

  const withQuota: CircuitTransition[] = [
    ...events,
    {
      channel_id: "channel",
      state: "HALF_OPEN",
      circuit_id: null,
      issued_at_ms: base + 15,
      open_duration_ms: 0,
      cooldown_duration_ms: 60_000,
      track: "quota_quarantine",
    },
  ];
  for (const order of permutations(withQuota)) {
    const router = new SmartRouter();
    for (const event of order) router.applyRemoteEvent(event);
    const snap = router.snapshotChannelById("channel")!;
    expect(snap.state, order.map((e) => `${e.track}:${e.circuit_id}`).join(" -> ")).toBe("OPEN");
    expect(snap.cooldown_reason).toBe("quota_quarantine");
  }
});

test("property: rapid same-millisecond local circuit open/close/reopen cycles stay causally consistent on remote peers", () => {
  let clock = 1_000;
  const emitted: CircuitTransition[] = [];
  const local = new SmartRouter({
    failureThreshold: 1,
    baseOpenMs: 5_000,
    slowStartWindowMs: 5_000,
    now: () => clock,
    onStateChange: (event) => emitted.push(event),
  });
  const remote = new SmartRouter({
    failureThreshold: 1,
    baseOpenMs: 5_000,
    slowStartWindowMs: 5_000,
    now: () => clock,
  });

  for (let cycle = 0; cycle < 100; cycle++) {
    local.recordFailure("channel", cycle % 2 === 0 ? "auth_error" : "retryable", 5_000);
    for (const event of emitted.splice(0)) remote.applyRemoteEvent(event);
    expect(local.snapshotChannelById("channel")?.state, `open cycle=${cycle}`).toBe("OPEN");
    expect(remote.snapshotChannelById("channel")?.state, `remote open cycle=${cycle}`).toBe("OPEN");

    if (cycle % 3 === 0) {
      local.resetChannel("channel");
    } else if (cycle % 3 === 1) {
      local.markProbeRecovered("channel", "inference");
    } else {
      clock += 6_000;
      const probe = local.isAvailable("channel");
      const attempt = local.beginAttempt("channel", probe.probe);
      local.recordSuccess("channel", 20, attempt);
    }
    for (const event of emitted.splice(0)) remote.applyRemoteEvent(event);
    expect(remote.snapshotChannelById("channel")?.state, `close cycle=${cycle}`).toBe(
      local.snapshotChannelById("channel")?.state,
    );
    clock += 6_000;
  }
});
