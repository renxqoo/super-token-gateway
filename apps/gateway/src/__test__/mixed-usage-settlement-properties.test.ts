import { expect, test } from "bun:test";
import { chat, geminiFields, options, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each([false, true])(
  "symptom: mixed cache reports lose zero input or accept contradictory cumulative frames (buffered=%s)",
  async (fast) => {
    for (const kind of [
      "native zero",
      "alias zero",
      "cleared cache",
      "conflict before correction",
    ] as const) {
      const opening =
        kind === "native zero"
          ? { usage: { input_tokens: 0 }, meter: { total: 7 } }
          : kind === "alias zero"
            ? { usage: { cache_creation_input_tokens: 7 }, meter: { input: 0 } }
            : {
                usage: {
                  input_tokens: 8,
                  cache_creation_input_tokens: 7,
                  cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 4 },
                },
                ...(kind === "conflict before correction" ? { meter: { total: 8 } } : {}),
              };
      const last =
        kind === "cleared cache"
          ? { total: 0 }
          : kind === "conflict before correction"
            ? { total: 7 }
            : {};
      const result = await invokeInference(
        sourceFrames(
          [
            { ...chat({ content: "answer" }), ...opening },
            chat({}, "stop"),
            { choices: [], usage: { output_tokens: 3 }, meter: last },
          ],
          true,
        ),
        {
          ...options,
          fast,
          upstreamConfig: {
            base_dialect: "openai_chat",
            usage_dialect: "anthropic",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/chat/completions" } },
          },
          overrides: {
            usage_aliases: [
              { source_path: "meter.total", target: "cache_write_tokens" },
              { source_path: "meter.input", target: "input_tokens" },
            ],
          },
        },
      );
      const context = `${kind}: ${result.wire}`;
      if (kind === "conflict before correction") {
        expect(result.finalized, context).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
        expect(result.wire).not.toContain("[DONE]");
      } else {
        expect(result.finalized, context).toEqual(["SETTLED"]);
        expect(result.settledUsages, context).toEqual([
          {
            input_tokens: kind === "cleared cache" ? "8" : "0",
            output_tokens: "3",
            cache_write_tokens: kind === "cleared cache" ? "0" : "7",
          },
        ]);
      }
    }
  },
);

test.each([false, true])(
  "Responses completion envelopes settle the declared usage dialect (buffered=%s)",
  async (fast) => {
    for (const dialect of ["openai", "anthropic", "gemini"] as const) {
      for (const input of [1, 7]) {
        const output = 3;
        const evidence =
          dialect === "gemini"
            ? { usageMetadata: { promptTokenCount: input, candidatesTokenCount: output } }
            : { usage: { input_tokens: input, output_tokens: output } };
        const result = await invokeInference(
          sourceFrames([
            { type: "response.output_text.delta", delta: "ok" },
            { type: "response.completed", response: { status: "completed", ...evidence } },
          ]),
          {
            ...options,
            operation: "responses",
            fields: { input: "hi" },
            fast,
            upstreamConfig: {
              base_dialect: "openai_responses",
              usage_dialect: dialect,
              auth: { scheme: "none" },
              endpoints: { default: { path: "/responses" } },
            },
          },
        );
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          { input_tokens: String(input), output_tokens: String(output) },
        ]);
      }
    }
  },
);

test.each([false, true])(
  "Gemini settles identical usage attached to STOP or in a usage-only trailer (buffered=%s)",
  async (fast) => {
    const stop = { candidates: [{ index: 0, finishReason: "STOP" }] };
    for (const dialect of ["openai", "anthropic", "gemini"] as const) {
      const report =
        dialect === "gemini"
          ? { usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 } }
          : { usage: { input_tokens: 7, output_tokens: 3 } };
      for (const tail of [[{ ...stop, ...report }], [stop, report]]) {
        const result = await invokeInference(
          sourceFrames([
            { candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }] },
            ...tail,
          ]),
          {
            ...options,
            operation: "gemini",
            fields: geminiFields,
            fast,
            upstreamConfig: {
              base_dialect: "gemini",
              usage_dialect: dialect,
              auth: { scheme: "none" },
              endpoints: { default: { path: "/generate" } },
            },
          },
        );
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([{ input_tokens: "7", output_tokens: "3" }]);
      }
    }
  },
);

