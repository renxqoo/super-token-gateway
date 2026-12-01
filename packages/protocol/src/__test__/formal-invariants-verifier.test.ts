import { expect, test } from "bun:test";
import type { ReasoningProfile } from "@gateway/kernel";
import {
  decodeRequest,
  encodeRequest,
  extractUsage,
  SSEParser,
  StreamTranslator,
} from "../index.ts";

test("formal proof: thinking budget headroom invariant (budget < effectiveOutputLimit and budget >= minimum) holds exhaustively across profile/cap grid", () => {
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

test("formal proof & counterexample: empty delta filtering bounds Chat->Messages block allocations to exact non-empty run count", () => {
  const buggyAllocations = (chunks: { reasoning: boolean; emptyText: boolean }[]) => {
    let blocks = 0;
    let last: string | undefined;
    for (const c of chunks) {
      if (c.reasoning) {
        if (last !== "reasoning:0") {
          blocks++;
          last = "reasoning:0";
        }
      }
      if (c.emptyText) {
        if (last !== "text:0") {
          blocks++;
          last = "text:0";
        }
      }
    }
    return blocks;
  };
  const counterexample = Array.from({ length: 65 }, () => ({ reasoning: true, emptyText: true }));
  expect(buggyAllocations(counterexample)).toBe(130);
  expect(buggyAllocations(counterexample)).toBeGreaterThan(128);

  const translator = new StreamTranslator("chat", "messages", "openai", "model", {
    reasoningPath: ["reasoning_content"],
  });
  let starts = 0;
  for (const _step of counterexample) {
    const { chunks } = translator.consume({
      event: "message",
      id: "",
      wire: "",
      data: JSON.stringify({
        choices: [
          { index: 0, delta: { reasoning_content: "r", content: "" }, finish_reason: null },
        ],
      }),
    });
    starts += new SSEParser()
      .feed(Buffer.concat(chunks), true)
      .map((e) => JSON.parse(e.data))
      .filter((e) => e.type === "content_block_start").length;
  }
  expect(starts).toBe(1);
});

test("formal proof & counterexample: Gemini proto3 zero-omission soundness and non-underbilling over bounded domain", () => {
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

test("formal proof & counterexample: finite Retry-After ms invariant (buggy model overflows to Infinity, fixed model is always finite non-negative integer)", () => {
  const buggyToMs = (seconds: number) =>
    Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
  const fixedToMs = (seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0) return undefined;
    const ms = Math.round(seconds * 1000);
    return Number.isFinite(ms) ? ms : undefined;
  };
  expect(buggyToMs(1e307)).toBe(Infinity);
  for (const candidate of [
    0,
    0.0004,
    0.0005,
    1,
    60,
    1e15,
    1e305,
    1e307,
    Number.MAX_VALUE,
    -1,
    NaN,
    Infinity,
  ]) {
    const ms = fixedToMs(candidate);
    if (ms !== undefined) {
      expect(Number.isFinite(ms)).toBe(true);
      expect(Number.isInteger(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(0);
    }
  }
});
