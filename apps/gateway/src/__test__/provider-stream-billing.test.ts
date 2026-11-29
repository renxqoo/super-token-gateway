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
