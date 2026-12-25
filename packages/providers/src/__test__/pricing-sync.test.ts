import { describe, expect, test } from "bun:test";
import { pricingSyncPreviewResponseSchema, ratePerMillionStringSchema } from "@gateway/contracts";
import {
  applyMarkupToRates,
  computePricingSyncDiff,
  parseLiteLLMCatalog,
  parseOpenRouterCatalog,
  perTokenUsdToPerMillionRate,
} from "../index.ts";

const MODEL_GPT = "01955555-5555-7555-8555-000000000101";
const MODEL_CLAUDE = "01955555-5555-7555-8555-000000000102";
const MODEL_TINY = "01955555-5555-7555-8555-000000000103";

describe("community model pricing catalog sync", () => {
  test("converts ultra-low sub-$0.001/1M per-token rates without float precision loss", () => {
    expect(perTokenUsdToPerMillionRate("0.0000000005")).toBe("0.0005");
    expect(perTokenUsdToPerMillionRate(5e-10)).toBe("0.0005");
    expect(perTokenUsdToPerMillionRate("0.000003")).toBe("3");
    expect(perTokenUsdToPerMillionRate("0.00000375")).toBe("3.75");
    expect(perTokenUsdToPerMillionRate("0")).toBe("0");
    expect(perTokenUsdToPerMillionRate("-1")).toBeNull();
    expect(perTokenUsdToPerMillionRate("not-a-number")).toBeNull();
    expect(perTokenUsdToPerMillionRate(Number.NaN)).toBeNull();

    expect(applyMarkupToRates({ input: "0.0005", output: "3.75" }, 2000)).toEqual({
      input: "0.0006",
      output: "4.5",
    });
  });

  test("parses OpenRouter /api/v1/models JSON with cache, reasoning, sub-$0.001/1M rates, and invalid skips", () => {
    const payload = {
      data: [
        {
          id: "anthropic/claude-sonnet-4",
          name: "Anthropic: Claude Sonnet 4",
          context_length: 200000,
          top_provider: { max_completion_tokens: 64000 },
          pricing: {
            prompt: "0.000003",
            completion: "0.000015",
            input_cache_read: "0.0000003",
            input_cache_write: "0.00000375",
            internal_reasoning: "0.000015",
          },
        },
        {
          id: "tiny/nano-model",
          context_length: 32768,
          pricing: {
            prompt: "0.00000000025",
            completion: "0.00000000075",
          },
        },
        {
          id: "openrouter/auto",
          pricing: {
            prompt: "-1",
            completion: "-1",
          },
        },
        {
          id: "broken/no-pricing",
        },
      ],
    };

    const parsed = parseOpenRouterCatalog(payload);
    expect(parsed.source).toBe("openrouter");
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]).toEqual({
      public_id: "anthropic/claude-sonnet-4",
      display_name: "Anthropic: Claude Sonnet 4",
      provider_family: "anthropic",
      context_window: 200000,
      max_output_tokens: 64000,
      supplier_rates_usd: {
        input: "3",
        output: "15",
        cache_read: "0.3",
        cache_write_5m: "3.75",
        reasoning: "15",
      },
    });
    expect(parsed.entries[1]?.supplier_rates_usd).toEqual({
      input: "0.00025",
      output: "0.00075",
    });
    expect(parsed.skipped).toEqual([
      { public_id: "openrouter/auto", reason: "invalid_rate:input" },
      { public_id: "broken/no-pricing", reason: "missing_pricing" },
    ]);
  });

  test("parses LiteLLM model_prices_and_context_window.json with 5m/1h cache writes and computes exact diff preview", () => {
    const litellmPayload = {
      sample_spec: { max_tokens: "placeholder" },
      "gpt-4o": {
        max_input_tokens: 128000,
        max_output_tokens: 16384,
        input_cost_per_token: 2.5e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 1.25e-6,
        litellm_provider: "openai",
      },
      "claude-sonnet-4": {
        max_input_tokens: 200000,
        max_output_tokens: 64000,
        input_cost_per_token: 0.000003,
        output_cost_per_token: 0.000015,
        cache_read_input_token_cost: 3e-7,
        cache_creation_input_token_cost: 0.00000375,
        cache_creation_input_token_cost_above_1hr: 0.000006,
        output_cost_per_reasoning_token: 0.000015,
        litellm_provider: "anthropic",
      },
      "micro-embed": {
        max_input_tokens: 8192,
        input_cost_per_token: 4e-10,
        output_cost_per_token: 0,
        litellm_provider: "openai",
      },
      "bad-negative": {
        input_cost_per_token: -0.001,
        output_cost_per_token: 0.002,
      },
    };

    const parsed = parseLiteLLMCatalog(litellmPayload);
    expect(parsed.entries).toHaveLength(3);
    expect(parsed.entries[1]?.supplier_rates_usd).toEqual({
      input: "3",
      output: "15",
      cache_read: "0.3",
      cache_write_5m: "3.75",
      cache_write_1h: "6",
      reasoning: "15",
    });

    const diff = computePricingSyncDiff(
      parsed,
      [
        {
          model_id: MODEL_GPT,
          public_id: "gpt-4o",
          supplier_rates_usd: { input: "2.50", output: "10/1", cache_read: "1.25" },
        },
        {
          model_id: MODEL_CLAUDE,
          public_id: "claude-sonnet-4",
          supplier_rates_usd: { input: "4", output: "20" },
        },
        {
          model_id: MODEL_TINY,
          public_id: "micro-embed",
          supplier_rates_usd: null,
        },
      ],
      {
        markupBps: 1000,
        fetchedAt: "2026-12-21T15:30:00.000Z",
      },
    );

    expect(pricingSyncPreviewResponseSchema.safeParse(diff).success).toBe(true);
    expect(diff.summary).toEqual({ added: 1, updated: 1, unchanged: 1, skipped: 2 });
    const byId = new Map(diff.items.map((item) => [item.public_id, item]));
    expect(byId.get("gpt-4o")?.status).toBe("unchanged");
    expect(byId.get("claude-sonnet-4")?.status).toBe("updated");
    expect(byId.get("claude-sonnet-4")?.proposed_customer_rates_usd?.input).toBe("3.3");
    expect(byId.get("micro-embed")?.status).toBe("added");
    expect(byId.get("micro-embed")?.model_id).toBe(MODEL_TINY);
    expect(byId.get("micro-embed")?.proposed_supplier_rates_usd?.input).toBe("0.0004");
    expect(byId.get("micro-embed")?.proposed_customer_rates_usd?.input).toBe("0.00044");
    expect(byId.get("bad-negative")?.status).toBe("skipped");
  });

  test("symptom: applyMarkupToRates and computePricingSyncDiff include image rate key", () => {
    expect(applyMarkupToRates({ input: "2", output: "8", image: "0.04" }, 2500)).toEqual({
      input: "2.5",
      output: "10",
      image: "0.05",
    });

    const parsed = {
      source: "openrouter" as const,
      entries: [
        {
          public_id: "img/changed",
          supplier_rates_usd: { input: "2", output: "8", image: "0.05" },
        },
        {
          public_id: "img/same",
          supplier_rates_usd: { input: "2", output: "8", image: "0.04" },
        },
      ],
      skipped: [],
    };
    const diff = computePricingSyncDiff(
      parsed,
      [
        {
          model_id: MODEL_GPT,
          public_id: "img/changed",
          supplier_rates_usd: { input: "2", output: "8", image: "0.04" },
        },
        {
          model_id: MODEL_CLAUDE,
          public_id: "img/same",
          supplier_rates_usd: { input: "2", output: "8", image: "4/100" },
        },
      ],
      { markupBps: 2500, fetchedAt: "2026-12-21T15:30:00.000Z" },
    );

    expect(pricingSyncPreviewResponseSchema.safeParse(diff).success).toBe(true);
    expect(diff.summary).toEqual({ added: 0, updated: 1, unchanged: 1, skipped: 0 });
    const byId = new Map(diff.items.map((item) => [item.public_id, item]));
    expect(byId.get("img/changed")?.status).toBe("updated");
    expect(byId.get("img/changed")?.proposed_customer_rates_usd?.image).toBe("0.0625");
    expect(byId.get("img/same")?.status).toBe("unchanged");
  });

  test("symptom: perTokenUsdToPerMillionRate rejects extreme scientific notation exceeding 38 digits", () => {
    for (const extreme of [
      "1e50",
      "1e-50",
      "1e32",
      "1e-44",
      "1e100",
      "1e-100",
      1e50,
      1e-50,
      `1${"0".repeat(40)}`,
      `0.${"0".repeat(45)}1`,
    ]) {
      expect(perTokenUsdToPerMillionRate(extreme), String(extreme)).toBeNull();
    }

    const maxPositive = perTokenUsdToPerMillionRate("1e31");
    expect(maxPositive).toBe(`1${"0".repeat(37)}`);
    expect(ratePerMillionStringSchema.safeParse(maxPositive).success).toBe(true);

    const maxTiny = perTokenUsdToPerMillionRate("1e-43");
    expect(maxTiny).toBe(`1/1${"0".repeat(37)}`);
    expect(ratePerMillionStringSchema.safeParse(maxTiny).success).toBe(true);
  });
});
