import { expect, test } from "bun:test";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  compileRatingPlan,
  evaluateSnapshotAtoms,
  quoteSnapshotReservation,
  resolvePricingSnapshot,
  type FxRateVersion,
  type PriceModifier,
  type RateCard,
} from "../index.ts";
import type { Usage } from "@gateway/ai/values";

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

test("symptom: stacked individually valid modifiers fail or round twice when the derived rate exceeds 38 digits", () => {
  const card: RateCard = {
    id: "exact-stacking",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: { input_tokens: { numerator: "100", denominator: "1" } },
    ceilings: { input_tokens: "1000" },
  };
  const factors = [
    [68n, 42n],
    [71n, 46n],
    [80n, 52n],
    [89n, 54n],
    [97n, 61n],
  ] as const;
  for (const count of [1, 2, 3, 5]) {
    const applied = factors.slice(0, count);
    const numerator = 2n ** applied.reduce((sum, [n]) => sum + n, 0n);
    const denominator = 3n ** applied.reduce((sum, [, d]) => sum + d, 0n);
    const modifiers = applied.map(([n, d], index): PriceModifier => ({
      id: `multiplier-${index}`,
      kind: "MULTIPLIER",
      layer: "PRODUCT",
      stacking: "MULTIPLY",
      priority: index,
      enabled: true,
      match: { side: "CUSTOMER" },
      multiplier: { numerator: String(2n ** n), denominator: String(3n ** d) },
    }));
    for (const order of [modifiers, modifiers.toReversed()]) {
      const snapshot = resolvePricingSnapshot(
        compileRatingPlan({ rateCards: [card], modifiers: order }),
        {
          side: "CUSTOMER",
          model: "deep",
          operation: "chat",
          currency: "USD",
          rated_at: "2026-06-15T12:00:00Z",
        },
      );
      expect(snapshot.combined_multiplier).toEqual({
        numerator: String(numerator),
        denominator: String(denominator),
      });
      for (const input of [0n, 1n, 71n, 1000n]) {
        const actual = evaluateSnapshotAtoms(snapshot, { input_tokens: String(input) });
        const scaledExact = 100n * input * numerator;
        expect((actual - 1n) * denominator).toBeLessThan(scaledExact);
        expect(actual * denominator).toBeGreaterThanOrEqual(scaledExact);
      }
    }
  }
});

test("symptom: a price matrix matches inherited attributes as if they belonged to the request", () => {
  const card: RateCard = {
    id: "matching",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: { images: { numerator: "10", denominator: "1" } },
    ceilings: { images: "4" },
    matrix: [
      {
        match: { quality: "high", mode: "edit" },
        rates: { images: { numerator: "99", denominator: "1" } },
      },
    ],
  };
  const plan = compileRatingPlan({ rateCards: [card] });
  const options = ["absent", "inherited", "own", "override"] as const;
  for (const quality of options) {
    for (const mode of options) {
      const parent: Record<string, string> = {};
      const attrs = Object.create(parent) as Record<string, string>;
      for (const [key, value, state] of [
        ["quality", "high", quality],
        ["mode", "edit", mode],
      ] as const) {
        if (state === "inherited" || state === "override") parent[key] = value;
        if (state === "own" || state === "override") attrs[key] = state === "own" ? value : "other";
      }
      const snapshot = resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "image",
        operation: "images",
        currency: "USD",
        rated_at: "2026-06-15T12:00:00Z",
        attrs,
      });
      const rate = quality === "own" && mode === "own" ? 99n : 10n;
      for (const images of [1n, 4n]) {
        expect(evaluateSnapshotAtoms(snapshot, { images: String(images) })).toBe(rate * images);
      }
    }
  }
});

