import { chat, options, sourceFrames } from "./conversation-moderation-fixture.ts";
import { expect, test } from "bun:test";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each([false, true])(
  "property: a final Chat usage frame supersedes a lower inline count across native and alias representations (buffered=%s)",
  async (fast) => {
    const usage = (count: number, alias: boolean) =>
      alias ? { billing: { output: count } } : { usage: { completion_tokens: count } };
    for (const inlineAlias of [false, true]) {
      for (const finalAlias of [false, true]) {
        for (const inlineCount of [0, 2, 5, 6]) {
          const caseName = JSON.stringify({ inlineAlias, finalAlias, inlineCount });
          const frames = [
            {
              choices: [{ index: 0, delta: { content: "five tokens" }, finish_reason: "stop" }],
              ...usage(inlineCount, inlineAlias),
            },
            { choices: [], ...usage(5, finalAlias) },
          ];
          const body =
            frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
            "data: [DONE]\n\n";
          const result = await invokeInference(body, {
            stream: true,
            fast,
            customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
            supplierRates: { output_tokens: { numerator: "2", denominator: "1" } },
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
            configOverrides: { streamEstimatedSettlement: false },
          });
          expect(result.finalized, caseName).toEqual([inlineCount <= 5 ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, caseName).toEqual(
            inlineCount <= 5 ? [{ output_tokens: "5" }] : [],
          );
        }
      }
    }
  },
);

test.each([
  [undefined, "SETTLED"],
  ["disabled", "SETTLED"],
  ["on_response", "SETTLED"],
  ["on_stream_end", "UNKNOWN"],
] as const)(
  "symptom: interrupted exact usage with output policy %s must respect whether stream review was pending",
  async (outputPolicy, outcome) => {
    const body =
      'data: {"choices":[{"index":0,"delta":{"content":"generated text"},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":5}}\n\n';
    const result = await invokeInference(body, {
      stream: true,
      ...(outputPolicy === undefined ? {} : { outputPolicy }),
      configOverrides: { streamEstimatedSettlement: false },
    });
    expect(result.finalized).toEqual([outcome]);
    expect(result.settledUsages).toEqual(
      outcome === "SETTLED" ? [{ input_tokens: "7", output_tokens: "5" }] : [],
    );
  },
);

test.each([
  ["connection_ready", "CUSTOMER_RELEASED"],
  ["response_headers", "UNKNOWN"],
] as const)(
  "symptom: a streamed request cancelled at %s on a buffered reply releases only with no response headers",
  async (emitTiming, outcome) => {
    const result = await invokeInference(jsonBody, {
      stream: true,
      fast: true,
      cancel: true,
      delayMs: 20,
      emitTiming,
      responseContentType: "application/json",
    });
    expect(result.status).toBe(499);
    expect(result.transportCancelled).toBe(true);
    expect(result.finalized).toEqual([outcome]);
    expect(result.settledUsages).toEqual([]);
  },
);

test.each([
  ["stale", "UNKNOWN"],
  ["stale_after_function_call", "UNKNOWN"],
  ["stale_after_audio", "UNKNOWN"],
  ["regressed_at_end", "UNKNOWN"],
  ["refreshed_with_text", "SETTLED"],
  ["refreshed_at_end", "SETTLED"],
] as const)(
  "property: WASM adapter billing requires output usage covering the last emitted text (%s)",
  async (source, outcome) => {
    const chunk = (content: string) => ({ choices: [{ index: 0, delta: { content } }] });
    const body = [
      { chunks: [chunk("hello")], usage: { input_tokens: "7", output_tokens: "2" } },
      {
        chunks: [
          source === "stale_after_function_call" || source === "stale_after_audio"
            ? {
                choices: [
                  {
                    index: 0,
                    delta:
                      source === "stale_after_function_call"
                        ? { function_call: { arguments: '{"value":2}' } }
                        : { audio: { data: "Zg==" } },
                  },
                ],
              }
            : chunk(" longer answer"),
        ],
        ...(source === "refreshed_with_text" ? { usage: { output_tokens: "6" } } : {}),
      },
      {
        done: true,
        ...(source === "refreshed_at_end" ? { usage: { output_tokens: "6" } } : {}),
        ...(source === "regressed_at_end" ? { usage: { output_tokens: "1" } } : {}),
      },
    ]
      .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
      .join("");
    const result = await invokeInference(body, {
      stream: true,
      wasmStreamEvent: JSON.parse,
      configOverrides: { streamEstimatedSettlement: false },
    });
    expect(result.finalized).toEqual([outcome]);
    expect(result.settledUsages).toEqual(
      outcome === "SETTLED" ? [{ input_tokens: "7", output_tokens: "6" }] : [],
    );
  },
);

test.each([false, true])(
  "property: malformed bytes after final Chat usage always leave the hold uncharged across transport partitions (split=%s)",
  async (split) => {
    const complete = new TextEncoder().encode(
      'data: {"choices":[{"index":0,"finish_reason":"stop"}]}\n\n' +
        'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":0}}\n\n' +
        "data: [DONE]\n\n",
    );
    const malformed = Uint8Array.from([100, 97, 116, 97, 58, 32, 255, 10, 10]);
    const streamChunks = split ? [complete, malformed] : [Buffer.concat([complete, malformed])];
    const result = await invokeInference("", { stream: true, streamChunks });
    expect(result.finalized).toEqual(["UNKNOWN"]);
    expect(result.settledUsages).toEqual([]);
    expect(result.wire).not.toContain("data: [DONE]");
  },
);

test.each([false, true])(
  "symptom: exact interrupted output usage demands a missing input field even when it is unpriced (input priced=%s)",
  async (inputPriced) => {
    const body =
      'data: {"choices":[{"index":0,"delta":{"content":"text"},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"completion_tokens":5}}\n\n';
    const outputRate = { output_tokens: { numerator: "2", denominator: "1" } };
    const result = await invokeInference(body, {
      stream: true,
      customerRates: outputRate,
      supplierRates: inputPriced
        ? { ...outputRate, input_tokens: { numerator: "1", denominator: "1" } }
        : outputRate,
      configOverrides: { streamEstimatedSettlement: false },
    });
    expect(result.finalized).toEqual([inputPriced ? "UNKNOWN" : "SETTLED"]);
    expect(result.settledUsages).toEqual(inputPriced ? [] : [{ output_tokens: "5" }]);
  },
);

test("property: Gemini trailing output usage supersedes an earlier STOP sample across representations", async () => {
  const sample = (alias: boolean, output: number) =>
    alias
      ? { billing: { output }, usageMetadata: { promptTokenCount: 7 } }
      : { usageMetadata: { promptTokenCount: 7, candidatesTokenCount: output } };
  for (const stopAlias of [false, true]) {
    for (const trailingAlias of [false, true]) {
      for (const output of [1, 2, 5]) {
        const frames = [
          {
            candidates: [{ content: { parts: [{ text: "answer" }] }, finishReason: "STOP" }],
            ...sample(stopAlias, 2),
          },
          sample(trailingAlias, output),
        ];
        const result = await invokeInference(
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
          {
            operation: "gemini",
            stream: true,
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
            configOverrides: { streamEstimatedSettlement: false },
          },
        );
        const scenario = JSON.stringify({ stopAlias, trailingAlias, output });
        expect(result.finalized, scenario).toEqual([output >= 2 ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages, scenario).toEqual(
          output >= 2 ? [{ input_tokens: "7", output_tokens: String(output) }] : [],
        );
      }
    }
  }
});

test.each([false, true])(
  "property: simultaneous native and aliased final Chat counts must agree (match=%s)",
  async (match) => {
    const frames = [
      { choices: [{ index: 0, delta: { content: "answer" }, finish_reason: "stop" }] },
      {
        choices: [],
        usage: { prompt_tokens: 7, completion_tokens: 5 },
        billing: { output: match ? 5 : 6 },
      },
    ];
    const result = await invokeInference(
      frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
      {
        stream: true,
        overrides: { usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }] },
        configOverrides: { streamEstimatedSettlement: false },
      },
    );
    expect(result.finalized).toEqual([match ? "SETTLED" : "UNKNOWN"]);
    expect(result.settledUsages).toEqual(match ? [{ input_tokens: "7", output_tokens: "5" }] : []);
  },
);

