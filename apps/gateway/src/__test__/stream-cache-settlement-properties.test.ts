import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  chat,
  chatStream,
  completion,
  sourceFrames,
  options,
  passthrough,
  start,
  textBlock,
  messageEnd,
} from "./conversation-moderation-fixture.ts";

test.each(["chat", "completions"] as const)(
  "property: %s raw cumulative output cannot fall before settlement",
  async (operation) => {
    for (const count of [2, 8, 12]) {
      const make = (final: boolean) =>
        operation === "chat"
          ? chat(final ? {} : { content: "test" }, final ? "stop" : null)
          : completion(final ? "" : "test", { finish_reason: final ? "stop" : null });
      const wire = sourceFrames(
        [
          { ...make(false), usage: { prompt_tokens: 11, completion_tokens: 8 } },
          { ...make(true), usage: { prompt_tokens: 11, completion_tokens: count } },
        ],
        true,
      );
      const result = await invokeInference(wire, {
        ...options,
        operation,
        ...(operation === "chat" ? { upstreamConfig: passthrough } : { fields: { prompt: "hi" } }),
      });
      expect(result.finalized, result.wire).toEqual([count < 8 ? "UNKNOWN" : "SETTLED"]);
      if (count < 8) expect(result.wire).toContain("usage_alias_conflict");
      else expect(result.settledUsages[0]?.output_tokens).toBe(String(count));
    }
  },
);

test.each([false, true])(
  "property: passthrough Chat releases its stop frame only after settlement (failure=%s)",
  async (failSettlement) => {
    const result = await invokeInference(chatStream({ content: "prefix" }), {
      ...options,
      upstreamConfig: passthrough,
      failSettlement,
    });
    expect(result.wire).toContain("prefix");
    expect(result.finalized).toEqual([failSettlement ? "UNKNOWN" : "SETTLED"]);
    expect(result.wire.includes('"finish_reason":"stop"')).toBe(!failSettlement);
    expect(result.wire.includes("[DONE]")).toBe(!failSettlement);
  },
);

test.each(["event", "type"] as const)(
  "property: passthrough Responses fails on response.failed in the %s before a later completion",
  async (source) => {
    const data = JSON.stringify({
      type: source === "type" ? "response.failed" : "vendor_event",
      response: { error: { message: "private diagnostics" } },
    });
    const wire =
      (source === "event" ? "event: response.failed\n" : "") +
      "data: " +
      data +
      "\n\n" +
      sourceFrames([
        {
          type: "response.completed",
          response: { status: "completed", usage: { input_tokens: 3, output_tokens: 7 } },
        },
      ]);
    const result = await invokeInference(wire, {
      ...options,
      operation: "responses",
      fields: { input: "hi" },
      upstreamConfig: { ...passthrough, media_stream_terminal: { event: "response.completed" } },
    });
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.wire).not.toContain("private diagnostics");
    expect(result.wire).not.toContain("response.completed");
  },
);

const rate = { numerator: "1", denominator: "1" };

test.each([false, true])(
  "configured cache partitions are checked before successful stream settlement (buffered=%s)",
  async (fast) => {
    for (const miss of [6, 5]) {
      const wire = sourceFrames(
        [
          { ...chat({ content: "answer" }), usage: { prompt_tokens: 10 } },
          { ...chat({}), usage: { vendor_hit: 4 } },
          { ...chat({}, "stop"), usage: { completion_tokens: 3, vendor_miss: miss } },
        ],
        true,
      );
      const rates = { input_tokens: rate, output_tokens: rate, cached_input_tokens: rate };
      const result = await invokeInference(wire, {
        ...options,
        fast,
        upstreamConfig: {
          base_dialect: "openai_chat",
          usage_dialect: "openai",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/chat" } },
          usage_cache_partition: { hit_field: "vendor_hit", miss_field: "vendor_miss" },
        },
        customerRates: rates,
        supplierRates: rates,
      });
      expect(result.finalized, result.wire).toEqual([miss === 6 ? "SETTLED" : "UNKNOWN"]);
      if (miss === 6) {
        expect(result.settledUsages[0]).toMatchObject({
          input_tokens: "6",
          cached_input_tokens: "4",
          output_tokens: "3",
        });
      } else {
        expect(result.wire).toContain("usage_alias_conflict");
        expect(result.wire).not.toContain("[DONE]");
      }
    }
  },
);

