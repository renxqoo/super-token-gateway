import { expect, test } from "bun:test";
import {
  evaluateMargin,
  resolveAccountPricingOverride,
  validateFxRateVersion,
  validatePriceModifier,
  validateRateCard,
} from "../index.ts";

const R = (numerator: string, denominator = "1") => ({ numerator, denominator });

test("evaluateMargin computes exact same-currency and FX-normalized margin basis points and enforces policies", () => {
  const positive = evaluateMargin({
    customerCurrency: "USD",
    customerAtoms: 10_000n,
    supplierCurrency: "USD",
    supplierAtoms: 7_500n,
    policy: { allow_negative_margin: false, min_margin_bps: 2000n },
  });
  expect(positive.comparable).toBe(true);
  expect(positive.gross_margin_atoms).toBe(2_500n);
  expect(positive.margin_bps).toBe(2500n);
  expect(positive.is_negative_margin).toBe(false);
  expect(positive.allowed).toBe(true);

  const negativeBlocked = evaluateMargin({
    customerCurrency: "CNY",
    customerAtoms: 7_000n,
    supplierCurrency: "USD",
    supplierAtoms: 1_000n,
    supplierToCustomerFx: R("725", "100"),
    policy: { allow_negative_margin: false },
  });
  expect(negativeBlocked.normalized_supplier_atoms).toBe(7_250n);
  expect(negativeBlocked.gross_margin_atoms).toBe(-250n);
  expect(negativeBlocked.is_negative_margin).toBe(true);
  expect(negativeBlocked.allowed).toBe(false);
  expect(negativeBlocked.reason).toBe("negative_margin_blocked");

  const missingFx = evaluateMargin({
    customerCurrency: "CNY",
    customerAtoms: 7_000n,
    supplierCurrency: "USD",
    supplierAtoms: 1_000n,
    policy: { allow_negative_margin: false },
  });
  expect(missingFx.comparable).toBe(false);
  expect(missingFx.allowed).toBe(false);
  expect(missingFx.reason).toBe("fx_rate_unavailable_for_margin_guard");
});

test("symptom: negative fractional margin basis points round toward zero after exact FX conversion", () => {
  for (const supplierAtoms of [0n, 1n, 3n, 7n, 2n ** 53n - 1n, 2n ** 53n + 1n]) {
    for (const [supplierCurrency, numerator, denominator] of [
      ["USD", 1n, 1n],
      ["CNY", 3n, 7n],
      ["CNY", 5n, 2n],
    ] as const) {
      const input = {
        customerCurrency: "USD",
        supplierCurrency,
        supplierAtoms,
        supplierToCustomerFx: R(String(numerator), String(denominator)),
      };
      const product = supplierAtoms * numerator;
      const cost = (product + denominator - 1n) / denominator;
      const revenues = new Set([0n, 1n, 7n, cost, cost + 1n, ...(cost > 0n ? [cost - 1n] : [])]);
      for (const customerAtoms of revenues) {
        const quote = { ...input, customerAtoms };
        const result = evaluateMargin(quote);
        expect(result.comparable).toBe(true);
        const normalized = result.normalized_supplier_atoms!;
        expect((normalized - 1n) * denominator).toBeLessThan(product);
        expect(normalized * denominator).toBeGreaterThanOrEqual(product);
        expect(result.gross_margin_atoms).toBe(customerAtoms - cost);
        expect(result.is_negative_margin).toBe(customerAtoms < cost);
        if (customerAtoms === 0n) {
          expect(result.margin_bps).toBe(cost === 0n ? 0n : null);
          continue;
        }
        expect(typeof result.margin_bps).toBe("bigint");
        const bps = result.margin_bps!;
        const scaledMargin = 10_000n * (customerAtoms - cost);
        expect(bps * customerAtoms).toBeLessThanOrEqual(scaledMargin);
        expect((bps + 1n) * customerAtoms).toBeGreaterThan(scaledMargin);
        for (const delta of [-1n, 0n, 1n]) {
          expect(
            evaluateMargin({ ...quote, policy: { min_margin_bps: bps + delta } }).allowed,
          ).toBe(delta <= 0n);
        }
      }
    }
  }
});