test("property: a matched rate matrix replaces the progressive duration curve across fractional quantities, modifiers and FX", () => {
  for (const side of ["CUSTOMER", "SUPPLIER"] as const) {
    for (const threshold of [1n, 3n, 5n]) {
      const plan = compileRatingPlan({
        rateCards: [
          {
            id: "duration-curve",
            side,
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {},
            ceilings: { video_seconds: "6" },
            progressive: {
              video_seconds: [
                { up_to: String(threshold), rate: { numerator: "2", denominator: "1" } },
                { up_to: null, rate: { numerator: "7", denominator: "1" } },
              ],
            },
            matrix: [
              {
                match: { resolution: "4k" },
                rates: { video_seconds: { numerator: "11", denominator: "1" } },
              },
            ],
          },
        ],
        modifiers: [
          {
            id: "duration-multiplier",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 1,
            enabled: true,
            match: { side },
            multiplier: { numerator: "5", denominator: "3" },
          },
        ],
        fxRates: [
          {
            id: "conversion",
            base_currency: "USD",
            quote_currency: "CNY",
            rate: { numerator: "3", denominator: "2" },
          },
        ],
        requireCeilings: true,
      });
      for (const resolution of ["4k", "1080p"]) {
        const snapshot = resolvePricingSnapshot(plan, {
          side,
          model: "duration-model",
          operation: "videos",
          currency: "CNY",
          rated_at: "2026-06-15T12:00:00Z",
          attrs: { resolution },
        });
        for (let quarters = 0n; quarters <= 24n; quarters++) {
          const seconds = (Number(quarters) / 4).toString();
          const firstBand = quarters < 4n * threshold ? quarters : 4n * threshold;
          const beforeConversion =
            resolution === "4k" ? 11n * quarters : 2n * firstBand + 7n * (quarters - firstBand);
          const expected = (5n * beforeConversion + 7n) / 8n;
          expect(evaluateSnapshotAtoms(snapshot, { video_seconds: seconds })).toBe(expected);
          expect(
            quoteSnapshotReservation(snapshot, { durationSeconds: { video_seconds: seconds } }, 0)
              .amount_atoms,
          ).toBe(String(expected));
        }
      }
    }
  }
});

function randRate(rng: () => number) {
  const denChoices = ["1", "2", "3", "4", "6", "10", "100", "1000", "1000000"];
  const den = denChoices[randInt(rng, 0, denChoices.length - 1)]!;
  const num = String(randInt(rng, 1, 5000));
  return { numerator: num, denominator: den };
}

