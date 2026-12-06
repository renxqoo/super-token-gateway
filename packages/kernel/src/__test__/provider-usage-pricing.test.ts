import { expect, test } from "bun:test";
import { extractUsage, parseProviderJson, requestCharacters } from "@gateway/ai";
import type { Operation, Usage } from "@gateway/ai/values";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  quoteReservation,
  type Pricing,
  type ReservationPrice,
} from "../index.ts";

function cost(usage: Usage, pricing: Pricing): string {
  return calculateCompiledCostAtoms(usage, compilePricing(pricing)).toString();
}

function quoteForRequest(
  rows: ReservationPrice[],
  currency: string,
  operation: Operation,
  body: Record<string, unknown>,
  output: number,
) {
  return quoteReservation(
    rows,
    currency,
    {
      inputCharacters: requestCharacters(operation, body)?.toString(),
      images: operation === "images" || operation === "image_edits" ? (body.n ?? 1) : undefined,
    },
    output,
  );
}

test("preserves large integers and rejects floats/overflow", () => {
  expect(
    cost(
      { input_tokens: "9007199254740993" },
      { currency: "USD", rates: { input_tokens: { numerator: "3", denominator: "1" } } },
    ),
  ).toBe("27021597764222979");
  expect(() => cost({ input_tokens: "1.5" }, { currency: "USD", rates: {} })).toThrow();
  expect(() =>
    cost(
      { input_tokens: "99999999999999999999999999999999999999" },
      { currency: "USD", rates: { input_tokens: { numerator: "2", denominator: "1" } } },
    ),
  ).toThrow();
});

test("decimal durations price exactly without binary float drift or duplicate units", () => {
  const usage = extractUsage(
    parseProviderJson('{"usage":{"type":"duration","seconds":0.125}}'),
    "openai",
  );
  expect(usage).toEqual({ audio_seconds: "0.125", audio_ms: "125" });
  expect(
    cost(usage ?? {}, {
      currency: "USD",
      rates: { audio_seconds: { numerator: "8", denominator: "1" } },
    }),
  ).toBe("1");
  expect(
    cost(
      { audio_seconds: "0.000000000000000001" },
      {
        currency: "USD",
        rates: { audio_seconds: { numerator: "1000000000000000000", denominator: "1" } },
      },
    ),
  ).toBe("1");
  expect(() =>
    cost(
      { audio_seconds: "1" },
      {
        currency: "USD",
        rates: {
          audio_ms: { numerator: "1", denominator: "1" },
          audio_seconds: { numerator: "1", denominator: "1" },
        },
      },
    ),
  ).toThrow("one duration unit");
});

test("Anthropic cache TTL quantities contribute their own rates through one final rounding", () => {
  const pricing = compilePricing({
    currency: "USD",
    rates: {
      cache_write_5m_tokens: { numerator: "5", denominator: "4" },
      cache_write_1h_tokens: { numerator: "2", denominator: "1" },
    },
  });
  for (const short of [0, 1, 3, 4, 7]) {
    for (const long of [0, 1, 4, 9]) {
      const usage = extractUsage(
        {
          usage: {
            cache_creation_input_tokens: short + long,
            cache_creation: { ephemeral_5m_input_tokens: short, ephemeral_1h_input_tokens: long },
          },
        },
        "anthropic",
      );
      expect(usage).toEqual({
        cache_write_tokens: String(short + long),
        cache_write_5m_tokens: String(short),
        cache_write_1h_tokens: String(long),
      });
      expect(calculateCompiledCostAtoms(usage!, pricing)).toBe(
        BigInt(Math.ceil((5 * short + 8 * long) / 4)),
      );
    }
  }
});