test.each([false, true])(
  "custom usage and reasoning fields reach the client and ledger without reading OpenAI usage (buffered=%s)",
  async (fast) => {
    const result = await invokeInference(
      sourceFrames(
        [
          chat({ reasoning: "ignored", trace: { thought: "declared thought" } }),
          chat({ content: "answer" }),
          {
            ...chat({}, "stop"),
            usage: { prompt_tokens: 99, completion_tokens: 90 },
            metering: { sent: 7, generated: 3 },
          },
        ],
        true,
      ),
      {
        ...options,
        operation: "responses",
        fields: { input: "hello" },
        fast,
        upstreamConfig: {
          base_dialect: "openai_chat",
          usage_dialect: "custom",
          auth: { scheme: "none" },
          endpoints: { default: { path: "/chat" } },
          reasoning_field: "trace.thought",
          usage_aliases: [
            { target: "input_tokens", source_path: "metering.sent" },
            { target: "output_tokens", source_path: "metering.generated" },
          ],
        },
      },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages[0]).toMatchObject({ input_tokens: "7", output_tokens: "3" });
    expect(result.wire).toContain("declared thought");
    expect(result.wire).not.toContain("ignored");
    expect(result.wire).toContain("response.completed");
  },
);

test.each([false, true])(
  "property: nonzero cache writes substantiate zero uncached Messages input (buffered=%s)",
  async (fast) => {
    for (const count of [1, 6, 13]) {
      const usage = {
        input_tokens: 0,
        output_tokens: 1,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: count,
      };
      const result = await invokeInference(
        sourceFrames([
          { ...start, message: { ...start.message, usage } },
          ...textBlock(0, "hi"),
          ...messageEnd,
        ]),
        {
          ...options,
          fast,
          operation: "messages",
          customerRates: { input_tokens: rate, cache_write_tokens: rate, output_tokens: rate },
          supplierRates: { input_tokens: rate, cache_write_tokens: rate, output_tokens: rate },
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages[0]).toMatchObject({
        input_tokens: "0",
        cache_write_tokens: String(count),
        output_tokens: "8",
      });
    }
  },
);

test.each(["root", "message"] as const)(
  "property: passthrough Messages settles input reported at the %s of the start frame",
  async (placement) => {
    const { usage, ...message } = start.message;
    const initial = placement === "root" ? { ...start, message, usage } : start;
    const result = await invokeInference(
      sourceFrames([initial, ...textBlock(0, "hi"), ...messageEnd]),
      {
        ...options,
        operation: "messages",
        upstreamConfig: {
          ...passthrough,
          usage_dialect: "anthropic",
          media_stream_terminal: { event: "message_stop" },
        },
      },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages[0]).toMatchObject({ input_tokens: "11", output_tokens: "8" });
  },
);

test.each([false, true])(
  "property: a Messages start frame cannot finalize output usage even with a metering alias (alias=%s)",
  async (alias) => {
    const result = await invokeInference(
      sourceFrames([
        start,
        ...textBlock(0, "hi"),
        { type: "message_delta", delta: { stop_reason: "end_turn" } },
        { type: "message_stop" },
      ]),
      {
        ...options,
        operation: "messages",
        upstreamConfig: {
          ...passthrough,
          usage_dialect: "anthropic",
          media_stream_terminal: { event: "message_stop" },
          usage_aliases: alias
            ? [{ target: "output_tokens", source_path: "message.usage.output_tokens" }]
            : [],
        },
      },
    );
    expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
    expect(result.wire).toContain("invalid_upstream_usage");
    expect(result.wire).not.toContain("event: message_stop");
  },
);

test("a configured Responses client error retains its circuit classification on a failed event", async () => {
  const result = await invokeInference(
    sourceFrames([
      { type: "response.output_text.delta", delta: "prefix" },
      { type: "response.failed", response: { error: { code: "bad_input" } } },
    ]),
    {
      ...options,
      operation: "responses",
      fields: { input: "hi" },
      circuitFailures: 1,
      upstreamConfig: {
        ...passthrough,
        error_rules: [
          { path: "response.error.code", equals: "bad_input", retry_kind: "client_error" },
        ],
      },
    },
  );
  expect(result.wire).toContain("upstream_stream_error");
  expect(result.channelAvailable).toBe(true);
  expect(result.finalized).toEqual(["UNKNOWN"]);
});

test.each([false, true])(
  "property: revoking the only cache evidence requires a fresh zero input for WASM (explicit=%s)",
  async (explicit) => {
    const body = sourceFrames([
      {
        chunks: [chat({ content: "text" }), chat({}, "stop")],
        usage: { input_tokens: 0, cache_write_tokens: 6 },
      },
      {
        done: true,
        usage: {
          cache_write_tokens: 0,
          output_tokens: 4,
          ...(explicit ? { input_tokens: 0 } : {}),
        },
      },
    ]);
    const result = await invokeInference(body, { ...options, wasmStreamEvent: JSON.parse });
    expect(result.finalized, result.wire).toEqual([explicit ? "SETTLED" : "UNKNOWN"]);
  },
);

test.each(["chat", "messages", "gemini"] as const)(
  "symptom: passthrough %s bills provisional output after more content arrives",
  async (operation) => {
    const dialect =
      operation === "messages" ? "anthropic" : operation === "gemini" ? "gemini" : "openai";
    for (const fast of [false, true]) {
      for (const estimate of [false, true]) {
        for (const final of [false, true]) {
          const count = 7;
          const finalUsage = final ? { output_tokens: count + 3 } : {};
          const frames =
            operation === "chat"
              ? [
                  {
                    ...chat({ content: "one" }),
                    usage: { prompt_tokens: 11, completion_tokens: count },
                  },
                  chat({ content: "two" }),
                  chat({}, "stop"),
                  ...(final ? [{ choices: [], usage: { completion_tokens: count + 3 } }] : []),
                ]
              : operation === "messages"
                ? [
                    start,
                    { type: "message_delta", delta: {}, usage: { output_tokens: count } },
                    ...textBlock(0, "two"),
                    {
                      type: "message_delta",
                      delta: { stop_reason: "end_turn" },
                      usage: finalUsage,
                    },
                    { type: "message_stop" },
                  ]
                : [
                    {
                      candidates: [{ content: { parts: [{ text: "one" }] } }],
                      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: count },
                    },
                    { candidates: [{ content: { parts: [{ text: "two" }] } }] },
                    {
                      candidates: [{ finishReason: "STOP" }],
                      ...(final ? { usageMetadata: { candidatesTokenCount: count + 3 } } : {}),
                    },
                  ];
          const result = await invokeInference(sourceFrames(frames, operation === "chat"), {
            operation,
            fast,
            stream: true,
            configOverrides: { streamEstimatedSettlement: estimate },
            fields:
              operation === "gemini"
                ? { contents: [{ role: "user", parts: [{ text: "Hi" }] }] }
                : {},
            upstreamConfig: { ...passthrough, usage_dialect: dialect },
          });
          expect(
            result.finalized,
            JSON.stringify({ operation, fast, estimate, final, wire: result.wire }),
          ).toEqual([final || estimate ? "SETTLED" : "UNKNOWN"]);
          if (final || estimate) {
            expect(result.settledUsages).toEqual([
              { input_tokens: "11", output_tokens: final ? "10" : "7" },
            ]);
            expect(result.estimatedStreamSettlements).toBe(final ? 0 : 1);
          } else {
            expect(result.wire).toContain("invalid_upstream_usage");
            expect(result.settledUsages).toEqual([]);
          }
        }
      }
    }
  },
);

