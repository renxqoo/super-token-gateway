import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  DEFAULT_POINTS_PER_USD,
  fiatCentsToCreditAtomsWithFx,
  readCommerceSettings,
} from "../index.ts";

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
    const fakeSql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?");
      if (q.includes("FROM public.currencies")) {
        const row = currencies.get(String(values[0]));
        return row ? [row] : [];
      }
      if (q.includes("FROM public.fx_rate_versions")) {
        const row = fxRates.get(`${String(values[0])}->${String(values[1])}`);
        return row ? [row] : [];
      }
      if (q.includes("FROM public.platform_settings")) {
        expect(q).not.toContain("cny_per_usd_bps");
        return [{ key: "referral_rate_bps", value: 500 }];
      }
      return [];
    }) as unknown as SQL;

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
      (
        await fiatCentsToCreditAtomsWithFx(fakeSql, {
          fiatCurrency: "CNY",
          fiatAmountCents: 7200,
          creditCurrency: "USD",
        })
      ).creditAtoms,
    ).toBe(10_000_000_000n);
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
});
