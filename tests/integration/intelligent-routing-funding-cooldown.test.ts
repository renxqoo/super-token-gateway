import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_funding_scope");

test("symptom: an unfunded EUR quote on a shared channel takes a funded USD route offline", async () => {
  const upstream = startMockUpstream("shared-channel");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ minClampedOutputTokens: 0 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const seeded = await seedRoutingProperty(runtime, [
      { upstream, cost: 5, retryPolicy: {} },
      { upstream, cost: 5, retryPolicy: {} },
    ]);
    const channelId = seeded.channels[0]!;
    const [route] = await fx.db<{ billing_price_id: string; account_id: string }[]>`
      SELECT r.billing_price_id, c.account_id FROM public.routes r
      JOIN public.channels c ON c.id = r.channel_id
      WHERE r.channel_id = ${channelId}::uuid AND r.model_name = ${seeded.model}
    `;
    const admin = async (method: string, path: string, value: unknown) => {
      const result = await internalCall(runtime.internalApp, method, "/internal/v1" + path, value);
      expect(result.status, JSON.stringify(result.data)).toBe(path === "/prices" ? 201 : 200);
      return result.data;
    };
    const pricedModel = async (suffix: string, atoms: string, channel = channelId) => {
      const model = seeded.model + suffix;
      const price = await admin("POST", "/prices", {
        currency: "EUR",
        side: "SUPPLIER",
        ...flatFee(atoms),
      });
      await admin("PUT", "/models", {
        name: model,
        operations: ["chat"],
        routing_strategy: "WEIGHTED",
        max_output_tokens: 16,
      });
      await admin("PUT", "/routes", {
        model_name: model,
        channel_id: channel,
        upstream_model: "m",
        operation_allowlist: ["chat"],
        billing_price_id: route!.billing_price_id,
        cost_version_id: price.id,
        priority: 1,
      });
      return model;
    };
    const expensive = await pricedModel("-expensive-eur", "200000");
    const cheap = await pricedModel("-cheap-eur", "1");
    const sibling = await pricedModel("-sibling-eur", "200000", seeded.channels[1]!);
    const topUp = (
      currency: string,
      external_ref: string,
      amount_atoms: string,
      id = route!.account_id,
    ) =>
      admin("POST", "/upstream-accounts/" + id + "/recharges", {
        currency,
        external_ref,
        amount_atoms,
      });
    const call = (model: string) => seeded.request({ model }, {});
    const expectSuccess = async (model: string) => {
      const response = await call(model);
      expect(response.status, await response.text()).toBe(200);
    };
    const expectFundingFailure = async (model = expensive) => {
      const response = await call(model);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        error: { code: "supplier_insufficient_balance" },
      });
    };

    const fundingSummary = async () =>
      (
        await internalCall(
          runtime.internalApp,
          "GET",
          "/internal/v1/health/channels/summary?channel_id=" + channelId,
        )
      ).data.channels as { effective_status: string; supplier_funding_cooldowns: unknown[] }[];

    await topUp("EUR", "seed-eur", "1024");
    await expectSuccess(seeded.model);
    await expectFundingFailure();
    expect(upstream.calls()).toBe(1);
    const [initialSummary] = await fundingSummary();
    const [customer] = await fx.db<
      { id: string }[]
    >`SELECT id FROM public.billing_accounts WHERE name = ${seeded.model}`;
    const freeze = (frozen: boolean) =>
      admin("POST", "/wallets/" + customer!.id + "/freeze", {
        frozen,
        currency: "USD",
        reason: "verify wallet and funding admission order",
      });
    await freeze(true);
    const blockedWallet = await call(expensive);
    expect(blockedWallet.status, await blockedWallet.text()).toBe(403);
    await freeze(false);
    await expectSuccess(seeded.model);
    await expectSuccess(cheap);
    await topUp("USD", "extra-usd", "1000");
    await expectFundingFailure(sibling);
    expect(await fundingSummary()).toEqual([
      expect.objectContaining({
        effective_status: "HEALTHY",
        supplier_funding_cooldowns: [
          expect.objectContaining({ currency: "EUR", minimum_atoms: "200000" }),
        ],
      }),
    ]);
    await topUp("EUR", "seed-eur", "1024");
    await expectFundingFailure();
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual(
      initialSummary?.supplier_funding_cooldowns,
    );
    expect(upstream.calls()).toBe(3);
    await topUp("EUR", "fund-eur", "100000000", route!.account_id.toUpperCase());
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual([]);
    await runtime.healthCollector.flush();
    const events = await internalCall(
      runtime.internalApp,
      "GET",
      "/internal/v1/health/channels/events?channel_id=" + seeded.channels[1]!.toUpperCase(),
    );
    expect(events.status).toBe(200);
    expect(events.data.items).toContainEqual(
      expect.objectContaining({
        event_type: "FUNDING_COOLDOWN",
        channel_id: channelId,
        detail: expect.objectContaining({ currency: "EUR", rejected_atoms: "200000" }),
      }),
    );
    expect(events.data.items).toContainEqual(
      expect.objectContaining({
        event_type: "FUNDING_CLEARED",
        channel_id: null,
        detail: expect.objectContaining({ currency: "EUR" }),
      }),
    );
    await expectSuccess(expensive);
    expect(upstream.calls()).toBe(4);

    const afterLostEvent = await pricedModel("-no-broadcast", "100000000");
    await expectFundingFailure(afterLostEvent);
    expect(upstream.calls()).toBe(4);
    await runtime.ledger.rechargeSupplier({
      account_id: route!.account_id,
      currency: "EUR",
      external_ref: "fund-without-event",
      amount_atoms: "100000000000",
    });
    await expectSuccess(afterLostEvent);
    expect((await fundingSummary())[0]?.supplier_funding_cooldowns).toEqual([]);
    expect(upstream.calls()).toBe(5);
  } finally {
    await Promise.all([runtime.close(), upstream.stop()]);
  }
});
