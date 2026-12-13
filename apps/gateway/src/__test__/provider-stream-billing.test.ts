import {
  chat,
  chatUsage,
  gemini,
  geminiFields,
  geminiUsage,
  jsonFrames,
  messageEnd,
  options,
  passthrough,
  sourceFrames,
  start,
  textBlock,
  usage,
} from "./conversation-moderation-fixture.ts";
import { expect, test } from "bun:test";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each([false, true])(
  "property: a named upstream error cannot act as a terminal marker or usage trailer (buffered=%s)",
  async (fast) => {
    const chatPrefix = sourceFrames([
      chat({ content: "answer" }),
      chat({}, "stop"),
      { choices: [], usage: chatUsage },
    ]);
    const geminiPrefix = sourceFrames([gemini([{ text: "answer" }], "STOP")]);
    const geminiTail = JSON.stringify({
      usageMetadata: { ...geminiUsage, candidatesTokenCount: 9, totalTokenCount: 20 },
    });
    for (const [scenario, prefix, data, target, terminal, expectedUsage] of [
      [
        "Chat passthrough",
        chatPrefix,
        "[DONE]",
        { upstreamConfig: passthrough },
        "data: [DONE]",
        usage,
      ],
      [
        "Chat conversion",
        chatPrefix,
        "[DONE]",
        {
          operation: "responses",
          fields: { input: "hello" },
          upstreamConfig: { ...passthrough, base_dialect: "openai_chat" },
        },
        '"type":"response.completed"',
        usage,
      ],
      [
        "Gemini trailer",
        geminiPrefix,
        geminiTail,
        { operation: "gemini" },
        '"finishReason":"STOP"',
        { input_tokens: "11", output_tokens: "9" },
      ],
    ] as const) {
      for (const name of ["message", "error"]) {
        const witness = `${scenario}, event=${name}`;
        const result = await invokeInference(`${prefix}event: ${name}\ndata: ${data}\n\n`, {
          ...options,
          ...target,
          fast,
        });
        const succeeds = name === "message";
        expect(result.wire.includes(terminal), witness).toBe(succeeds);
        expect(result.wire.includes("upstream_error"), witness).toBe(!succeeds);
        expect(result.finalized, witness).toEqual([succeeds ? "SETTLED" : "UNKNOWN"]);
        expect(result.settledUsages, witness).toEqual(succeeds ? [expectedUsage] : []);
      }
    }
  },
);

