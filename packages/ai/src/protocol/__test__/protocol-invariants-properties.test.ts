import { expect, test } from "bun:test";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";
import { type ReasoningProfile, extractUsage } from "../../index.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

test("property: cross-protocol decoding cannot silently erase encrypted reasoning history", () => {
  for (const mode of ["strict", "compat"] as const) {
    for (const size of [1, 17, 256]) {
      for (const summary of [[], [{ type: "summary_text", text: "prior reasoning" }]]) {
        expect(() =>
          decodeRequest(
            { input: [{ type: "reasoning", summary, encrypted_content: "x".repeat(size) }] },
            "responses",
            { mode },
          ),
        ).toThrow(expect.objectContaining({ status: 422, code: "conversion_loss" }));
      }
    }
  }
});

test("property: thinking budget stays between the profile minimum and output limit across the profile and cap grid", () => {
  const budgets = [128, 1024, 4096, 32768, 40000];
  const minimums = [128, 1024];
  const reqCaps = [undefined, 127, 128, 129, 2048, 32768, 64000];
  const defaultCaps = [undefined, 128, 129, 4096, 32768];
  for (const minimum of minimums) {
    for (const high of budgets) {
      if (high < minimum) continue;
      const profile: ReasoningProfile = {
        kind: "budget",
        minimum,
        can_disable: false,
        budgets: { high },
      };
      for (const maxTokens of reqCaps) {
        for (const defaultMaxTokens of defaultCaps) {
          for (const target of ["messages", "gemini"] as const) {
            const req = decodeRequest(
              {
                messages: [{ role: "user", content: "solve" }],
                reasoning_effort: "high",
                ...(maxTokens !== undefined ? { max_completion_tokens: maxTokens } : {}),
              },
              "chat",
            );
            const expectedLimit =
              target === "messages"
                ? maxTokens !== undefined
                  ? Math.min(maxTokens, defaultMaxTokens ?? Infinity)
                  : (defaultMaxTokens ?? 32768)
                : Math.min(maxTokens ?? Infinity, defaultMaxTokens ?? Infinity);
            const shouldSucceed = Math.min(high, expectedLimit - 1) >= minimum;
            if (!shouldSucceed) {
              expect(() =>
                encodeRequest(req, target, "model", {
                  reasoningProfile: profile,
                  ...(defaultMaxTokens !== undefined ? { defaultMaxTokens } : {}),
                }),
              ).toThrow();
            } else {
              const out = encodeRequest(req, target, "model", {
                reasoningProfile: profile,
                ...(defaultMaxTokens !== undefined ? { defaultMaxTokens } : {}),
              });
              const budget =
                target === "messages"
                  ? (out.thinking as { budget_tokens: number }).budget_tokens
                  : (
                      (out.generationConfig as Record<string, unknown>).thinkingConfig as {
                        thinkingBudget: number;
                      }
                    ).thinkingBudget;
              expect(budget).toBeGreaterThanOrEqual(minimum);
              expect(budget).toBeLessThan(expectedLimit);
              if (target === "messages") {
                expect(budget).toBeLessThan(out.max_tokens as number);
              }
            }
          }
        }
      }
    }
  }
});

test.each([1, 2, 64, 65, 128, 129])(
  "property: %i empty Chat text deltas broke one reasoning run into multiple Messages blocks",
  (count) => {
    const translator = new StreamTranslator("chat", "messages", "openai", "model", {
      reasoningPath: ["reasoning_content"],
    });
    const events = Array.from(
      { length: count },
      () =>
        translator.consume({
          event: "message",
          id: "",
          wire: "",
          data: JSON.stringify({
            choices: [
              { index: 0, delta: { reasoning_content: "r", content: "" }, finish_reason: null },
            ],
          }),
        }).chunks,
    ).flat();
    const frames = new SSEParser()
      .feed(Buffer.concat(events), true)
      .map((event) => JSON.parse(event.data));
    expect(frames.filter((frame) => frame.type === "content_block_start")).toEqual([
      expect.objectContaining({ index: 0, content_block: { type: "thinking", thinking: "" } }),
    ]);
    expect(
      frames
        .filter((frame) => frame.delta?.type === "thinking_delta")
        .map((frame) => frame.delta.thinking)
        .join(""),
    ).toBe("r".repeat(count));
  },
);

test("property: Gemini infers an omitted zero candidate count only when the reported total supports it", () => {
  for (let prompt = 1; prompt <= 8; prompt++) {
    for (let thought = 0; thought <= 4; thought++) {
      for (let actualCandidates = 0; actualCandidates <= 4; actualCandidates++) {
        const total = prompt + thought + actualCandidates;
        const usage = extractUsage(
          {
            usageMetadata: {
              promptTokenCount: prompt,
              ...(thought > 0 ? { thoughtsTokenCount: thought } : {}),
              totalTokenCount: total,
            },
          },
          "gemini",
        );
        if (actualCandidates === 0) {
          expect(usage?.output_tokens).toBe(String(thought));
        } else {
          expect(usage?.output_tokens).toBeUndefined();
        }
      }
    }
  }
});