test("mixed cache TTLs retain separately priced quantities instead of collapsing their costs", () => {
  const usage = extractUsage(
    {
      usage: {
        cache_creation_input_tokens: 200,
        cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 100 },
      },
    },
    "anthropic",
  );
  expect(usage).toEqual({
    cache_write_tokens: "200",
    cache_write_5m_tokens: "100",
    cache_write_1h_tokens: "100",
  });
  expect(
    calculateCompiledCostAtoms(
      usage!,
      compilePricing({
        currency: "USD",
        rates: {
          cache_write_5m_tokens: { numerator: "5", denominator: "4" },
          cache_write_1h_tokens: { numerator: "2", denominator: "1" },
        },
      }),
    ),
  ).toBe(325n);
});

test("inconsistent cache partitions and duplicate aggregate pricing cannot produce a charge", () => {
  expect(() =>
    extractUsage(
      {
        usage: {
          cache_creation_input_tokens: 201,
          cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 100 },
        },
      },
      "anthropic",
    ),
  ).toThrow("cache write");
  expect(() =>
    calculateCompiledCostAtoms(
      { cache_write_tokens: "2", cache_write_5m_tokens: "1", cache_write_1h_tokens: "1" },
      compilePricing({
        currency: "USD",
        rates: {
          cache_write_tokens: { numerator: "1", denominator: "1" },
          cache_write_5m_tokens: { numerator: "1", denominator: "1" },
        },
      }),
    ),
  ).toThrow("cache write");
});

test("character quotes count direct Unicode text from each protocol without billing media URLs", () => {
  const tariff: ReservationPrice = {
    provider_id: "text",
    id: "character-price",
    currency: "USD",
    rates: { characters: { numerator: "7", denominator: "1" } },
    ceilings: { characters: "100" },
    basis: "INPUT_CHARACTERS",
  };
  const inputs: [Operation, Record<string, unknown>][] = [
    ["completions", { prompt: ["a", "界😀"] }],
    ["embeddings", { input: ["a", "界😀"] }],
    [
      "chat",
      {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "a界😀" },
              { type: "image_url", image_url: { url: "https://example.invalid/long" } },
            ],
          },
        ],
      },
    ],
    ["messages", { system: "a", messages: [{ role: "user", content: "界😀" }] }],
    [
      "messages",
      {
        messages: [
          {
            role: "user",
            content: [
              {
                type: "search_result",
                title: "uncounted",
                content: [{ type: "text", text: "a界😀" }],
              },
            ],
          },
        ],
      },
    ],
    [
      "responses",
      {
        instructions: "a",
        input: [{ role: "user", content: [{ type: "input_text", text: "界😀" }] }],
      },
    ],
    [
      "gemini",
      { systemInstruction: { parts: [{ text: "a" }] }, contents: [{ parts: [{ text: "界😀" }] }] },
    ],
    [
      "gemini",
      {
        system_instruction: { parts: [{ text: "a" }] },
        contents: [{ parts: [{ text: "界😀" }, { inline_data: { data: "aW1hZ2U=" } }] }],
      },
    ],
    ["responses", { previous_response_id: "response-1", instructions: "a界😀" }],
  ];
  for (const [operation, input] of inputs) {
    expect(quoteForRequest([tariff], "USD", operation, input, 0)).toMatchObject({
      input_characters: "3",
      amount_atoms: "21",
    });
  }

  expect(() => quoteForRequest([tariff], "USD", "embeddings", { input: [101, 102] }, 0)).toThrow(
    "Input character count cannot be determined",
  );
  expect(() =>
    quoteForRequest(
      [tariff],
      "USD",
      "gemini",
      {
        systemInstruction: { parts: [{ text: "a" }] },
        system_instruction: { parts: [{ text: "界😀" }] },
        contents: [{ parts: [{ text: "x" }] }],
      },
      0,
    ),
  ).toThrow("Input character count cannot be determined");
  const fallback: ReservationPrice = {
    ...tariff,
    provider_id: "per-request",
    id: "request-price",
    rates: { requests: { numerator: "9", denominator: "1" } },
    ceilings: { requests: "1" },
    basis: "REQUEST_COMPLETION",
  };
  expect(
    quoteForRequest([tariff, fallback], "USD", "embeddings", { input: [101, 102] }, 0),
  ).toMatchObject({ amount_atoms: "9", prices: { "per-request": "request-price" } });
});
