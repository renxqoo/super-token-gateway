import { expect, test } from "bun:test";
import {
  geminiFields,
  jsonFrames,
  messageEnd,
  sourceFrames,
  start,
  textBlock,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const rate = { numerator: "1", denominator: "1" };
const counts = { input_tokens: 11, output_tokens: 0 };
function measure(fast: boolean, inner: object, outer: object) {
  return invokeInference(
    sourceFrames([
      { ...start, message: { ...start.message, usage: { ...counts, ...inner } }, usage: outer },
      ...textBlock(0, "hi"),
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 8 } },
      { type: "message_stop" },
    ]),
    {
      stream: true,
      fast,
      upstreamKind: "anthropic",
      customerRates: { input_tokens: rate, cache_write_tokens: rate, output_tokens: rate },
      fields: { stream_options: { include_usage: true } },
    },
  );
}

test.each([true, false])(
  "conflicting Messages counters permit a charge (fast=%s)",
  async (fast) => {
    for (const [a, b] of [
      [{ cache_creation_input_tokens: 12 }, { cache_creation_input_tokens: 55 }],
      [
        { cache_creation_input_tokens: 12 },
        { cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 8 } },
      ],
      [{ cache_read_input_tokens: 5 }, { cache_read_input_tokens: 6 }],
      [{ input_tokens: 11 }, { input_tokens: 12 }],
      [
        { server_tool_use: { web_search_requests: 2 } },
        { server_tool_use: { web_search_requests: 3 } },
      ],
      [{ server_tool_use: { code_execution_requests: 0 } }, { code_interpreter_sessions: 1 }],
    ] as const) {
      for (const [inner, outer] of [
        [a, b],
        [b, a],
      ] as const) {
        const result = await measure(fast, inner, outer);
        const evidence = JSON.stringify({ inner, outer });
        expect(result.settledUsages, evidence).toEqual([]);
        expect(result.finalized, evidence).toEqual(["UNKNOWN"]);
        expect(result.wire, evidence).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each([true, false])(
  "disjoint Messages counters lose cache usage or bill twice (fast=%s)",
  async (fast) => {
    const total = { cache_creation_input_tokens: 12 };
    const detail = {
      cache_creation: { ephemeral_5m_input_tokens: 5, ephemeral_1h_input_tokens: 7 },
      cache_read_input_tokens: 6,
    };
    for (const [inner, outer] of [
      [total, detail],
      [detail, total],
      [{ ...total, ...detail }, total],
    ] as const) {
      const result = await measure(fast, inner, outer);
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        {
          input_tokens: "11",
          output_tokens: "8",
          cache_write_tokens: "12",
          cache_write_5m_tokens: "5",
          cache_write_1h_tokens: "7",
          cached_input_tokens: "6",
        },
      ]);
    }
  },
);

function toolStream(input: object, pieces: string[], measured = true) {
  return sourceFrames([
    start,
    {
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "call1", name: "get", input },
    },
    ...pieces.map((partial_json) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json },
    })),
    { type: "content_block_stop", index: 0 },
    ...(measured
      ? messageEnd
      : [{ type: "message_delta", delta: { stop_reason: "tool_use" } }, { type: "message_stop" }]),
  ]);
}

test.each(["chat", "responses", "gemini"] as const)(
  "Messages tool arguments disappear in %s when no delta follows",
  async (operation) => {
    const args = { city: "Tokyo", selection: { ids: [0, 7] } };
    const split = JSON.stringify(args);
    for (const fast of [true, false]) {
      for (const [input, pieces, expected] of [
        [args, [], args],
        [{}, [], {}],
        [{}, [split.slice(0, 5), split.slice(5)], args],
      ] as const) {
        const result = await invokeInference(toolStream(input, [...pieces]), {
          stream: true,
          fast,
          operation,
          upstreamKind: "anthropic",
          fields:
            operation === "chat"
              ? {}
              : operation === "responses"
                ? { input: "hello" }
                : geminiFields,
        });
        const frames = jsonFrames(result.wire);
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        if (operation === "gemini") {
          const parts = frames.flatMap((f) => f.candidates?.[0]?.content?.parts ?? []);
          expect(parts.flatMap((p) => (p.functionCall ? [p.functionCall.args] : []))).toEqual([
            expected,
          ]);
        } else {
          const data =
            operation === "chat"
              ? frames
                  .flatMap((f) => f.choices?.[0]?.delta?.tool_calls ?? [])
                  .map((c) => c.function.arguments ?? "")
                  .join("")
              : frames.find((f) => f.type === "response.completed")?.response.output[0].arguments;
          expect(data).toBe(JSON.stringify(expected));
        }
      }
    }
  },
);

