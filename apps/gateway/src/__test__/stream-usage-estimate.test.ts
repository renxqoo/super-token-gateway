import { observeClientChunkPlaintext } from "../inference/provider-stream.ts";
import { expect, test } from "bun:test";
import type { Pricing } from "@gateway/kernel";
import type { PriceVersionRecord } from "@gateway/ledger";
import {
  buildEstimatedStreamUsage,
  buildModerationUsageFallback,
  canEstimateStreamSettlementError,
} from "../inference/usage.ts";

function makePrice(
  side: "CUSTOMER" | "SUPPLIER",
  basis: PriceVersionRecord["basis"] = "PROVIDER_USAGE",
  rates: Pricing["rates"] = {
    input_tokens: { numerator: "1", denominator: "1" },
    output_tokens: { numerator: "1", denominator: "1" },
  },
  ceilings: PriceVersionRecord["ceilings"] = { input_tokens: "1000", output_tokens: "1000" },
): PriceVersionRecord {
  return {
    id: crypto.randomUUID(),
    side,
    currency: "USD",
    basis,
    rates,
    ceilings,
    source_digest: "test",
  };
}

function pricingOf(price: PriceVersionRecord): Pricing {
  return { currency: price.currency, rates: price.rates };
}

test("symptom: buildEstimatedStreamUsage returns null instead of fabricating debt when observed usage exceeds customer or supplier hold", () => {
  const customerPrice = makePrice("CUSTOMER");
  const supplierPrice = makePrice("SUPPLIER");
  const body = JSON.stringify({ messages: [{ role: "user", content: "hello" }] });

  for (const [operation, observedUsage, heldCustomerAtoms, heldSupplierAtoms] of [
    ["messages", { input_tokens: "80" }, 50n, 500n],
    ["messages", { input_tokens: "80" }, 500n, 50n],
    ["chat", undefined, 0n, 500n],
    ["messages", { input_tokens: "50" }, 50n, 500n],
  ] as const) {
    expect(
      buildEstimatedStreamUsage({
        operation,
        customerPrice,
        supplierPrice,
        customerPricing: pricingOf(customerPrice),
        supplierPricing: pricingOf(supplierPrice),
        observedUsage,
        preparedBody: body,
        inputChars: undefined,
        outputStats: { asciiChars: 40, nonAsciiChars: 0, chunks: 1 },
        streamCompleted: false,
        heldCustomerAtoms,
        heldSupplierAtoms,
      }),
    ).toBeNull();
  }
});

