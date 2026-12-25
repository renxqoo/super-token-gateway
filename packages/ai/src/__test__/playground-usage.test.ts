import { describe, expect, test } from "bun:test";
import { extractPlaygroundUsage } from "../protocol/playground.ts";

describe("extractPlaygroundUsage", () => {
  test("extracts OpenAI chat usage with cached prompt tokens and reasoning tokens", () => {
    expect(
      extractPlaygroundUsage("chat", [
        { choices: [{ delta: { content: "hi" } }], usage: null },
        {
          choices: [],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 45,
            total_tokens: 165,
            prompt_tokens_details: { cached_tokens: 20 },
            completion_tokens_details: { reasoning_tokens: 15 },
          },
        },
      ]),
    ).toEqual({
      inputTokens: 100,
      outputTokens: 45,
      totalTokens: 165,
      reasoningTokens: 15,
      cacheReadTokens: 20,
    });
  });

  test("extracts OpenAI responses usage from response.completed and unary payloads", () => {
    expect(
      extractPlaygroundUsage("responses", [
        { type: "response.in_progress", response: { usage: null } },
        {
          type: "response.completed",
          response: {
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              total_tokens: 150,
              input_tokens_details: { cached_tokens: 30 },
              output_tokens_details: { reasoning_tokens: 12 },
            },
          },
        },
      ]),
    ).toEqual({
      inputTokens: 70,
      outputTokens: 50,
      totalTokens: 150,
      reasoningTokens: 12,
      cacheReadTokens: 30,
    });
  });

  test("extracts Anthropic messages usage across message_start and message_delta frames", () => {
    expect(
      extractPlaygroundUsage("messages", [
        {
          type: "message_start",
          message: {
            usage: {
              input_tokens: 60,
              cache_read_input_tokens: 40,
              cache_creation_input_tokens: 25,
              cache_creation: {
                ephemeral_5m_input_tokens: 15,
                ephemeral_1h_input_tokens: 10,
              },
            },
          },
        },
        {
          type: "message_delta",
          usage: { output_tokens: 18 },
        },
      ]),
    ).toEqual({
      inputTokens: 60,
      outputTokens: 18,
      totalTokens: 143,
      cacheReadTokens: 40,
      cacheWriteTokens: 25,
      cacheWrite5mTokens: 15,
      cacheWrite1hTokens: 10,
    });
  });

  test("extracts Gemini usageMetadata with inclusive outputTokens covering thoughtsTokenCount", () => {
    expect(
      extractPlaygroundUsage("gemini", [
        {
          usageMetadata: {
            promptTokenCount: 100,
            cachedContentTokenCount: 40,
            candidatesTokenCount: 15,
            thoughtsTokenCount: 5,
            totalTokenCount: 120,
          },
        },
      ]),
    ).toEqual({
      inputTokens: 60,
      outputTokens: 20,
      totalTokens: 120,
      reasoningTokens: 5,
      cacheReadTokens: 40,
    });
  });

  test("handles total-only usage and ignores invalid or empty payloads safely", () => {
    expect(extractPlaygroundUsage("embeddings", { usage: { total_tokens: 42 } })).toEqual({
      totalTokens: 42,
    });
    expect(extractPlaygroundUsage("chat", null)).toBeUndefined();
    expect(extractPlaygroundUsage("chat", [{ choices: [{ delta: { content: "x" } }] }])).toBe(
      undefined,
    );
    expect(
      extractPlaygroundUsage("chat", {
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 999 },
      }),
    ).toEqual({ totalTokens: 999 });
  });
});
