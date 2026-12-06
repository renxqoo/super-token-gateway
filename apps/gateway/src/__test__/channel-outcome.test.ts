import { expect, test } from "bun:test";
import { SmartRouter } from "@gateway/runtime";
import { openChannelOutcome } from "../inference/channel-outcome.ts";

function halfOpenChannel() {
  let now = 0;
  const router = new SmartRouter({ failureThreshold: 1, baseOpenMs: 1000, now: () => now });
  router.recordFailure("ch", "retryable");
  now = 1000;
  const { probe } = router.isAvailable("ch");
  const held = new Map([["ch", probe!]]);
  const routeProbes = {
    markProbeCompleted: (id: string) => void held.delete(id),
    releaseProbeFor(id: string) {
      const owned = held.get(id);
      if (owned && held.delete(id)) router.releaseProbe(id, owned);
    },
    takeProbe(id: string) {
      const owned = held.get(id);
      held.delete(id);
      return owned;
    },
  };
  const health = () => router.snapshot().find((entry) => entry.channel_id === "ch")!;
  const outcome = openChannelOutcome(router, routeProbes, "ch", probe);
  return { router, routeProbes, health, outcome };
}

test("a stream that holds the probe keeps it when the route set releases its pending probes", () => {
  const { routeProbes, health, outcome } = halfOpenChannel();
  const stream = outcome.holdChannel();
  expect(stream.probing).toBe(true);
  routeProbes.releaseProbeFor("ch");
  expect(health()).toMatchObject({ state: "HALF_OPEN", probe_in_flight: true });
  stream.succeed(20);
  expect(health()).toMatchObject({ state: "CLOSED", probe_in_flight: false });
  expect(stream.resolved).toBe(true);
});

test("a stream that ends without a verdict returns its probe so the next request can probe", () => {
  const { router, health, outcome } = halfOpenChannel();
  const stream = outcome.holdChannel();
  expect(router.peekAvailable("ch")).toBe(false);
  stream.release();
  expect(health()).toMatchObject({ state: "HALF_OPEN", probe_in_flight: false });
  expect(router.isAvailable("ch")).toEqual({ available: true, probe: expect.any(Symbol) });
});

test("ending a stream after its failure verdict keeps the reopened circuit closed to traffic", () => {
  const { router, health, outcome } = halfOpenChannel();
  const stream = outcome.holdChannel();
  stream.fail("retryable", undefined, 20);
  stream.release();
  expect(health()).toMatchObject({ state: "OPEN", probe_in_flight: false });
  expect(router.peekAvailable("ch")).toBe(false);
});

test("an unheld verdict completes the probe so later route cleanup cannot undo it", () => {
  const { routeProbes, health, outcome } = halfOpenChannel();
  outcome.channel.succeed(20);
  routeProbes.releaseProbeFor("ch");
  expect(health()).toMatchObject({ state: "CLOSED", probe_in_flight: false });

  const failed = halfOpenChannel();
  failed.outcome.channel.fail("rate_limit", 5000, 20);
  failed.routeProbes.releaseProbeFor("ch");
  expect(failed.health().cooldown_until_ms).toBe(6000);
});

test("an unheld release without a verdict frees the probe for the next request", () => {
  const { router, health, outcome } = halfOpenChannel();
  outcome.channel.release();
  expect(health()).toMatchObject({ state: "HALF_OPEN", probe_in_flight: false });
  expect(router.isAvailable("ch").probe).toEqual(expect.any(Symbol));
});

test("a channel without a probe reports a stream as not probing and still records its failure", () => {
  const router = new SmartRouter();
  const outcome = openChannelOutcome(
    router,
    { markProbeCompleted() {}, releaseProbeFor() {}, takeProbe: () => undefined },
    "ch",
    undefined,
  );
  const stream = outcome.holdChannel();
  expect(stream.probing).toBe(false);
  stream.fail("auth_error", undefined, 20);
  expect(router.snapshot().find((entry) => entry.channel_id === "ch")?.state).toBe("OPEN");
});