test("symptom: interrupted non-PROVIDER_USAGE streams return null while completed streams settle normally", () => {
  const flatCustomer = makePrice(
    "CUSTOMER",
    "REQUEST_COMPLETION",
    { requests: { numerator: "100", denominator: "1" } },
    { requests: "1" },
  );
  const charCustomer = makePrice(
    "CUSTOMER",
    "INPUT_CHARACTERS",
    { characters: { numerator: "2", denominator: "1" } },
    { characters: "1000" },
  );
  const supplierPrice = makePrice("SUPPLIER");
  const body = JSON.stringify({ messages: [{ role: "user", content: "hello" }] });

  expect(
    buildEstimatedStreamUsage({
      operation: "chat",
      customerPrice: flatCustomer,
      supplierPrice,
      customerPricing: pricingOf(flatCustomer),
      supplierPricing: pricingOf(supplierPrice),
      observedUsage: undefined,
      preparedBody: body,
      inputChars: 5,
      outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
      streamCompleted: false,
      heldCustomerAtoms: 100n,
      heldSupplierAtoms: 500n,
    }),
  ).toBeNull();

  expect(
    buildEstimatedStreamUsage({
      operation: "chat",
      customerPrice: charCustomer,
      supplierPrice,
      customerPricing: pricingOf(charCustomer),
      supplierPricing: pricingOf(supplierPrice),
      observedUsage: undefined,
      preparedBody: body,
      inputChars: 5,
      outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
      streamCompleted: false,
      heldCustomerAtoms: 100n,
      heldSupplierAtoms: 500n,
    }),
  ).toBeNull();

  expect(
    buildEstimatedStreamUsage({
      operation: "chat",
      customerPrice: flatCustomer,
      supplierPrice,
      customerPricing: pricingOf(flatCustomer),
      supplierPricing: pricingOf(supplierPrice),
      observedUsage: undefined,
      preparedBody: body,
      inputChars: 5,
      outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
      streamCompleted: true,
      heldCustomerAtoms: 100n,
      heldSupplierAtoms: 500n,
    }),
  ).toEqual({
    usage: { input_tokens: "12", output_tokens: "5" },
    estimated: true,
  });
});

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: %s interrupted stream changes observed usage at the exact customer or supplier hold boundary",
  (operation) => {
    const customer = makePrice("CUSTOMER", "PROVIDER_USAGE", {
      input_tokens: { numerator: "1", denominator: "3" },
      output_tokens: { numerator: "4", denominator: "3" },
    });
    const supplier = makePrice("SUPPLIER", "PROVIDER_USAGE", {
      input_tokens: { numerator: "3", denominator: "2" },
      output_tokens: { numerator: "1", denominator: "2" },
    });
    for (const [input, output] of [
      [2n, 3n],
      [11n, 13n],
      [9007199254740993n, 7n],
    ] as const) {
      const customerAtoms = (input + 4n * output + 2n) / 3n;
      const supplierAtoms = (3n * input + output + 1n) / 2n;
      const usage = { input_tokens: String(input), output_tokens: String(output) };
      for (const customerDelta of [-1n, 0n, 1n]) {
        for (const supplierDelta of [-1n, 0n, 1n]) {
          const result = buildEstimatedStreamUsage({
            operation,
            customerPrice: customer,
            supplierPrice: supplier,
            customerPricing: pricingOf(customer),
            supplierPricing: pricingOf(supplier),
            observedUsage: usage,
            preparedBody: "unused when counts are exact",
            inputChars: undefined,
            outputStats: { asciiChars: 1, nonAsciiChars: 0, chunks: 1 },
            streamCompleted: false,
            finalOutputUsage: true,
            heldCustomerAtoms: customerAtoms + customerDelta,
            heldSupplierAtoms: supplierAtoms + supplierDelta,
          });
          expect(
            result,
            `input=${input} output=${output} adjustment=${customerDelta}/${supplierDelta}`,
          ).toEqual(customerDelta < 0n || supplierDelta < 0n ? null : { usage, estimated: false });
        }
      }
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "property: %s requires completion when either pricing side depends on request completion or input characters",
  (operation) => {
    const bases = ["PROVIDER_USAGE", "REQUEST_COMPLETION", "INPUT_CHARACTERS"] as const;
    function forBasis(side: PriceVersionRecord["side"], basis: (typeof bases)[number]) {
      const unit = { numerator: "1", denominator: "1" };
      const rates = {
        PROVIDER_USAGE: { input_tokens: unit, output_tokens: unit },
        REQUEST_COMPLETION: { requests: unit },
        INPUT_CHARACTERS: { characters: unit },
      };
      return makePrice(side, basis, rates[basis]);
    }
    const usage = { input_tokens: "7", output_tokens: "5" };
    for (const customerBasis of bases) {
      for (const supplierBasis of bases) {
        const customer = forBasis("CUSTOMER", customerBasis);
        const supplier = forBasis("SUPPLIER", supplierBasis);
        for (const streamCompleted of [false, true]) {
          const result = buildEstimatedStreamUsage({
            operation,
            customerPrice: customer,
            supplierPrice: supplier,
            customerPricing: pricingOf(customer),
            supplierPricing: pricingOf(supplier),
            observedUsage: usage,
            preparedBody: "hello",
            inputChars: 5,
            outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
            streamCompleted,
            finalOutputUsage: true,
            heldCustomerAtoms: 100n,
            heldSupplierAtoms: 100n,
          });
          const tokenOnly =
            customerBasis === "PROVIDER_USAGE" && supplierBasis === "PROVIDER_USAGE";
          expect(result, `${customerBasis}/${supplierBasis}, completed=${streamCompleted}`).toEqual(
            streamCompleted || tokenOnly ? { usage, estimated: false } : null,
          );
        }
      }
    }
  },
);

test("buildEstimatedStreamUsage validates cache write TTL partitions, supplier clamping, and non-estimated passthrough", () => {
  const splitPrice = makePrice(
    "CUSTOMER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
      cache_write_5m_tokens: { numerator: "2", denominator: "1" },
      cache_write_1h_tokens: { numerator: "3", denominator: "1" },
    },
    { input_tokens: "1000", output_tokens: "1000" },
  );
  const supplierPrice = makePrice(
    "SUPPLIER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "10", denominator: "1" },
      output_tokens: { numerator: "10", denominator: "1" },
    },
    { input_tokens: "1000", output_tokens: "1000" },
  );
  const body = JSON.stringify({ messages: [{ role: "user", content: "hello" }] });

  expect(
    buildEstimatedStreamUsage({
      operation: "messages",
      customerPrice: splitPrice,
      supplierPrice,
      customerPricing: pricingOf(splitPrice),
      supplierPricing: pricingOf(supplierPrice),
      observedUsage: { input_tokens: "10", cache_write_tokens: "20" },
      preparedBody: body,
      inputChars: undefined,
      outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
      streamCompleted: false,
      heldCustomerAtoms: 1000n,
      heldSupplierAtoms: 1000n,
    }),
  ).toBeNull();

  const validCache = buildEstimatedStreamUsage({
    operation: "messages",
    customerPrice: splitPrice,
    supplierPrice,
    customerPricing: pricingOf(splitPrice),
    supplierPricing: pricingOf(supplierPrice),
    observedUsage: {
      input_tokens: "10",
      cache_write_tokens: "20",
      cache_write_5m_tokens: "12",
      cache_write_1h_tokens: "8",
    },
    preparedBody: body,
    inputChars: undefined,
    outputStats: { asciiChars: 400, nonAsciiChars: 0, chunks: 1 },
    streamCompleted: false,
    heldCustomerAtoms: 1000n,
    heldSupplierAtoms: 250n,
  });
  expect(validCache).not.toBeNull();
  expect(validCache!.estimated).toBe(true);
  expect(Number(validCache!.usage.output_tokens)).toBe(15);

  const exactObserved = buildEstimatedStreamUsage({
    operation: "chat",
    customerPrice: makePrice("CUSTOMER"),
    supplierPrice: makePrice("SUPPLIER"),
    customerPricing: pricingOf(makePrice("CUSTOMER")),
    supplierPricing: pricingOf(makePrice("SUPPLIER")),
    observedUsage: { input_tokens: "10", output_tokens: "12" },
    preparedBody: body,
    inputChars: undefined,
    outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
    streamCompleted: false,
    heldCustomerAtoms: 100n,
    heldSupplierAtoms: 100n,
  });
  expect(exactObserved).toEqual({
    usage: { input_tokens: "10", output_tokens: "12" },
    estimated: false,
  });

  expect(
    buildEstimatedStreamUsage({
      operation: "chat",
      customerPrice: makePrice("CUSTOMER"),
      supplierPrice: makePrice("SUPPLIER"),
      customerPricing: pricingOf(makePrice("CUSTOMER")),
      supplierPricing: pricingOf(makePrice("SUPPLIER")),
      observedUsage: { input_tokens: "80", output_tokens: "30" },
      preparedBody: body,
      inputChars: undefined,
      outputStats: { asciiChars: 20, nonAsciiChars: 0, chunks: 1 },
      streamCompleted: false,
      heldCustomerAtoms: 100n,
      heldSupplierAtoms: 100n,
    }),
  ).toBeNull();
});

