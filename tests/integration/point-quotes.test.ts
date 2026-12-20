import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { db, internalCall, makeConfig, registerGatewayFixture } from "./gateway-fixture.ts";

registerGatewayFixture();

test("symptom: point quotes omit context and image size tiers with effective customer rates", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db });
  const call = async (method: string, path: string, body: unknown) => {
    const result = await internalCall(runtime.internalApp, method, path, body);
    const status = path === "/internal/v1/prices" || path === "/internal/v1/fx-rates" ? 201 : 200;
    expect(result.status, `${method} ${path} ${JSON.stringify(result.data)}`).toBe(status);
    return result.data;
  };
  const rate = (numerator: string) => ({ numerator, denominator: "1" });
  const driver = ["input_tokens", "cached_input_tokens"];
  try {
    await runtime.start();
    const customer = await call("PUT", "/internal/v1/billing-accounts", {
      name: "Points quotes",
      currency: "POINTS",
    });
    const supplier = await call("PUT", "/internal/v1/upstream-accounts", {
      name: "Tier supplier",
    });
    const channel = await call("PUT", "/internal/v1/channels", {
      account_id: supplier.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: "Tier channel",
      base_url: "http://127.0.0.1:1",
      api_key: "sk-fixture",
    });
    await call("POST", "/internal/v1/fx-rates", {
      base_currency: "CNY",
      quote_currency: "POINTS",
      rate_numerator: "10",
      rate_denominator: "1",
      effective_from: "2020-01-01T00:00:00.000Z",
    });
    for (const operation of ["chat", "images"]) {
      const model = `tiered-${operation}`;
      const image = operation === "images";
      await call("PUT", "/internal/v1/models", {
        name: model,
        operations: [operation],
        max_output_tokens: 8,
      });
      const ceilings = image
        ? { images: "4" }
        : { input_tokens: "1024", cached_input_tokens: "1024", output_tokens: "8" };
      const rates = image
        ? { images: rate("2") }
        : { input_tokens: rate("5"), cached_input_tokens: rate("1"), output_tokens: rate("7") };
      const pricing_spec = image
        ? {
            matrix: [
              { match: { image_size_tier: "2K" }, rates: { images: rate("3") } },
              { match: { image_size_tier: "4K" }, rates: { images: rate("8") } },
            ],
          }
        : {
            cliff: {
              driver,
              tiers: [
                { min_driver: "0", rates: { input_tokens: rate("5") } },
                { min_driver: "513", rates: { input_tokens: rate("11") } },
              ],
            },
          };
      const price = await call("POST", "/internal/v1/prices", {
        side: "CUSTOMER",
        currency: "CNY",
        rates,
        ceilings,
        pricing_spec,
      });
      const cost = await call("POST", "/internal/v1/prices", {
        side: "SUPPLIER",
        currency: "USD",
        rates,
        ceilings,
      });
      await call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: model,
        operation_allowlist: [operation],
        billing_price_id: price.id,
        cost_version_id: cost.id,
      });
    }
    await call("PUT", "/internal/v1/pricing-modifiers", {
      layer: "COMMERCIAL",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 5,
      match: { side: "CUSTOMER", model: "tiered-images", billing_account_id: customer.id },
      multiplier_numerator: "1",
      multiplier_denominator: "2",
    });
    const quotes = async () =>
      (
        await call("POST", "/internal/v1/pricing/point-quotes", {
          models: ["tiered-chat", "tiered-images"],
          billing_account_id: customer.id,
        })
      ).items;
    const inherited = { cached_input_tokens: rate("10"), output_tokens: rate("70") };
    const chat = {
      model: "tiered-chat",
      operation: "chat",
      rates: {},
      tiered_rates: {
        kind: "context",
        driver,
        tiers: [
          { min_driver: "0", rates: { ...inherited, input_tokens: rate("50") } },
          { min_driver: "513", rates: { ...inherited, input_tokens: rate("110") } },
        ],
      },
    };
    expect(await quotes()).toEqual([
      chat,
      {
        model: "tiered-images",
        operation: "images",
        rates: {},
        tiered_rates: {
          kind: "image_size",
          tiers: [
            { size: "1K", rates: { images: rate("10") } },
            { size: "2K", rates: { images: rate("15") } },
            { size: "4K", rates: { images: rate("40") } },
          ],
        },
      },
    ]);
    await call("PUT", "/internal/v1/pricing-modifiers", {
      layer: "PRODUCT",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 9,
      match: { side: "CUSTOMER", model: "tiered-images", attrs: { quality: "hd" } },
      multiplier_numerator: "2",
      multiplier_denominator: "1",
    });
    expect(await quotes()).toEqual([chat]);
  } finally {
    await runtime.close();
  }
});
