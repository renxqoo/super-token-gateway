import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each([
  ["empty EOF", "", true, 2, true],
  ["heartbeat before EOF", ": heartbeat\n\n", true, 2, true],
  ["ambiguity not permitted", "", false, 2, false],
  ["attempt limit reached", "", true, 1, false],
  [
    "text already started",
    'data: {"choices":[{"index":0,"delta":{"content":"primary answer"}}]}\n\n',
    true,
    2,
    false,
  ],
] as const)(
  "property: a native stream with %s observes its failover and funding boundary",
  async (scenario, streamFrames, retryOnAmbiguous, maxAttempts, expectSwitch) => {
    const primary = fakeUpstream("silent-primary", { streamFrames });
    const backup = fakeUpstream("funded-backup");
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: false }),
      db,
    });
    try {
      await runtime.start();
      const ctx = await setup(runtime, [primary, backup], {
        priority: [10, 0],
        maxAttempts,
        retryOnAmbiguous,
      });
      const response = await ctx.chat(true);
      const wire = await response.text();
      expect(primary.calls()).toBe(1);
      expect(backup.calls(), scenario).toBe(expectSwitch ? 1 : 0);
      if (expectSwitch) {
        expect(response.status).toBe(200);
        expect(wire).toContain('"content":"funded-backup"');
        expect(wire.trimEnd()).toEndWith("data: [DONE]");
        expect(await ctx.charges()).toEqual({ n: 1, u: 1, atoms: "15" });
        expect(await ctx.holdsByState()).toEqual({ SETTLED: 1 });
        const [hold] = await db<{ supplier_holds: { state: string; channel_id: string }[] }[]>`
          SELECT supplier_holds FROM public.billing_holds WHERE billing_account_id = ${ctx.billingAccountId}::uuid`;
        expect(
          hold?.supplier_holds.map(({ state, channel_id }) => ({ state, channel_id })),
        ).toEqual([
          { channel_id: String(ctx.channels[0]!.id), state: "UNKNOWN" },
          { channel_id: String(ctx.channels[1]!.id), state: "SETTLED" },
        ]);
      } else {
        if (scenario === "text already started") expect(wire).toContain("primary answer");
        expect(wire).not.toContain("data: [DONE]");
        expect(await ctx.charges()).toEqual({ n: 0, u: 0, atoms: "0" });
        expect(await ctx.holdsByState()).toEqual({ UNKNOWN: 1 });
        await ctx.resolveUnknownHolds();
      }
    } finally {
      backup.server.stop(true);
      primary.server.stop(true);
      await runtime.close();
    }
  },
);