test.each([4, 11, 40, 81])(
  "symptom: an insufficient hold can reduce provider-reported Gemini reasoning usage of %i",
  (reasoning) => {
    const customerPrice = makePrice("CUSTOMER");
    const supplierPrice = makePrice("SUPPLIER");
    const input = 10;
    const budget = BigInt(input + reasoning);
    const estimate = (heldCustomerAtoms: bigint, heldSupplierAtoms: bigint) =>
      buildEstimatedStreamUsage({
        operation: "gemini",
        customerPrice,
        supplierPrice,
        customerPricing: pricingOf(customerPrice),
        supplierPricing: pricingOf(supplierPrice),
        observedUsage: { input_tokens: String(input), reasoning_tokens: String(reasoning) },
        preparedBody: JSON.stringify({ contents: [{ parts: [{ text: "Hi" }] }] }),
        inputChars: undefined,
        outputStats: { asciiChars: 8, nonAsciiChars: 0, chunks: 1 },
        streamCompleted: true,
        heldCustomerAtoms,
        heldSupplierAtoms,
      });
    expect(estimate(budget, budget)).toEqual({
      usage: {
        input_tokens: String(input),
        output_tokens: String(reasoning),
        reasoning_tokens: String(reasoning),
      },
      estimated: true,
    });
    expect(estimate(budget - 1n, budget)).toBeNull();
    expect(estimate(budget, budget - 1n)).toBeNull();
  },
);

