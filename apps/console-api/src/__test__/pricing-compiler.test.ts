import { describe, expect, test } from "bun:test";
import { perMillionRateToAtomRational, type RateCard } from "@gateway/kernel";
import {
  backfillCardCeilings,
  convertLegacyRatesToPriceVersionPayload,
} from "../pricing-compiler.ts";

describe("console pricing-compiler model ceiling alignment", () => {
  test("regression: convertLegacyRatesToPriceVersionPayload omits static token ceilings so prices track model limit edits", () => {
    const payload = convertLegacyRatesToPriceVersionPayload(
      {
        input: "0.30",
        output: "1.20",
        cache_read: "0.006",
      },
      "USD",
    );
    expect(payload.ceilings).toEqual({});
    expect(payload.rates.input_tokens).toEqual(perMillionRateToAtomRational("0.30", "USD"));
    expect(payload.rates.output_tokens).toEqual(perMillionRateToAtomRational("1.20", "USD"));
  });

  test("regression: backfillCardCeilings lifts stale legacy token ceilings to updated model specs", () => {
    const stale: RateCard = {
      id: "rc-console-stale",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "deepseek-flash",
      operation: "*",
      rates: {
        input_tokens: perMillionRateToAtomRational("0.30", "USD"),
        output_tokens: perMillionRateToAtomRational("1.20", "USD"),
        cached_input_tokens: perMillionRateToAtomRational("0.006", "USD"),
      },
      ceilings: {
        input_tokens: "128000",
        output_tokens: "8192",
        cached_input_tokens: "128000",
      },
    };
    const hydrated = backfillCardCeilings(stale, {
      contextWindow: 500_000,
      maxOutputTokens: 65_536,
    });
    expect(hydrated.ceilings.output_tokens).toBe("65536");
    expect(hydrated.ceilings.input_tokens).toBe("500000");
    expect(hydrated.ceilings.cached_input_tokens).toBe("500000");
  });
});
