import { expect, test } from "bun:test";
import { chat, options, passthrough, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const chatTail = (usage: Record<string, unknown>, billing?: Record<string, number>) => ({
  choices: [],
  usage,
  billing,
});

const cacheRates = {
  input_tokens: { numerator: "2", denominator: "1" },
  cached_input_tokens: { numerator: "1", denominator: "1" },
  output_tokens: { numerator: "3", denominator: "1" },
};

test.each(["prompt_cache_miss_tokens", "prompt_cache_hit_tokens", "details"])(
  "symptom: a provisional %s decides the price of an unpartitioned final prompt",
  async (field) => {
    for (const count of [0, 5])
      for (const explicit of [true, false]) {
        const usage =
          field === "details"
            ? { prompt_tokens_details: { cached_tokens: count } }
            : { [field]: count };
        const source = sourceFrames(
          [
            { ...chat({ content: "ok" }), usage },
            chat({}, "stop"),
            chatTail({
              ...(explicit && { prompt_tokens: 16 }),
              total_tokens: 19,
              completion_tokens: 3,
            }),
          ],
          true,
        );
        const result = await invokeInference(source, {
          ...options,
          upstreamKind: "deepseek",
          customerRates: cacheRates,
        });
        expect(result.finalized, JSON.stringify({ field, count, explicit })).toEqual(["UNKNOWN"]);
        expect(result.settledUsages).toEqual([]);
      }
  },
);

test.each(["miss", "hit", "neither"] as const)(
  "symptom: old terminal totals override the latest partition supplied by %s",
  async (partition) => {
    for (const initial of [{ prompt_cache_miss_tokens: 5 }, { prompt_cache_hit_tokens: 11 }]) {
      for (const explicit of [true, false]) {
        const last =
          partition === "miss"
            ? { prompt_cache_miss_tokens: 6 }
            : partition === "hit"
              ? { prompt_cache_hit_tokens: 13 }
              : {};
        const result = await invokeInference(
          sourceFrames(
            [
              chat({ content: "ok" }),
              chat({}, "stop"),
              chatTail({ prompt_tokens: 16, total_tokens: 19, completion_tokens: 3, ...initial }),
              chatTail({
                ...(explicit && { prompt_tokens: 19 }),
                total_tokens: 23,
                completion_tokens: 4,
                ...last,
              }),
            ],
            true,
          ),
          { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
        );
        expect(
          result.finalized,
          JSON.stringify({ initial, explicit, partition, wire: result.wire }),
        ).toEqual([partition === "neither" ? "UNKNOWN" : "SETTLED"]);
        expect(result.settledUsages).toEqual(
          partition === "neither"
            ? []
            : [{ input_tokens: "6", cached_input_tokens: "13", output_tokens: "4" }],
        );
      }
    }
  },
);

test.each([false, true])(
  "symptom: a bare uncached alias is mistaken for a known zero prompt, stream=%s",
  async (stream) => {
    for (const measurement of [{ prompt_tokens: 0 }, { total_tokens: 3 }, {}]) {
      const evidence = { usage: { completion_tokens: 3, ...measurement }, billing: { count: 0 } };
      const source = stream
        ? sourceFrames(
            [chat({ content: "ok" }), chat({}, "stop"), { choices: [], ...evidence }],
            true,
          )
        : JSON.stringify({
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            ...evidence,
          });
      const result = await invokeInference(source, {
        ...options,
        stream,
        customerRates: cacheRates,
        upstreamConfig: {
          ...passthrough,
          base_dialect: "openai_chat",
          usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
          usage_aliases: [{ target: "input_tokens", source_path: "billing.count" }],
        },
      });
      const zero = Object.keys(measurement).length > 0;
      expect(result.finalized, JSON.stringify({ measurement, wire: result.wire })).toEqual([
        zero ? "SETTLED" : "UNKNOWN",
      ]);
      expect(result.settledUsages).toEqual(
        zero ? [{ input_tokens: "0", cached_input_tokens: "0", output_tokens: "3" }] : [],
      );
    }
  },
);

test.each(["on_stream_chunk", "on_stream_end"] as const)(
  "symptom: %s charges the provisional output of a blocked stream",
  async (outputPolicy) => {
    for (const complete of [true, false]) {
      const initial = { prompt_tokens: 16, prompt_cache_miss_tokens: 5, completion_tokens: 3 };
      const result = await invokeInference(
        sourceFrames(
          [
            { ...chat({ content: "blocked" }), usage: initial },
            chat({}, "stop"),
            ...(complete ? [chatTail({ ...initial, completion_tokens: 8 })] : []),
          ],
          true,
        ),
        {
          ...options,
          upstreamKind: "deepseek",
          customerRates: cacheRates,
          outputPolicy,
          streamPolicyWindowBytes: 1,
          transformStreamContent: () => null,
        },
      );
      const exact = complete && outputPolicy === "on_stream_end";
      expect(result.finalized, JSON.stringify({ complete, wire: result.wire })).toEqual([
        exact ? "SETTLED" : "UNKNOWN",
      ]);
      expect(result.settledUsages).toEqual(
        exact ? [{ input_tokens: "5", cached_input_tokens: "11", output_tokens: "8" }] : [],
      );
    }
  },
);

test.each([false, true])(
  "any equivalent terminal partition determines exactly the same usage, stream=%s",
  async (stream) => {
    for (const prompt of [0, 1, 5, 16])
      for (const hit of new Set([0, Math.floor(prompt / 2), prompt])) {
        const miss = prompt - hit;
        const output = 3;
        const total = prompt + output;
        for (const totals of [
          { prompt_tokens: prompt },
          { total_tokens: total },
          { total_tokens: total, prompt_tokens: prompt },
        ]) {
          for (const partition of [
            { prompt_cache_hit_tokens: hit },
            { prompt_tokens_details: { cached_tokens: hit } },
            { prompt_cache_miss_tokens: miss },
            { prompt_cache_hit_tokens: hit, prompt_cache_miss_tokens: miss },
          ]) {
            const usage = { ...totals, ...partition, completion_tokens: output };
            const source = stream
              ? sourceFrames([chat({ content: "ok" }), chat({}, "stop"), chatTail(usage)], true)
              : JSON.stringify({
                  choices: [
                    {
                      index: 0,
                      message: { role: "assistant", content: "ok" },
                      finish_reason: "stop",
                    },
                  ],
                  usage,
                });
            const result = await invokeInference(source, {
              ...options,
              stream,
              upstreamKind: "deepseek",
              customerRates: cacheRates,
            });
            expect(result.settledUsages, JSON.stringify({ usage, wire: result.wire })).toEqual([
              {
                input_tokens: String(miss),
                cached_input_tokens: String(hit),
                output_tokens: String(output),
              },
            ]);
          }
        }
      }
  },
);

test.each(["hit", "miss"])(
  "a provisional %s is a lower bound even across asymmetric trailers",
  async (field) => {
    for (const advance of [-1, 0, 1])
      for (const explicit of [true, false]) {
        const hit = field === "hit" ? 5 + advance : 11 - advance;
        const initial =
          field === "hit" ? { prompt_cache_hit_tokens: 5 } : { prompt_cache_miss_tokens: 5 };
        const fresh =
          field === "hit"
            ? { prompt_cache_miss_tokens: 16 - hit }
            : { prompt_cache_hit_tokens: hit };
        const result = await invokeInference(
          sourceFrames(
            [
              { ...chat({ content: "ok" }), usage: initial },
              chat({}, "stop"),
              chatTail({
                ...(explicit && { prompt_tokens: 16 }),
                completion_tokens: 3,
                total_tokens: 19,
                ...fresh,
              }),
            ],
            true,
          ),
          { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
        );
        if (advance < 0) {
          expect(result.finalized, JSON.stringify({ advance, explicit })).toEqual(["UNKNOWN"]);
          expect(result.wire).toContain("usage_alias_conflict");
        } else
          expect(result.settledUsages, result.wire).toEqual([
            {
              input_tokens: String(16 - hit),
              cached_input_tokens: String(hit),
              output_tokens: "3",
            },
          ]);
      }
  },
);

test.each(["native", "alias", "omitted"])(
  "symptom: an earlier hit alias overrides a later %s partition",
  async (mode) => {
    for (const firstFinal of [true, false]) {
      const first = { usage: { total_tokens: 19, completion_tokens: 3 }, billing: { cached: 11 } };
      const final = chatTail(
        { total_tokens: 23, completion_tokens: 4, ...(mode === "native" && { miss: 6 }) },
        mode === "alias" ? { cached: 13 } : undefined,
      );
      const result = await invokeInference(
        sourceFrames(
          [
            { ...chat({ content: "ok" }), ...(!firstFinal && first) },
            chat({}, "stop"),
            ...(firstFinal ? [{ choices: [], ...first }] : []),
            final,
          ],
          true,
        ),
        {
          ...options,
          customerRates: cacheRates,
          upstreamConfig: {
            ...passthrough,
            base_dialect: "openai_chat",
            usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
            usage_aliases: [{ target: "cached_input_tokens", source_path: "billing.cached" }],
          },
        },
      );
      expect(result.finalized, JSON.stringify({ firstFinal, mode, wire: result.wire })).toEqual([
        mode === "omitted" ? "UNKNOWN" : "SETTLED",
      ]);
      expect(result.settledUsages).toEqual(
        mode === "omitted"
          ? []
          : [{ input_tokens: "6", cached_input_tokens: "13", output_tokens: "4" }],
      );
    }
  },
);

test.each(["hit", "miss"])(
  "a split prompt is accepted only when the closing %s completes the measured partition",
  async (field) => {
    for (const measured of [0, 4, 10])
      for (const delta of [-1, 0, 1]) {
        const closing = 10 - measured + delta;
        if (closing < 0) continue;
        const early =
          field === "hit"
            ? { prompt_cache_miss_tokens: measured }
            : { prompt_cache_hit_tokens: measured };
        const last =
          field === "hit"
            ? { prompt_cache_hit_tokens: closing }
            : { prompt_cache_miss_tokens: closing };
        const result = await invokeInference(
          sourceFrames(
            [
              { ...chat({ content: "answer" }), usage: { prompt_tokens: 10 } },
              { ...chat({}), usage: early },
              { ...chat({}, "stop"), usage: { completion_tokens: 3, ...last } },
            ],
            true,
          ),
          { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
        );
        expect(result.finalized, JSON.stringify({ measured, delta, wire: result.wire })).toEqual([
          delta === 0 ? "SETTLED" : "UNKNOWN",
        ]);
        if (!delta)
          expect(result.settledUsages).toEqual([
            {
              input_tokens: String(field === "hit" ? measured : closing),
              cached_input_tokens: String(field === "hit" ? closing : measured),
              output_tokens: "3",
            },
          ]);
        else expect(result.wire).toContain("usage_alias_conflict");
      }
  },
);

test.each(["hit", "miss", "details"])(
  "symptom: a new total and output cannot replace a prompt-only snapshot with a fresh %s",
  async (field) => {
    for (const prompt of [15, 16, 19]) {
      const hit = prompt - 5;
      const partition =
        field === "hit"
          ? { prompt_cache_hit_tokens: hit }
          : field === "miss"
            ? { prompt_cache_miss_tokens: 5 }
            : { prompt_tokens_details: { cached_tokens: hit } };
      const result = await invokeInference(
        sourceFrames(
          [
            chat({ content: "ok" }),
            chat({}, "stop"),
            chatTail({ prompt_tokens: 16, completion_tokens: 3, prompt_cache_miss_tokens: 5 }),
            chatTail({ total_tokens: prompt + 4, completion_tokens: 4, ...partition }),
          ],
          true,
        ),
        { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
      );
      if (prompt < 16) {
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
      } else {
        expect(result.settledUsages, result.wire).toEqual([
          { input_tokens: "5", cached_input_tokens: String(hit), output_tokens: "4" },
        ]);
      }
    }
  },
);

test.each([
  { samples: [{ prompt_tokens: 10, prompt_cache_hit_tokens: 6 }], bad: [10, 7], good: [10, 6] },
  {
    samples: [{ prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 6 } }],
    bad: [10, 7],
    good: [10, 6],
  },
  {
    samples: [{ prompt_cache_miss_tokens: 4 }, { prompt_cache_miss_tokens: 3 }],
    bad: [10, 7],
    good: [10, 6],
  },
  {
    samples: [{ prompt_cache_hit_tokens: 7 }, { prompt_cache_hit_tokens: 6 }],
    bad: [10, 6],
    good: [10, 7],
  },
  { samples: [{ prompt_tokens: 11 }, { prompt_tokens: 10 }], bad: [10, 6], good: [11, 6] },
] as const)(
  "symptom: a stream loses cumulative prompt or partition bounds from %j",
  async ({ samples, bad, good }) => {
    for (const valid of [true, false]) {
      const [prompt, hit] = valid ? good : bad;
      const result = await invokeInference(
        sourceFrames(
          [
            ...samples.map((usage) => ({ ...chat({ content: "text" }), usage })),
            chat({}, "stop"),
            chatTail({ prompt_tokens: prompt, prompt_cache_hit_tokens: hit, completion_tokens: 3 }),
          ],
          true,
        ),
        { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
      );
      if (valid) {
        expect(result.settledUsages, result.wire).toEqual([
          {
            input_tokens: String(prompt - hit),
            cached_input_tokens: String(hit),
            output_tokens: "3",
          },
        ]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
        expect(result.settledUsages).toEqual([]);
      }
    }
  },
);

test.each([false, true])(
  "symptom: incomplete usage permits pending delivery of non-text or non-assistant replies, stream=%s",
  async (stream) => {
    for (const extra of [
      { refusal: null },
      { refusal: "blocked" },
      { audio: { id: "audio", data: "YXNk", expires_at: 7, transcript: "ok" } },
      { role: "user" },
    ]) {
      const message = { role: "assistant", content: "ok", ...extra };
      const body = stream
        ? sourceFrames([chat(message), chat({}, "stop")], true)
        : JSON.stringify({ choices: [{ index: 0, message, finish_reason: "stop" }] });
      const result = await invokeInference(body, {
        ...options,
        stream,
        upstreamKind: "deepseek",
        customerRates: cacheRates,
      });
      const allowed = extra.refusal === null;
      if (stream) expect(result.wire.includes("[DONE]"), result.wire).toBe(allowed);
      else expect(result.status, result.wire).toBe(allowed ? 200 : 502);
      if (!allowed) expect(result.wire).toContain("invalid_upstream_usage");
      expect(result.settledUsages).toEqual([]);
      expect(result.finalized).toEqual(["UNKNOWN"]);
    }
  },
);

test.each([null, "bad", {}, { total_tokens: 0 }, { total_tokens: 15 }].map((usage) => ({ usage })))(
  "symptom: an unusable Chat usage trailer is treated as omitted and ends successfully, %j",
  async ({ usage }) => {
    const result = await invokeInference(
      sourceFrames([chat({ content: "ok" }), chat({}, "stop"), { choices: [], usage }], true),
      { ...options, upstreamKind: "deepseek", customerRates: cacheRates },
    );
    expect(result.wire.includes("[DONE]"), result.wire).toBe(usage === null);
    if (usage !== null) expect(result.wire).toContain("invalid_upstream_usage");
    expect(result.settledUsages).toEqual([]);
    expect(result.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each(["cached_input_tokens", "input_tokens"] as const)(
  "symptom: clearing the provisional %s alias removes its lower bound",
  async (target) => {
    const final = target === "cached_input_tokens" ? 13 : 6;
    for (const count of [final - 1, final, final + 1]) {
      const result = await invokeInference(
        sourceFrames(
          [
            { ...chat({ content: "ok" }), billing: { count } },
            chat({}, "stop"),
            chatTail({ total_tokens: 23, completion_tokens: 4, miss: 6 }),
          ],
          true,
        ),
        {
          ...options,
          customerRates: cacheRates,
          upstreamConfig: {
            ...passthrough,
            base_dialect: "openai_chat",
            usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
            usage_aliases: [{ target, source_path: "billing.count" }],
          },
        },
      );
      if (count > final) {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
      } else {
        expect(result.settledUsages, result.wire).toEqual([
          { input_tokens: "6", cached_input_tokens: "13", output_tokens: "4" },
        ]);
      }
    }
  },
);

test.each([
  { usage: { prompt_tokens: 10, hit: 6 } },
  { usage: { prompt_tokens: 10, miss: 4 } },
  { usage: { prompt_tokens: 10 }, billing: { cached: 6 } },
  { usage: { total_tokens: 11, completion_tokens: 1, hit: 6 } },
  { usage: { total_tokens: 11, completion_tokens: 1, miss: 4 } },
  { usage: { hit: 6, miss: 4 } },
  { usage: { prompt_tokens: 10 }, billing: { uncached: 4 } },
  { usage: { total_tokens: 11, completion_tokens: 1 }, billing: { cached: 6 } },
  { usage: { total_tokens: 11, completion_tokens: 1 }, billing: { uncached: 4 } },
])("equivalent provisional evidence %j constrains both final cache counters", async (sample) => {
  for (const hit of [5, 6, 7])
    for (const miss of [3, 4, 5])
      for (const total of [{ prompt_tokens: hit + miss }, { total_tokens: hit + miss + 3 }])
        for (const split of [{ hit }, { miss }]) {
          const final = { ...total, ...split, completion_tokens: 3 };
          const result = await invokeInference(
            sourceFrames(
              [{ ...chat({ content: "a" }), ...sample }, chat({}, "stop"), chatTail(final)],
              true,
            ),
            {
              ...options,
              customerRates: cacheRates,
              upstreamConfig: {
                ...passthrough,
                base_dialect: "openai_chat",
                usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
                usage_aliases: [
                  { target: "cached_input_tokens", source_path: "billing.cached" },
                  { target: "input_tokens", source_path: "billing.uncached" },
                ],
              },
            },
          );
          const detail = JSON.stringify({ sample, final, wire: result.wire });
          if (hit < 6 || miss < 4) {
            expect(result.finalized, detail).toEqual(["UNKNOWN"]);
            expect(result.wire, detail).toContain("usage_alias_conflict");
          } else {
            expect(result.settledUsages, detail).toEqual([
              { input_tokens: String(miss), cached_input_tokens: String(hit), output_tokens: "3" },
            ]);
          }
        }
});