test("symptom: moderation estimation miscounts CJK text or reduces provider-reported reasoning usage", () => {
  const customerPrice = makePrice(
    "CUSTOMER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "2", denominator: "1" },
    },
    { input_tokens: "100", output_tokens: "100" },
  );
  const supplierPrice = makePrice(
    "SUPPLIER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "5", denominator: "1" },
    },
    { input_tokens: "100", output_tokens: "100" },
  );
  const cjkBody = JSON.stringify({
    messages: [{ role: "user", content: "测试中文提示词内容".repeat(4) }],
  });

  const cjkUnclamped = buildModerationUsageFallback(undefined, 32, 20, {
    preparedBody: cjkBody,
    outputStats: { asciiChars: 0, nonAsciiChars: 20, chunks: 1 },
    customerPrice,
    supplierPrice,
    customerPricing: pricingOf(customerPrice),
    supplierPricing: pricingOf(supplierPrice),
    heldCustomerAtoms: 1000n,
    heldSupplierAtoms: 1000n,
  });
  expect(Number(cjkUnclamped!.input_tokens)).toBeGreaterThan(32);
  expect(cjkUnclamped!.output_tokens).toBe("20");

  const supplierClamped = buildModerationUsageFallback({ input_tokens: "10" }, 32, 20, {
    preparedBody: cjkBody,
    outputStats: { asciiChars: 0, nonAsciiChars: 20, chunks: 1 },
    customerPrice,
    supplierPrice,
    customerPricing: pricingOf(customerPrice),
    supplierPricing: pricingOf(supplierPrice),
    heldCustomerAtoms: 1000n,
    heldSupplierAtoms: 45n,
  });
  expect(supplierClamped!.input_tokens).toBe("10");
  expect(Number(supplierClamped!.output_tokens)).toBe(7);

  const ceilingClamped = buildModerationUsageFallback(undefined, 2000, 2000, {
    preparedBody: "中".repeat(500),
    outputStats: { asciiChars: 0, nonAsciiChars: 500, chunks: 1 },
    customerPrice,
    supplierPrice,
    customerPricing: pricingOf(customerPrice),
    supplierPricing: pricingOf(supplierPrice),
    heldCustomerAtoms: 10_000n,
    heldSupplierAtoms: 10_000n,
  });
  expect(ceilingClamped).toEqual({ input_tokens: "100", output_tokens: "100" });

  const reasoningLifted = buildModerationUsageFallback(
    { input_tokens: "10", reasoning_tokens: "40" },
    10,
    8,
    {
      preparedBody: cjkBody,
      outputStats: { asciiChars: 8, nonAsciiChars: 0, chunks: 1 },
      customerPrice,
      supplierPrice,
      customerPricing: pricingOf(customerPrice),
      supplierPricing: pricingOf(supplierPrice),
      heldCustomerAtoms: 1000n,
      heldSupplierAtoms: 1000n,
    },
  );
  expect(reasoningLifted).toEqual({
    input_tokens: "10",
    output_tokens: "40",
    reasoning_tokens: "40",
  });

  const reasoningClamped = buildModerationUsageFallback(
    { input_tokens: "10", reasoning_tokens: "40" },
    10,
    8,
    {
      preparedBody: cjkBody,
      outputStats: { asciiChars: 8, nonAsciiChars: 0, chunks: 1 },
      customerPrice,
      supplierPrice,
      customerPricing: pricingOf(customerPrice),
      supplierPricing: pricingOf(supplierPrice),
      heldCustomerAtoms: 50n,
      heldSupplierAtoms: 1000n,
    },
  );
  expect(reasoningClamped).toBeNull();

  const ttlSplitPrice = makePrice(
    "CUSTOMER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
      cache_write_5m_tokens: { numerator: "2", denominator: "1" },
      cache_write_1h_tokens: { numerator: "3", denominator: "1" },
    },
    { input_tokens: "100", output_tokens: "100" },
  );
  expect(
    buildModerationUsageFallback({ input_tokens: "10", cache_write_tokens: "20" }, 10, 8, {
      preparedBody: cjkBody,
      outputStats: { asciiChars: 8, nonAsciiChars: 0, chunks: 1 },
      customerPrice: ttlSplitPrice,
      supplierPrice,
      customerPricing: pricingOf(ttlSplitPrice),
      supplierPricing: pricingOf(supplierPrice),
      heldCustomerAtoms: 1000n,
      heldSupplierAtoms: 1000n,
    }),
  ).toBeNull();
});

