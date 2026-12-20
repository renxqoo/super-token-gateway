import { expect, test } from "bun:test";
import { dimensions } from "@gateway/ai/values";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const fixedFee = {
  basis: "REQUEST_COMPLETION" as const,
  rates: { requests: { numerator: "7", denominator: "1" } },
  ceilings: { requests: "1" },
};

test("symptom: an expired FX version hides a lower-priority route with an active rate", async () => {
  const primary = fakeUpstream("expired-fx-primary");
  const secondary = fakeUpstream("active-fx-secondary");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  const boundaries = [
    "2024-01-01T00:00:00.000Z",
    "2024-02-01T00:00:00.000Z",
    "2024-03-01T00:00:00.000Z",
  ];
  try {
    await runtime.start();
    const f = await setup(runtime, [primary, secondary], { priority: [20, 10] });
    const admin = async (method: string, path: string, body: object, status = 200) => {
      const result = await internalCall(runtime.internalApp, method, path, body);
      expect(result.status, JSON.stringify(result.data)).toBe(status);
      return result.data;
    };
    const pairs = ["NOK", "SEK"];
    const versionIds: string[] = [];
    for (const [i, currency] of pairs.entries()) {
      const price = await admin(
        "POST",
        "/internal/v1/prices",
        {
          side: "CUSTOMER",
          currency,
          rates: { input_tokens: { numerator: "6", denominator: "1" } },
          ceilings: { input_tokens: "100" },
        },
        201,
      );
      await admin("PUT", "/internal/v1/routes", {
        id: f.routes[i]!.id,
        model_name: f.model,
        channel_id: f.channels[i]!.id,
        upstream_model: "m",
        operation_allowlist: ["chat"],
        priority: i === 0 ? 20 : 10,
        billing_price_id: price.id,
        cost_version_id: f.supplierPrices[0]!.id,
      });
      const id = crypto.randomUUID();
      await admin(
        "POST",
        "/internal/v1/fx-rates",
        {
          id,
          base_currency: currency,
          quote_currency: "USD",
          rate_numerator: String(i + 1),
          rate_denominator: "3",
          effective_from: boundaries[i],
          effective_to: boundaries[i + 1],
        },
        201,
      );
      versionIds.push(id);
    }
    for (const [boundary, epoch] of boundaries.entries()) {
      for (const millis of [-1, 0, 1]) {
        const ratedAt = new Date(Date.parse(epoch) + millis).toISOString();
        const i = boundary - (millis < 0 ? 1 : 0);
        const available = i >= 0 && i < 2;
        const quote = await admin(
          "POST",
          "/internal/v1/pricing/simulate",
          {
            model: f.model,
            operation: "chat",
            currency: "USD",
            rated_at: ratedAt,
            usage: { input_tokens: "5", output_tokens: "1" },
          },
          available ? 200 : 422,
        );
        if (available) {
          expect(quote).toMatchObject({
            route_id: f.routes[i]!.id,
            rated_at: ratedAt,
            customer_snapshot: { fx_version_id: versionIds[i] },
            customer_breakdown: { total_atoms: String(10 * (i + 1)) },
          });
        }
      }
    }
    expect([primary.calls(), secondary.calls()]).toEqual([0, 0]);
  } finally {
    await runtime.close();
    await primary.server.stop(true);
    await secondary.server.stop(true);
  }
});

