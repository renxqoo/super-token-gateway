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