test.each(["messages", "gemini"] as const)(
  "symptom: passthrough %s rejects its own completion but accepts an unrelated Chat sentinel",
  async (operation) => {
    for (const fast of [true, false]) {
      for (const end of [
        "native",
        "sentinel",
        "trailing content",
        "native with sentinel",
      ] as const) {
        const messages = operation === "messages";
        const settled = end === "native";
        const finish = messages
          ? { type: "message_stop" }
          : {
              candidates: [{ finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 8 },
            };
        const content = messages
          ? { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "extra" } }
          : { candidates: [{ content: { parts: [{ text: "extra" }] }, finishReason: "STOP" }] };
        const initial = messages
          ? [start, ...textBlock(0, "ok"), messageEnd[0]!]
          : [
              {
                candidates: [{ content: { parts: [{ text: "ok" }] } }],
                usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 8 },
              },
            ];
        const result = await invokeInference(
          sourceFrames(
            [
              ...initial,
              ...(end === "sentinel" ? [] : [finish]),
              ...(end === "trailing content" ? [content] : []),
            ],
            end === "sentinel" || end === "native with sentinel",
          ),
          {
            operation,
            fast,
            stream: true,
            customerBasis: "REQUEST_COMPLETION",
            supplierBasis: "REQUEST_COMPLETION",
            fields: messages ? {} : { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
            upstreamConfig: { ...passthrough, usage_dialect: messages ? "anthropic" : "gemini" },
          },
        );
        expect(result.finalized, JSON.stringify({ operation, end, wire: result.wire })).toEqual([
          settled ? "SETTLED" : "UNKNOWN",
        ]);
        if (settled)
          expect(result.settledUsages).toEqual([{ input_tokens: "11", output_tokens: "8" }]);
        else {
          expect(result.settledUsages).toEqual([]);
          expect(result.wire).toContain(
            end === "trailing content"
              ? "unexpected_trailing_event"
              : "Unexpected terminal sentinel",
          );
        }
      }
    }
  },
);

