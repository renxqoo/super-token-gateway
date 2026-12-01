import { describe, expect, test } from "bun:test";
import { SSEParser, extractUsage, parseProviderJson, stringifyExact } from "../index.ts";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  type Pricing,
  type Usage,
} from "@gateway/kernel";

function cost(usage: Usage, pricing: Pricing): string {
  return calculateCompiledCostAtoms(usage, compilePricing(pricing)).toString();
}

describe("precise cost and usage evidence", () => {
  test("uses original numeric literals rather than rounded JSON.parse quantities", () => {
    const value = parseProviderJson(
      '{"usage":{"input_tokens":9007199254740993,"output_tokens":2}}',
    );
    expect(extractUsage(value, "openai")?.input_tokens).toBe("9007199254740993");
    expect(stringifyExact(value)).toContain('"input_tokens":9007199254740993');
    expect(() =>
      extractUsage(
        parseProviderJson('{"usage":{"input_tokens":1.0000000000000001,"output_tokens":2}}'),
        "openai",
      ),
    ).toThrow("integer");
    expect(() =>
      extractUsage({ usage: { prompt_tokens: 10, input_tokens: 11 } }, "openai"),
    ).toThrow("aliases disagree");
    expect(stringifyExact(parseProviderJson('{"values":[9007199254740993]}'))).not.toBe(
      stringifyExact(parseProviderJson('{"values":[9007199254740992]}')),
    );
  });
  test("a rewritten output bound cannot resurrect the original numeric literal in a nested body", () => {
    const { body } = parseProviderJson(
      '{"body":{"max_tokens":9007199254740993,"reference":9007199254740995}}',
    ) as { body: Record<string, unknown> };
    body.max_tokens = 32;
    expect(stringifyExact(body)).toBe('{"max_tokens":32,"reference":9007199254740995}');
  });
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
  test("cache and reasoning are dialect-aware without double counting", () => {
    expect(
      extractUsage(
        {
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            prompt_tokens_details: { cached_tokens: 3 },
            completion_tokens_details: { reasoning_tokens: 2 },
          },
        },
        "openai",
      ),
    ).toEqual({
      input_tokens: "7",
      output_tokens: "5",
      cached_input_tokens: "3",
      reasoning_tokens: "2",
    });
    expect(
      extractUsage(
        {
          usage: {
            input_tokens: 7,
            output_tokens: 5,
            cache_read_input_tokens: 3,
            cache_creation_input_tokens: 2,
          },
        },
        "anthropic",
      ),
    ).toEqual({
      input_tokens: "7",
      output_tokens: "5",
      cached_input_tokens: "3",
      cache_write_tokens: "2",
    });
    expect(
      extractUsage(
        {
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 3,
            thoughtsTokenCount: 2,
            cachedContentTokenCount: 3,
          },
        },
        "gemini",
      ),
    ).toEqual({
      input_tokens: "7",
      output_tokens: "5",
      cached_input_tokens: "3",
      reasoning_tokens: "2",
    });
    expect(extractUsage({ content: "private output" }, "openai")).toBeUndefined();
  });
});

describe("bounded SSE parser", () => {
  test("handles every byte split, CRLF, Unicode, comments and multiline data", () => {
    const bytes = new TextEncoder().encode(
      ': comment\r\nevent: result\r\nid: 123\r\ndata: {"text":"北京🌍",\r\ndata: "n":1}\r\n\r\n',
    );
    for (let size = 1; size <= bytes.length; size++) {
      const parser = new SSEParser();
      const events = [];
      for (let offset = 0; offset < bytes.length; offset += size)
        events.push(...parser.feed(bytes.slice(offset, offset + size)));
      events.push(...parser.feed(new Uint8Array(), true));
      expect(events.length).toBe(1);
      expect(events[0]?.event).toBe("result");
      expect(events[0]?.id).toBe("123");
      expect(JSON.parse(events[0]?.data ?? "{}")).toEqual({ text: "北京🌍", n: 1 });
      expect(parser.incomplete).toBe(false);
    }
  });
  test("never turns incomplete EOF into a completed event", () => {
    for (const sep of ["\n", "\r", "\r\n"]) {
      const partial = new TextEncoder().encode(`event: message${sep}data: [DONE]${sep}`);
      for (let cut = 0; cut <= partial.byteLength; cut++) {
        const parser = new SSEParser();
        expect(parser.feed(partial.subarray(0, cut))).toEqual([]);
        expect(parser.feed(partial.subarray(cut), true)).toEqual([]);
        expect(parser.incomplete).toBe(true);
      }
      const complete = new SSEParser().feed(Buffer.concat([partial, Buffer.from(sep)]), true);
      expect(complete.map((event) => event.data)).toEqual(["[DONE]"]);
    }
    expect(() =>
      new SSEParser(16).feed(new TextEncoder().encode(`data: ${"x".repeat(40)}`)),
    ).toThrow();
  });

  test("symptom: CRLF separators are undercounted against the SSE event byte limit", () => {
    const encoder = new TextEncoder();
    const wire = encoder.encode("data: é\r\n\r\n");
    for (let split = 0; split <= wire.length; split++) {
      const exact = new SSEParser(12);
      expect([...exact.feed(wire.subarray(0, split)), ...exact.feed(wire.subarray(split))]).toEqual(
        [{ event: "message", data: "é", id: "", wire: "data: é\n\n" }],
      );
      const over = new SSEParser(11);
      expect(() => {
        over.feed(wire.subarray(0, split));
        over.feed(wire.subarray(split));
      }).toThrow("SSE event exceeds limit");
    }
  });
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

test("JSON structure budgets reject nesting before recursive reviver and classify upstream corruption", () => {
  expect(() => parseProviderJson("[".repeat(65) + "0" + "]".repeat(65))).toThrow("nesting");
  expect(() => parseProviderJson("{ broken")).toThrow("malformed JSON");
  expect(parseProviderJson('{"text":"escaped \\\" [{braces}]","value":0}')).toEqual({
    text: 'escaped \\" [{braces}]'.replace('\\"', '"'),
    value: 0,
  });
});
