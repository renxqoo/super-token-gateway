import { expect, test } from "bun:test";
import { extractFinalUsage } from "../usage.ts";
import { extractUsage } from "../../index.ts";

test("property: transcription audio and text are disjoint parts of the declared input", () => {
  for (const input of [4, 10, 32]) {
    for (const audio of [1, input - 1]) {
      const response = (text: number) => ({
        usage: {
          type: "tokens",
          input_tokens: input,
          output_tokens: 2,
          total_tokens: input + 2,
          input_token_details: { text_tokens: text, audio_tokens: audio },
        },
      });
      expect(extractFinalUsage(response(input - audio), "openai")).toMatchObject({
        input_tokens: String(input),
        audio_input_tokens: String(audio),
      });
      expect(() => extractFinalUsage(response(input - audio + 1), "openai")).toThrow(
        expect.objectContaining({ code: "usage_alias_conflict" }),
      );
    }
  }
});

test("property: declared included cache writes partition the prompt exactly once through cumulative frames", () => {
  const partition = {
    hit_field: "meter.hit",
    writes: { total_fields: ["meter.write", "meter.write_alias"], ttl_1h_field: "meter.long" },
  };
  for (const hit of [0, 1, 10, 70]) {
    for (const write of [0, 1, 10, 30]) {
      const input = { prompt_tokens: 100, meter: { hit, write, write_alias: write, long: write } };
      const final = { completion_tokens: 11, total_tokens: 111 };
      const expected = {
        input_tokens: String(100 - hit - write),
        cached_input_tokens: String(hit),
        cache_write_tokens: String(write),
        cache_write_1h_tokens: String(write),
        output_tokens: "11",
      };
      expect(extractFinalUsage({ usage: { ...input, ...final } }, "openai", partition)).toEqual(
        expected,
      );
      const prior = extractUsage({ usage: input }, "openai", undefined, partition);
      expect(extractUsage({ usage: final }, "openai", prior, partition)).toEqual(expected);
    }
  }
  expect(() =>
    extractFinalUsage(
      { usage: { prompt_tokens: 10, meter: { hit: 7, write: 4 } } },
      "openai",
      partition,
    ),
  ).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
  expect(() =>
    extractFinalUsage(
      { usage: { completion_tokens: 4, total_tokens: 9, meter: { miss: 5, write: 6 } } },
      "openai",
      { ...partition, miss_field: "meter.miss" },
    ),
  ).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
});

test("property: native modality totals are retained without changing the protocol token totals", () => {
  for (const audio of [0, 1, 12, 20]) {
    const usage = {
      prompt_tokens: 20,
      completion_tokens: 9,
      total_tokens: 29,
      prompt_tokens_details: { audio_tokens: audio },
      completion_tokens_details: { audio_tokens: audio % 10 },
    };
    expect(extractFinalUsage({ usage }, "openai")).toEqual({
      input_tokens: "20",
      output_tokens: "9",
      audio_input_tokens: String(audio),
      audio_output_tokens: String(audio % 10),
    });
    const usageMetadata = {
      promptTokenCount: 20,
      candidatesTokenCount: 9,
      totalTokenCount: 29,
      promptTokensDetails: [
        { modality: "AUDIO", tokenCount: audio },
        { modality: "TEXT", tokenCount: 20 - audio },
      ],
      candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: audio % 10 }],
    };
    expect(extractFinalUsage({ usageMetadata }, "gemini")).toEqual({
      input_tokens: "20",
      output_tokens: "9",
      audio_input_tokens: String(audio),
      image_output_tokens: String(audio % 10),
    });
  }
});

test("property: native modality evidence bounds the total even when an aggregate is omitted", () => {
  for (const total of [10, 11, 12]) {
    const cases = [
      [
        "openai",
        {
          usage: {
            prompt_tokens: 8,
            total_tokens: total,
            completion_tokens_details: { audio_tokens: 3 },
          },
        },
      ],
      [
        "gemini",
        {
          usageMetadata: {
            promptTokenCount: 8,
            totalTokenCount: total,
            candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 3 }],
          },
        },
      ],
      [
        "gemini",
        {
          usageMetadata: {
            candidatesTokenCount: 8,
            totalTokenCount: total,
            promptTokensDetails: [{ modality: "TEXT", tokenCount: 3 }],
          },
        },
      ],
    ] as const;
    for (const [kind, body] of cases) {
      const extract = () => extractFinalUsage(body, kind);
      if (total < 11)
        expect(extract).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
      else {
        const usage = extract();
        expect(usage?.input_tokens ?? usage?.output_tokens).toBe("8");
      }
    }
  }
});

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

test.each([
  [172, "37120"],
  [0, "37292"],
  [37292, "0"],
] as const)(
  "symptom: a terminal total and %i cache misses lose the exact cache hit count without prompt_tokens",
  (miss, cached) => {
    const usage = { total_tokens: 37293, completion_tokens: 1, prompt_cache_miss_tokens: miss };
    expect(extractFinalUsage({ usage }, "openai", partitionFields)).toEqual({
      input_tokens: String(miss),
      cached_input_tokens: cached,
      output_tokens: "1",
    });
  },
);

test("symptom: deriving hits from the terminal total counts included cache writes twice", () => {
  const usage = { total_tokens: 31, completion_tokens: 3, miss: 11, writes: 4 };
  expect(
    extractFinalUsage({ usage }, "openai", {
      hit_field: "hit",
      miss_field: "miss",
      writes: { total_fields: ["writes"] },
    }),
  ).toEqual({
    input_tokens: "7",
    cached_input_tokens: "17",
    cache_write_tokens: "4",
    output_tokens: "3",
  });
});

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

test("12h writes are lost across usage frames or copied onto a replacement total", () => {
  const frame = (total: number, long?: number) => ({
    usage: {
      prompt_tokens: 20,
      prompt_tokens_details: {
        cache_write_tokens: total,
        cache_write_tokens_details: { ttl_12h_tokens: long },
      },
    },
  });
  const initial = extractUsage(frame(6, 4), "openai");
  const final = extractUsage(
    { usage: { completion_tokens: 1, total_tokens: 21 } },
    "openai",
    initial,
  );
  expect(final).toMatchObject({
    input_tokens: "14",
    cache_write_tokens: "6",
    cache_write_12h_tokens: "4",
    output_tokens: "1",
  });
  const next = extractUsage(frame(7), "openai", final);
  expect(next?.cache_write_12h_tokens).toBeUndefined();
  expect(next?.input_tokens).toBe("13");
  expect(() => extractFinalUsage(frame(6, 7), "openai")).toThrow(
    expect.objectContaining({ code: "usage_alias_conflict" }),
  );
  expect(() =>
    extractFinalUsage(
      {
        usage: {
          input_tokens: 12,
          input_tokens_details: { cache_write_tokens_details: { ttl_12h_tokens: 3 } },
        },
      },
      "openai",
    ),
  ).toThrow(expect.objectContaining({ code: "usage_alias_conflict" }));
});