test.each([
  ["EUR", "JPY", false],
  ["CAD", "CHF", true],
] as const)(
  "symptom: an account modifier on a second route permits the wrong %s route",
  async (primaryCurrency, secondaryCurrency, stream) => {
    const primary = fakeUpstream("conditional-primary");
    const secondary = fakeUpstream("conditional-secondary");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    const admin = async (method: string, path: string, body: object, status = 200) => {
      const result = await internalCall(runtime.internalApp, method, path, body);
      expect(result.status, JSON.stringify(result.data)).toBe(status);
      return result.data;
    };
    try {
      await runtime.start();
      const f = await setup(runtime, [primary, secondary], { priority: [20, 10] });
      for (const [i, currency] of [primaryCurrency, secondaryCurrency].entries()) {
        const price = await admin(
          "POST",
          "/internal/v1/prices",
          {
            side: "CUSTOMER",
            currency,
            rates: { input_tokens: { numerator: "9", denominator: "1" } },
            ceilings: { input_tokens: "100" },
          },
          201,
        );
        await admin("PUT", "/internal/v1/routes", {
          id: f.routes[i]!.id,
          model_name: f.model,
          channel_id: f.channels[i]!.id,
          upstream_model: "m",
          operation_allowlist: ["chat"],
          priority: i === 0 ? 20 : 10,
          billing_price_id: price.id,
          cost_version_id: f.supplierPrices[0]!.id,
        });
      }
      const modifier = await admin("PUT", "/internal/v1/pricing-modifiers", {
        layer: "COMMERCIAL",
        kind: "EXACT_RATE_CARD",
        stacking: "EXCLUSIVE",
        priority: 1,
        match: {
          side: "CUSTOMER",
          model: f.model,
          operation: "chat",
          billing_account_id: f.billingAccountId,
          channel_id: f.channels[1]!.id,
        },
        rate_card_price_version_id: f.customer.id,
      });
      const control = await admin("PUT", "/internal/v1/billing-accounts", {
        name: `${f.model}-control`,
        currency: "USD",
      });
      const controlKey = await admin("PUT", "/internal/v1/api-keys", {
        billing_account_id: control.id,
        name: "control",
      });
      const quote = {
        model: f.model,
        operation: "chat",
        currency: "USD",
        usage: { input_tokens: "10", output_tokens: "5" },
        billing_account_id: f.billingAccountId,
      };
      const selectedRoute = f.routes[1]!.id;
      for (const route_id of [selectedRoute, undefined]) {
        expect(
          await admin("POST", "/internal/v1/pricing/simulate", { ...quote, route_id }),
        ).toMatchObject({
          route_id: selectedRoute,
          customer_snapshot: {
            rate_card_id: f.customer.id,
            applied_modifiers: [{ id: modifier.id }],
          },
          customer_breakdown: { total_atoms: "15" },
          supplier_breakdown: { total_atoms: "15" },
        });
      }
      await admin(
        "POST",
        "/internal/v1/pricing/simulate",
        { ...quote, route_id: f.routes[0]!.id },
        422,
      );
      await admin(
        "POST",
        "/internal/v1/pricing/simulate",
        { ...quote, billing_account_id: control.id },
        422,
      );
      const request = (key: string, path: string, body?: object) =>
        runtime.fetchPublic(
          new Request(`http://gateway.local${path}`, {
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
          }),
        );
      const path = `/v1/models/${f.model}/endpoints`;
      const endpoints = await request(f.key, path);
      expect(endpoints.status).toBe(200);
      expect(
        (await endpoints.json()).data.endpoints.map(
          ({ route_id }: { route_id: string }) => route_id,
        ),
      ).toEqual([selectedRoute]);
      expect((await request(String(controlKey.key), path)).status).toBe(404);
      const reply = await request(f.key, "/v1/chat/completions", {
        model: f.model,
        stream,
        messages: [{ role: "user", content: "Hi" }],
        max_tokens: 20,
        provider: { allow_fallbacks: false },
      });
      expect(reply.status, await reply.text()).toBe(200);
      const charge = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/requests/${reply.headers.get("x-request-id")}`,
      );
      expect(charge.data).toMatchObject({
        hold: { state: "SETTLED" },
        charge: { customerAtoms: "15", supplierCostAtoms: "15" },
      });
      expect([primary.calls(), secondary.calls()]).toEqual([0, 1]);
    } finally {
      await runtime.close();
      await primary.server.stop(true);
      await secondary.server.stop(true);
    }
  },
);

test.each([
  ["EUR", false, 3, 2],
  ["JPY", true, 5, 7],
] as const)(
  "symptom: a base %s tariff hides a route with an account-specific USD price",
  async (baseCurrency, stream, inputRate, outputRate) => {
    const upstream = fakeUpstream("account-price-currency");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const price = (input: number, output: number) => ({
        rates: {
          input_tokens: { numerator: String(input), denominator: "1" },
          output_tokens: { numerator: String(output), denominator: "1" },
        },
        ceilings: { input_tokens: "100", output_tokens: "100" },
      });
      const fixture = await setup(runtime, [upstream], {
        prices: { customer: price(inputRate, outputRate), supplier: price(1, 1) },
      });
      const admin = async (method: string, path: string, body: object, status = 200) => {
        const result = await internalCall(runtime.internalApp, method, path, body);
        expect(result.status, JSON.stringify(result.data)).toBe(status);
        return result.data;
      };
      const base = await admin(
        "POST",
        "/internal/v1/prices",
        {
          ...price(11, 13),
          side: "CUSTOMER",
          currency: baseCurrency,
        },
        201,
      );
      const routeId = fixture.routes[0]!.id;
      await admin("PUT", "/internal/v1/routes", {
        id: routeId,
        model_name: fixture.model,
        channel_id: fixture.channels[0]!.id,
        upstream_model: "m",
        operation_allowlist: ["chat"],
        billing_price_id: base.id,
        cost_version_id: fixture.supplierPrices[0]!.id,
      });
      const control = await admin("PUT", "/internal/v1/billing-accounts", {
        name: `${fixture.model}-control`,
        currency: "USD",
      });
      const controlKey = await admin("PUT", "/internal/v1/api-keys", {
        billing_account_id: control.id,
        name: "control",
      });
      const override = await admin("PUT", "/internal/v1/pricing-overrides", {
        billing_account_id: fixture.billingAccountId,
        model_name: fixture.model,
        operation: "chat",
        override_kind: "EXACT_PRICE",
        billing_price_id: fixture.customer.id,
      });
      const quoteInput = {
        model: fixture.model,
        operation: "chat",
        currency: "USD",
        usage: { input_tokens: "10", output_tokens: "5" },
      };
      const expected = String(10 * inputRate + 5 * outputRate);
      for (const [route_id, billing_account_id] of [
        [routeId, fixture.billingAccountId],
        [undefined, fixture.billingAccountId],
        [undefined, fixture.billingAccountId.toUpperCase()],
      ] as const) {
        const quote = await admin("POST", "/internal/v1/pricing/simulate", {
          ...quoteInput,
          billing_account_id,
          route_id,
        });
        expect(quote).toMatchObject({
          route_id: routeId,
          customer_snapshot: { currency: "USD", rate_card_id: fixture.customer.id },
          customer_breakdown: { total_atoms: expected },
          supplier_breakdown: { total_atoms: "15" },
        });
      }
      await admin(
        "POST",
        "/internal/v1/pricing/simulate",
        {
          ...quoteInput,
          billing_account_id: control.id,
        },
        422,
      );

      const publicRequest = (key: string, path: string, body?: object) =>
        runtime.fetchPublic(
          new Request(`http://gateway.local${path}`, {
            headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
            ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
          }),
        );
      const accountCases = [
        { key: fixture.key, eligible: true },
        { key: String(controlKey.key), eligible: false },
      ];
      for (const { key, eligible } of stream ? accountCases.toReversed() : accountCases) {
        const list = await publicRequest(key, "/v1/models");
        expect(list.status).toBe(200);
        expect(
          (await list.json()).data.some(({ id }: { id: string }) => id === fixture.model),
        ).toBe(eligible);
        for (const suffix of ["", "/endpoints"]) {
          const detail = await publicRequest(key, `/v1/models/${fixture.model}${suffix}`);
          expect(detail.status).toBe(eligible ? 200 : 404);
          await detail.text();
        }
        const response = await publicRequest(key, "/v1/chat/completions", {
          model: fixture.model,
          stream,
          messages: [{ role: "user", content: "Hi" }],
          max_tokens: 20,
        });
        const body = await response.text();
        expect(response.status, body).toBe(eligible ? 200 : 503);
        if (!eligible) {
          expect(JSON.parse(body).error.code).toBe("fx_rate_unavailable");
          continue;
        }
        const { data } = await internalCall(
          runtime.internalApp,
          "GET",
          `/internal/v1/requests/${response.headers.get("x-request-id")}`,
        );
        expect(data).toMatchObject({
          hold: { state: "SETTLED" },
          charge: {
            customerAtoms: expected,
            supplierCostAtoms: "15",
            pricingOverrideId: override.id,
          },
        });
      }
      expect(upstream.calls()).toBe(1);
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test.each(["customer", "supplier"] as const)(
  "symptom: pricing simulation mishandles a fixed %s fee when usage is omitted",
  async (fixedSide) => {
    const upstream = fakeUpstream("mixed-basis-pricing");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const tokens = {
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          output_tokens: { numerator: "1", denominator: "1" },
        },
        ceilings: { input_tokens: "100", output_tokens: "100" },
      };
      const fixture = await setup(runtime, [upstream], {
        prices: {
          customer: fixedSide === "customer" ? fixedFee : tokens,
          supplier: fixedSide === "supplier" ? fixedFee : tokens,
        },
      });
      const quote = { model: fixture.model, operation: "chat", currency: "USD" };
      const simulate = (input: object) =>
        internalCall(runtime.internalApp, "POST", "/internal/v1/pricing/simulate", {
          ...quote,
          ...input,
        });
      const estimate = await simulate({});
      expect(estimate.status).toBe(200);
      expect(estimate.data[`${fixedSide}_breakdown`]).toMatchObject({ total_atoms: "7" });
      const meteredSide = fixedSide === "customer" ? "supplier" : "customer";
      expect(estimate.data[`${meteredSide}_breakdown`]).toBeUndefined();
      expect(estimate.data.margin).toBeUndefined();

      for (const input of [0, 1, 5, 100]) {
        for (const output of [0, 3, 5, 7, 100]) {
          const metered = 2 * input + output;
          const measured = await simulate({
            usage: { input_tokens: String(input), output_tokens: String(output) },
          });
          expect(measured.status).toBe(200);
          expect(measured.data[`${fixedSide}_breakdown`]).toMatchObject({ total_atoms: "7" });
          expect(measured.data[`${meteredSide}_breakdown`]).toMatchObject({
            total_atoms: String(metered),
          });
          expect(measured.data.margin).toMatchObject({
            gross_margin_atoms: String(fixedSide === "customer" ? 7 - metered : metered - 7),
          });
        }
      }
      for (const count of ["0", "3", "100"]) {
        for (const dimension of ["input_tokens", "output_tokens"]) {
          expect((await simulate({ usage: { [dimension]: count } })).status).toBe(400);
        }
      }
      expect(upstream.calls()).toBe(0);
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test("symptom: fixed-fee pricing simulation accepts invalid usage evidence", async () => {
  const upstream = fakeUpstream("fixed-basis-usage-validation");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const fixture = await setup(runtime, [upstream], {
      prices: { customer: fixedFee, supplier: fixedFee },
    });
    const simulate = (usage: Record<string, string>) =>
      internalCall(runtime.internalApp, "POST", "/internal/v1/pricing/simulate", {
        model: fixture.model,
        operation: "chat",
        currency: "USD",
        usage,
      });
    const assertQuote = async (usage: Record<string, string>, valid: boolean) => {
      const response = await simulate(usage);
      expect(response.status).toBe(valid ? 200 : 400);
      if (valid) {
        expect(response.data.customer_breakdown).toMatchObject({ total_atoms: "7" });
        expect(response.data.supplier_breakdown).toMatchObject({ total_atoms: "7" });
      } else {
        expect(response.data.error).toMatchObject({ code: "validation_error" });
      }
    };
    for (const dimension of [...dimensions, "reasoning_tokens"]) {
      const duration = dimension === "audio_seconds" || dimension === "video_seconds";
      for (const count of ["0", "1", "9007199254740993", "9".repeat(38)]) {
        if (dimension === "cache_write_12h_tokens") {
          await assertQuote({ cache_write_12h_tokens: count }, false);
          await assertQuote({ cache_write_tokens: count, cache_write_12h_tokens: count }, true);
        } else {
          await assertQuote({ [dimension]: count }, true);
        }
        await assertQuote({ [dimension]: `${count}.5` }, duration);
      }
      await assertQuote({ [dimension]: "1".repeat(39) }, false);
      if (duration) {
        await assertQuote({ [dimension]: "0." + "1".repeat(18) }, true);
        await assertQuote({ [dimension]: "0." + "1".repeat(19) }, false);
      }
    }
    await assertQuote(
      { cache_write_tokens: "5", cache_write_1h_tokens: "2", cache_write_12h_tokens: "3" },
      false,
    );
    for (const total of [1n, 3n, 9007199254740993n]) {
      const short = total === 1n ? 0n : 1n;
      for (const change of [-1n, 0n, 1n]) {
        const count = String(total + change);
        await assertQuote({ output_tokens: String(total), reasoning_tokens: count }, change <= 0n);
        for (const ttl of [
          "cache_write_5m_tokens",
          "cache_write_1h_tokens",
          "cache_write_12h_tokens",
        ]) {
          await assertQuote({ cache_write_tokens: String(total), [ttl]: count }, change <= 0n);
        }
        await assertQuote(
          {
            cache_write_tokens: String(total),
            cache_write_5m_tokens: String(short),
            cache_write_1h_tokens: String(total - short + change),
          },
          change === 0n,
        );
      }
    }
    expect(upstream.calls()).toBe(0);
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("symptom: character-only simulation cannot quote a character price beside a metered supplier price", async () => {
  const upstream = fakeUpstream("mixed-character-basis-pricing");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const fixture = await setup(runtime, [upstream], {
      operation: "speech",
      prices: {
        customer: {
          basis: "INPUT_CHARACTERS",
          rates: { characters: { numerator: "3", denominator: "1" } },
          ceilings: { characters: "100" },
        },
        supplier: {
          rates: { audio_seconds: { numerator: "4", denominator: "1" } },
          ceilings: { audio_seconds: "10" },
        },
      },
    });
    for (const [input, count, duration, supplierCost] of [
      ["A", 1, "0.125", "1"],
      ["abcdefgh", 8, "2", "8"],
      ["界😀a", 3, "2.001", "9"],
      ["e\u0301📖", 3, "10", "40"],
    ] as const) {
      const amount = String(count * 3);
      const quote = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/pricing/simulate",
        {
          model: fixture.model,
          operation: "speech",
          currency: "USD",
          input_characters: String(count),
        },
      );
      expect(quote.status).toBe(200);
      expect(quote.data.customer_breakdown).toMatchObject({ total_atoms: amount });
      expect(quote.data.customer_reservation).toMatchObject({ amount_atoms: amount });
      expect(quote.data.supplier_breakdown).toBeUndefined();
      expect(quote.data.margin).toBeUndefined();
      upstream.set({
        streamFrames:
          'data: {"type":"speech.audio.delta","audio":"YWJj"}\n\n' +
          `data: {"usage":{"audio_seconds":${duration}}}\n\n` +
          'event: speech.audio.done\ndata: {"type":"speech.audio.done"}\n\n',
      });
      const response = await fixture.speech(input);
      expect(response.status).toBe(200);
      const wire = await response.text();
      expect(wire).toContain("speech.audio.done");
      const billing = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/requests/" + response.headers.get("x-request-id"),
      );
      expect(billing.status).toBe(200);
      expect(billing.data).toMatchObject({
        hold: { state: "SETTLED" },
        charge: { customerAtoms: amount, supplierCostAtoms: supplierCost },
      });
    }
    const incomplete = await internalCall(
      runtime.internalApp,
      "POST",
      "/internal/v1/pricing/simulate",
      {
        model: fixture.model,
        operation: "speech",
        currency: "USD",
        usage: { input_tokens: "5" },
      },
    );
    expect(incomplete.status).toBe(400);
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("symptom: an explicit mixed-case customer group gets a different quote than its account", async () => {
  const upstream = fakeUpstream("group-case");
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const f = await setup(runtime, [upstream], {
      prices: { customer: fixedFee, supplier: fixedFee },
    });
    const groups = ["Gold", "gold", "GOLD"];
    for (const [index, group] of groups.entries()) {
      const modifier = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/pricing-modifiers",
        {
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 1,
          match: { side: "CUSTOMER", model: f.model, customer_group_id: group },
          multiplier_numerator: String(index + 2),
          multiplier_denominator: "1",
        },
      );
      expect(modifier.status, JSON.stringify(modifier.data)).toBe(200);
    }
    for (const [index, group] of groups.entries()) {
      const account = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/billing-accounts",
        {
          name: f.model + "-" + group,
          currency: "USD",
          customer_group_id: group,
        },
      );
      expect(account.status, JSON.stringify(account.data)).toBe(200);
      for (const explicit of [false, true]) {
        const result = await internalCall(
          runtime.internalApp,
          "POST",
          "/internal/v1/pricing/simulate",
          {
            model: f.model,
            operation: "chat",
            currency: "USD",
            billing_account_id: account.data.id,
            ...(explicit ? { customer_group_id: group } : {}),
          },
        );
        expect(result.status, JSON.stringify(result.data)).toBe(200);
        expect(result.data.customer_breakdown).toMatchObject({
          total_atoms: String(7 * (index + 2)),
        });
        expect(result.data.supplier_breakdown).toMatchObject({ total_atoms: "7" });
      }
    }
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test.each([
  "billing_account_id",
  "channel_id",
  "upstream_account_id",
  "customer_group_id",
] as const)(
  "symptom: supplier modifier matched on %s is lost in the frozen invoice or simulation",
  async (field) => {
    const upstream = fakeUpstream("supplier-scope");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const f = await setup(runtime, [upstream], {
        prices: { customer: fixedFee, supplier: fixedFee },
      });
      const group = "Paid-Team";
      const update = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/billing-accounts",
        { id: f.billingAccountId, name: f.model, currency: "USD", customer_group_id: group },
      );
      expect(update.status, JSON.stringify(update.data)).toBe(200);
      const scope = {
        billing_account_id: f.billingAccountId,
        channel_id: String(f.channels[0]!.id),
        upstream_account_id: String(f.channels[0]!.account_id),
        customer_group_id: group,
      };
      const modifier = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/pricing-modifiers",
        {
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 1,
          match: {
            side: "SUPPLIER",
            model: f.model,
            [field]: field === "customer_group_id" ? group : scope[field].toUpperCase(),
          },
          multiplier_numerator: "3",
          multiplier_denominator: "1",
        },
      );
      expect(modifier.status, JSON.stringify(modifier.data)).toBe(200);
      const response = await f.chat();
      expect(response.status, await response.text()).toBe(200);
      const [charge] =
        await db`SELECT customer_atoms::text, supplier_cost_atoms::text FROM public.billing_charges WHERE request_id=${response.headers.get("x-request-id")}::uuid`;
      expect(charge).toMatchObject({ customer_atoms: "7", supplier_cost_atoms: "21" });
      const quote = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/pricing/simulate",
        {
          model: f.model,
          operation: "chat",
          currency: "USD",
          billing_account_id: f.billingAccountId,
        },
      );
      expect(quote.status).toBe(200);
      expect(quote.data.supplier_breakdown).toMatchObject({ total_atoms: "21" });
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);
