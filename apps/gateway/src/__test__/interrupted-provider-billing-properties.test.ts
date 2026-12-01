import { expect, test } from "bun:test";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";
import { chat, chatUsage, options, sourceFrames } from "./conversation-moderation-fixture.ts";

test("legacy completion finish and sentinel become visible only on successful settlement", async () => {
  for (const finish of ["stop", "length"]) {
    for (const failSettlement of [false, true]) {
      for (const fast of [false, true]) {
        const terminal = {
          choices: [{ index: 0, text: "", finish_reason: finish }],
          usage: chatUsage,
        };
        const body = sourceFrames(
          [{ choices: [{ index: 0, text: "visible", finish_reason: null }] }, terminal],
          true,
        );
        const result = await invokeInference(body, {
          ...options,
          operation: "completions",
          fields: { prompt: "hi" },
          fast,
          failSettlement,
        });
        expect(result.finalized, result.wire).toEqual([failSettlement ? "UNKNOWN" : "SETTLED"]);
        expect(result.wire.includes('"finish_reason":"' + finish + '"')).toBe(!failSettlement);
        expect(result.wire.includes("[DONE]")).toBe(!failSettlement);
        expect(result.wire).toContain("visible");
      }
    }
  }
});

test("non-Anthropic cache-write tariffs always reserve charged ceiling dimensions", async () => {
  for (const outputLimit of [25, 100, 150]) {
    for (const cacheUnitPrice of [1, 2, 7]) {
      const result = await invokeInference(jsonBody, {
        modelMaxOutputTokens: outputLimit,
        customerRates: {
          input_tokens: { numerator: "1", denominator: "1" },
          output_tokens: { numerator: "1", denominator: "1" },
          cache_write_tokens: { numerator: String(cacheUnitPrice), denominator: "1" },
        },
      });
      expect(result.status, result.wire).toBe(200);
      expect(result.requestedCustomerAtoms).toBe(
        String(1000 + outputLimit + 1000 * cacheUnitPrice),
      );
    }
  }
});

test("interruption after provisional zero uses the received plaintext only when estimates are permitted", async () => {
  for (const fast of [false, true]) {
    for (const estimate of [false, true]) {
      for (const length of [4, 12, 28]) {
        const wire = sourceFrames([
          {
            ...chat({ content: "x".repeat(length) }),
            usage: { prompt_tokens: 7, completion_tokens: 0 },
          },
        ]);
        const result = await invokeInference(wire, {
          stream: true,
          fast,
          configOverrides: { streamEstimatedSettlement: estimate },
        });
        expect(result.finalized, result.wire).toEqual([estimate ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages).toEqual(
          estimate ? [{ input_tokens: "7", output_tokens: String(length / 4) }] : [],
        );
        expect(result.estimatedStreamSettlements).toBe(estimate ? 1 : 0);
      }
    }
  }
});

test("partial Gemini-metered Chat updates compare final aliases against the retained thought partition", async () => {
  for (const fast of [false, true]) {
    for (const thoughts of [1, 2, 6]) {
      for (const candidate of [4, 9]) {
        const frames = [
          {
            ...chat({ content: "answer" }, "stop"),
            usageMetadata: {
              promptTokenCount: 11,
              candidatesTokenCount: 3,
              thoughtsTokenCount: thoughts,
            },
          },
          {
            choices: [],
            usageMetadata: { candidatesTokenCount: candidate },
            billing: { output: candidate + thoughts },
          },
        ];
        const result = await invokeInference(sourceFrames(frames, true), {
          ...options,
          fast,
          upstreamConfig: {
            base_dialect: "openai_chat",
            usage_dialect: "gemini",
            auth: { scheme: "none" },
            endpoints: { chat: { path: "/v1/chat/completions" } },
          },
          overrides: {
            usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
          },
        });
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          {
            input_tokens: "11",
            output_tokens: String(candidate + thoughts),
            reasoning_tokens: String(thoughts),
          },
        ]);
        expect(result.wire).toContain("[DONE]");
      }
    }
  }
});