test.each([
  { cache_write_tokens: "40" },
  { cached_input_tokens: "40" },
  { cached_input_tokens: "15", cache_write_tokens: "25" },
])(
  "symptom: a blocked stream without input usage bills cached prompt tokens twice (%j)",
  (observed) => {
    const rate = { numerator: "1", denominator: "1" };
    const rates = {
      input_tokens: rate,
      cached_input_tokens: rate,
      cache_write_tokens: rate,
      output_tokens: rate,
    };
    const ceilings = {
      input_tokens: "1000",
      cached_input_tokens: "1000",
      cache_write_tokens: "1000",
      output_tokens: "1000",
    };
    const customerPrice = makePrice("CUSTOMER", "PROVIDER_USAGE", rates, ceilings);
    const supplierPrice = makePrice("SUPPLIER", "PROVIDER_USAGE", rates, ceilings);
    const settle = (reported: Record<string, string>) =>
      buildModerationUsageFallback({ ...reported, output_tokens: "8" }, 400, 32, {
        preparedBody: "a".repeat(400),
        outputStats: { asciiChars: 32, nonAsciiChars: 0, chunks: 1 },
        customerPrice,
        supplierPrice,
        customerPricing: pricingOf(customerPrice),
        supplierPricing: pricingOf(supplierPrice),
        heldCustomerAtoms: 1000n,
        heldSupplierAtoms: 1000n,
      });
    const promptTokens = (usage: ReturnType<typeof settle>) =>
      Number(usage?.input_tokens) +
      Number(usage?.cached_input_tokens ?? 0) +
      Number(usage?.cache_write_tokens ?? 0);

    const uncached = promptTokens(settle({ cached_input_tokens: "0", cache_write_tokens: "0" }));
    expect(uncached).toBe(100);
    expect(promptTokens(settle(observed))).toBe(100);
  },
);