test.each([false, true])(
  "symptom: raw Gemini billing uses an old thought count after new reasoning output (buffered=%s)",
  async (fast) => {
    for (const raw of [false, true]) {
      for (const thoughts of [2, 5]) {
        for (const trailer of [false, true]) {
          const result = await invokeInference(
            sourceFrames([
              {
                usageMetadata: {
                  promptTokenCount: 11,
                  candidatesTokenCount: 1,
                  thoughtsTokenCount: thoughts,
                },
              },
              { candidates: [{ content: { parts: [{ text: "thinking more", thought: true }] } }] },
              {
                candidates: [{ finishReason: "STOP" }],
                usageMetadata: { candidatesTokenCount: 3 },
              },
              ...(trailer ? [{ usageMetadata: { thoughtsTokenCount: thoughts + 2 } }] : []),
            ]),
            {
              operation: "gemini",
              fast,
              stream: true,
              configOverrides: { streamEstimatedSettlement: false },
              fields: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
              ...(raw ? { upstreamConfig: { ...passthrough, usage_dialect: "gemini" } } : {}),
            },
          );
          const name = JSON.stringify({ raw, thoughts, trailer, wire: result.wire });
          expect(result.finalized, name).toEqual([trailer ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, name).toEqual(
            trailer
              ? [
                  {
                    input_tokens: "11",
                    output_tokens: String(3 + thoughts + 2),
                    reasoning_tokens: String(thoughts + 2),
                  },
                ]
              : [],
          );
        }
      }
    }
  },
);

test.each([false, true])(
  "symptom: estimated Gemini settlement falls below an earlier cumulative sample (passthrough=%s)",
  async (raw) => {
    for (const floor of [7, 11]) {
      const result = await invokeInference(
        sourceFrames([
          { usageMetadata: { promptTokenCount: 11, candidatesTokenCount: floor } },
          { candidates: [{ content: { parts: [{ text: "x" }] } }] },
          { candidates: [{ finishReason: "STOP" }] },
        ]),
        {
          operation: "gemini",
          stream: true,
          fields: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
          configOverrides: { streamEstimatedSettlement: true },
          ...(raw ? { upstreamConfig: { ...passthrough, usage_dialect: "gemini" } } : {}),
        },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.estimatedStreamSettlements).toBe(1);
      expect(result.settledUsages).toEqual([{ input_tokens: "11", output_tokens: String(floor) }]);
    }
  },
);

test.each([false, true])(
  "symptom: estimated settlement prices unconfirmed Gemini reasoning as a final split (passthrough=%s)",
  async (raw) => {
    for (const trailer of [false, true]) {
      const result = await invokeInference(
        sourceFrames([
          {
            usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 1, thoughtsTokenCount: 2 },
          },
          { candidates: [{ content: { parts: [{ thought: true, text: "more" }] } }] },
          { candidates: [{ finishReason: "STOP" }], usageMetadata: { candidatesTokenCount: 3 } },
          ...(trailer ? [{ usageMetadata: { thoughtsTokenCount: 4 } }] : []),
        ]),
        {
          operation: "gemini",
          stream: true,
          fields: { contents: [{ role: "user", parts: [{ text: "hi" }] }] },
          configOverrides: { streamEstimatedSettlement: true },
          customerPricingSpec: { reasoning_rate: { numerator: "2", denominator: "1" } },
          ...(raw ? { upstreamConfig: { ...passthrough, usage_dialect: "gemini" } } : {}),
        },
      );
      expect(result.finalized, result.wire).toEqual([trailer ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages).toEqual(
        trailer ? [{ input_tokens: "11", output_tokens: "7", reasoning_tokens: "4" }] : [],
      );
    }
  },
);

test.each(["chat", "messages", "responses"] as const)(
  "symptom: %s passthrough accepts stale reasoning when Gemini meters the stream",
  async (operation) => {
    for (const confirmed of [false, true]) {
      const initial = { promptTokenCount: 11, candidatesTokenCount: 1, thoughtsTokenCount: 2 };
      const last = { candidatesTokenCount: 3, ...(confirmed ? { thoughtsTokenCount: 5 } : {}) };
      const frames =
        operation === "chat"
          ? [
              { ...chat({}), usageMetadata: initial },
              chat({ reasoning_content: "thought" }),
              { ...chat({}, "stop"), usageMetadata: last },
            ]
          : operation === "messages"
            ? [
                { type: "message_start", message: { role: "assistant", usageMetadata: initial } },
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "thinking", thinking: "" },
                },
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "thinking_delta", thinking: "thought" },
                },
                { type: "content_block_stop", index: 0 },
                { type: "message_delta", delta: { stop_reason: "end_turn" }, usageMetadata: last },
                { type: "message_stop" },
              ]
            : [
                {
                  type: "response.in_progress",
                  response: { status: "in_progress", usageMetadata: initial },
                },
                {
                  type: "response.reasoning_summary_text.delta",
                  output_index: 0,
                  summary_index: 0,
                  delta: "thought",
                },
                {
                  type: "response.completed",
                  response: {
                    status: "completed",
                    output: [
                      {
                        type: "reasoning",
                        id: "rs_0",
                        summary: [{ type: "summary_text", text: "thought" }],
                      },
                    ],
                    usageMetadata: last,
                  },
                },
              ];
      const r = await invokeInference(sourceFrames(frames, operation === "chat"), {
        operation,
        fields: operation === "responses" ? { input: "hi" } : {},
        stream: true,
        upstreamConfig: {
          ...passthrough,
          usage_dialect: "gemini",
          reasoning_field: "reasoning_content",
        },
        configOverrides: { streamEstimatedSettlement: false },
      });
      expect(r.finalized, r.wire).toEqual([confirmed ? "SETTLED" : "UNKNOWN"]);
      expect(r.settledUsages).toEqual(
        confirmed ? [{ input_tokens: "11", output_tokens: "8", reasoning_tokens: "5" }] : [],
      );
    }
  },
);

