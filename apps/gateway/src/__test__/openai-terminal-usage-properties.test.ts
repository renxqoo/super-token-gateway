import { expect, test } from "bun:test";
import {
  chat,
  geminiFields,
  options,
  passthrough,
  sourceFrames,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const chatTail = (usage: Record<string, unknown>, billing?: Record<string, number>) => ({
  choices: [],
  usage,
  billing,
});

test.each([
  ["growing totals", 23, 4, 6, "13"],
  ["more misses at fixed total", 19, 3, 6, null],
  ["more output at fixed total", 19, 4, 5, null],
  ["new total without current misses", 23, 4, undefined, null],
  ["new total without current output", 23, undefined, 6, null],
] as const)(
  "symptom: derived DeepSeek cache hits bypass cumulative validation (%s)",
  async (_, total, output, miss, hits) => {
    const tail = (
      total_tokens: number,
      completion_tokens: number | undefined,
      prompt_cache_miss_tokens: number | undefined,
    ) => chatTail({ total_tokens, completion_tokens, prompt_cache_miss_tokens });
    const source = sourceFrames(
      [chat({ content: "ok" }), chat({}, "stop"), tail(19, 3, 5), tail(total, output, miss)],
      true,
    );
    const result = await invokeInference(source, { ...options, upstreamKind: "deepseek" });
    if (hits === null) {
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.settledUsages).toEqual([]);
      expect(result.wire).toContain("usage_alias_conflict");
      expect(result.wire).not.toContain("[DONE]");
    } else {
      expect(result.settledUsages, result.wire).toEqual([
        { input_tokens: "6", cached_input_tokens: hits, output_tokens: "4" },
      ]);
      expect(result.wire).toContain("[DONE]");
    }
  },
);

test("split terminal frames can confirm misses for the same final total", async () => {
  const source = sourceFrames(
    [
      chat({ content: "ok" }),
      chat({}, "stop"),
      chatTail({ prompt_cache_miss_tokens: 5 }),
      chatTail({ total_tokens: 19, completion_tokens: 3 }),
    ],
    true,
  );
  const result = await invokeInference(source, { ...options, upstreamKind: "deepseek" });
  expect(result.settledUsages, result.wire).toEqual([
    { input_tokens: "5", cached_input_tokens: "11", output_tokens: "3" },
  ]);
});

test("symptom: a provisional zero miss count turns an unpartitioned final total into a cache hit", async () => {
  const source = sourceFrames(
    [
      { ...chat({ content: "ok" }), usage: { prompt_cache_miss_tokens: 0 } },
      chat({}, "stop"),
      chatTail({ total_tokens: 19, completion_tokens: 3 }),
    ],
    true,
  );
  const result = await invokeInference(source, { ...options, upstreamKind: "deepseek" });
  expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
  expect(result.settledUsages).toEqual([]);
  expect(result.wire).toContain("usage_alias_conflict");
});

