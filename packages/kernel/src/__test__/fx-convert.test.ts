import { describe, expect, test } from "bun:test";
import {
  atomRationalToDisplayRateString,
  convertAtomsByActiveFx,
  convertLegacyRatesToPriceVersionPayload,
  convertSignedAtomsByActiveFx,
  extractLegacyRatesFromPriceVersion,
  resolveFxRateFromRows,
  type ActiveFxRateEntry,
} from "../index.ts";

const FX_ROWS: readonly ActiveFxRateEntry[] = [
  { base_currency: "USD", quote_currency: "CNY", rate_numerator: "725", rate_denominator: "100" },
  { base_currency: "USD", quote_currency: "EUR", rate_numerator: "90", rate_denominator: "100" },
];

const DECIMALS = { USD: 9, CNY: 9, EUR: 9, POINTS: 6, JPY: 0 } as const;

describe("pure FX graph conversion and legacy rate card helpers", () => {
  test("resolveFxRateFromRows resolves direct, inverse, pivot, and points fallback rates exactly", () => {
    expect(resolveFxRateFromRows({ fromCurrency: "USD", toCurrency: "USD", fxRows: [] })).toEqual({
      numerator: 1n,
      denominator: 1n,
    });

    expect(
      resolveFxRateFromRows({ fromCurrency: "USD", toCurrency: "CNY", fxRows: FX_ROWS }),
    ).toEqual({ numerator: 29n, denominator: 4n });

    expect(
      resolveFxRateFromRows({ fromCurrency: "CNY", toCurrency: "USD", fxRows: FX_ROWS }),
    ).toEqual({ numerator: 4n, denominator: 29n });

    expect(
      resolveFxRateFromRows({
        fromCurrency: "CNY",
        toCurrency: "USD",
        fxRows: FX_ROWS,
        allowInverse: false,
      }),
    ).toBeNull();

    expect(
      resolveFxRateFromRows({
        fromCurrency: "EUR",
        toCurrency: "CNY",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "EUR",
            rate_numerator: "90",
            rate_denominator: "100",
          },
          {
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "720",
            rate_denominator: "100",
          },
        ],
      }),
    ).toEqual({ numerator: 8n, denominator: 1n });

    expect(
      resolveFxRateFromRows({
        fromCurrency: "EUR",
        toCurrency: "CNY",
        fxRows: FX_ROWS,
        pivotCurrency: null,
      }),
    ).toBeNull();

    expect(
      resolveFxRateFromRows({
        fromCurrency: "CNY",
        toCurrency: "POINTS",
        fxRows: FX_ROWS,
        pointsPerUsdFallback: 1_000n,
      }),
    ).toEqual({ numerator: 4_000n, denominator: 29n });

    expect(
      resolveFxRateFromRows({
        fromCurrency: "USD",
        toCurrency: "POINTS",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "POINTS",
            rate_numerator: "2500",
            rate_denominator: "1",
          },
        ],
        pointsPerUsdFallback: 1_000n,
      }),
    ).toEqual({ numerator: 2_500n, denominator: 1n });

    expect(
      resolveFxRateFromRows({
        fromCurrency: "USD",
        toCurrency: "JPY",
        fxRows: [
          ...FX_ROWS,
          {
            base_currency: "USD",
            quote_currency: "JPY",
            rate_numerator: "0",
            rate_denominator: "1",
          },
        ],
      }),
    ).toBeNull();
  });

  test("symptom: convertAtomsByActiveFx never returns unconverted raw atoms when no FX path exists", () => {
    expect(
      convertAtomsByActiveFx({
        atoms: 1_000_000_000n,
        fromCurrency: "USD",
        toCurrency: "JPY",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBeNull();

    expect(
      convertAtomsByActiveFx({
        atoms: 1_000_000_000n,
        fromCurrency: "USD",
        toCurrency: "GBP",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "GBP",
            rate_numerator: "79",
            rate_denominator: "100",
          },
        ],
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBeNull();

    expect(
      convertAtomsByActiveFx({
        atoms: 0n,
        fromCurrency: "USD",
        toCurrency: "JPY",
        fxRows: [],
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBe(0n);

    expect(() =>
      convertAtomsByActiveFx({
        atoms: -1n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
        rounding: "floor",
      }),
    ).toThrow(RangeError);
  });

  test("convertAtomsByActiveFx handles floor/ceil rounding, differing decimals, and single-round pivot math", () => {
    expect(
      convertAtomsByActiveFx({
        atoms: 10_000_000n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBe(72_500_000n);

    const fractionalRows: readonly ActiveFxRateEntry[] = [
      { base_currency: "USD", quote_currency: "CNY", rate_numerator: "3", rate_denominator: "2" },
    ];
    expect(
      convertAtomsByActiveFx({
        atoms: 1n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: fractionalRows,
        decimalsMap: DECIMALS,
        rounding: "floor",
      }),
    ).toBe(1n);
    expect(
      convertAtomsByActiveFx({
        atoms: 1n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: fractionalRows,
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBe(2n);

    expect(
      convertAtomsByActiveFx({
        atoms: 725_000_000n,
        fromCurrency: "CNY",
        toCurrency: "POINTS",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
        rounding: "ceil",
        pointsPerUsdFallback: 1_000n,
      }),
    ).toBe(100_000_000n);

    expect(
      convertAtomsByActiveFx({
        atoms: 1_000_000_000n,
        fromCurrency: "USD",
        toCurrency: "JPY",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "JPY",
            rate_numerator: "155",
            rate_denominator: "1",
          },
        ],
        decimalsMap: DECIMALS,
        rounding: "floor",
      }),
    ).toBe(155n);

    expect(
      convertAtomsByActiveFx({
        atoms: 1n,
        fromCurrency: "EUR",
        toCurrency: "CNY",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "EUR",
            rate_numerator: "90",
            rate_denominator: "100",
          },
          {
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "720",
            rate_denominator: "100",
          },
        ],
        decimalsMap: DECIMALS,
        rounding: "floor",
      }),
    ).toBe(8n);
  });

  test("convertSignedAtomsByActiveFx preserves sign and returns null when FX is absent", () => {
    expect(
      convertSignedAtomsByActiveFx({
        atoms: -10_000_000n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
      }),
    ).toBe(-72_500_000n);

    expect(
      convertSignedAtomsByActiveFx({
        atoms: -1n,
        fromCurrency: "USD",
        toCurrency: "CNY",
        fxRows: [
          {
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "3",
            rate_denominator: "2",
          },
        ],
        decimalsMap: DECIMALS,
        rounding: "ceil",
      }),
    ).toBe(-2n);

    expect(
      convertSignedAtomsByActiveFx({
        atoms: -100n,
        fromCurrency: "USD",
        toCurrency: "JPY",
        fxRows: FX_ROWS,
        decimalsMap: DECIMALS,
      }),
    ).toBeNull();
  });

  test("convertLegacyRatesToPriceVersionPayload and extractLegacyRatesFromPriceVersion round-trip all fields with dynamic decimals", () => {
    const usdPayload = convertLegacyRatesToPriceVersionPayload(
      {
        input: "2.5",
        output: "10",
        cache_read: "0.25",
        cache_write_5m: "3.125",
        cache_write_1h: "5",
        image: "0.04",
        reasoning: "15",
      },
      "USD",
      DECIMALS,
    );
    expect(usdPayload.ceilings).toEqual({});
    expect(usdPayload.rates).toEqual({
      input_tokens: { numerator: "2500", denominator: "1" },
      output_tokens: { numerator: "10000", denominator: "1" },
      cached_input_tokens: { numerator: "250", denominator: "1" },
      cache_write_5m_tokens: { numerator: "3125", denominator: "1" },
      cache_write_1h_tokens: { numerator: "5000", denominator: "1" },
      images: { numerator: "40000000", denominator: "1" },
    });
    expect(usdPayload.pricingSpec).toEqual({
      reasoning_rate: { numerator: "15000", denominator: "1" },
    });

    expect(
      extractLegacyRatesFromPriceVersion(
        JSON.stringify(usdPayload.rates),
        JSON.stringify(usdPayload.pricingSpec),
        "USD",
        DECIMALS,
      ),
    ).toEqual({
      input: "2.5",
      output: "10",
      cache_read: "0.25",
      cache_write_5m: "3.125",
      cache_write_1h: "5",
      image: "0.04",
      reasoning: "15",
    });

    const jpyPayload = convertLegacyRatesToPriceVersionPayload(
      { input: "300", image: "12" },
      "JPY",
      DECIMALS,
    );
    expect(jpyPayload.rates.input_tokens).toEqual({ numerator: "3", denominator: "10000" });
    expect(jpyPayload.rates.images).toEqual({ numerator: "12", denominator: "1" });
    expect(
      extractLegacyRatesFromPriceVersion(jpyPayload.rates, jpyPayload.pricingSpec, "JPY", DECIMALS),
    ).toEqual({
      input: "300",
      image: "12",
    });

    expect(
      atomRationalToDisplayRateString(
        { numerator: "2500", denominator: "1" },
        {
          currency: "CNY",
          perMillion: true,
          decimalsMap: DECIMALS,
          fxAtomRate: { numerator: 29n, denominator: 4n },
        },
      ),
    ).toBe("18.125");
  });
});