test.each([false, true])(
  "property: WASM ignores an empty upstream error as a heartbeat (after completion=%s)",
  async (atTail) => {
    const finished = sourceFrames([
      { chunks: [chat({ content: "answer" }), chat({}, "stop")], usage, done: true },
    ]);
    for (const name of ["ping", "error"]) {
      const empty = `event: ${name}\ndata:\n\n`;
      const result = await invokeInference(atTail ? finished + empty : empty + finished, {
        ...options,
        wasmStreamEvent: JSON.parse,
      });
      const succeeds = name === "ping";
      expect(result.wire.includes("data: [DONE]"), name).toBe(succeeds);
      expect(result.wire.includes("upstream_error"), name).toBe(!succeeds);
      expect(result.finalized, name).toEqual([succeeds ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages, name).toEqual(succeeds ? [usage] : []);
    }
  },
);

test.each(["native", "alias", "wasm"] as const)(
  "symptom: %s stream settlement falls below observed cumulative output after more text arrives",
  async (source) => {
    const input = { input_tokens: "11" };
    for (const count of [12, 40]) {
      for (const complete of [false, true]) {
        const prefix = chat({ content: "x" });
        const extra = chat({ content: "y" }, "stop");
        const wire =
          source === "wasm"
            ? sourceFrames([
                { chunks: [prefix], usage: { ...input, output_tokens: String(count) } },
                { chunks: [extra], done: complete },
              ])
            : sourceFrames(
                [
                  {
                    ...prefix,
                    usage: {
                      prompt_tokens: 11,
                      ...(source === "native" && { completion_tokens: count }),
                    },
                    ...(source === "alias" && { billing: { output: count } }),
                  },
                  extra,
                ],
                complete,
              );
        const result = await invokeInference(wire, {
          stream: true,
          ...(source === "wasm" && { wasmStreamEvent: JSON.parse }),
          ...(source === "alias" && {
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
          }),
          configOverrides: { streamEstimatedSettlement: true },
        });
        const witness = `${source}, ${count} observed, completed=${complete}`;
        expect(result.finalized, witness).toEqual(["SETTLED"]);
        expect(result.estimatedStreamSettlements, witness).toBe(1);
        expect(result.settledUsages, witness).toEqual([{ ...input, output_tokens: String(count) }]);
        expect(result.wire.includes("data: [DONE]"), witness).toBe(complete);
      }
    }
  },
);

test.each([false, true])(
  "property: Gemini cumulative output cannot regress when the provider switches between native usage and an alias (buffered=%s)",
  async (fast) => {
    for (const initialAlias of [false, true]) {
      for (const finalAlias of [false, true]) {
        for (const last of [2, 40, 41]) {
          function sample(alias: boolean, count: number, terminal: boolean) {
            const frame = gemini([{ text: terminal ? "y" : "x" }], terminal ? "STOP" : undefined);
            return {
              ...frame,
              usageMetadata: {
                promptTokenCount: 11,
                ...(!alias && { candidatesTokenCount: count }),
              },
              ...(alias && { billing: { output: count } }),
            };
          }
          const result = await invokeInference(
            sourceFrames([sample(initialAlias, 40, false), sample(finalAlias, last, true)]),
            {
              ...options,
              operation: "gemini",
              fast,
              overrides: {
                usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
              },
            },
          );
          const witness = `initial alias=${initialAlias}, final alias=${finalAlias}, final=${last}`;
          const succeeds = last >= 40;
          expect(result.wire.includes('"finishReason":"STOP"'), witness).toBe(succeeds);
          expect(result.wire.includes("usage_alias_conflict"), witness).toBe(!succeeds);
          expect(result.finalized, witness).toEqual([succeeds ? "SETTLED" : "UNKNOWN"]);
          expect(result.settledUsages, witness).toEqual(
            succeeds ? [{ input_tokens: "11", output_tokens: String(last) }] : [],
          );
        }
      }
    }
  },
);

test.each(["missing", "zero", "current"] as const)(
  "symptom: WASM Gemini releases media in the terminal frame with %s output usage",
  async (reported) => {
    const media = { inlineData: { mimeType: "image/png", data: "aQ==" } };
    for (const [split, streamEstimatedSettlement] of [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const) {
      const end = {
        chunks: split ? [gemini([], "STOP")] : [gemini([media], "STOP")],
        done: true,
        ...(reported !== "missing" && {
          usage: { output_tokens: reported === "zero" ? "0" : "5" },
        }),
      };
      const wire = sourceFrames([
        { chunks: [gemini([{ text: "x" }])], usage: { input_tokens: "11", output_tokens: "2" } },
        ...(split ? [{ chunks: [gemini([media])] }] : []),
        end,
      ]);
      const result = await invokeInference(wire, {
        ...options,
        configOverrides: { streamEstimatedSettlement },
        operation: "gemini",
        fields: geminiFields,
        wasmStreamEvent: JSON.parse,
      });
      const succeeds = reported === "current";
      const witness = `${reported}, separate final frame=${split}, estimate=${streamEstimatedSettlement}`;
      expect(result.wire.includes('"finishReason":"STOP"'), witness).toBe(succeeds);
      expect(result.finalized, witness).toEqual([succeeds ? "SETTLED" : "UNKNOWN"]);
      expect(result.settledUsages, witness).toEqual(
        succeeds ? [{ input_tokens: "11", output_tokens: "5" }] : [],
      );
    }
  },
);

test.each(["native", "alias", "wasm"] as const)(
  "symptom: a Gemini %s usage report bills generated media as zero output",
  async (source) => {
    for (const [output, imageTokens, succeeds] of [
      [0, undefined, false],
      [5, undefined, true],
      [0, 5, true],
    ] as const) {
      const media = { inlineData: { mimeType: "image/png", data: "aQ==" } };
      const frame = {
        ...gemini([media], "STOP"),
        usageMetadata: {
          promptTokenCount: 11,
          ...(source === "native" && {
            candidatesTokenCount: output,
            totalTokenCount: 11 + output,
          }),
          ...(imageTokens !== undefined && { image_output_tokens: imageTokens }),
        },
        ...(source === "alias" && { billing: { output } }),
      };
      const result = await invokeInference(
        sourceFrames(
          source === "wasm"
            ? [
                {
                  chunks: [frame],
                  usage: {
                    input_tokens: "11",
                    output_tokens: String(output),
                    ...(imageTokens !== undefined && { image_output_tokens: String(imageTokens) }),
                  },
                  done: true,
                },
              ]
            : [frame],
        ),
        {
          ...options,
          operation: "gemini",
          fields: geminiFields,
          ...(source === "wasm" && { wasmStreamEvent: JSON.parse }),
          ...(source === "alias" && {
            overrides: {
              usage_aliases: [{ source_path: "billing.output", target: "output_tokens" }],
            },
          }),
        },
      );
      const witness = `${source}, general output=${output}, image output=${imageTokens}`;
      expect(result.finalized, witness).toEqual([succeeds ? "SETTLED" : "UNKNOWN"]);
      expect(result.wire.includes('"finishReason":"STOP"'), witness).toBe(succeeds);
      expect(result.wire.includes("usage_alias_conflict"), witness).toBe(!succeeds);
      expect(result.settledUsages, witness).toEqual(
        succeeds
          ? [
              {
                input_tokens: "11",
                output_tokens: String(output),
                ...(imageTokens !== undefined && { image_output_tokens: String(imageTokens) }),
              },
            ]
          : [],
      );
    }
  },
);

test.each([
  [undefined, true],
  [false, true],
  [true, true],
  [false, false],
  [true, false],
] as const)(
  "property: WASM Messages released a success terminal without hook completion (done=%s, estimates=%s)",
  async (done, streamEstimatedSettlement) => {
    const result = await invokeInference(sourceFrames([{ message: "upstream frame" }]), {
      ...options,
      operation: "messages",
      fields: { max_tokens: 32 },
      configOverrides: { streamEstimatedSettlement },
      wasmStreamEvent: () => ({
        chunks: [start, ...textBlock(0, "ordinary output"), ...messageEnd],
        usage,
        done,
      }),
    });

    const events = jsonFrames(result.wire).map((frame) => frame.type);
    expect(events).toContain("content_block_delta");
    expect(events.includes("message_stop")).toBe(done === true);
    expect(events.includes("error")).toBe(done !== true);
    if (done === true) {
      expect(result.finalized).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([usage]);
    } else if (!streamEstimatedSettlement) {
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
    }
  },
);

test.each([false, true])(
  "property: trailing Chat choice metadata or duplicate DONE was accepted or misclassified (fast=%s)",
  async (fast) => {
    const prefix = sourceFrames([
      chat({ content: "answer" }),
      chat({}, "stop"),
      { choices: [], usage: chatUsage },
    ]);
    const done = "data: [DONE]\n\n";
    for (const [scenario, tail, complete] of [
      ["one sentinel", done, true],
      ["new role", sourceFrames([chat({ role: "assistant" })]) + done, false],
      ["duplicate sentinel", done + done, false],
    ] as const) {
      const result = await invokeInference(prefix + tail, {
        ...options,
        fast,
        upstreamConfig: passthrough,
      });
      expect(result.wire.includes(done), scenario).toBe(complete);
      expect(result.wire.includes('"code":"unexpected_trailing_event"'), scenario).toBe(!complete);
      expect(result.finalized, scenario).toEqual([complete ? "SETTLED" : "UNKNOWN"]);
    }
  },
);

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
      'data: {"choices":[{"index":0,"delta":{"content":"generated text"}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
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
  ["connection_ready", "UNKNOWN"],
  ["response_headers", "UNKNOWN"],
] as const)(
  "symptom: a streamed request cancelled at %s on a buffered reply retains both reservations pending review",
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
          { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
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
      'data: {"choices":[{"index":0,"delta":{"content":"text"}}]}\n\n' +
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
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