test("property: across 5,000 randomized multi-curve/matrix/quantizer/TTL/modifier/FX scenarios, reservation >= actual, monotonic, and JSON snapshot round-trip is bit-exact", () => {
  const rng = makeRng(20261128);
  const scenarios = 5000;

  for (let i = 0; i < scenarios; i++) {
    const mode = i % 7;
    const useFx = i % 3 === 0;
    const useBounds = i % 4 === 0;
    const useReasoningRate = mode === 2 || mode === 5 || i % 7 === 0;
    const useTools = mode === 3 || i % 6 === 0;
    const useTtlCache = mode === 5 || i % 5 === 0;
    const useQuantizer = mode === 6;
    const useMatrix = i % 9 === 0;
    const useExactCardMod = i % 11 === 0;

    const inputCeil = randInt(rng, 500, 300_000);
    const outputCeil = randInt(rng, 100, 16_000);
    const outputBound = randInt(rng, 1, outputCeil);
    const estInput = randInt(rng, 1, inputCeil);
    const useTightEst = i % 2 === 0;

    const cacheRates = useTtlCache
      ? {
          cache_write_5m_tokens: randRate(rng),
          cache_write_1h_tokens: randRate(rng),
        }
      : {
          cache_write_tokens: randRate(rng),
        };
    const cacheCeilings = useTtlCache
      ? {
          cache_write_5m_tokens: String(inputCeil),
          cache_write_1h_tokens: String(inputCeil),
        }
      : {
          cache_write_tokens: String(inputCeil),
        };

    const card: RateCard = {
      id: `card-${i}`,
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: `m-${i}`,
      operation: "chat",
      rates: {
        input_tokens: randRate(rng),
        cached_input_tokens: randRate(rng),
        ...cacheRates,
        output_tokens: randRate(rng),
        ...(useTools ? { web_search_calls: randRate(rng) } : {}),
      },
      ceilings: {
        input_tokens: String(inputCeil),
        cached_input_tokens: String(inputCeil),
        ...cacheCeilings,
        output_tokens: String(outputCeil),
        ...(useTools ? { web_search_calls: "5" } : {}),
      },
      ...(useReasoningRate ? { reasoning_rate: randRate(rng) } : {}),
      ...(useQuantizer
        ? {
            quantizers: {
              output_tokens: { min_units: "16", step: "32" },
            },
          }
        : {}),
      ...(mode === 1 || mode === 5
        ? {
            cliff: {
              driver:
                mode === 5
                  ? ["input_tokens"]
                  : useTtlCache
                    ? [
                        "input_tokens",
                        "cached_input_tokens",
                        "cache_write_5m_tokens",
                        "cache_write_1h_tokens",
                      ]
                    : ["input_tokens", "cached_input_tokens", "cache_write_tokens"],
              tiers: [
                { min_driver: "0", rates: {} },
                {
                  min_driver: String(Math.max(1, Math.floor(inputCeil / 2))),
                  rates: {
                    input_tokens: randRate(rng),
                    cached_input_tokens: randRate(rng),
                    ...(useTtlCache
                      ? {
                          cache_write_5m_tokens: randRate(rng),
                          cache_write_1h_tokens: randRate(rng),
                        }
                      : { cache_write_tokens: randRate(rng) }),
                    output_tokens: randRate(rng),
                  },
                  ...(useReasoningRate ? { reasoning_rate: randRate(rng) } : {}),
                },
              ],
            },
          }
        : {}),
      ...(mode === 4 || mode === 5
        ? {
            progressive: {
              input_tokens: [
                { up_to: String(Math.max(1, Math.floor(inputCeil / 3))), rate: randRate(rng) },
                {
                  up_to: String(Math.max(2, Math.floor((inputCeil * 2) / 3))),
                  rate: randRate(rng),
                },
                { up_to: null, rate: randRate(rng) },
              ],
              output_tokens: [
                { up_to: String(Math.max(1, Math.floor(outputCeil / 3))), rate: randRate(rng) },
                { up_to: null, rate: randRate(rng) },
              ],
            },
          }
        : {}),
      ...(useMatrix
        ? {
            matrix: [
              {
                match: { tier: "turbo" },
                rates: { output_tokens: randRate(rng) },
              },
            ],
          }
        : {}),
      ...(useBounds
        ? {
            min_charge_atoms: String(randInt(rng, 0, 500)),
            max_charge_atoms: String(randInt(rng, 500, 100_000_000)),
          }
        : {}),
    };

    const modifiers: PriceModifier[] = [
      {
        id: `prod-${i}`,
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        priority: 10,
        enabled: true,
        match: { model: `m-${i}` },
        multiplier: { numerator: String(randInt(rng, 5, 20)), denominator: "10" },
      },
      {
        id: `comm-a-${i}`,
        layer: "COMMERCIAL",
        kind: "MULTIPLIER",
        stacking: "BEST_FOR_CUSTOMER",
        priority: 20,
        enabled: true,
        match: { customer_group_id: "g1" },
        multiplier: { numerator: String(randInt(rng, 5, 10)), denominator: "10" },
      },
      {
        id: `comm-b-${i}`,
        layer: "COMMERCIAL",
        kind: "MULTIPLIER",
        stacking: "BEST_FOR_CUSTOMER",
        priority: 30,
        enabled: true,
        match: { model: `m-${i}` },
        multiplier: { numerator: String(randInt(rng, 5, 10)), denominator: "10" },
      },
      ...(useExactCardMod
        ? [
            {
              id: `exact-${i}`,
              layer: "COMMERCIAL" as const,
              kind: "EXACT_RATE_CARD" as const,
              stacking: "EXCLUSIVE" as const,
              priority: 1,
              enabled: true,
              match: { side: "CUSTOMER" as const, model: `m-${i}`, operation: "chat" as const },
              rate_card: {
                ...card,
                id: `exact-card-${i}`,
                rates: { ...card.rates, input_tokens: randRate(rng) },
              },
            },
          ]
        : []),
    ];
    const fxRates: FxRateVersion[] = useFx
      ? [
          {
            id: `fx-${i}`,
            base_currency: "USD",
            quote_currency: "CNY",
            rate: { numerator: "725", denominator: "100" },
          },
        ]
      : [];

    const plan = compileRatingPlan({
      rateCards: [card],
      modifiers,
      fxRates,
      requireCeilings: true,
    });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: `m-${i}`,
      operation: "chat",
      currency: useFx ? "CNY" : "USD",
      rated_at: "2026-06-15T12:00:00Z",
      customer_group_id: "g1",
      ...(useMatrix ? { attrs: { tier: "turbo" } } : {}),
    });

    const maxToolCalls = useTools ? { web_search_calls: randInt(rng, 0, 5) } : undefined;
    const reserve = quoteSnapshotReservation(
      snap,
      {
        ...(useTightEst ? { estimatedInputTokens: estInput } : {}),
        ...(maxToolCalls ? { maxToolCalls } : {}),
      },
      outputBound,
    );

    const totalInputBudget = useTightEst ? estInput : inputCeil;
    const actualIn = randInt(rng, 0, totalInputBudget);
    const rem1 = totalInputBudget - actualIn;
    const actualCached = randInt(rng, 0, rem1);
    const rem2 = rem1 - actualCached;
    const actualWriteA = randInt(rng, 0, rem2);
    const actualWriteB = useTtlCache ? randInt(rng, 0, rem2 - actualWriteA) : 0;
    const actualOut = randInt(rng, 0, outputBound);
    const actualReason = useReasoningRate ? randInt(rng, 0, actualOut) : 0;
    const actualTools = maxToolCalls ? randInt(rng, 0, maxToolCalls.web_search_calls) : 0;

    const usage: Usage = {
      input_tokens: String(actualIn),
      cached_input_tokens: String(actualCached),
      ...(useTtlCache
        ? {
            cache_write_5m_tokens: String(actualWriteA),
            cache_write_1h_tokens: String(actualWriteB),
          }
        : { cache_write_tokens: String(actualWriteA) }),
      output_tokens: String(actualOut),
      ...(useReasoningRate ? { reasoning_tokens: String(actualReason) } : {}),
      ...(useTools ? { web_search_calls: String(actualTools) } : {}),
    };

    const actualAtoms = evaluateSnapshotAtoms(snap, usage);
    expect(BigInt(reserve.amount_atoms) >= actualAtoms, `scenario ${i} under-reserved`).toBe(true);

    const roundTripped = JSON.parse(JSON.stringify(snap));
    expect(evaluateSnapshotAtoms(roundTripped, usage)).toBe(actualAtoms);

    if (mode === 0 && !useFx && !useBounds && !useReasoningRate) {
      const bumpedUsage: Usage = {
        ...usage,
        input_tokens: String(actualIn + randInt(rng, 1, 50)),
      };
      expect(evaluateSnapshotAtoms(snap, bumpedUsage) >= actualAtoms).toBe(true);
    }
  }
});