test.each([false, true])(
  "Chat with Gemini metering retains measured thoughts until the next reasoning delta (buffered=%s)",
  async (fast) => {
    for (const nextThought of [false, true]) {
      for (const repeat of [false, true]) {
        const thoughts = nextThought && repeat ? 6 : 4;
        const wire = sourceFrames(
          [
            {
              ...chat({ reasoning_content: "plan" }),
              usageMetadata: {
                promptTokenCount: 10,
                candidatesTokenCount: 0,
                thoughtsTokenCount: 4,
              },
            },
            chat(nextThought ? { reasoning_content: "continued" } : { content: "answer" }, "stop"),
            {
              choices: [],
              usageMetadata: {
                candidatesTokenCount: 3,
                ...(repeat ? { thoughtsTokenCount: thoughts } : {}),
              },
            },
          ],
          true,
        );
        const result = await invokeInference(wire, {
          ...options,
          fast,
          upstreamConfig: {
            base_dialect: "openai_chat",
            usage_dialect: "gemini",
            reasoning_field: "reasoning_content",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/chat" } },
          },
        });
        if (nextThought && !repeat) {
          expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
          expect(result.settledUsages).toEqual([]);
        } else {
          expect(result.finalized, result.wire).toEqual(["SETTLED"]);
          expect(result.settledUsages).toEqual([
            {
              input_tokens: "10",
              output_tokens: String(3 + thoughts),
              reasoning_tokens: String(thoughts),
            },
          ]);
        }
      }
    }
  },
);

test.each([false, true])(
  "Gemini final candidate and thought counters settle in either trailer order (buffered=%s)",
  async (fast) => {
    const candidates = { usageMetadata: { candidatesTokenCount: 3 } };
    const thoughts = { usageMetadata: { thoughtsTokenCount: 4 } };
    const stop = { candidates: [{ index: 0, finishReason: "STOP" }] };
    for (const reports of [
      [candidates, thoughts],
      [thoughts, candidates],
    ]) {
      const result = await invokeInference(
        sourceFrames([
          {
            candidates: [{ content: { role: "model", parts: [{ text: "plan", thought: true }] } }],
            usageMetadata: { promptTokenCount: 10 },
          },
          stop,
          ...reports,
        ]),
        { ...options, operation: "gemini", fields: geminiFields, fast },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        { input_tokens: "10", output_tokens: "7", reasoning_tokens: "4" },
      ]);
    }
  },
);

test.each([false, true])(
  "Chat only settles usage reported in its own envelope (buffered=%s)",
  async (fast) => {
    for (const own of [false, true]) {
      const result = await invokeInference(
        sourceFrames(
          [
            chat({ content: "answer" }, "stop"),
            {
              choices: [],
              response: { usage: { prompt_tokens: 43, completion_tokens: 17 } },
              ...(own ? { usage: { prompt_tokens: 7, completion_tokens: 3 } } : {}),
            },
          ],
          true,
        ),
        { ...options, fast },
      );
      expect(result.finalized, result.wire).toEqual([own ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages).toEqual(own ? [{ input_tokens: "7", output_tokens: "3" }] : []);
    }
  },
);

test.each([false, true])(
  "Gemini final thought counts replace tentative estimates including explicit zero (buffered=%s)",
  async (fast) => {
    for (const thoughts of [0, 3, 4, 6]) {
      const result = await invokeInference(
        sourceFrames([
          {
            candidates: [{ content: { role: "model", parts: [{ thought: true, text: "plan" }] } }],
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, thoughtsTokenCount: 4 },
          },
          {
            candidates: [{ index: 0, finishReason: "STOP" }],
            usageMetadata: { candidatesTokenCount: 8, thoughtsTokenCount: thoughts },
          },
        ]),
        { ...options, operation: "gemini", fields: geminiFields, fast },
      );
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        {
          input_tokens: "10",
          output_tokens: String(8 + thoughts),
          reasoning_tokens: String(thoughts),
        },
      ]);
    }
  },
);
