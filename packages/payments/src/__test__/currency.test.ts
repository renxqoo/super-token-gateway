import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  DEFAULT_POINTS_PER_USD,
  convertReferralRewardAtomsWithFx,
  fiatCentsToCreditAtomsWithFx,
  readCommerceSettings,
} from "../index.ts";

function createFakeFxSql(
  currencies: Map<
    string,
    {
      code: string;
      decimals: number;
      minor_digits: number;
      fiat_payment_enabled: boolean;
      settlement_enabled: boolean;
    }
  >,
  fxRates: Map<
    string,
    {
      id: string;
      base_currency: string;
      quote_currency: string;
      rate_numerator: string;
      rate_denominator: string;
    }
  >,
): SQL {
  return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?");
    if (query.includes("FROM public.currencies")) {
      const row = currencies.get(String(values[0]));
      return row ? [row] : [];
    }
    if (query.includes("FROM public.fx_rate_versions")) {
      const row = fxRates.get(`${String(values[0])}->${String(values[1])}`);
      return row ? [row] : [];
    }
    if (query.includes("FROM public.platform_settings")) {
      expect(query).not.toContain("cny_per_usd_bps");
      return [{ key: "referral_rate_bps", value: 500 }];
    }
    return [];
  }) as unknown as SQL;
}

describe("FX-based fiat credit conversion and commerce settings", () => {
  test("converts USD/CNY/POINTS via currencies and fx_rate_versions without legacy cny_per_usd_bps", async () => {
    const currencies = new Map([
      [
        "USD",
        {
          code: "USD",
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ],
      [
        "CNY",
        {
          code: "CNY",
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ],
      [
        "POINTS",
        {
          code: "POINTS",
          decimals: 6,
          minor_digits: 0,
          fiat_payment_enabled: false,
          settlement_enabled: true,
        },
      ],
    ]);
    const fxRates = new Map([
      [
        "CNY->USD",
        {
          id: "fx-cny-usd",
          base_currency: "CNY",
          quote_currency: "USD",
          rate_numerator: "100",
          rate_denominator: "720",
        },
      ],
      [
        "CNY->POINTS",
        {
          id: "fx-cny-pts",
          base_currency: "CNY",
          quote_currency: "POINTS",
          rate_numerator: "100000",
          rate_denominator: "720",
        },
      ],
    ]);
    const fakeSql = createFakeFxSql(currencies, fxRates);

    expect(
      (
        await fiatCentsToCreditAtomsWithFx(fakeSql, {
          fiatCurrency: "USD",
          fiatAmountCents: 1000,
          creditCurrency: "USD",
        })
      ).creditAtoms,
    ).toBe(10_000_000_000n);
    expect(
      await fiatCentsToCreditAtomsWithFx(fakeSql, {
        fiatCurrency: "CNY",
        fiatAmountCents: 7200,
        creditCurrency: "USD",
      }),
    ).toEqual({
      creditAtoms: 10_000_000_000n,
      fxRateVersionId: "fx-cny-usd",
      fxRateSnapshot: "100/720",
    });
    expect(
      (
        await fiatCentsToCreditAtomsWithFx(fakeSql, {
          fiatCurrency: "CNY",
          fiatAmountCents: 7200,
          creditCurrency: "POINTS",
        })
      ).creditAtoms,
    ).toBe(10_000_000_000n);

    expect(await readCommerceSettings(fakeSql)).toEqual({
      pointsPerUsd: DEFAULT_POINTS_PER_USD,
      referralRateBps: 500,
    });
  });

  test("converts referral rewards using direct FX, POINTS inverse FX, USD<->POINTS fallback, and rejects missing FX pairs", async () => {
    const currencies = new Map([
      [
        "USD",
        {
          code: "USD",
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ],
      [
        "CNY",
        {
          code: "CNY",
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ],
      [
        "EUR",
        {
          code: "EUR",
          decimals: 9,
          minor_digits: 2,
          fiat_payment_enabled: true,
          settlement_enabled: true,
        },
      ],
      [
        "POINTS",
        {
          code: "POINTS",
          decimals: 6,
          minor_digits: 0,
          fiat_payment_enabled: false,
          settlement_enabled: true,
        },
      ],
    ]);
    const fxRates = new Map([
      [
        "CNY->USD",
        {
          id: "fx-cny-usd",
          base_currency: "CNY",
          quote_currency: "USD",
          rate_numerator: "100",
          rate_denominator: "720",
        },
      ],
      [
        "CNY->POINTS",
        {
          id: "fx-cny-pts",
          base_currency: "CNY",
          quote_currency: "POINTS",
          rate_numerator: "100000",
          rate_denominator: "720",
        },
      ],
    ]);
    const fakeSql = createFakeFxSql(currencies, fxRates);

    expect(
      await convertReferralRewardAtomsWithFx(fakeSql, {
        baseAtoms: 72_000_000_000n,
        srcCur: "CNY",
        dstCur: "USD",
        rateBps: 1000,
        pointsPerUsd: 1_000n,
      }),
    ).toBe(1_000_000_000n);

    expect(
      await convertReferralRewardAtomsWithFx(fakeSql, {
        baseAtoms: 100_000_000_000n,
        srcCur: "POINTS",
        dstCur: "CNY",
        rateBps: 1000,
        pointsPerUsd: 1_000n,
      }),
    ).toBe(72_000_000_000n);

    expect(
      await convertReferralRewardAtomsWithFx(fakeSql, {
        baseAtoms: 10_000_000_000n,
        srcCur: "USD",
        dstCur: "POINTS",
        rateBps: 1000,
        pointsPerUsd: 1_000n,
      }),
    ).toBe(1_000_000_000n);

    expect(
      await convertReferralRewardAtomsWithFx(fakeSql, {
        baseAtoms: 10_000_000_000n,
        srcCur: "POINTS",
        dstCur: "USD",
        rateBps: 1000,
        pointsPerUsd: 1_000n,
      }),
    ).toBe(1_000_000_000n);

    await expect(
      convertReferralRewardAtomsWithFx(fakeSql, {
        baseAtoms: 10_000_000_000n,
        srcCur: "EUR",
        dstCur: "USD",
        rateBps: 1000,
        pointsPerUsd: 1_000n,
      }),
    ).rejects.toMatchObject({ code: "FX_RATE_UNAVAILABLE", statusCode: 503 });
  });
});
