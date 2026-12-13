import { expect, test } from "bun:test";
import {
  responseAnswer,
  chat,
  gemini,
  geminiFields,
  jsonFrames,
  options,
  sourceFrames,
  start,
  textBlock,
} from "./conversation-moderation-fixture.ts";
import {
  invokeInference,
  jsonBody,
  messagesOkBody,
  geminiOkBody,
} from "./proxy-response-harness.ts";

test("unary JSON encoding preserves interior Unicode and removes an optional leading BOM", async () => {
  for (const [operation, template, needle] of [
    ["chat", jsonBody, "answer"],
    ["messages", messagesOkBody, "ok"],
    ["gemini", geminiOkBody, "ok"],
  ] as const) {
    for (const bom of ["", "\uFEFF"]) {
      for (const streamBody of [false, true]) {
        const text = "hello\uFEFF界🙂";
        const body = template.replace(needle, text);
        const result = await invokeInference(bom + body, {
          operation,
          streamBody,
          ...(operation === "gemini"
            ? { fields: { contents: [{ parts: [{ text: "Hi" }] }] } }
            : {}),
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.wire.charCodeAt(0)).not.toBe(0xfeff);
        expect(JSON.stringify(JSON.parse(result.wire))).toContain(text);
      }
    }
  }
});

test("symptom: an unroutable fallback consumes the primary model's account or key TPM budget", async () => {
  const fallbackUnroutedModel = "not-routable";
  for (const limits of [{ accountTpm: 40 }, { keyTpm: 40 }]) {
    const result = await invokeInference(
      jsonBody.replace('"completion_tokens":2', '"completion_tokens":1'),
      {
        ...limits,
        fallbackUnroutedModel,
        modelMaxOutputTokens: 1,
        fallbackMaxOutputTokens: 80,
        fields: { models: [fallbackUnroutedModel] },
      },
    );
    expect(result.status, result.wire).toBe(200);
    expect(result.dispatchedBodies.map((body) => JSON.parse(body).model)).toEqual(["test-chat"]);
  }
});

test("omitted token limit uses the selected model through the historical clamp boundary", async () => {
  const oneTokenReply = messagesOkBody.replace('"output_tokens":2', '"output_tokens":1');
  for (const cap of [1, 31, 16384, 32767, 32768, 32769, 65536]) {
    const uncapped = await invokeInference(oneTokenReply, {
      operation: "chat",
      upstreamKind: "anthropic",
      modelMaxOutputTokens: cap,
      configOverrides: { defaultOmittedMaxOutputTokens: 0 },
      heldAtoms: "100000",
      customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
    });
    expect(uncapped.status, uncapped.wire).toBe(200);
    expect(uncapped.finalized).toEqual(["SETTLED"]);
    expect(Number(uncapped.requestedCustomerAtoms)).toBe(cap);
    expect(JSON.parse(uncapped.dispatchedBodies[0]!).max_tokens).toBe(cap);

    const defaulted = await invokeInference(oneTokenReply, {
      operation: "chat",
      upstreamKind: "anthropic",
      modelMaxOutputTokens: cap,
      heldAtoms: "100000",
      customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
    });
    const expectedDefault = Math.min(16384, cap);
    expect(defaulted.status, defaulted.wire).toBe(200);
    expect(defaulted.finalized).toEqual(["SETTLED"]);
    expect(Number(defaulted.requestedCustomerAtoms)).toBe(expectedDefault);
    expect(JSON.parse(defaulted.dispatchedBodies[0]!).max_tokens).toBe(expectedDefault);
  }
});

test("adding streaming usage keeps all existing options and forces usage on", async () => {
  const stream =
    'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n';
  for (const fast of [true, false]) {
    for (const include_obfuscation of [true, false]) {
      for (const previous of [undefined, false, true]) {
        const siblings = { include_obfuscation, extensions: { one: "two" } };
        const stream_options = {
          ...siblings,
          ...(previous === undefined ? {} : { include_usage: previous }),
        };
        const result = await invokeInference(stream, {
          stream: true,
          fast,
          fields: { stream_options },
        });
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(JSON.parse(result.dispatchedBodies[0]!).stream_options).toEqual({
          ...siblings,
          include_usage: true,
        });
      }
    }
  }
});

test.each(["chat", "responses", "gemini"] as const)(
  "symptom: converted %s totals exclude a reported and billed Anthropic cache-write tier",
  async (operation) => {
    for (const mode of ["unary", "buffered", "realtime"] as const) {
      for (const [ttl, short, written] of [
        ["5m", true, 4],
        ["1h", false, 7],
      ] as const) {
        for (const aggregate of [undefined, written, written + 2]) {
          const usage = {
            input_tokens: 8,
            cache_read_input_tokens: 3,
            ...(aggregate === undefined ? {} : { cache_creation_input_tokens: aggregate }),
            cache_creation: { [`ephemeral_${ttl}_input_tokens`]: written },
          };
          const wire =
            mode === "unary"
              ? JSON.stringify({
                  ...start.message,
                  content: [{ type: "text", text: "answer" }],
                  stop_reason: "end_turn",
                  usage: { ...usage, output_tokens: 2 },
                })
              : sourceFrames([
                  { ...start, message: { ...start.message, usage } },
                  ...textBlock(0, "answer"),
                  {
                    type: "message_delta",
                    delta: { stop_reason: "end_turn" },
                    usage: { output_tokens: 2 },
                  },
                  { type: "message_stop" },
                ]);
          const rates = short
            ? { cache_write_5m_tokens: { numerator: "2", denominator: "1" } }
            : { cache_write_1h_tokens: { numerator: "2", denominator: "1" } };
          const result = await invokeInference(wire, {
            operation,
            upstreamKind: "anthropic",
            fields:
              operation === "gemini"
                ? geminiFields
                : operation === "responses"
                  ? { input: "Hi" }
                  : { stream_options: { include_usage: true } },
            customerRates: rates,
            supplierRates: rates,
            stream: mode !== "unary",
            fast: mode === "buffered",
          });
          expect(result.status, result.wire).toBe(200);
          expect(result.finalized).toEqual(["SETTLED"]);
          expect(result.settledUsages[0]).toMatchObject({
            input_tokens: "8",
            cached_input_tokens: "3",
            output_tokens: "2",
            [`cache_write_${ttl}_tokens`]: String(written),
          });
          expect(result.settledUsages[0]?.cache_write_tokens).toBe(
            aggregate === undefined ? undefined : String(aggregate),
          );
          const terminal =
            mode === "unary" ? JSON.parse(result.wire) : jsonFrames(result.wire).at(-1);
          const totalInput = 11 + (aggregate ?? written);
          if (operation === "chat")
            expect(terminal.usage).toMatchObject({
              prompt_tokens: totalInput,
              total_tokens: totalInput + 2,
            });
          else if (operation === "responses")
            expect((terminal.response ?? terminal).usage).toMatchObject({
              input_tokens: totalInput,
              total_tokens: totalInput + 2,
            });
          else
            expect(terminal.usageMetadata).toMatchObject({
              promptTokenCount: totalInput,
              totalTokenCount: totalInput + 2,
            });
        }
      }
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: converted %s reports zero output alongside positive reasoning when only reasoning was measured",
  async (operation) => {
    for (const mode of ["unary", "buffered", "realtime"] as const) {
      for (const [reasoning, candidates] of [
        [1, undefined],
        [3, undefined],
        [3, 5],
        [7, 2],
      ] as const) {
        const response = {
          ...gemini([{ text: "answer" }], "STOP"),
          usageMetadata: {
            promptTokenCount: 8,
            thoughtsTokenCount: reasoning,
            ...(candidates === undefined ? {} : { candidatesTokenCount: candidates }),
          },
        };
        const rates = { input_tokens: { numerator: "1", denominator: "1" } };
        const result = await invokeInference(
          mode === "unary" ? JSON.stringify(response) : sourceFrames([response]),
          {
            operation,
            fields:
              operation === "chat" ? { stream_options: { include_usage: true } } : { input: "Hi" },
            upstreamKind: "gemini",
            stream: mode !== "unary",
            fast: mode === "buffered",
            customerRates: rates,
            supplierRates: rates,
            configOverrides: { streamEstimatedSettlement: false },
          },
        );
        expect(result.status, result.wire).toBe(200);
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.settledUsages[0]).toMatchObject({
          input_tokens: "8",
          reasoning_tokens: String(reasoning),
        });
        const measuredOutput =
          candidates === undefined ? undefined : String(candidates + reasoning);
        expect(result.settledUsages[0]?.output_tokens).toBe(measuredOutput);
        const terminal =
          mode === "unary" ? JSON.parse(result.wire) : jsonFrames(result.wire).at(-1);
        const visible = (terminal.response ?? terminal).usage;
        const knownOutput = reasoning + (candidates ?? 0);
        if (operation === "chat")
          expect(visible).toMatchObject({
            completion_tokens: knownOutput,
            total_tokens: 8 + knownOutput,
            completion_tokens_details: { reasoning_tokens: reasoning },
          });
        else
          expect(visible).toMatchObject({
            output_tokens: knownOutput,
            total_tokens: 8 + knownOutput,
            output_tokens_details: { reasoning_tokens: reasoning },
          });
      }
    }
  },
);

test("strict unary billing requires each priced side's evidence before committing", async () => {
  const inputRate = { input_tokens: { numerator: "1", denominator: "1" } };
  const outputRate = { output_tokens: { numerator: "2", denominator: "1" } };
  for (const customerOutput of [false, true]) {
    for (const supplierOutput of [false, true]) {
      for (const reported of [true, false]) {
        const body = JSON.parse(jsonBody);
        if (!reported) delete body.usage.completion_tokens;
        const result = await invokeInference(JSON.stringify(body), {
          configOverrides: { streamEstimatedSettlement: false },
          customerRates: { ...inputRate, ...(customerOutput ? outputRate : {}) },
          supplierRates: { ...inputRate, ...(supplierOutput ? outputRate : {}) },
        });
        const missing = !reported && (customerOutput || supplierOutput);
        expect(result.status, result.wire).toBe(missing ? 502 : 200);
        expect(result.finalized).toEqual([missing ? "UNKNOWN" : "SETTLED"]);
        if (missing) expect(JSON.parse(result.wire).error.code).toBe("invalid_upstream_usage");
      }
    }
  }
});

test.each([
  {
    operation: "chat",
    healthy: jsonBody,
    fields: {},
    failure: { error: { message: "upstream failed" } },
  },
  {
    operation: "responses",
    healthy: JSON.stringify({ object: "response", status: "completed", output: [responseAnswer] }),
    fields: { input: "Hi" },
    failure: { object: "response", status: "failed", output: [] },
  },
  {
    operation: "messages",
    healthy: messagesOkBody,
    fields: {},
    failure: { type: "error", error: { message: "upstream failed" } },
  },
  {
    operation: "gemini",
    healthy: geminiOkBody,
    fields: { contents: [{ parts: [{ text: "Hi" }] }] },
    failure: { error: { message: "upstream failed" } },
  },
] as const)(
  "symptom: HTTP 200 $operation failure settles a request-priced inference",
  async ({ operation, healthy, fields, failure }) => {
    for (const fast of [false, true]) {
      const options = {
        operation,
        fields,
        fast,
        customerBasis: "REQUEST_COMPLETION",
        supplierBasis: "REQUEST_COMPLETION",
      } as const;
      const rejected = await invokeInference(JSON.stringify(failure), options);
      expect(rejected.status, rejected.wire).toBe(502);
      expect(rejected.finalized).toEqual(["UNKNOWN"]);
      const accepted = await invokeInference(healthy, options);
      expect(accepted.status, accepted.wire).toBe(200);
      expect(accepted.finalized).toEqual(["SETTLED"]);
    }
  },
);

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: Responses $mode bills navigation output items as searches",
  async (mode) => {
    for (const searches of [0, 1, 3]) {
      const response = {
        id: "resp_search",
        status: "completed",
        output: [
          responseAnswer,
          ...Array.from({ length: searches + 1 }, () => ({
            type: "web_search_call",
            action: { type: "search" },
          })),
          { type: "web_search_call", action: { type: "open_page", url: "https://example.test" } },
        ],
        tool_usage: { web_search: { num_requests: searches } },
        usage: { input_tokens: 5, output_tokens: 4 },
      };
      const wire =
        mode === "unary"
          ? JSON.stringify(response)
          : `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response })}\n\n`;
      const result = await invokeInference(wire, {
        operation: "responses",
        fields: { input: "Search", tools: [{ type: "web_search" }] },
        stream: mode !== "unary",
        fast: mode === "buffered",
        customerRates: { web_search_calls: { numerator: "5", denominator: "1" } },
        supplierRates: { web_search_calls: { numerator: "3", denominator: "1" } },
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages[0]).toMatchObject({ web_search_calls: String(searches) });
    }
  },
);

test.each([
  [
    "chat",
    {},
    { choices: [{ message: { role: "assistant", content: "ok" } }] },
    [{ choices: [] }, { choices: [{ message: {} }] }],
    { prompt_tokens: 5, completion_tokens: 2 },
  ],
  [
    "responses",
    { input: "Hi" },
    { status: "completed", output: [responseAnswer] },
    [
      { status: "completed", output: {} },
      { status: "completed", output: [{}] },
    ],
    { input_tokens: 5, output_tokens: 2 },
  ],
  [
    "messages",
    {},
    { content: [{ type: "text", text: "ok" }] },
    [{ content: {} }, { content: [{}] }],
    { input_tokens: 5, output_tokens: 2 },
  ],
  [
    "gemini",
    geminiFields,
    { candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }] },
    [{ candidates: [] }, { candidates: [{ finishReason: "" }] }],
    { promptTokenCount: 5, candidatesTokenCount: 2 },
  ],
] as const)(
  "symptom: native %s charges HTTP 200 bodies without a valid completion shape",
  async (operation, fields, valid, malformed, usage) => {
    for (const basis of ["REQUEST_COMPLETION", "PROVIDER_USAGE"] as const) {
      for (const [accepted, body] of [
        [true, valid],
        ...malformed.map((body) => [false, body] as const),
        [false, { message: "Try again later" }],
      ] as const) {
        const metering =
          basis === "PROVIDER_USAGE"
            ? { [operation === "gemini" ? "usageMetadata" : "usage"]: usage }
            : {};
        const result = await invokeInference(JSON.stringify({ ...body, ...metering }), {
          operation,
          fields,
          customerBasis: basis,
          supplierBasis: basis,
        });
        expect(result.status, result.wire).toBe(accepted ? 200 : 502);
        expect(result.finalized).toEqual([accepted ? "SETTLED" : "UNKNOWN"]);
        if (!accepted) expect(result.settledUsages).toEqual([]);
      }
    }
  },
);