test.each(["JSON", "SSE"])(
  "symptom: an agreeing uncached input alias blocks exact cache hit derivation on %s",
  async (transport) => {
    const stream = transport === "SSE";
    for (const count of [5, 7]) {
      const evidence = {
        usage: { total_tokens: 19, completion_tokens: 3, miss: 5 },
        billing: { count },
      };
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
        upstreamConfig: {
          ...passthrough,
          base_dialect: "openai_chat",
          usage_cache_partition: { hit_field: "hit", miss_field: "miss" },
          usage_aliases: [{ target: "input_tokens", source_path: "billing.count" }],
        },
      });
      if (count === 5) {
        expect(result.settledUsages, result.wire).toEqual([
          { input_tokens: "5", cached_input_tokens: "11", output_tokens: "3" },
        ]);
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each([
  ["same total", { total_tokens: 19 }, true],
  ["missing misses", { total_tokens: 23, completion_tokens: 4 }, false],
  ["missing output", { total_tokens: 23, prompt_cache_miss_tokens: 6 }, false],
  ["total alone", { total_tokens: 23 }, false],
] as const)(
  "symptom: repeated output lets a later total reuse a stale inline partition (%s)",
  async (_, usage, valid) => {
    const inline = { total_tokens: 19, completion_tokens: 3, prompt_cache_miss_tokens: 5 };
    const source = sourceFrames(
      [
        chat({ content: "ok" }),
        { ...chat({}, "stop"), usage: inline },
        chatTail({ completion_tokens: 3 }),
        chatTail(usage),
      ],
      true,
    );
    const result = await invokeInference(source, { ...options, upstreamKind: "deepseek" });
    if (valid) {
      expect(result.settledUsages, result.wire).toEqual([
        { input_tokens: "5", cached_input_tokens: "11", output_tokens: "3" },
      ]);
    } else {
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.wire).toContain("usage_alias_conflict");
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: %s settles modified OpenAI counts after a terminal total was reported",
  async (operation) => {
    for (const fast of [false, true]) {
      for (const [input, output] of [
        [10, 2],
        [17, 6],
      ]) {
        const total = input! + output!;
        const completed = chat({}, "stop");
        const usage = { prompt_tokens: input, completion_tokens: output, total_tokens: total };
        for (const [name, samples, expected] of [
          ["repeat", [chatTail(usage), chatTail({ total_tokens: total })], [input, output]],
          [
            "advance",
            [
              chatTail(usage),
              chatTail({
                prompt_tokens: input! + 1,
                completion_tokens: output! + 2,
                total_tokens: total + 3,
              }),
            ],
            [input! + 1, output! + 2],
          ],
          ["output alias", [chatTail(usage), chatTail({}, { output: output! + 2 })], undefined],
          [
            "mixed cumulative advance",
            [
              chatTail({ prompt_tokens: input, total_tokens: total }, { output: output! }),
              chatTail({
                prompt_tokens: input! + 1,
                completion_tokens: output! + 2,
                total_tokens: total + 3,
              }),
            ],
            [input! + 1, output! + 2],
          ],
          ["cache alias", [chatTail(usage), chatTail({}, { cache: 5 })], undefined],
          [
            "native input advance",
            [chatTail(usage), chatTail({ prompt_tokens: input! + 1 })],
            [input! + 1, output],
          ],
          [
            "native input regression",
            [chatTail(usage), chatTail({ prompt_tokens: input! - 1 })],
            undefined,
          ],
          [
            "input regression hidden by larger output",
            [
              chatTail(usage),
              chatTail({
                prompt_tokens: input! - 1,
                completion_tokens: output! + 2,
                total_tokens: total + 1,
              }),
            ],
            undefined,
          ],
          [
            "unverified total replaced",
            [
              chatTail({ prompt_tokens: input, total_tokens: total }),
              chatTail({ total_tokens: total + 2 }, { output: output! + 2 }),
            ],
            undefined,
          ],
          [
            "total less than input",
            [chatTail({ prompt_tokens: input, total_tokens: input! - 1 })],
            undefined,
          ],
          [
            "infer exact output from final total",
            [chatTail({ prompt_tokens: input, total_tokens: input! + 7 })],
            [input, 7],
          ],
          [
            "valid native and alias evidence split",
            [
              chatTail({ prompt_tokens: input, total_tokens: total }),
              chatTail({}, { output: output! }),
            ],
            [input, output],
          ],
        ] as const) {
          const result = await invokeInference(
            sourceFrames([chat({ content: "ok" }), completed, ...samples], true),
            {
              operation,
              fast,
              stream: true,
              fields:
                operation === "responses"
                  ? { input: "Hi" }
                  : operation === "gemini"
                    ? geminiFields
                    : {},
              configOverrides: {
                streamEstimatedSettlement: name.includes("input") || name.includes("estimate"),
              },
              upstreamConfig: {
                base_dialect: "openai_chat",
                usage_dialect: "openai",
                auth: { scheme: "none" },
                endpoints: { default: { path: "/v1/chat/completions" } },
                usage_aliases: [
                  { target: "output_tokens", source_path: "billing.output" },
                  { target: "cached_input_tokens", source_path: "billing.cache" },
                ],
              },
            },
          );
          const scenario = JSON.stringify({ name, fast, operation, input, output });
          expect(result.finalized, scenario).toEqual([expected ? "SETTLED" : "UNKNOWN"]);
          if (expected) {
            expect(result.settledUsages, scenario).toEqual([
              { input_tokens: String(expected[0]), output_tokens: String(expected[1]) },
            ]);
          } else {
            expect(result.settledUsages, scenario).toEqual([]);
            expect(result.wire, scenario).toContain("usage_alias_conflict");
          }
        }
      }
    }
  },
);

test.each([true, false])(
  "symptom: new Chat content after a completed choice replaces certified billing evidence (buffered=%s)",
  async (fast) => {
    for (const extra of ["late text", ""]) {
      for (const [mode, finish] of [
        [
          "total",
          [
            chat({}, "stop"),
            chatTail({ prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }),
          ],
        ],
        ["explicit", [chat({}, "stop"), chatTail({ prompt_tokens: 10, completion_tokens: 2 })]],
        [
          "inline",
          [
            {
              ...chat({}, "stop"),
              usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
            },
          ],
        ],
      ] as const) {
        const result = await invokeInference(
          sourceFrames(
            [
              chat({ content: "ok" }),
              ...finish,
              chat({ content: extra }),
              chatTail({ prompt_tokens: 10, completion_tokens: 2 }),
            ],
            true,
          ),
          { stream: true, fast, configOverrides: { streamEstimatedSettlement: false } },
        );
        expect(result.finalized, mode).toEqual([extra ? "UNKNOWN" : "SETTLED"]);
        if (extra) {
          expect(result.wire).toContain("unexpected_trailing_event");
          expect(result.settledUsages).toEqual([]);
        } else {
          expect(result.settledUsages).toEqual([{ input_tokens: "10", output_tokens: "2" }]);
        }
      }
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: a temporary native %s input count overrides the final alias",
  async (operation) => {
    for (const fast of [true, false]) {
      for (const finalInput of [10, 12, 18]) {
        const input = { input_tokens: 10, output_tokens: 1, total_tokens: 11 };
        const final = { output_tokens: 3, total_tokens: finalInput + 3 };
        const billing = { input: finalInput };
        const frames =
          operation === "chat"
            ? [
                { ...chat({ content: "ok" }), usage: input },
                chat({}, "stop"),
                chatTail(final, billing),
              ]
            : [
                { type: "response.output_text.delta", delta: "ok", usage: input },
                {
                  type: "response.completed",
                  billing,
                  response: {
                    status: "completed",
                    output: [
                      {
                        type: "message",
                        role: "assistant",
                        content: [{ type: "output_text", text: "ok" }],
                      },
                    ],
                    usage: final,
                  },
                },
              ];
        const result = await invokeInference(sourceFrames(frames, operation === "chat"), {
          operation,
          stream: true,
          fast,
          fields: operation === "responses" ? { input: "Hi" } : {},
          configOverrides: { streamEstimatedSettlement: false },
          upstreamConfig: {
            base_dialect: operation === "chat" ? "openai_chat" : "openai_responses",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: {
              default: { path: operation === "chat" ? "/v1/chat/completions" : "/v1/responses" },
            },
            usage_aliases: [{ target: "input_tokens", source_path: "billing.input" }],
          },
        });
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          { input_tokens: String(finalInput), output_tokens: "3" },
        ]);
      }
    }
  },
);

test.each([true, false])(
  "symptom: Responses terminal token total is ignored after merging a cache alias (buffered=%s)",
  async (fast) => {
    for (const cache of [0, 3, 5]) {
      const result = await invokeInference(
        sourceFrames([
          {
            type: "response.in_progress",
            response: { usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10 } },
          },
          { type: "response.output_text.delta", delta: "ok" },
          {
            type: "response.completed",
            response: {
              status: "completed",
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [{ type: "output_text", text: "ok" }],
                },
              ],
              usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
            },
            billing: { cache },
          },
        ]),
        {
          operation: "responses",
          stream: true,
          fast,
          fields: { input: "Hi" },
          configOverrides: { streamEstimatedSettlement: false },
          upstreamConfig: {
            base_dialect: "openai_responses",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/responses" } },
            usage_aliases: [{ target: "cached_input_tokens", source_path: "billing.cache" }],
          },
        },
      );
      expect(result.finalized).toEqual([cache ? "UNKNOWN" : "SETTLED"]);
      if (cache) {
        expect(result.settledUsages).toEqual([]);
        expect(result.wire).toContain("usage_alias_conflict");
      } else {
        expect(result.settledUsages).toEqual([
          { input_tokens: "10", output_tokens: "2", cached_input_tokens: "0" },
        ]);
      }
    }
  },
);

