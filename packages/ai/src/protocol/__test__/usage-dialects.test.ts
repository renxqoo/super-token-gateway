import { expect, test } from "bun:test";
import { extractFinalUsage } from "../usage.ts";
import { extractUsage } from "../../index.ts";

test("symptom: OpenAI usage charges for undeclared foreign cache, reasoning, and server-tool fields", () => {
  const usage = {
    prompt_tokens: 100,
    completion_tokens: 9,
    input_token_details: { cached_tokens: 60 },
    cache_read_input_tokens: 60,
    cache_creation_input_tokens: 25,
    thoughtsTokenCount: 3,
    server_tool_use: { web_search_requests: 2, code_execution_requests: 4 },
  };
  expect(extractUsage({ usage }, "openai")).toEqual({ input_tokens: "100", output_tokens: "9" });
});

test("symptom: Gemini adds a foreign reasoning count to billed output", () => {
  const usageMetadata = {
    promptTokenCount: 10,
    cachedContentTokenCount: 3,
    candidatesTokenCount: 6,
    thoughtsTokenCount: 2,
    output_tokens_details: { reasoning_tokens: 4 },
  };
  expect(extractUsage({ usageMetadata }, "gemini")).toEqual({
    input_tokens: "7",
    cached_input_tokens: "3",
    output_tokens: "8",
    reasoning_tokens: "2",
  });
});

test("symptom: an earlier OpenAI usage-details object conceals contradictory cache evidence", () => {
  const usage = {
    prompt_tokens: 100,
    prompt_tokens_details: { cached_tokens: 60 },
    input_tokens_details: { cached_tokens: 20 },
  };
  expect(() => extractUsage({ usage }, "openai")).toThrow(
    expect.objectContaining({ status: 502, code: "usage_alias_conflict" }),
  );
});

test("symptom: a declared nested cache-hit counter leaves all prompt tokens in the uncached bucket", () => {
  const body = {
    usage: {
      prompt_tokens: 100,
      completion_tokens: 9,
      custom_details: { cached_tokens: 60 },
    },
  };
  expect(
    extractUsage(body, "openai", undefined, {
      hit_field: "custom_details.cached_tokens",
      miss_field: "custom_details.uncached_tokens",
    }),
  ).toEqual({ input_tokens: "40", cached_input_tokens: "60", output_tokens: "9" });
});

test("foreign cache, reasoning and hosted-tool counters do not change the bill across provider dialects", () => {
  for (const value of [0, 17, "9007199254740993", "unavailable"]) {
    const foreign = {
      cache_creation_input_tokens: value,
      server_tool_use: { web_search_requests: value },
      thoughtsTokenCount: value,
      cache_read_input_tokens: value,
    };
    expect(
      extractUsage({ usage: { prompt_tokens: 7, completion_tokens: 3, ...foreign } }, "openai"),
    ).toEqual({ input_tokens: "7", output_tokens: "3" });
    const details = { cached_tokens: value, reasoning_tokens: value };
    expect(
      extractUsage(
        {
          usage: {
            input_tokens: 7,
            output_tokens: 3,
            prompt_tokens_details: details,
            output_tokens_details: details,
            thoughtsTokenCount: value,
          },
        },
        "anthropic",
      ),
    ).toEqual({ input_tokens: "7", output_tokens: "3" });
    expect(
      extractUsage(
        {
          usageMetadata: {
            promptTokenCount: 7,
            candidatesTokenCount: 3,
            output_tokens_details: details,
            cache_read_input_tokens: value,
            server_tool_use: foreign.server_tool_use,
          },
        },
        "gemini",
      ),
    ).toEqual({ input_tokens: "7", output_tokens: "3" });
  }
});

const partitionFields = {
  hit_field: "prompt_cache_hit_tokens",
  miss_field: "prompt_cache_miss_tokens",
};

test("symptom: a declared cache miss alone can exceed reported prompt or total and cause an incorrect input charge", () => {
  for (const miss of [0, 4, 13]) {
    for (const cached of [0, 2, 7]) {
      const raw = { prompt_cache_miss_tokens: miss, completion_tokens: 3 };
      expect(
        extractFinalUsage(
          { usage: { ...raw, prompt_tokens: miss + cached } },
          "openai",
          partitionFields,
        ),
      ).toEqual({
        input_tokens: String(miss),
        cached_input_tokens: String(cached),
        output_tokens: "3",
      });
      expect(
        extractFinalUsage(
          { usage: { ...raw, prompt_cache_hit_tokens: cached, total_tokens: miss + cached + 3 } },
          "openai",
          partitionFields,
        ),
      ).toEqual({
        input_tokens: String(miss),
        cached_input_tokens: String(cached),
        output_tokens: "3",
      });
      expect(() =>
        extractFinalUsage(
          { usage: { ...raw, prompt_cache_hit_tokens: cached, total_tokens: miss + cached + 2 } },
          "openai",
          partitionFields,
        ),
      ).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
    }
    if (miss > 0) {
      for (const limit of [{ prompt_tokens: miss - 1 }, { total_tokens: miss + 2 }])
        expect(() =>
          extractFinalUsage(
            { usage: { prompt_cache_miss_tokens: miss, completion_tokens: 3, ...limit } },
            "openai",
            partitionFields,
          ),
        ).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
    }
  }
});