test("property: flat snapshot evaluation matches calculateCompiledCostAtoms across 1,000 random tariffs", () => {
  const rng = makeRng(99887766);
  for (let i = 0; i < 1000; i++) {
    const rates = {
      input_tokens: randRate(rng),
      output_tokens: randRate(rng),
      cached_input_tokens: randRate(rng),
      audio_seconds: randRate(rng),
      web_search_calls: randRate(rng),
    };
    const card: RateCard = {
      id: `flat-${i}`,
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "m",
      operation: "chat",
      rates,
      ceilings: {
        input_tokens: "100000",
        output_tokens: "100000",
        cached_input_tokens: "100000",
        audio_seconds: "1000",
        web_search_calls: "100",
      },
    };
    const plan = compileRatingPlan({ rateCards: [card] });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "m",
      operation: "chat",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
    });
    const frac = String(randInt(rng, 0, 9999)).padStart(4, "0");
    const usage: Usage = {
      input_tokens: String(randInt(rng, 0, 100_000)),
      output_tokens: String(randInt(rng, 0, 100_000)),
      cached_input_tokens: String(randInt(rng, 0, 100_000)),
      audio_seconds: `${randInt(rng, 0, 500)}.${frac}`,
      web_search_calls: String(randInt(rng, 0, 20)),
    };
    const snapAtoms = evaluateSnapshotAtoms(snap, usage);
    const compiled = compilePricing({ currency: "USD", rates });
    expect(snapAtoms).toBe(calculateCompiledCostAtoms(usage, compiled));

    const perDimRounded =
      calculateCompiledCostAtoms({ input_tokens: usage.input_tokens! }, compiled) +
      calculateCompiledCostAtoms({ output_tokens: usage.output_tokens! }, compiled) +
      calculateCompiledCostAtoms({ cached_input_tokens: usage.cached_input_tokens! }, compiled) +
      calculateCompiledCostAtoms({ audio_seconds: usage.audio_seconds! }, compiled) +
      calculateCompiledCostAtoms({ web_search_calls: usage.web_search_calls! }, compiled);
    expect(snapAtoms <= perDimRounded).toBe(true);
    expect(perDimRounded - snapAtoms < 5n).toBe(true);
  }
});

