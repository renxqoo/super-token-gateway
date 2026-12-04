import { expect, test } from "bun:test";
import { geminiFields, options, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: %s Gemini settles an explicit candidate count that contradicts totalTokenCount",
  async (mode) => {
    for (const toolInput of [0, 3]) {
      for (const cachedInput of [0, 2]) {
        for (const totalOffset of [-4, -1, 0, 1]) {
          const candidates = [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }];
          const body = {
            candidates,
            usageMetadata: {
              promptTokenCount: 5,
              cachedContentTokenCount: cachedInput,
              toolUsePromptTokenCount: toolInput,
              candidatesTokenCount: 4,
              thoughtsTokenCount: 2,
              totalTokenCount: 11 + toolInput + totalOffset,
            },
          };
          const result = await invokeInference(
            mode === "unary" ? JSON.stringify(body) : sourceFrames([body]),
            {
              ...options,
              stream: mode !== "unary",
              fast: mode === "realtime",
              operation: "gemini",
              fields: geminiFields,
            },
          );
          const scenario = JSON.stringify({ mode, toolInput, cachedInput, totalOffset });
          if (totalOffset === 0) {
            expect(result.status, scenario).toBe(200);
            expect(result.finalized, scenario).toEqual(["SETTLED"]);
            expect(result.settledUsages, scenario).toEqual([
              {
                input_tokens: String(5 + toolInput - cachedInput),
                cached_input_tokens: String(cachedInput),
                output_tokens: "6",
                reasoning_tokens: "2",
              },
            ]);
          } else {
            expect(result.wire, scenario).toContain("usage_alias_conflict");
            expect(result.finalized, scenario).toEqual(["UNKNOWN"]);
            expect(result.settledUsages, scenario).toEqual([]);
          }
        }
      }
    }
  },
);