test("static validators reject malformed cards, non-monotonic tiers, invalid timezones, and reversed windows", () => {
  expect(() =>
    validateRateCard({
      id: "bad-cliff",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { input_tokens: R("1") },
      cliff: { driver: ["input_tokens"], tiers: [{ min_driver: "100", rates: {} }] },
      ceilings: { input_tokens: "1000" },
    }),
  ).toThrow("First cliff tier must start at min_driver 0");

  expect(() =>
    validateRateCard({
      id: "bad-prog",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {},
      progressive: {
        input_tokens: [{ up_to: "100", rate: R("1") }],
      },
      ceilings: { input_tokens: "1000" },
    }),
  ).toThrow("up_to: null");

  expect(() =>
    validateRateCard({
      id: "bad-bounds",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { input_tokens: R("1") },
      ceilings: { input_tokens: "1000" },
      min_charge_atoms: "500",
      max_charge_atoms: "400",
    }),
  ).toThrow("min_charge_atoms cannot exceed max_charge_atoms");

  expect(() =>
    validatePriceModifier({
      id: "bad-tz",
      layer: "PRODUCT",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 1,
      enabled: true,
      time_windows: [{ timezone: "Mars/Olympus", start_minute: 0, end_minute: 60 }],
      match: {},
      multiplier: R("1", "2"),
    }),
  ).toThrow("Invalid IANA timezone");

  expect(() =>
    validateFxRateVersion({
      id: "same-ccy",
      base_currency: "USD",
      quote_currency: "USD",
      rate: R("1"),
    }),
  ).toThrow("differ");
});

test("symptom: EXACT_RATE_CARD modifiers reject cross-model, unscoped wildcard model, and cross-operation rate cards while allowing matched or wildcard rate cards", () => {
  const baseCard = {
    id: "rc-1",
    side: "CUSTOMER" as const,
    currency: "USD",
    basis: "PROVIDER_USAGE" as const,
    rates: { input_tokens: R("1") },
    ceilings: { input_tokens: "1000" },
  };
  const makeExactModifier = (
    match: Parameters<typeof validatePriceModifier>[0]["match"],
    cardOverrides: Partial<{ model: string; operation: "chat" | "images" | "*" }> = {},
  ) => ({
    id: "exact-mod",
    layer: "COMMERCIAL" as const,
    kind: "EXACT_RATE_CARD" as const,
    stacking: "EXCLUSIVE" as const,
    priority: 1,
    enabled: true,
    match,
    rate_card: {
      ...baseCard,
      ...cardOverrides,
    },
  });

  expect(() =>
    validatePriceModifier(makeExactModifier({ model: "model-a" }, { model: "model-b" })),
  ).toThrow("match.model");

  expect(() =>
    validatePriceModifier(makeExactModifier({ model: "*" }, { model: "model-b" })),
  ).toThrow("match.model");

  expect(() => validatePriceModifier(makeExactModifier({}, { model: "model-b" }))).toThrow(
    "match.model",
  );

  expect(() =>
    validatePriceModifier(
      makeExactModifier(
        { model: "model-a", operation: "chat" },
        { model: "model-a", operation: "images" },
      ),
    ),
  ).toThrow("match.operation");

  expect(() =>
    validatePriceModifier(
      makeExactModifier(
        { model: "model-a", operation: "*" },
        { model: "model-a", operation: "images" },
      ),
    ),
  ).toThrow("match.operation");

  expect(() =>
    validatePriceModifier(
      makeExactModifier({ model: "model-a" }, { model: "model-a", operation: "images" }),
    ),
  ).toThrow("match.operation");

  expect(() =>
    validatePriceModifier(makeExactModifier({ model: "model-a" }, { model: "model-a" })),
  ).not.toThrow();

  expect(() =>
    validatePriceModifier(
      makeExactModifier({ model: "model-a" }, { model: "model-a", operation: "*" }),
    ),
  ).not.toThrow();

  expect(() =>
    validatePriceModifier(
      makeExactModifier(
        { model: "model-a", operation: "chat" },
        { model: "model-a", operation: "chat" },
      ),
    ),
  ).not.toThrow();

  expect(() =>
    validatePriceModifier(makeExactModifier({ model: "model-a" }, { model: "*" })),
  ).not.toThrow();

  expect(() =>
    validatePriceModifier(makeExactModifier({ model: "model-a", operation: "chat" })),
  ).not.toThrow();
});