function reasoningSplitCard(rng: () => number, index: number, bound: number, withCliff: boolean) {
  const rate = () => ({
    numerator: String(randInt(rng, 1, 60)),
    denominator: ["1", "2", "3", "7"][randInt(rng, 0, 3)]!,
  });
  const cuts = [...new Set([randInt(rng, 1, bound), randInt(rng, 1, bound)])].sort((a, b) => a - b);
  const quantizer =
    rng() < 0.4
      ? { min_units: String(randInt(rng, 1, 6)), step: String(randInt(rng, 1, 6)) }
      : undefined;
  const card: RateCard = {
    id: `split-${index}`,
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "split",
    operation: "chat",
    rates: { input_tokens: rate(), output_tokens: rate() },
    progressive: {
      output_tokens: [
        ...cuts.map((cut) => ({ up_to: String(cut), rate: rate() })),
        { up_to: null, rate: rate() },
      ],
    },
    reasoning_rate: rate(),
    ...(quantizer ? { quantizers: { output_tokens: quantizer } } : {}),
    ...(withCliff
      ? {
          cliff: {
            driver: ["input_tokens"],
            tiers: [
              { min_driver: "0", rates: {} },
              {
                min_driver: String(randInt(rng, 1, 4)),
                rates: { input_tokens: rate(), output_tokens: rate() },
                ...(rng() < 0.5 ? { reasoning_rate: rate() } : {}),
              },
            ],
          },
        }
      : {}),
    ceilings: { input_tokens: "1000", output_tokens: String(bound) },
  };
  return resolvePricingSnapshot(compileRatingPlan({ rateCards: [card], requireCeilings: true }), {
    side: "CUSTOMER",
    model: "split",
    operation: "chat",
    currency: "USD",
    rated_at: "2026-06-15T12:00:00Z",
  });
}

function worstCase(snap: ReturnType<typeof resolvePricingSnapshot>, input: number, bound: number) {
  let max = 0n;
  let at = "";
  for (let i = 0; i <= input; i++) {
    for (let out = 0; out <= bound; out++) {
      for (let reasoning = 0; reasoning <= out; reasoning++) {
        const atoms = evaluateSnapshotAtoms(snap, {
          input_tokens: String(i),
          output_tokens: String(out),
          reasoning_tokens: String(reasoning),
        });
        if (atoms > max) {
          max = atoms;
          at = `input=${i} output=${out} reasoning=${reasoning}`;
        }
      }
    }
  }
  return { max, at };
}

test.each([
  ["without a cliff, reservation equals", false],
  ["with an input cliff, reservation covers", true],
] as const)(
  "property: %s the exhaustive worst case over every input, output and reasoning split within bounds (seed 20261130)",
  (_label, withCliff) => {
    const rng = makeRng(withCliff ? 20261131 : 20261130);
    for (let i = 0; i < 300; i++) {
      const bound = randInt(rng, 2, 20);
      const estimated = randInt(rng, 1, 4);
      const snap = reasoningSplitCard(rng, i, bound, withCliff);
      const reserved = BigInt(
        quoteSnapshotReservation(snap, { estimatedInputTokens: estimated }, bound).amount_atoms,
      );
      const { max, at } = worstCase(snap, estimated, bound);
      const label = `card ${i} bound ${bound} estimate ${estimated}: reserved ${reserved}, worst ${max} at ${at}`;
      if (withCliff ? reserved < max : reserved !== max) throw new Error(label);
    }
  },
);

