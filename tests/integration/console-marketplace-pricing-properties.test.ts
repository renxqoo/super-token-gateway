import { expect, test } from "bun:test";
import {
  h,
  adminAccess,
  customerAccess,
  billingAccountId,
  channelId,
  supplierPriceId,
  registerSyncFixture,
} from "./console-sync-fixture.ts";

registerSyncFixture();

test.each(["EUR", "JPY"])(
  "symptom: marketplace omits the signed-in USD account override for a %s model",
  async (currency) => {
    const model = "market-account-exact-" + currency.toLowerCase();
    async function admin(status: number, method: string, path: string, body: object) {
      const result = await h.adminApi(method, "/admin/v1" + path, adminAccess, body);
      expect(result.status, JSON.stringify(result.data)).toBe(status);
      return result.data;
    }
    const template = (side: string, numerator: string, ccy: string) =>
      admin(201, "POST", "/pricing-templates", {
        name: model + "-" + side,
        side: "CUSTOMER",
        currency: ccy,
        rates: { input_tokens: { numerator, denominator: "1" } },
        ceilings: { input_tokens: "10000" },
      });
    const market = await template("market", "2", currency);
    const exact = await template("exact", "7", "USD");
    await admin(201, "POST", "/models", {
      name: model,
      display_name: model,
      operations: ["chat"],
      market_price_version_id: market.currentPriceVersionId,
    });
    await admin(201, "POST", "/routes", {
      model_name: model,
      channel_id: channelId,
      upstream_model: "gpt-4o",
      operation_allowlist: ["chat"],
      billing_template_id: market.id,
      cost_version_id: supplierPriceId,
    });
    const override = await admin(200, "PUT", "/pricing-overrides", {
      billing_account_id: billingAccountId,
      model_name: model,
      operation: "chat",
      override_kind: "EXACT_PRICE",
      billing_price_id: exact.currentPriceVersionId,
    });
    const key = await h.clientApi<{ key: string }>(
      "POST",
      "/api/v1/billing-accounts/" + billingAccountId + "/api-keys",
      customerAccess,
      { name: model },
    );
    expect(key.status).toBe(201);
    const response = await fetch(h.gatewayPublicUrl + "/v1/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer " + key.data.key, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 50,
      }),
    });
    expect(response.status, await response.text()).toBe(200);
    const request = response.headers.get("x-request-id");
    const [charge] =
      await h.gwDb`SELECT billing_price_id::text AS price, currency, customer_atoms::text AS amount FROM public.billing_charges WHERE request_id = ${request}::uuid`;
    expect(charge).toMatchObject({
      price: exact.currentPriceVersionId,
      currency: "USD",
      amount: "700",
    });
    const detail = await h.clientApi(
      "GET",
      "/api/v1/models/" + model + "?billing_account_id=" + billingAccountId,
      customerAccess,
    );
    const list = await h.clientApi<{ items: Array<{ name: string; pricing: unknown }> }>(
      "GET",
      "/api/v1/models?search=" + model + "&billing_account_id=" + billingAccountId,
      customerAccess,
    );
    expect(detail.status).toBe(200);
    expect(list.status).toBe(200);
    const expected = {
      currency: "USD",
      list_currency: currency,
      override_applied: { id: override.id },
      effective_rates: { input_tokens: { numerator: "7", denominator: "1" } },
    };
    expect(detail.data.pricing).toMatchObject(expected);
    expect(list.data.items.find((r) => r.name === model)?.pricing).toMatchObject(expected);
  },
);

test.each(["EUR", "JPY"])(
  "symptom: the portal promises a discount shadowed by an ineligible %s exact price",
  async (currency) => {
    const model = "market-ineligible-" + currency;
    const admin = async (status: number, method: string, path: string, body: object) => {
      const result = await h.adminApi(method, "/admin/v1" + path, adminAccess, body);
      expect(result.status, JSON.stringify(result.data)).toBe(status);
      return result.data;
    };
    const price = async (ccy: string) =>
      admin(201, "POST", "/pricing-templates", {
        name: model + "-" + ccy,
        currency: ccy,
        side: "CUSTOMER",
        rates: { input_tokens: { numerator: "10", denominator: "1" } },
        ceilings: { input_tokens: "10000" },
      });
    const base = await price("USD");
    const exact = await price(currency);
    await admin(201, "POST", "/models", {
      name: model,
      display_name: model,
      operations: ["chat"],
      market_price_version_id: base.currentPriceVersionId,
    });
    await admin(201, "POST", "/routes", {
      model_name: model,
      channel_id: channelId,
      upstream_model: "gpt-4o",
      operation_allowlist: ["chat"],
      billing_template_id: base.id,
      cost_version_id: supplierPriceId,
    });
    const multiplier = await admin(200, "PUT", "/pricing-overrides", {
      billing_account_id: billingAccountId,
      model_name: model,
      operation: "*",
      override_kind: "MULTIPLIER",
      multiplier_numerator: "1",
      multiplier_denominator: "2",
    });
    const key = await h.clientApi<{ key: string }>(
      "POST",
      "/api/v1/billing-accounts/" + billingAccountId + "/api-keys",
      customerAccess,
      { name: model },
    );
    expect(key.status).toBe(201);
    for (const shadowed of [false, true]) {
      if (shadowed)
        await admin(200, "PUT", "/pricing-overrides", {
          billing_account_id: billingAccountId,
          model_name: model,
          operation: "chat",
          override_kind: "EXACT_PRICE",
          billing_price_id: exact.currentPriceVersionId,
        });
      const response = await fetch(h.gatewayPublicUrl + "/v1/chat/completions", {
        method: "POST",
        headers: { authorization: "Bearer " + key.data.key, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "hi" }],
          max_tokens: 50,
        }),
      });
      expect(response.status, await response.text()).toBe(200);
      const [charge] =
        await h.gwDb`SELECT customer_atoms::text AS amount FROM public.billing_charges WHERE request_id = ${response.headers.get("x-request-id")}::uuid`;
      expect(charge?.amount).toBe(shadowed ? "1000" : "500");
      const detail = await h.clientApi(
        "GET",
        "/api/v1/models/" + model + "?billing_account_id=" + billingAccountId,
        customerAccess,
      );
      expect(detail.status).toBe(200);
      expect(detail.data.pricing).toMatchObject({
        effective_rates: { input_tokens: { numerator: shadowed ? "10" : "5", denominator: "1" } },
        override_applied: shadowed ? null : { id: multiplier.id },
      });
    }
  },
);
