import { expect, test } from "bun:test";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test("symptom: price sort compares unconverted tariffs and selects the more expensive route", async () => {
  for (const rate of [1, 3, 5]) {
    for (const fields of [{ model: "test-chat:floor" }, { provider: { sort: "price" } }]) {
      const result = await invokeInference(jsonBody, {
        customerRates: { input_tokens: { numerator: "2", denominator: "1" } },
        backupCustomerPrice: {
          currency: "EUR",
          rates: { input_tokens: { numerator: "1", denominator: "1" } },
        },
        fxRateVersions: [
          {
            id: "eur-usd",
            base_currency: "EUR",
            quote_currency: "USD",
            rate_numerator: String(rate),
            rate_denominator: "1",
            effective_from: "2020-01-01T00:00:00.000Z",
            effective_to: null,
            source_digest: "fixture",
          },
        ],
        fields,
      });
      expect(result.status, result.wire).toBe(200);
      expect(result.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual([
        rate === 1 ? "backup-model" : "test-chat",
      ]);
      expect(result.finalized).toEqual(["SETTLED"]);
    }
  }
});

test("symptom: a future or expired FX rate prevents fallback to a funded model", async () => {
  const fallbackModel = "dollar-model";
  for (const [from, to, fallback] of [
    ["2000-01-01T00:00:00.000Z", null, false],
    ["2100-01-01T00:00:00.000Z", null, true],
    ["2000-01-01T00:00:00.000Z", "2000-01-02T00:00:00.000Z", true],
  ] as const) {
    const result = await invokeInference(jsonBody, {
      customerCurrency: "EUR",
      backupCustomerPrice: { currency: "USD" },
      fallbackUsesBackup: true,
      fallbackModel,
      fxRateVersions: [
        {
          id: "bounded-eur-usd",
          base_currency: "EUR",
          quote_currency: "USD",
          rate_numerator: "2",
          rate_denominator: "1",
          effective_from: from,
          effective_to: to,
          source_digest: "fixture",
        },
      ],
      fields: { models: [fallbackModel] },
    });
    expect(result.status, result.wire).toBe(200);
    expect(result.responseHeaders.get("x-gateway-routed-model")).toBe(
      fallback ? fallbackModel : null,
    );
    expect(result.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual([
      fallback ? "backup-model" : "test-chat",
    ]);
    expect(result.holds).toBe(1);
    expect(result.finalized).toEqual(["SETTLED"]);
  }
});

test("symptom: preferred latency selects an unquotable route and discards a quotable route when fallback is disabled", async () => {
  for (const active of [true, false]) {
    for (const latency of [undefined, 0.1, 1.5]) {
      const result = await invokeInference(jsonBody, {
        customerCurrency: "EUR",
        customerRates: { input_tokens: { numerator: "3", denominator: "1" } },
        backupCustomerPrice: {
          currency: "USD",
          rates: { input_tokens: { numerator: "1", denominator: "1" } },
        },
        channelLatencies: { "test-channel": 1, "backup-channel": 1000 },
        fxRateVersions: [
          {
            id: "bounded-eur-usd",
            base_currency: "EUR",
            quote_currency: "USD",
            rate_numerator: "2",
            rate_denominator: "1",
            effective_from: active ? "2000-01-01T00:00:00.000Z" : "2100-01-01T00:00:00.000Z",
            effective_to: null,
            source_digest: "fixture",
          },
        ],
        fields: {
          provider: {
            sort: "price",
            allow_fallbacks: false,
            ...(latency === undefined ? {} : { preferred_max_latency: latency }),
          },
        },
      });
      expect(result.status, `active=${active} latency=${latency}: ${result.wire}`).toBe(200);
      expect(result.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual([
        active && latency === 0.1 ? "test-chat" : "backup-model",
      ]);
      expect(result.holds).toBe(1);
      expect(result.finalized).toEqual(["SETTLED"]);
    }
  }
});

test("symptom: price sort ignores progressive rates and loses integer price differences beyond safe precision", async () => {
  for (const markup of [1n, 2n, 7n]) {
    const lower = { numerator: (2n ** 60n).toString(), denominator: "1" };
    const higher = { numerator: (2n ** 60n + markup).toString(), denominator: "1" };
    const fields = { provider: { sort: "price", allow_fallbacks: false } };
    const exact = await invokeInference(jsonBody, {
      customerRates: { input_tokens: higher },
      backupCustomerPrice: { rates: { input_tokens: lower } },
      fields,
    });
    expect(exact.status, exact.wire).toBe(200);
    expect(exact.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual(["backup-model"]);
    const progressive = await invokeInference(jsonBody, {
      customerRates: { input_tokens: higher },
      backupCustomerPrice: {
        rates: { input_tokens: higher },
        pricing_spec: { progressive: { input_tokens: [{ up_to: null, rate: lower }] } },
      },
      fields,
    });
    expect(progressive.status, progressive.wire).toBe(200);
    expect(progressive.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual([
      "backup-model",
    ]);
  }
});