test.each([
  ["chat", { stream_options: { include_usage: true } }],
  ["responses", { input: "Hi" }],
  ["messages", {}],
  ["gemini", geminiFields],
] as const)(
  "symptom: %s settles inconsistent token totals reported across frames",
  async (operation, fields) => {
    for (const fast of [false, true]) {
      for (const layout of [
        "complete",
        "split input",
        "split total",
        "total first",
        "total middle",
      ] as const) {
        for (const offset of [0, -1, 1]) {
          const prompt = { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 3 } };
          const counts = { ...prompt, completion_tokens: 2 };
          const total = { total_tokens: 12 + offset };
          const frames = [
            { ...chat({ content: "ok" }), ...(layout === "split input" ? { usage: prompt } : {}) },
            chat({}, "stop"),
            ...(layout === "split total" ? [{ choices: [], usage: counts }] : []),
            ...(layout === "total middle" ? [{ choices: [], usage: prompt }] : []),
            {
              choices: [],
              usage: {
                ...(layout === "complete" ? counts : {}),
                ...(layout === "split input" ? { completion_tokens: 2 } : {}),
                ...total,
              },
            },
            ...(layout === "total first" ? [{ choices: [], usage: counts }] : []),
            ...(layout === "total middle"
              ? [{ choices: [], usage: { completion_tokens: 2 } }]
              : []),
          ];
          const result = await invokeInference(sourceFrames(frames, true), {
            ...options,
            operation,
            fields,
            fast,
            upstreamConfig: {
              base_dialect: "openai_chat",
              usage_dialect: "openai",
              auth: { scheme: "none" },
              endpoints: { default: { path: "/v1/chat/completions" } },
            },
          });
          const scenario = `${fast ? "buffered" : "realtime"}, ${layout}, total=${total.total_tokens}: ${result.wire}`;
          expect(result.finalized, scenario).toEqual([offset ? "UNKNOWN" : "SETTLED"]);
          if (offset) {
            expect(result.wire).toContain("usage_alias_conflict");
            expect(result.settledUsages).toEqual([]);
          } else {
            expect(result.settledUsages).toEqual([
              { input_tokens: "7", cached_input_tokens: "3", output_tokens: "2" },
            ]);
          }
        }
      }
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: %s unary accepts nonempty model text with a final output count of zero",
  async (operation) => {
    for (const content of ["", "Generated text", "🧪"]) {
      const body = {
        choices: [{ message: { content, role: "assistant" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 0, total_tokens: 8 },
      };
      const result = await invokeInference(JSON.stringify(body), {
        operation,
        fields: operation === "responses" ? { input: "Hi" } : {},
        upstreamKind: "openai",
        ...(operation === "responses"
          ? {
              upstreamConfig: {
                base_dialect: "openai_chat",
                usage_dialect: "openai",
                auth: { scheme: "none" },
                endpoints: { default: { path: "/v1/chat/completions" } },
              },
            }
          : {}),
      });
      expect(result.finalized).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      if (!content)
        expect(result.deliveryReviews).toMatchObject([
          { reason: "NO_OUTPUT", measured: { usage: { input_tokens: "8", output_tokens: "0" } } },
        ]);
      expect(result.status).toBe(content ? 502 : 200);
    }
  },
);

test.each(["chat", "gemini"] as const)(
  "symptom: %s counts reported by a provider alias bypass native token total validation",
  async (operation) => {
    for (const mode of ["unary", "buffered", "realtime"] as const) {
      for (const output of [1, 5]) {
        for (const offset of [
          0,
          -1,
          1,
          ...(mode === "unary" || output === 1 ? [] : [2 - output]),
        ]) {
          const billing = { output };
          const total = 10 + output + offset;
          const isGemini = operation === "gemini";
          const geminiBody = {
            ...gemini([{ text: "ok" }], "STOP"),
            usageMetadata: { promptTokenCount: 10, totalTokenCount: total },
            billing,
          };
          const chatCounts = { usage: { prompt_tokens: 10, total_tokens: total }, billing };
          const earlier = Math.min(2, output);
          const wire =
            mode === "unary"
              ? JSON.stringify(isGemini ? geminiBody : { ...JSON.parse(jsonBody), ...chatCounts })
              : isGemini
                ? sourceFrames([
                    {
                      ...gemini([{ text: "before" }]),
                      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: earlier },
                    },
                    geminiBody,
                  ])
                : sourceFrames(
                    [
                      {
                        ...chat({ content: "ok" }),
                        usage: { prompt_tokens: 10, completion_tokens: earlier },
                      },
                      chat({}, "stop"),
                      { choices: [], ...chatCounts },
                    ],
                    true,
                  );
          const result = await invokeInference(wire, {
            ...options,
            operation,
            fields: isGemini ? geminiFields : {},
            stream: mode !== "unary",
            fast: mode === "buffered",
            upstreamConfig: {
              base_dialect: isGemini ? "gemini" : "openai_chat",
              usage_dialect: isGemini ? "gemini" : "openai",
              auth: { scheme: "none" },
              endpoints: {
                default: {
                  path: isGemini
                    ? "/v1beta/models/{model}:generateContent"
                    : "/v1/chat/completions",
                },
              },
              usage_aliases: [{ target: "output_tokens", source_path: "billing.output" }],
            },
          });
          const scenario = JSON.stringify({ mode, operation, output, offset });
          expect(result.finalized, scenario).toEqual([offset ? "UNKNOWN" : "SETTLED"]);
          if (offset) {
            expect(result.wire, scenario).toContain("usage_alias_conflict");
            expect(result.settledUsages, scenario).toEqual([]);
          } else {
            expect(result.settledUsages, scenario).toEqual([
              { input_tokens: "10", output_tokens: String(output) },
            ]);
          }
        }
      }
    }
  },
);

test.each(["chat", "messages", "gemini"] as const)(
  "symptom: %s prices a nonterminal output sample when exact settlement is required",
  async (operation) => {
    for (const fast of [false, true]) {
      for (const output of [2, 5]) {
        for (const final of [false, true]) {
          const wire =
            operation === "chat"
              ? sourceFrames(
                  [
                    {
                      ...chat({ content: "ok" }),
                      usage: { prompt_tokens: 11, completion_tokens: output },
                    },
                    {
                      ...chat({}, "stop"),
                      ...(final ? { usage: { completion_tokens: output } } : {}),
                    },
                  ],
                  true,
                )
              : operation === "messages"
                ? sourceFrames([
                    start,
                    ...textBlock(0, "ok"),
                    { type: "message_delta", delta: {}, usage: { output_tokens: output } },
                    {
                      type: "message_delta",
                      delta: { stop_reason: "end_turn" },
                      ...(final ? { usage: { output_tokens: output } } : {}),
                    },
                    { type: "message_stop" },
                  ])
                : sourceFrames([
                    {
                      ...gemini([{ text: "ok" }]),
                      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: output },
                    },
                    {
                      ...gemini([], "STOP"),
                      usageMetadata: final ? { candidatesTokenCount: output } : undefined,
                    },
                  ]);
          for (const allowEstimation of [false, true]) {
            const result = await invokeInference(wire, {
              ...options,
              operation,
              fast,
              fields: operation === "gemini" ? geminiFields : {},
              configOverrides: { streamEstimatedSettlement: allowEstimation },
            });
            const settles = final || allowEstimation;
            expect(result.finalized, result.wire).toEqual([settles ? "SETTLED" : "UNKNOWN"]);
            expect(result.settledUsages).toEqual(
              settles ? [{ input_tokens: "11", output_tokens: String(output) }] : [],
            );
            expect(result.estimatedStreamSettlements).toBe(!final && allowEstimation ? 1 : 0);
          }
        }
      }
    }
  },
);

test.each(["unary", "buffered", "realtime"] as const)(
  "symptom: %s Chat settles counts inconsistent with total tokens",
  async (mode) => {
    const usage = (offset: number) => ({
      prompt_tokens: 7,
      completion_tokens: 3,
      total_tokens: 10 + offset,
    });
    for (const offset of [-1, 0, 1]) {
      const wire =
        mode === "unary"
          ? JSON.stringify({ ...JSON.parse(jsonBody), usage: usage(offset) })
          : `data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: ${JSON.stringify({ choices: [], usage: usage(offset) })}\n\ndata: [DONE]\n\n`;
      const result = await invokeInference(wire, {
        stream: mode !== "unary",
        fast: mode === "buffered",
      });
      expect(result.finalized).toEqual([offset ? "UNKNOWN" : "SETTLED"]);
      if (offset) expect(result.wire).toContain("usage_alias_conflict");
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: %s unary settles a generated function call with zero output usage",
  async (operation) => {
    const body = {
      choices: [
        {
          message: {
            role: "assistant",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "lookup", arguments: '{"city":"Paris"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 0 },
    };
    const result = await invokeInference(JSON.stringify(body), {
      operation,
      fields: operation === "responses" ? { input: "Hi" } : {},
      upstreamConfig: {
        base_dialect: "openai_chat",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { default: { path: "/v1/chat/completions" } },
      },
    });
    expect(result.status).toBe(502);
    expect(result.wire).toContain("usage_alias_conflict");
    expect(result.finalized).toEqual(["UNKNOWN"]);
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: %s ignores a contradictory total on the Responses terminal envelope",
  async (operation) => {
    for (const fast of [false, true]) {
      for (const nestedTotal of [false, true]) {
        for (const offset of [0, -1, 1]) {
          const output = [
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] },
          ];
          const result = await invokeInference(
            sourceFrames([
              { type: "response.output_text.delta", delta: "ok" },
              {
                type: "response.completed",
                usage: { total_tokens: 12 + offset },
                response: {
                  status: "completed",
                  output,
                  usage: {
                    input_tokens: 10,
                    output_tokens: 2,
                    ...(nestedTotal ? { total_tokens: 12 } : {}),
                  },
                },
              },
            ]),
            {
              ...options,
              operation,
              fast,
              fields:
                operation === "gemini"
                  ? geminiFields
                  : operation === "responses"
                    ? { input: "Hi" }
                    : {},
              upstreamConfig: {
                base_dialect: "openai_responses",
                usage_dialect: "openai",
                auth: { scheme: "none" },
                endpoints: { default: { path: "/v1/responses" } },
              },
            },
          );
          const scenario = JSON.stringify({ fast, nestedTotal, offset });
          expect(result.finalized, scenario).toEqual([offset ? "UNKNOWN" : "SETTLED"]);
          if (offset) {
            expect(result.wire, scenario).toContain("usage_alias_conflict");
            expect(result.settledUsages, scenario).toEqual([]);
          } else {
            expect(result.settledUsages, scenario).toEqual([
              { input_tokens: "10", output_tokens: "2" },
            ]);
          }
        }
      }
    }
  },
);