test.each([false, true])(
  "symptom: a cumulative regression hidden by a later Gemini snapshot still blocks settlement (initial alias=%s)",
  async (initialAlias) => {
    for (const count of [4, 6]) {
      const sample = (alias: boolean, output: number) =>
        alias
          ? { billing: { output }, usageMetadata: { promptTokenCount: 7 } }
          : { usageMetadata: { promptTokenCount: 7, candidatesTokenCount: output } };
      const frames = [
        {
          candidates: [{ content: { parts: [{ text: "answer" }] }, finishReason: "STOP" }],
          ...sample(initialAlias, 5),
        },
        sample(!initialAlias, count),
        sample(!initialAlias, 7),
      ];
      const result = await invokeInference(
        frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
        {
          operation: "gemini",
          stream: true,
          overrides: {
            usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
          },
          configOverrides: { streamEstimatedSettlement: false },
        },
      );
      expect(result.finalized, `5 → ${count} → 7`).toEqual([count >= 5 ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages).toEqual(
        count >= 5 ? [{ input_tokens: "7", output_tokens: "7" }] : [],
      );
    }
  },
);

test.each([false, true])(
  "symptom: a later higher Chat sample hides an earlier crossed-source usage regression (buffered=%s)",
  async (fast) => {
    for (const inlineAlias of [false, true]) {
      for (const firstFinal of [4, 5]) {
        const usage = (value: number, alias: boolean) =>
          alias
            ? { usage: { prompt_tokens: 11 }, billing: { output: value } }
            : { usage: { prompt_tokens: 11, completion_tokens: value } };
        const frames = [
          {
            choices: [{ index: 0, delta: { content: "generated" }, finish_reason: "stop" }],
            ...usage(5, inlineAlias),
          },
          { choices: [], ...usage(firstFinal, !inlineAlias) },
          { choices: [], ...usage(6, !inlineAlias) },
        ];
        const result = await invokeInference(
          frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
          {
            stream: true,
            fast,
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
            configOverrides: { streamEstimatedSettlement: false },
          },
        );
        const context = JSON.stringify({ inlineAlias, firstFinal });
        expect(result.finalized, context).toEqual([firstFinal === 4 ? "UNKNOWN" : "SETTLED"]);
        expect(result.settledUsages, context).toEqual(
          firstFinal === 4 ? [] : [{ input_tokens: "11", output_tokens: "6" }],
        );
        expect(
          result.wire.includes(firstFinal === 4 ? "usage_alias_conflict" : "[DONE]"),
          context,
        ).toBe(true);
        expect(result.wire.includes("[DONE]"), context).toBe(firstFinal === 5);
      }
    }
  },
);

test.each([false, true])(
  "symptom: a chat usage regression across fields is hidden when new text invalidates prior settlement evidence (buffered=%s)",
  async (fast) => {
    const sample = (value: number, alias: boolean) =>
      alias ? { billing: { output: value } } : { usage: { completion_tokens: value } };
    for (const firstAliased of [false, true]) {
      for (const earlyFinal of [false, true]) {
        const chunks = [
          {
            choices: [{ index: 0, delta: { content: "first" }, finish_reason: null }],
            ...sample(5, firstAliased),
          },
          {
            choices: [{ index: 0, delta: { content: "last" }, finish_reason: "stop" }],
            ...(earlyFinal ? sample(4, !firstAliased) : {}),
          },
          ...(earlyFinal ? [] : [{ choices: [], ...sample(4, !firstAliased) }]),
          { choices: [], ...sample(6, !firstAliased) },
        ];
        const result = await invokeInference(
          chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
          {
            stream: true,
            fast,
            customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
            supplierRates: { output_tokens: { numerator: "2", denominator: "1" } },
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
            configOverrides: { streamEstimatedSettlement: false },
          },
        );
        const context = JSON.stringify({ firstAliased, earlyFinal });
        expect(result.finalized, context).toEqual(["UNKNOWN"]);
        expect(result.settledUsages, context).toEqual([]);
        expect(result.wire, context).toContain("usage_alias_conflict");
        expect(result.wire, context).not.toContain("[DONE]");
      }
    }
  },
);

test("symptom: crossed-source Chat alias verification misreads a partial alternate usage dialect", async () => {
  const frames = [
    {
      choices: [{ index: 0, delta: { content: "generated" }, finish_reason: "stop" }],
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 3, thoughtsTokenCount: 2 },
    },
    { choices: [], usageMetadata: { candidatesTokenCount: 4 }, billing: { output: 6 } },
  ];
  const result = await invokeInference(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n",
    {
      stream: true,
      upstreamKind: "openai",
      upstreamConfig: {
        base_dialect: "openai_chat",
        auth: { scheme: "none" },
        endpoints: { chat: { path: "/v1/chat/completions" } },
        usage_dialect: "gemini",
      },
      overrides: { usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }] },
      configOverrides: { streamEstimatedSettlement: false },
    },
  );
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([
    { input_tokens: "11", output_tokens: "6", reasoning_tokens: "2" },
  ]);
  expect(result.wire).toContain("[DONE]");
});