test("buildEstimatedStreamUsage preserves Anthropic input and cache counts on mid-stream disconnect and estimates tool/reasoning-only chunks", () => {
  const customerPrice = makePrice(
    "CUSTOMER",
    "PROVIDER_USAGE",
    {
      input_tokens: { numerator: "1", denominator: "1" },
      cached_input_tokens: { numerator: "1", denominator: "10" },
      cache_write_tokens: { numerator: "2", denominator: "1" },
      output_tokens: { numerator: "5", denominator: "1" },
    },
    {
      input_tokens: "10000",
      cached_input_tokens: "10000",
      cache_write_tokens: "1000",
      output_tokens: "1000",
    },
  );
  const supplierPrice = makePrice("SUPPLIER");
  const body = JSON.stringify({ messages: [{ role: "user", content: "hi" }] });

  const anthropicCut = buildEstimatedStreamUsage({
    operation: "messages",
    customerPrice,
    supplierPrice,
    customerPricing: pricingOf(customerPrice),
    supplierPricing: pricingOf(supplierPrice),
    observedUsage: {
      input_tokens: "30",
      cached_input_tokens: "2000",
      cache_write_tokens: "100",
    },
    preparedBody: body,
    inputChars: undefined,
    outputStats: { asciiChars: 40, nonAsciiChars: 0, chunks: 2 },
    streamCompleted: false,
    heldCustomerAtoms: 5000n,
    heldSupplierAtoms: 5000n,
  });
  expect(anthropicCut).toEqual({
    usage: {
      input_tokens: "30",
      cached_input_tokens: "2000",
      cache_write_tokens: "100",
      output_tokens: "10",
    },
    estimated: true,
  });

  const toolStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  observeClientChunkPlaintext(toolStats, "chat", {
    choices: [
      {
        delta: {
          tool_calls: [{ function: { name: "get_weather", arguments: '{"city":"Tokyo"}' } }],
        },
      },
    ],
  });
  observeClientChunkPlaintext(toolStats, "responses", {
    type: "response.output_item.added",
    item: { type: "function_call", name: "lookup" },
  });
  observeClientChunkPlaintext(toolStats, "responses", {
    type: "response.function_call_arguments.delta",
    delta: '{"id":42}',
  });
  observeClientChunkPlaintext(toolStats, "messages", {
    type: "content_block_delta",
    delta: { thinking: "reasoning silently" },
  });
  observeClientChunkPlaintext(toolStats, "gemini", {
    candidates: [
      { content: { parts: [{ functionCall: { name: "search", args: { q: "news" } } }] } },
    ],
  });
  expect(toolStats.chunks).toBeGreaterThan(0);
  expect(toolStats.asciiChars).toBeGreaterThan(40);

  const toolOnlyEst = buildEstimatedStreamUsage({
    operation: "chat",
    customerPrice: makePrice("CUSTOMER"),
    supplierPrice,
    customerPricing: pricingOf(makePrice("CUSTOMER")),
    supplierPricing: pricingOf(supplierPrice),
    observedUsage: undefined,
    preparedBody: body,
    inputChars: undefined,
    outputStats: toolStats,
    streamCompleted: false,
    heldCustomerAtoms: 1000n,
    heldSupplierAtoms: 1000n,
  });
  expect(toolOnlyEst).not.toBeNull();
  expect(Number(toolOnlyEst!.usage.output_tokens)).toBeGreaterThan(0);

  for (const estimable of [
    "stream_interrupted",
    "stream_truncated",
    "client_aborted",
    "upstream_timeout",
    "upstream_stream_idle_timeout",
  ]) {
    expect(canEstimateStreamSettlementError(estimable), estimable).toBe(true);
  }
  for (const nonEstimable of [
    "provider_stream_error",
    "invalid_upstream",
    "unexpected_trailing_event",
  ]) {
    expect(canEstimateStreamSettlementError(nonEstimable), nonEstimable).toBe(false);
  }
});

