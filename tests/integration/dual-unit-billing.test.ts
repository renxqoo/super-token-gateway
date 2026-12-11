import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

test("points accounts charge anchor-derived prices unless an explicit points card applies, and unit-scoped modifiers stay in their unit", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      await request.text();
      return Response.json({
        id: "chatcmpl-dual-unit",
        object: "chat.completion",
        model: "dual-unit",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 13, completion_tokens: 5 },
      });
    },
  });
  const runtime = createGatewayRuntime({ config: makeConfig(), db });
  const call = async (method: string, path: string, body?: unknown, status = 200) => {
    const result = await internalCall(runtime.internalApp, method, path, body);
    expect(result.status, `${method} ${path} ${JSON.stringify(result.data)}`).toBe(status);
    return result.data;
  };
  const accountBody = { name: "Points customer", currency: "POINTS" };
  const fund = { external_ref: "customer-balance", amount_atoms: "10000000000000000000" };
  try {
    await runtime.start();
    const points = await call("PUT", "/internal/v1/billing-accounts", accountBody);
    const fiat = await call("PUT", "/internal/v1/billing-accounts", {
      name: "Yuan customer",
      currency: "CNY",
    });
    await call(
      "PUT",
      "/internal/v1/billing-accounts",
      {
        ...accountBody,
        id: points.id,
        currency: "CNY",
      },
      409,
    );
    const pointsWallet = `/internal/v1/wallets/${points.id}/credits`;
    const fiatWallet = `/internal/v1/wallets/${fiat.id}/credits`;
    await call("POST", pointsWallet, { ...fund, currency: "CNY" }, 400);
    await call("POST", fiatWallet, { ...fund, currency: "POINTS" }, 400);
    const paidPoints = {
      ...fund,
      external_ref: `points-order:${crypto.randomUUID()}`,
      currency: "POINTS",
    };
    for (const expiresAt of ["2020-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z"]) {
      expect(
        await call("POST", pointsWallet, { ...paidPoints, expires_at: expiresAt }, 400),
      ).toMatchObject({ error: { code: "invalid_billing_unit" } });
    }
    await call("POST", pointsWallet, paidPoints);
    expect((await call("POST", pointsWallet, paidPoints)).replayed).toBe(true);
    await call("POST", fiatWallet, { ...fund, currency: "CNY" });
    const pointsKey = await call("PUT", "/internal/v1/api-keys", { billing_account_id: points.id });
    const fiatKey = await call("PUT", "/internal/v1/api-keys", { billing_account_id: fiat.id });

    const supplier = await call("PUT", "/internal/v1/upstream-accounts", {
      name: "Dual unit supplier",
    });
    const recharge = `/internal/v1/upstream-accounts/${supplier.id}/recharges`;
    await call("POST", recharge, { ...fund, currency: "POINTS" }, 400);
    await call("POST", recharge, { ...fund, currency: "USD" });
    const channel = await call("PUT", "/internal/v1/channels", {
      account_id: supplier.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: "Dual unit channel",
      base_url: upstream.url.origin,
      api_key: "sk-dual-unit",
    });
    await call("PUT", "/internal/v1/models", {
      name: "dual-unit",
      operations: ["chat"],
      max_output_tokens: 8,
    });
    const createPrice = (
      side: string,
      currency: string,
      input: string,
      output: string,
      status = 201,
    ) =>
      call(
        "POST",
        "/internal/v1/prices",
        {
          side,
          currency,
          rates: {
            input_tokens: { numerator: input, denominator: "1" },
            output_tokens: { numerator: output, denominator: "1" },
          },
          ceilings: { input_tokens: "512", output_tokens: "8" },
        },
        status,
      );
    await createPrice("SUPPLIER", "POINTS", "3", "7", 400);
    const anchorBody = {
      base_currency: "CNY",
      quote_currency: "POINTS",
      rate_numerator: "100",
      rate_denominator: "1",
      effective_from: "2020-01-01T00:00:00.000Z",
    };
    await call(
      "POST",
      "/internal/v1/fx-rates",
      { ...anchorBody, base_currency: "POINTS", quote_currency: "CNY" },
      400,
    );
    const anchor = await call("POST", "/internal/v1/fx-rates", anchorBody, 201);
    const pointPrice = await createPrice("CUSTOMER", "POINTS", "13", "17");
    const fiatPrice = await createPrice("CUSTOMER", "CNY", "5", "11");
    const cost = await createPrice("SUPPLIER", "USD", "3", "7");
    await call("PUT", "/internal/v1/routes", {
      model_name: "dual-unit",
      channel_id: channel.id,
      upstream_model: "dual-unit",
      operation_allowlist: ["chat"],
      billing_price_id: fiatPrice.id,
      cost_version_id: cost.id,
    });
    const quote = async () =>
      (
        await call("POST", "/internal/v1/pricing/point-quotes", {
          billing_account_id: points.id,
          models: ["dual-unit"],
        })
      ).items;

    async function invoke(key: unknown, attributes: Record<string, unknown> = {}) {
      if (typeof key !== "string") throw new Error("Expected an API key");
      const response = await runtime.publicApp.request("/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "dual-unit",
          messages: [{ role: "user", content: "hello" }],
          max_tokens: 8,
          ...attributes,
        }),
      });
      expect(response.status, await response.text()).toBe(200);
      return response.headers.get("x-request-id");
    }
    async function settle() {
      const requestIds = await Promise.all([invoke(pointsKey.key), invoke(fiatKey.key)]);
      return db<
        {
          id: string;
          currency: string;
          customer: string;
          supplier: string;
          fx: string | null;
          rate_card_id: string | null;
        }[]
      >`
        SELECT id, currency, customer_atoms::text AS customer, supplier_cost_atoms::text AS supplier,
          pricing_snapshot->'customer'->>'fx_version_id' AS fx,
          pricing_snapshot->'customer'->>'rate_card_id' AS rate_card_id
        FROM public.billing_charges WHERE request_id = ANY(${requestIds}::uuid[])
        ORDER BY currency
      `;
    }
    const charged = (bills: Awaited<ReturnType<typeof settle>>) =>
      bills.map(({ currency, customer, supplier, fx }) => ({ currency, customer, supplier, fx }));
    const pointsCard = (bills: Awaited<ReturnType<typeof settle>>) =>
      bills.find(({ currency }) => currency === "POINTS")?.rate_card_id;
    const rates = (input: string, output: string) => [
      {
        model: "dual-unit",
        operation: "chat",
        rates: {
          input_tokens: { numerator: input, denominator: "1" },
          output_tokens: { numerator: output, denominator: "1" },
        },
      },
    ];

    expect(await quote()).toEqual(rates("500", "1100"));
    const derived = await settle();
    expect(charged(derived)).toEqual([
      { currency: "CNY", customer: "120", supplier: "74", fx: null },
      { currency: "POINTS", customer: "12000", supplier: "74", fx: String(anchor.id) },
    ]);
    expect(pointsCard(derived)).toBe(String(fiatPrice.id));

    await call("PUT", "/internal/v1/pricing-modifiers", {
      layer: "PRODUCT",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 5,
      match: { side: "CUSTOMER", model: "dual-unit", currency: "CNY" },
      multiplier_numerator: "2",
      multiplier_denominator: "1",
    });
    expect(await quote()).toEqual(rates("500", "1100"));
    expect(charged(await settle()).map(({ customer }) => customer)).toEqual(["240", "12000"]);

    await call("PUT", "/internal/v1/pricing-modifiers", {
      layer: "PRODUCT",
      kind: "EXACT_RATE_CARD",
      stacking: "EXCLUSIVE",
      priority: 1,
      match: { side: "CUSTOMER", model: "dual-unit" },
      rate_card_price_version_id: pointPrice.id,
    });
    expect(await quote()).toEqual(rates("13", "17"));
    const bills = await settle();
    expect(charged(bills)).toEqual([
      { currency: "CNY", customer: "240", supplier: "74", fx: null },
      { currency: "POINTS", customer: "254", supplier: "74", fx: null },
    ]);
    expect(pointsCard(bills)).toBe(String(pointPrice.id));
    const refund = await call("POST", `/internal/v1/charges/${bills[1]!.id}/refunds`, {
      external_ref: "points-refund",
      amount_atoms: "254",
      reason: "Refund points charge",
    });
    expect(refund.refunded_atoms).toBe("254");
    const wallet = await call("GET", `/internal/v1/wallets/${points.id}?currency=POINTS`);
    expect(wallet.available_atoms).toBe("9999999999999976000");
    const adjustments = `/internal/v1/charges/${bills[1]!.id}/adjustments`;
    const supplemental = { reason: "Correct points billing", external_ref: "supplemental-points" };
    const tooMuch = await call(
      "POST",
      adjustments,
      {
        ...supplemental,
        delta_atoms: (BigInt(String(wallet.available_atoms)) + 1n).toString(),
      },
      409,
    );
    expect(tooMuch).toMatchObject({ error: { code: "insufficient_balance" } });
    expect(await call("GET", `/internal/v1/wallets/${points.id}?currency=POINTS`)).toEqual(wallet);
    expect(await call("POST", adjustments, { ...supplemental, delta_atoms: "10" })).toMatchObject({
      replayed: false,
      delta_atoms: "10",
    });
    expect(await call("POST", adjustments, { ...supplemental, delta_atoms: "10" })).toMatchObject({
      replayed: true,
      delta_atoms: "10",
    });
    expect(await call("GET", `/internal/v1/wallets/${points.id}?currency=POINTS`)).toMatchObject({
      available_atoms: "9999999999999975990",
      debt_atoms: "0",
    });
    expect((await runtime.ledger.auditConservation()).ok).toBe(true);

    const conditionalPrice = await call(
      "POST",
      "/internal/v1/prices",
      {
        side: "CUSTOMER",
        currency: "POINTS",
        rates: rates("13", "17")[0]!.rates,
        ceilings: { input_tokens: "512", output_tokens: "8" },
        pricing_spec: {
          matrix: [{ match: { reasoning_effort: "high" }, rates: rates("50", "17")[0]!.rates }],
        },
      },
      201,
    );
    await call("PUT", "/internal/v1/pricing-modifiers", {
      layer: "COMMERCIAL",
      kind: "EXACT_RATE_CARD",
      stacking: "EXCLUSIVE",
      priority: 0,
      match: { side: "CUSTOMER", model: "dual-unit", currency: "POINTS" },
      rate_card_price_version_id: conditionalPrice.id,
    });
    expect(await quote()).toEqual([]);
    for (const [reasoningEffort, expected] of [
      ["low", "254"],
      ["high", "735"],
    ] as const) {
      const id = await invoke(pointsKey.key, { reasoning_effort: reasoningEffort });
      const [bill] =
        await db`SELECT customer_atoms::text AS cost FROM public.billing_charges WHERE request_id = ${id}`;
      expect(bill?.cost, reasoningEffort).toBe(expected);
    }
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
});