test.each([false, true])(
  "Chat partitioned cache usage after an opening zero settles independently of report placement (buffered=%s)",
  async (fast) => {
    for (const [total, cached, uncached] of [
      [7, 0, 7],
      [7, 3, 4],
      [7, 7, 0],
    ] as const) {
      const cache = { prompt_tokens_details: { cached_tokens: cached } };
      const final = { prompt_tokens: total, completion_tokens: 5 };
      for (const placement of ["content", "finish", "with-total", "after-total"]) {
        const frames: Record<string, unknown>[] = [
          { ...chat({ role: "assistant" }), usage: { prompt_tokens: 0 } },
          {
            ...chat({ content: "answer" }),
            usage: {
              completion_tokens: 3,
              ...(placement === "content" ? cache : {}),
            },
          },
          { ...chat({}, "stop"), ...(placement === "finish" ? { usage: cache } : {}) },
          { choices: [], usage: { ...final, ...(placement === "with-total" ? cache : {}) } },
        ];
        if (placement === "after-total") frames.push({ choices: [], usage: cache });
        const result = await invokeInference(sourceFrames(frames, true), {
          ...options,
          fast,
          overrides: {
            usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
          },
        });
        expect(result.finalized, `cached=${cached} placement=${placement}`).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          {
            input_tokens: String(uncached),
            cached_input_tokens: String(cached),
            output_tokens: "5",
          },
        ]);
        expect(result.wire).toContain("[DONE]");
      }
    }
  },
);