test.each([true, false])(
  "symptom: partial OpenAI terminal totals below observed output settle fixed charges (fast=%s)",
  async (fast) => {
    for (const output of [10, 25, 80]) {
      for (const valid of [true, false]) {
        const input = 3;
        const result = await invokeInference(
          sourceFrames(
            [
              {
                ...chat({ content: "ok" }),
                usage: {
                  prompt_tokens: input,
                  completion_tokens: output,
                  total_tokens: input + output,
                },
              },
              chat({}, "stop"),
              chatTail({ prompt_tokens: input, total_tokens: input + output - (valid ? 0 : 1) }),
            ],
            true,
          ),
          {
            stream: true,
            fast,
            customerBasis: "REQUEST_COMPLETION",
            supplierBasis: "REQUEST_COMPLETION",
            configOverrides: { streamEstimatedSettlement: false },
          },
        );
        expect(result.finalized).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
        if (!valid) expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each(["responses", "chat"] as const)(
  "symptom: an OpenAI Responses intermediate partial count rejects a later verified finish on %s",
  async (operation) => {
    for (const fast of [true, false]) {
      for (const [input, first, last] of [
        [10, 2, 5],
        [19, 5, 9],
      ] as const) {
        const result = await invokeInference(
          sourceFrames([
            { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "ok" },
            {
              type: "response.in_progress",
              response: {
                usage: { input_tokens: input, output_tokens: first, total_tokens: input + first },
              },
            },
            {
              type: "response.in_progress",
              response: { usage: { input_tokens: input, total_tokens: input + last } },
            },
            {
              type: "response.completed",
              response: {
                status: "completed",
                output: [
                  {
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: "ok" }],
                  },
                ],
                usage: { input_tokens: input, output_tokens: last, total_tokens: input + last },
              },
            },
          ]),
          {
            stream: true,
            operation,
            fast,
            fields: operation === "responses" ? { input: "Hi" } : {},
            configOverrides: { streamEstimatedSettlement: false },
            upstreamConfig: {
              base_dialect: "openai_responses",
              usage_dialect: "openai",
              auth: { scheme: "none" },
              endpoints: { default: { path: "/v1/responses" } },
            },
          },
        );
        expect(result.finalized).toEqual(["SETTLED"]);
        expect(result.settledUsages).toEqual([
          { input_tokens: String(input), output_tokens: String(last) },
        ]);
      }
    }
  },
);

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: %s settles regressed OpenAI terminal cache or reasoning counts at the same total",
  async (operation) => {
    const upstreamConfig = {
      base_dialect: "openai_chat",
      usage_dialect: "openai",
      auth: { scheme: "none" },
      endpoints: { default: { path: "/v1/chat/completions" } },
    } as const;
    for (const fast of [true, false]) {
      for (const before of [1, 3]) {
        for (const field of ["cache", "reasoning"] as const) {
          for (const delta of [0, -1, 1]) {
            const tail = (cached: number, reasoning: number, growth = 0) =>
              chatTail({
                prompt_tokens: 12 + growth,
                completion_tokens: 5 + growth,
                total_tokens: 17 + 2 * growth,
                prompt_tokens_details: { cached_tokens: cached },
                completion_tokens_details: { reasoning_tokens: reasoning },
              });
            const cached = before + (field === "cache" ? delta : 0);
            const reasoning = before + (field === "reasoning" ? delta : 0);
            const result = await invokeInference(
              sourceFrames(
                [
                  chat({ content: "ok" }),
                  chat({}, "stop"),
                  tail(before, before),
                  tail(cached, reasoning, Math.max(delta, 0)),
                ],
                true,
              ),
              {
                stream: true,
                fast,
                operation,
                upstreamConfig,
                fields:
                  operation === "gemini"
                    ? geminiFields
                    : operation === "responses"
                      ? { input: "Hi" }
                      : {},
              },
            );
            expect(result.finalized, JSON.stringify({ field, before, delta, fast })).toEqual([
              delta < 0 ? "UNKNOWN" : "SETTLED",
            ]);
            if (delta < 0) {
              expect(result.wire).toContain("usage_alias_conflict");
              expect(result.settledUsages).toEqual([]);
            } else {
              expect(result.settledUsages).toEqual([
                {
                  input_tokens: String(12 + Math.max(delta, 0) - cached),
                  cached_input_tokens: String(cached),
                  output_tokens: String(5 + Math.max(delta, 0)),
                  reasoning_tokens: String(reasoning),
                },
              ]);
            }
          }
        }
      }
    }
  },
);

test.each(["prompt_tokens", "completion_tokens", "reasoning_tokens", "cached_tokens"])(
  "symptom: unary Chat charges a fixed fee even when %s exceeds the declared total",
  async (field) => {
    for (const count of [2, 11]) {
      for (const delta of [0, -1, 1]) {
        const parts =
          field === "reasoning_tokens"
            ? { completion_tokens_details: { reasoning_tokens: count } }
            : field === "cached_tokens"
              ? { prompt_tokens_details: { cached_tokens: count } }
              : { [field]: count };
        const result = await invokeInference(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
            usage: { ...parts, total_tokens: count + delta },
          }),
          { customerBasis: "REQUEST_COMPLETION", supplierBasis: "REQUEST_COMPLETION" },
        );
        const conflicts = delta < 0 || (field === "prompt_tokens" && delta === 0);
        expect(result.finalized).toEqual([conflicts ? "UNKNOWN" : "SETTLED"]);
        expect(result.status).toBe(conflicts ? 502 : 200);
        if (conflicts) expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each(["openai_chat", "passthrough"] as const)(
  "symptom: %s loses verified partitions or rejects a valid cumulative trailer",
  async (base_dialect) => {
    const initial = { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 };
    const details = {
      prompt_tokens_details: { cached_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 2 },
    };
    for (const [first, last, valid, expected] of [
      [
        initial,
        { ...initial, ...details },
        true,
        { input_tokens: "9", cached_input_tokens: "3", output_tokens: "5", reasoning_tokens: "2" },
      ],
      [
        { ...initial, ...details },
        { prompt_tokens: 13 },
        true,
        { input_tokens: "10", cached_input_tokens: "3", output_tokens: "5", reasoning_tokens: "2" },
      ],
      [
        { ...initial, ...details },
        { ...initial, prompt_tokens_details: { cached_tokens: 4 } },
        false,
        {},
      ],
      [
        { ...initial, ...details },
        { ...initial, completion_tokens_details: { reasoning_tokens: 3 } },
        false,
        {},
      ],
    ] as const) {
      for (const fast of [true, false]) {
        const result = await invokeInference(
          sourceFrames(
            [chat({ content: "ok" }), chat({}, "stop"), chatTail(first), chatTail(last)],
            true,
          ),
          {
            stream: true,
            fast,
            configOverrides: { streamEstimatedSettlement: false },
            upstreamConfig: {
              base_dialect,
              usage_dialect: "openai",
              auth: { scheme: "none" },
              endpoints: { default: { path: "/chat" } },
            },
          },
        );
        expect(result.finalized, JSON.stringify({ base_dialect, last, wire: result.wire })).toEqual(
          [valid ? "SETTLED" : "UNKNOWN"],
        );
        if (valid) expect(result.settledUsages).toEqual([expected]);
        else expect(result.wire).toContain("usage_alias_conflict");
      }
    }
  },
);

test.each(["unary", "realtime", "buffered"] as const)(
  "symptom: %s charges a separate cache alias on top of a fully measured OpenAI prompt without a grand total",
  async (mode) => {
    for (const native of [undefined, 2])
      for (const alias of [0, 2, 6]) {
        const receipt = {
          usage: {
            prompt_tokens: 5,
            completion_tokens: 2,
            prompt_tokens_details: native === undefined ? undefined : { cached_tokens: native },
          },
          meter: { cache: alias },
        };
        const body =
          mode === "unary"
            ? JSON.stringify({
                choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
                ...receipt,
              })
            : sourceFrames(
                [chat({ content: "ok" }), chat({}, "stop"), { choices: [], ...receipt }],
                true,
              );
        const result = await invokeInference(body, {
          operation: "chat",
          stream: mode !== "unary",
          fast: mode === "buffered",
          overrides: {
            usage_aliases: [{ target: "cached_input_tokens", source_path: "meter.cache" }],
          },
        });
        const valid = alias === (native ?? 0);
        expect(result.finalized, JSON.stringify({ native, alias, mode })).toEqual([
          valid ? "SETTLED" : "UNKNOWN",
        ]);
        if (!valid) expect(result.wire).toContain("usage_alias_conflict");
        else
          expect(result.settledUsages).toEqual([
            {
              input_tokens: String(5 - alias),
              cached_input_tokens: String(alias),
              output_tokens: "2",
            },
          ]);
      }
  },
);
