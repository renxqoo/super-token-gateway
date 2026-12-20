import { expect, test } from "bun:test";
import { extractUsage } from "@gateway/ai";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  compileRatingPlan,
  evaluateSnapshotAtoms,
  quoteSnapshotReservation,
  resolvePricingSnapshot,
  type PricingContext,
  type RateCard,
} from "@gateway/kernel";
import { classifyOneAsterChannel, parseOneAsterBillingExpr } from "../lib.ts";
import { planActiveModels } from "../catalog.ts";

function snapshot(expr: string, operation: PricingContext["operation"], size?: string) {
  const { rates, ceilings, pricing_spec } = parseOneAsterBillingExpr(expr, 1000000, 1000);
  const card: RateCard = {
    id: "price",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    side: "CUSTOMER",
    rates,
    ceilings,
    ...pricing_spec,
  };
  return resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
    side: "CUSTOMER",
    model: "model",
    operation,
    currency: "USD",
    rated_at: "2026-12-20T00:00:00Z",
    attrs: size ? { size } : {},
  });
}

test("per-image fixed charges fail migration and must scale with the actual count", () => {
  const card = snapshot('tier("image", fixed(0.05)) * image_count', "images");
  expect(evaluateSnapshotAtoms(card, { images: "3" })).toBe(150000000000000000n);
  expect(quoteSnapshotReservation(card, { images: 2 }, 0).amount_atoms).toBe("100000000000000000");
});

const sizes =
  '((param("size") in ["4K", "4k"] || (param("size") != nil && param("size") matches "^[0-9]{1,6}[xX][0-9]{1,6}$" && (int(split(lower(param("size")), "x")[0]) > 3072 || int(split(lower(param("size")), "x")[1]) > 3072))) ? tier("4K", fixed(0.048)) : ((param("size") in ["2K", "2k"] || (param("size") != nil && param("size") matches "^[0-9]{1,6}[xX][0-9]{1,6}$" && (int(split(lower(param("size")), "x")[0]) > 1536 || int(split(lower(param("size")), "x")[1]) > 1536))) ? tier("2K", fixed(0.03)) : tier("1K", fixed(0.018)))) * image_count';
test("image dimensions and named sizes lose their distinct rates at the two longest-side boundaries", () => {
  for (const [size, price] of [
    [undefined, 18n],
    ["auto", 18n],
    ["1024x1536", 18n],
    ["1537X1024", 30n],
    ["2k", 30n],
    ["3072x768", 30n],
    ["512x3073", 48n],
    ["4K", 48n],
  ] as const) {
    const card = snapshot(sizes, "images", size);
    expect(evaluateSnapshotAtoms(card, { images: "2" })).toBe(price * 2000000000000000n);
  }
  expect(() => snapshot(sizes.replace("3072", "4096"), "images")).toThrow();
});

test("image output tokens silently fall through to the ordinary output rate", () => {
  const card = snapshot('tier("standard", p * 1.5 + c * 7.5 + img_o * 30)', "gemini");
  expect(
    evaluateSnapshotAtoms(card, {
      input_tokens: "10",
      output_tokens: "12",
      image_output_tokens: "8",
    }),
  ).toBe(285000000000000n);
  expect(quoteSnapshotReservation(card, { estimatedInputTokens: 10 }, 12).amount_atoms).toBe(
    "375000000000000",
  );
});

test("unrecognized, repeated or malformed billing terms must not produce cheaper routes", () => {
  for (const term of ["custom * 99", "p * 4", "cc12h * 2", "img_o * 5 / 2", "c * 3e2"]) {
    expect(() => snapshot('tier("a", p * 1 + c * 2 + ' + term + ")", "chat")).toThrow();
  }
});

test("long cache writes are dropped or double counted at the context cliff", () => {
  const expr =
    'len <= 10 ? tier("base", p * 1 + c * 3 + cr * 0.5 + cc * 2 + cc12h * 5) : tier("long", p * 2 + c * 4 + cr * 1 + cc * 3 + cc12h * 8)';
  const card = snapshot(expr, "responses");
  for (const [input, expected] of [
    [10, 25n],
    [11, 42n],
  ] as const) {
    const usage = extractUsage(
      {
        usage: {
          input_tokens: input,
          output_tokens: 2,
          input_tokens_details: {
            cached_tokens: 2,
            cache_write_tokens: 4,
            cache_write_tokens_details: { ttl_12h_tokens: 2 },
          },
        },
      },
      "openai",
    )!;
    expect(evaluateSnapshotAtoms(card, usage)).toBe(expected * 1000000000000n);
  }
  expect(quoteSnapshotReservation(card, { estimatedInputTokens: 10 }, 2).amount_atoms).toBe(
    "56000000000000",
  );
  expect(quoteSnapshotReservation(card, { estimatedInputTokens: 11 }, 2).amount_atoms).toBe(
    "96000000000000",
  );
});

test("flat cache billing must charge the 12h subset once and fall back to the total on old cards", () => {
  const usage = extractUsage(
    {
      usage: {
        prompt_tokens: 10,
        completion_tokens: 0,
        prompt_tokens_details: {
          cache_write_tokens: 10,
          cache_write_tokens_details: { ttl_12h_tokens: 3 },
        },
      },
    },
    "openai",
  )!;
  for (const [extra, expected] of [
    [" + cc12h * 5", 29n],
    ["", 20n],
  ] as const) {
    const { rates } = parseOneAsterBillingExpr(
      'tier("base", p * 1 + c * 3 + cc * 2' + extra + ")",
      100,
      20,
    );
    expect(calculateCompiledCostAtoms(usage, compilePricing({ currency: "USD", rates }))).toBe(
      expected * 1000000000000n,
    );
  }
});

test("a mixed channel publishes its image model on text routes or reactivates a deferred provider", () => {
  const channel = (type: number, models: string) => {
    const source = {
      type,
      models,
      status: 1,
      id: type,
      settings: null,
      name: "test",
      base_url: "https://mi.oneaster.ai",
    };
    return { source, classified: classifyOneAsterChannel(source) };
  };
  const prices = {
    text: 'tier("base", p * 1 + c * 2)',
    art: 'tier("image", fixed(0.05)) * image_count',
    picture: 'tier("base", p * 1 + c * 3 + img_o * 8)',
  };
  const models = planActiveModels(
    [channel(1, "text,art"), channel(24, "picture"), channel(61, "queued,art")],
    prices,
  );
  expect(models.get("text")?.operations).toContain("chat");
  expect(models.get("art")?.operations).toEqual(["images", "image_edits"]);
  expect(models.get("picture")?.operations).toEqual(["gemini"]);
  expect(models.has("queued")).toBe(false);
  expect(() => planActiveModels([channel(1, "art"), channel(24, "art")], prices)).toThrow(
    "Unsupported image adapter",
  );
});