test("an unavailable exact override shadows lower priority discounts", () => {
  const baseRates = { input_tokens: R("10"), output_tokens: R("30") };
  const overrides = [
    {
      id: "bad-exact",
      model_name: "m1",
      operation: "chat",
      override_kind: "EXACT_PRICE" as const,
      billing_price_id: "missing",
      multiplier_numerator: null,
      multiplier_denominator: null,
      enabled: true,
    },
    {
      id: "wild-half",
      model_name: "*",
      operation: "*",
      override_kind: "MULTIPLIER" as const,
      billing_price_id: null,
      multiplier_numerator: "1",
      multiplier_denominator: "2",
      enabled: true,
    },
  ];
  expect(
    resolveAccountPricingOverride({
      modelName: "m1",
      operation: "chat",
      currency: "USD",
      listRates: baseRates,
      overrides,
      exactPricesById: new Map(),
    }),
  ).toEqual({ kind: "NONE" });
});

test("account pricing applies the current valid exact price and otherwise the current valid multiplier in either input order", () => {
  const listRates = { input_tokens: R("12"), output_tokens: R("30") };
  const priceVersions = [
    ["free-input", { input_tokens: R("0"), output_tokens: R("2", "5") }],
    ["free-output", { input_tokens: R("5", "3"), output_tokens: R("0") }],
  ] as const;
  const exactPricesById = new Map(
    priceVersions.map(([id, rates]) => [id, { side: "CUSTOMER" as const, currency: "USD", rates }]),
  );
  for (const [numerator, denominator, inputRate, outputRate] of [
    ["1", "3", "4", "10"],
    ["3", "2", "18", "45"],
  ] as const) {
    const multiplier = {
      id: "account-default",
      model_name: "*",
      operation: "*",
      override_kind: "MULTIPLIER" as const,
      billing_price_id: null,
      multiplier_numerator: numerator,
      multiplier_denominator: denominator,
      enabled: true,
    };
    for (const [id, rates] of priceVersions) {
      for (const enabled of [false, true]) {
        const exact = {
          id: "model-specific",
          model_name: "m1",
          operation: "chat",
          override_kind: "EXACT_PRICE" as const,
          billing_price_id: id,
          multiplier_numerator: null,
          multiplier_denominator: null,
          enabled,
        };
        for (const overrides of [
          [exact, multiplier],
          [multiplier, exact],
        ]) {
          const resolved = resolveAccountPricingOverride({
            modelName: "m1",
            operation: "chat",
            currency: "USD",
            listRates,
            overrides,
            exactPricesById,
          });
          expect(resolved).toEqual(
            enabled
              ? {
                  kind: "EXACT_PRICE",
                  override_id: "model-specific",
                  billing_price_id: id,
                  rates,
                }
              : {
                  kind: "MULTIPLIER",
                  override_id: "account-default",
                  multiplier_numerator: numerator,
                  multiplier_denominator: denominator,
                  rates: { input_tokens: R(inputRate), output_tokens: R(outputRate) },
                },
          );
        }
      }
    }
  }
});