test("a complete Messages tool object followed by a second JSON object silently changes the arguments", async () => {
  const result = await invokeInference(toolStream({ city: "Tokyo" }, ['{"city":"Paris"}']), {
    stream: true,
    upstreamKind: "anthropic",
  });
  expect(result.wire).toContain("conversion_loss");
  expect(result.settledUsages).toEqual([]);
});

test.each(["messages", "chat", "responses", "gemini"] as const)(
  "an empty tool input bills differently depending on the %s stream target",
  async (operation) => {
    const fields =
      operation === "gemini"
        ? geminiFields
        : operation === "responses"
          ? { input: "hello" }
          : operation === "messages"
            ? { max_tokens: 64 }
            : {};
    for (const fast of [true, false]) {
      for (const pieces of [[], ["{}"], ["", "{", "}"]]) {
        for (const estimate of [false, true]) {
          const result = await invokeInference(toolStream({}, pieces, false), {
            operation,
            fields,
            fast,
            stream: true,
            upstreamKind: "anthropic",
            configOverrides: { streamEstimatedSettlement: estimate },
          });
          const detail = JSON.stringify({ fast, operation, pieces, estimate });
          expect(result.finalized, detail).toEqual([estimate ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, detail).toEqual(
            estimate ? [{ input_tokens: "11", output_tokens: "2" }] : [],
          );
        }
      }
    }
  },
);

function messagesReport(fast: boolean, initial: object, envelope: object, delta: object) {
  return invokeInference(
    sourceFrames([
      {
        ...start,
        message: { ...start.message, usage: { ...counts, ...initial } },
        usage: envelope,
      },
      ...textBlock(0, "ok"),
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 8, ...delta },
      },
      { type: "message_stop" },
    ]),
    {
      operation: "messages",
      stream: true,
      fast,
      upstreamKind: "anthropic",
      fields: { max_tokens: 20 },
    },
  );
}

test.each([true, false])(
  "symptom: Messages loses premium pricing evidence in a second envelope or later frame (fast=%s)",
  async (fast) => {
    for (const [key, normal, premium] of [
      ["speed", "standard", "fast"],
      ["inference_geo", "global", "us"],
    ] as const) {
      for (const values of [
        [normal, normal.toUpperCase(), "not_available"],
        [undefined, normal, undefined],
        [premium, undefined, undefined],
        [premium, normal, normal],
        [normal, premium, normal],
        [premium, undefined, normal],
        [normal, undefined, premium],
      ] as const) {
        const [inner, outer, last] = values;
        const result = await messagesReport(
          fast,
          { [key]: inner },
          { input_tokens: 11, [key]: outer },
          { [key]: last },
        );
        const label = JSON.stringify({ key, values, wire: result.wire });
        if (values.some((value) => value === premium)) {
          expect(result.finalized, label).toEqual(["UNKNOWN"]);
          expect(result.settledInputs, label).toEqual([]);
          expect(result.wire, label).toContain("upstream_fee_unconfirmed");
        } else {
          expect(result.finalized, label).toEqual(["SETTLED"]);
          expect(result.settledInputs[0]?.diagnostics?.details.upstream_pricing_attributes).toEqual(
            { [key]: normal },
          );
        }
      }
    }
  },
);

test.each([
  ["input_tokens", "input_tokens"],
  ["cache_read_input_tokens", "cached_input_tokens"],
  ["cache_creation_input_tokens", "cache_write_tokens"],
] as const)(
  "property: the latest explicit Messages %s snapshot replaces opening evidence including zero",
  async (key, dimension) => {
    for (const fast of [false, true]) {
      for (const next of [undefined, 11, 12, 10, 0]) {
        const result = await messagesReport(fast, { [key]: 11 }, {}, { [key]: next });
        const label = JSON.stringify({ key, next, fast, wire: result.wire });
        expect(result.finalized, label).toEqual(["SETTLED"]);
        expect(result.settledUsages[0]?.[dimension], label).toBe(String(next ?? 11));
      }
    }
  },
);
