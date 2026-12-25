import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CURRENCY_DECIMALS,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
} from "@gateway/kernel";
import { buildMarketplaceDisplayRates } from "../routes/client-marketplace.ts";

describe("buildMarketplaceDisplayRates formula and multi-currency regression", () => {
  test("symptom P2-7: CNY linear formula card without display_summary stays in CNY FORMULA mode and derives preview 1M token rates without leaking USD rates", () => {
    const result = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: {
            input_tokens: perMillionRateToAtomRational("0.50", "USD"),
            output_tokens: perMillionRateToAtomRational("2.00", "USD"),
          },
          pricing_spec: {},
        },
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: "expression",
              expr: "input_tokens / 1e6 * 2.0 + output_tokens / 1e6 * 8.0",
            },
          },
        },
      ],
      "CNY",
      [],
      DEFAULT_CURRENCY_DECIMALS,
    );

    expect(result).not.toBeNull();
    expect(result?.currency).toBe("CNY");
    expect(result?.source_currency).toBe("CNY");
    expect(result?.fx_applied).toBe(false);
    expect(result?.pricing_mode).toBe("FORMULA");
    expect(result?.rate_unit).toBe("per_1m_tokens");
    expect(result?.input).toBe("2");
    expect(result?.output).toBe("8");
  });

  test("symptom P2-7: non-linear cliff formula card without display_summary stays in FORMULA mode without guessing flat rates", () => {
    const result = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: "expression",
              expr: "if(input_tokens > 128000, input_tokens / 1e6 * 4.0, input_tokens / 1e6 * 2.0) + output_tokens / 1e6 * 8.0",
            },
          },
        },
      ],
      "CNY",
      [],
      DEFAULT_CURRENCY_DECIMALS,
    );

    expect(result?.pricing_mode).toBe("FORMULA");
    expect(result?.input).toBeUndefined();
    expect(result?.output).toBe("8");
    expect(result?.rate_unit).toBe("per_1m_tokens");
  });

  test("regression P0-1: CNY formula card with display_summary exposes exact prompt/completion rates and unit_label", () => {
    const result = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: "expression",
              expr: "input_tokens / 1e6 * 2.0 + output_tokens / 1e6 * 8.0",
              display_summary: {
                prompt: "2.0",
                completion: "8.0",
                unit_label: "1M tokens",
              },
            },
          },
        },
      ],
      "CNY",
      [],
      DEFAULT_CURRENCY_DECIMALS,
    );

    expect(result).toEqual({
      currency: "CNY",
      source_currency: "CNY",
      fx_applied: false,
      operation: "*",
      basis: "PROVIDER_USAGE",
      pricing_mode: "FORMULA",
      rate_unit: "per_1m_tokens",
      unit_label: "1M tokens",
      input: "2.0",
      output: "8.0",
    });
  });

  test("formula card display_summary converts accurately when FX is applied to another display currency", () => {
    const result = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: "expression",
              expr: "input_tokens / 1e6 * 7.25 + output_tokens / 1e6 * 14.5",
              display_summary: {
                prompt: "7.25",
                completion: "14.5",
                unit_label: "1M tokens",
              },
            },
          },
        },
      ],
      "USD",
      [
        {
          id: "fx-cny-usd",
          base_currency: "CNY",
          quote_currency: "USD",
          rate_numerator: "100",
          rate_denominator: "725",
          effective_from: "2026-01-01T00:00:00.000000Z",
          effective_to: null,
        },
      ],
      DEFAULT_CURRENCY_DECIMALS,
    );

    expect(result?.currency).toBe("USD");
    expect(result?.source_currency).toBe("CNY");
    expect(result?.fx_applied).toBe(true);
    expect(result?.pricing_mode).toBe("FORMULA");
    expect(result?.rate_unit).toBe("per_1m_tokens");
    expect(result?.input).toBe("1");
    expect(result?.output).toBe("2");
    expect(result?.unit_label).toBe("1M tokens");

    const derivedFx = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {},
          pricing_spec: {
            formula: {
              version: 1,
              mode: "expression",
              expr: "input_tokens / 1e6 * 7.25 + output_tokens / 1e6 * 14.5",
            },
          },
        },
      ],
      "USD",
      [
        {
          id: "fx-cny-usd",
          base_currency: "CNY",
          quote_currency: "USD",
          rate_numerator: "100",
          rate_denominator: "725",
          effective_from: "2026-01-01T00:00:00.000000Z",
          effective_to: null,
        },
      ],
      DEFAULT_CURRENCY_DECIMALS,
    );
    expect(derivedFx?.pricing_mode).toBe("FORMULA");
    expect(derivedFx?.rate_unit).toBe("per_1m_tokens");
    expect(derivedFx?.fx_applied).toBe(true);
    expect(derivedFx?.input).toBe("1");
    expect(derivedFx?.output).toBe("2");
  });

  test("standard card reports STANDARD pricing_mode with token rates", () => {
    const result = buildMarketplaceDisplayRates(
      [
        {
          operation: "*",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: {
            input_tokens: perMillionRateToAtomRational("0.50", "USD"),
            output_tokens: perMillionRateToAtomRational("2.00", "USD"),
          },
          pricing_spec: {},
        },
      ],
      "USD",
      [],
      DEFAULT_CURRENCY_DECIMALS,
    );

    expect(result?.pricing_mode).toBe("STANDARD");
    expect(result?.rate_unit).toBe("per_1m_tokens");
    expect(result?.input).toBe("0.5");
    expect(result?.output).toBe("2");

    const imageOnly = buildMarketplaceDisplayRates(
      [
        {
          operation: "images",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: {
            images: perUnitRateToAtomRational("0.04", "USD"),
          },
          pricing_spec: {},
        },
      ],
      "USD",
      [],
      DEFAULT_CURRENCY_DECIMALS,
    );
    expect(imageOnly?.pricing_mode).toBe("STANDARD");
    expect(imageOnly?.rate_unit).toBeUndefined();
    expect(imageOnly?.image).toBe("0.04");
  });
});
