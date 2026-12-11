import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_admission", true);

test.each([1, 2])(
  "symptom: an UNKNOWN request without a backup spends one of %i actual retries",
  async (limit) => {
    const primary = startMockUpstream("unknown", async () => {
      await Bun.sleep(400);
      return Response.json({});
    });
    const backup = startMockUpstream("available");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ maxAmbiguousRetriesPerMinute: limit }),
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { failureThreshold: 30 },
    });
    try {
      await runtime.start();
      const { channels, request } = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 10,
          retryPolicy: { first_content_timeout_ms: 120, retry_on_ambiguous: true },
        },
        { upstream: backup, cost: 20, retryPolicy: {} },
      ]);
      const backupId = channels[1]!;
      runtime.router.recordCooldown(backupId, "rate_limit", 30_000);
      for (let index = 0; index < limit; index++) {
        const response = await request({}, {});
        expect(response.status).toBe(504);
        await response.text();
      }
      expect(backup.calls()).toBe(0);
      runtime.router.clearCooldown(backupId, "rate_limit");
      for (let index = 0; index <= limit; index++) {
        const response = await request({}, {});
        expect(response.status, "eligible retry " + (index + 1)).toBe(index < limit ? 200 : 504);
        await response.text();
      }
      expect(primary.calls()).toBe(2 * limit + 1);
      expect(backup.calls()).toBe(limit);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each(["on_time", "late_granted", "late_denied"] as const)(
  "symptom: a late subsidy decision sends or retains budget after the deadline (%s)",
  async (timing) => {
    const primary = startMockUpstream("unavailable", () => Response.json({}, { status: 503 }));
    const backup = startMockUpstream("subsidized");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: crypto.randomUUID() }),
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { failureThreshold: 10 },
    });
    const reserve = runtime.cluster.consumeHourlySubsidyBudget.bind(runtime.cluster);
    let delayed = false;
    runtime.cluster.consumeHourlySubsidyBudget = async (...args) => {
      const result = await reserve(...args);
      if (delayed) {
        delayed = false;
        await Bun.sleep(400);
      }
      return result;
    };
    try {
      await runtime.start();
      const { model, request } = await seedRoutingProperty(
        runtime,
        [
          { upstream: primary, cost: 10, retryPolicy: {} },
          { upstream: backup, cost: 110, retryPolicy: { first_content_timeout_ms: 150 } },
        ],
        {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          first_content_target_ms: 1000,
          fallback_margin_policy: {
            default_mode: "budgeted_subsidy",
            max_loss_per_request_atoms: "10",
            max_loss_per_hour_atoms: "10",
          },
        },
      );
      if (timing === "late_denied") {
        expect((await reserve(`model:${model}:USD`, 10n, 10n)).allowed).toBe(true);
      }
      delayed = timing !== "on_time";
      const first = await request({}, {});
      expect(first.status).toBe(timing === "on_time" ? 200 : 504);
      await first.text();
      expect(backup.calls()).toBe(timing === "on_time" ? 1 : 0);
      const second = await request({}, {});
      expect(second.status).toBe(timing === "late_granted" ? 200 : 503);
      await second.text();
      expect(backup.calls()).toBe(timing === "late_denied" ? 0 : 1);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);