test.each([10, 13])(
  "symptom: progressive output overrides a selected cliff with reasoning rate %i",
  (tierReasoningRate) => {
    const rate = (amount: number) => ({ numerator: String(amount), denominator: "1" });
    const card: RateCard = {
      id: "cliff-prog-reason",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "m2",
      operation: "chat",
      rates: { input_tokens: rate(1), output_tokens: rate(10) },
      progressive: { output_tokens: [{ up_to: null, rate: rate(100) }] },
      cliff: {
        driver: ["input_tokens"],
        tiers: [
          { min_driver: "0", rates: {} },
          {
            min_driver: "100",
            rates: { input_tokens: rate(2), output_tokens: rate(10) },
            reasoning_rate: rate(tierReasoningRate),
          },
        ],
      },
      reasoning_rate: rate(10),
      ceilings: { input_tokens: "1000", output_tokens: "100" },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "m2",
      operation: "chat",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
    });
    for (const [input, inputRate, visibleRate, thoughtRate] of [
      [99, 1, 100, 10],
      [100, 2, 10, tierReasoningRate],
      [200, 2, 10, tierReasoningRate],
    ] as const) {
      for (const output of [0, 1, 7, 100]) {
        for (let thought = 0; thought <= output; thought++) {
          const usage = {
            input_tokens: String(input),
            output_tokens: String(output),
            reasoning_tokens: String(thought),
          };
          const expected =
            input * inputRate + (output - thought) * visibleRate + thought * thoughtRate;
          expect(evaluateSnapshotAtoms(snap, usage), JSON.stringify(usage)).toBe(BigInt(expected));
        }
      }
    }
  },
);

test.each([8, 17, 33])(
  "symptom: free output driving a price cliff is reserved at an unreachable tariff (threshold %i)",
  (threshold) => {
    const price: RateCard = {
      id: "output-driver",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { input_tokens: { numerator: "1", denominator: "1" } },
      ceilings: { input_tokens: "10", output_tokens: "100" },
      cliff: {
        driver: ["output_tokens"],
        tiers: [
          { min_driver: "0", rates: {} },
          {
            min_driver: String(threshold),
            rates: { input_tokens: { numerator: "10", denominator: "1" } },
          },
        ],
      },
    };
    const snapshot = resolvePricingSnapshot(
      compileRatingPlan({ requireCeilings: true, rateCards: [price] }),
      {
        side: "CUSTOMER",
        currency: "USD",
        model: "test",
        operation: "chat",
        rated_at: "2026-01-01T00:00:00Z",
      },
    );
    for (const bound of ["zero", threshold - 1, threshold, threshold + 1] as const) {
      const output = bound === "zero" ? 0 : bound;
      const quote = quoteSnapshotReservation(snapshot, {}, bound);
      const worst = output < threshold ? "10" : "100";
      expect(quote.amount_atoms).toBe(worst);
      expect(
        evaluateSnapshotAtoms(snapshot, { input_tokens: "10", output_tokens: String(output) }),
      ).toBe(BigInt(worst));
    }
  },
);

test("a positive quote cannot replace a missing ceiling on priced output", () => {
  const card: RateCard = {
    id: "no-output-ceiling",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: { output_tokens: { numerator: "1", denominator: "1" } },
    ceilings: {},
  };
  const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
    side: "CUSTOMER",
    currency: "USD",
    model: "test",
    operation: "chat",
    rated_at: "2026-01-01T00:00:00Z",
  });
  for (const bound of [1, 512, 16384]) {
    expect(() => quoteSnapshotReservation(snapshot, {}, bound)).toThrow(
      expect.objectContaining({ code: "billing_ceiling" }),
    );
  }
});