test("symptom: stream and moderation fallbacks fail closed when authorized hosted tools or priced non-token snapshot dimensions are unobserved", () => {
  const custPrice = makePrice("CUSTOMER");
  const supPrice = makePrice("SUPPLIER");
  const wsSnapshot = {
    version: 1 as const,
    rated_at: "2026-06-15T12:00:00Z",
    side: "CUSTOMER" as const,
    currency: "USD",
    base_currency: "USD",
    rate_card_id: custPrice.id,
    basis: "PROVIDER_USAGE" as const,
    effective_card: {
      id: custPrice.id,
      side: "CUSTOMER" as const,
      currency: "USD",
      basis: "PROVIDER_USAGE" as const,
      rates: {
        input_tokens: { numerator: "1", denominator: "1" },
        output_tokens: { numerator: "2", denominator: "1" },
        web_search_calls: { numerator: "500", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "100", web_search_calls: "3" },
    },
    matched_matrix_index: null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    combined_multiplier: { numerator: "1", denominator: "1" },
  };
  const body = JSON.stringify({ model: "gpt-ws", input: "search" });
  const outputStats = { asciiChars: 40, nonAsciiChars: 0, chunks: 2 };

  expect(
    buildEstimatedStreamUsage({
      operation: "responses",
      customerPrice: custPrice,
      supplierPrice: supPrice,
      customerPricing: pricingOf(custPrice),
      supplierPricing: pricingOf(supPrice),
      customerSnapshot: wsSnapshot,
      authorizedHostedTools: new Set(["web_search_calls"]),
      observedUsage: undefined,
      preparedBody: body,
      inputChars: 6,
      outputStats,
      streamCompleted: false,
      heldCustomerAtoms: 5000n,
      heldSupplierAtoms: 5000n,
    }),
  ).toBeNull();

  expect(
    buildEstimatedStreamUsage({
      operation: "responses",
      customerPrice: custPrice,
      supplierPrice: supPrice,
      customerPricing: pricingOf(custPrice),
      supplierPricing: pricingOf(supPrice),
      customerSnapshot: wsSnapshot,
      observedUsage: undefined,
      preparedBody: body,
      inputChars: 6,
      outputStats,
      streamCompleted: true,
      heldCustomerAtoms: 5000n,
      heldSupplierAtoms: 5000n,
    }),
  ).toBeNull();

  expect(
    buildEstimatedStreamUsage({
      operation: "responses",
      customerPrice: custPrice,
      supplierPrice: supPrice,
      customerPricing: pricingOf(custPrice),
      supplierPricing: pricingOf(supPrice),
      customerSnapshot: wsSnapshot,
      authorizedHostedTools: new Set(),
      observedUsage: { input_tokens: "5" },
      preparedBody: body,
      inputChars: 6,
      outputStats,
      streamCompleted: true,
      heldCustomerAtoms: 5000n,
      heldSupplierAtoms: 5000n,
    }),
  ).toEqual({
    usage: { input_tokens: "5", output_tokens: "10", web_search_calls: "0" },
    estimated: true,
  });

  expect(
    buildModerationUsageFallback(undefined, 20, 40, {
      preparedBody: body,
      outputStats,
      customerPrice: custPrice,
      supplierPrice: supPrice,
      customerPricing: pricingOf(custPrice),
      supplierPricing: pricingOf(supPrice),
      customerSnapshot: wsSnapshot,
      authorizedHostedTools: new Set(["web_search_calls"]),
      heldCustomerAtoms: 5000n,
      heldSupplierAtoms: 5000n,
    }),
  ).toBeNull();

  const observedComplete = buildEstimatedStreamUsage({
    operation: "responses",
    customerPrice: custPrice,
    supplierPrice: supPrice,
    customerPricing: pricingOf(custPrice),
    supplierPricing: pricingOf(supPrice),
    customerSnapshot: wsSnapshot,
    authorizedHostedTools: new Set(["web_search_calls"]),
    observedUsage: { web_search_calls: "1" },
    preparedBody: body,
    inputChars: 6,
    outputStats,
    streamCompleted: false,
    heldCustomerAtoms: 5000n,
    heldSupplierAtoms: 5000n,
  });
  expect(observedComplete).not.toBeNull();
  expect(observedComplete!.usage.web_search_calls).toBe("1");
});

test("symptom: moderation estimation accepts flat settlement with a missing rated duration", () => {
  const customerPrice = makePrice("CUSTOMER");
  const supplierPrice = makePrice("SUPPLIER", "PROVIDER_USAGE", {
    audio_seconds: { numerator: "2", denominator: "1" },
  });
  const fallback = (usage: {
    input_tokens: string;
    output_tokens: string;
    audio_seconds?: string;
  }) =>
    buildModerationUsageFallback(usage, 4, 4, {
      preparedBody: "text",
      outputStats: { asciiChars: 4, nonAsciiChars: 0, chunks: 1 },
      customerPrice,
      supplierPrice,
      customerPricing: pricingOf(customerPrice),
      supplierPricing: pricingOf(supplierPrice),
      heldCustomerAtoms: 100n,
      heldSupplierAtoms: 100n,
    });
  expect(fallback({ input_tokens: "2", output_tokens: "1" })).toBeNull();
  expect(fallback({ input_tokens: "2", output_tokens: "1", audio_seconds: "1.5" })).toEqual({
    input_tokens: "2",
    output_tokens: "1",
    audio_seconds: "1.5",
  });
});