test.each(["openai_chat", "passthrough"] as const)(
  "symptom: %s replaces a confirmed cache miss count with a smaller terminal partition",
  async (base_dialect) => {
    for (const initialHit of [undefined, 3]) {
      for (const miss of [3, 7, 9]) {
        const receipt = (usage: Record<string, unknown>) => ({ ...chat({}), choices: [], usage });
        const source = sourceFrames(
          [
            chat({ content: "ok" }),
            chat({}, "stop"),
            receipt({ miss: 7, hit: initialHit, completion_tokens: 2 }),
            receipt({ miss, hit: 4, completion_tokens: 2, total_tokens: miss + 6 }),
          ],
          true,
        );
        const result = await invokeInference(source, {
          ...options,
          upstreamConfig: {
            ...passthrough,
            base_dialect,
            usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
          },
        });
        const scenario = JSON.stringify({ base_dialect, initialHit, miss });
        expect(result.finalized, scenario).toEqual([miss < 7 ? "UNKNOWN" : "SETTLED"]);
        if (miss < 7) {
          expect(result.wire).toContain("usage_alias_conflict");
          expect(result.settledUsages).toEqual([]);
        } else
          expect(result.settledUsages).toEqual([
            { input_tokens: String(miss), cached_input_tokens: "4", output_tokens: "2" },
          ]);
      }
    }
  },
);

test.each([false, true])(
  "symptom: a passthrough Chat stream relayed an unrequested choice index unchecked (fast=%s)",
  async (fast) => {
    for (const index of [0, 1]) {
      const result = await invokeInference(
        sourceFrames(
          [
            { ...chat({ content: "ok" }), model: "vendor-internal" },
            { ...chat({}, "stop"), choices: [{ index, delta: {}, finish_reason: "stop" }] },
            { ...chat({}), choices: [], usage: { prompt_tokens: 11, completion_tokens: 8 } },
          ],
          true,
        ),
        { ...options, operation: "chat", fast, upstreamConfig: passthrough },
      );
      if (index === 0) {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([{ input_tokens: "11", output_tokens: "8" }]);
        expect(result.wire).toContain('"model":"test-chat"');
        expect(result.wire).not.toContain("vendor-internal");
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
        expect(result.wire).toContain('"code":"invalid_upstream"');
        expect(result.wire).not.toContain('"finish_reason":"stop"');
      }
    }
  },
);
