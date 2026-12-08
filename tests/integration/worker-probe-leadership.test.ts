import { expect, test } from "bun:test";
import { createWorkerRunner } from "@gateway/worker";
import { createIntelligentRoutingFixture, waitUntil } from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("probe_leadership");

test.each(["scheduled", "once"] as const)(
  "symptom: a %s probe continues after its Worker advisory-lock session is gone",
  async (mode) => {
    const leaseKey = 81442597;
    const started = Promise.withResolvers<AbortSignal>();
    const cancelTest = new AbortController();
    let cancelled = false;
    const original = createWorkerRunner({
      db: fx.db,
      leaseKey,
      sweepIntervalMs: 20,
      probeIntervalMs: 20,
      async probeChannels(signal) {
        started.resolve(signal);
        await new Promise<void>((resolve) =>
          AbortSignal.any([signal, cancelTest.signal]).addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        cancelled = signal.aborted;
        return 0;
      },
    });
    const replacement = createWorkerRunner({ db: fx.db, leaseKey });
    let tick: ReturnType<typeof original.runOnce> | undefined;
    try {
      if (mode === "scheduled") await original.start();
      else tick = original.runOnce(false);
      const signal = await started.promise;
      expect(signal.aborted).toBe(false);
      const [lock] = await fx.db`SELECT pid FROM pg_locks WHERE locktype = 'advisory'
      AND objsubid = 1 AND classid = 0 AND objid = ${leaseKey} AND granted`;
      expect(lock?.pid).toBeGreaterThan(0);
      const [row] = await fx.db`SELECT pg_terminate_backend(${lock!.pid}::integer) AS stopped`;
      expect(row?.stopped).toBe(true);
      await waitUntil(() => cancelled, 1500);
      expect(signal.aborted).toBe(true);
    } finally {
      cancelTest.abort();
      await Promise.all([original.stop(), replacement.stop(), tick]);
    }
  },
);
