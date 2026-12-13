import { expect, test } from "bun:test";
import {
  responseAnswer,
  chat,
  jsonFrames,
  sourceFrames,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

test("symptom: Responses settles without an explicitly reported native cache write partition", async () => {
  for (const mode of ["unary", "buffered", "realtime"] as const) {
    for (const [writes, expected] of [
      [undefined, { input_tokens: "70", cached_input_tokens: "30", output_tokens: "2" }],
      [
        0,
        {
          input_tokens: "70",
          cached_input_tokens: "30",
          output_tokens: "2",
          cache_write_tokens: "0",
        },
      ],
      [
        20,
        {
          input_tokens: "50",
          cached_input_tokens: "30",
          output_tokens: "2",
          cache_write_tokens: "20",
        },
      ],
      [71, null],
    ] as const) {
      const reply = {
        id: "resp_cache",
        object: "response",
        status: "completed",
        output: [responseAnswer],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 30, cache_write_tokens: writes },
          output_tokens: 2,
          total_tokens: 102,
        },
      };
      const stream = mode !== "unary";
      const result = await invokeInference(
        stream
          ? sourceFrames([{ type: "response.completed", response: reply }])
          : JSON.stringify(reply),
        {
          operation: "responses",
          upstreamConfig: {
            base_dialect: "openai_responses",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/responses" } },
          },
          fields: { input: "hello" },
          stream,
          fast: mode === "buffered",
          customerRates: {
            input_tokens: { numerator: "1", denominator: "1" },
            output_tokens: { numerator: "2", denominator: "1" },
            cached_input_tokens: { numerator: "1", denominator: "2" },
            cache_write_tokens: { numerator: "2", denominator: "1" },
          },
        },
      );
      expect(result.finalized, `${mode} writes=${writes}`).toEqual([
        expected ? "SETTLED" : "UNKNOWN",
      ]);
      if (expected) expect(result.settledUsages).toEqual([expected]);
      else expect(result.settledUsages).toEqual([]);
    }
  }
});

test("symptom: Chat drops the cache write partition from the final frame when input usage is split", async () => {
  const usageFrames = [
    {
      ...chat({ content: "ok" }),
      usage: {
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
      },
    },
    chat({}, "stop"),
    {
      choices: [],
      usage: {
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 30 },
        completion_tokens: 2,
        total_tokens: 102,
      },
    },
  ];
  const result = await invokeInference(sourceFrames(usageFrames, true), {
    stream: true,
    fields: { stream_options: { include_usage: true } },
  });
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([
    { input_tokens: "50", cached_input_tokens: "30", cache_write_tokens: "20", output_tokens: "2" },
  ]);
  const frame = jsonFrames(result.wire).find(
    (body) => Array.isArray(body.choices) && body.choices.length === 0,
  );
  expect(frame?.usage).toMatchObject({
    prompt_tokens: 100,
    prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
    completion_tokens: 2,
  });
});

test.each(["chat", "responses"] as const)(
  "symptom: %s omits metered cache writes from an inline terminal response",
  async (operation) => {
    const isChat = operation === "chat";
    const response = { id: "resp_cache", object: "response", output: [responseAnswer] };
    const frames = isChat
      ? [
          {
            ...chat({ content: "ok" }),
            usage: {
              prompt_tokens: 100,
              prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
            },
          },
          {
            ...chat({}, "stop"),
            usage: { prompt_tokens: 100, completion_tokens: 2, total_tokens: 102 },
          },
        ]
      : [
          {
            type: "response.created",
            response: {
              ...response,
              output: [],
              status: "in_progress",
              usage: {
                input_tokens: 100,
                input_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 },
              },
            },
          },
          {
            type: "response.completed",
            response: {
              ...response,
              status: "completed",
              usage: { input_tokens: 100, output_tokens: 2, total_tokens: 102 },
            },
          },
        ];
    for (const fast of [false, true]) {
      const result = await invokeInference(sourceFrames(frames, isChat), {
        operation,
        stream: true,
        fast,
        fields: isChat ? { stream_options: { include_usage: true } } : { input: "hello" },
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toEqual([
        {
          input_tokens: "50",
          cached_input_tokens: "30",
          cache_write_tokens: "20",
          output_tokens: "2",
        },
      ]);
      expect(jsonFrames(result.wire).at(-1)).toMatchObject(
        isChat
          ? { usage: { prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 } } }
          : {
              response: {
                usage: { input_tokens_details: { cached_tokens: 30, cache_write_tokens: 20 } },
              },
            },
      );
    }
  },
);

test("symptom: an exact cache write count beyond the safe integer range interrupts native Chat", async () => {
  const frames = sourceFrames(
    [
      {
        ...chat({ content: "ok" }),
        usage: {
          prompt_tokens: "P",
          prompt_tokens_details: { cached_tokens: 25, cache_write_tokens: "W" },
        },
      },
      chat({}, "stop"),
      { choices: [], usage: { prompt_tokens: "P", completion_tokens: 2, total_tokens: "T" } },
    ],
    true,
  )
    .replaceAll('"P"', "9007199254741020")
    .replace('"W"', "9007199254740993")
    .replace('"T"', "9007199254741022");
  for (const fast of [false, true]) {
    const result = await invokeInference(frames, {
      stream: true,
      fast,
      fields: { stream_options: { include_usage: true } },
    });
    expect(result.finalized).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([
      {
        input_tokens: "2",
        cached_input_tokens: "25",
        cache_write_tokens: "9007199254740993",
        output_tokens: "2",
      },
    ]);
    const finalLines = result.wire.trimEnd().split("\n\n");
    expect(finalLines.at(-2)).toContain('"cache_write_tokens":9007199254740993');
    expect(finalLines.at(-1)).toBe("data: [DONE]");
  }
});

test("symptom: native Responses mislabels a separately reported plugin write count as part of input", async () => {
  const usage = {
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 30 },
    output_tokens: 2,
    total_tokens: 102,
  };
  const result = await invokeInference(
    sourceFrames([
      {
        type: "response.completed",
        response: {
          id: "resp_cache",
          object: "response",
          status: "completed",
          output: [responseAnswer],
          usage,
          supplier_cache_write: 20,
        },
      },
    ]),
    {
      operation: "responses",
      stream: true,
      fields: { input: "hello" },
      overrides: {
        usage_aliases: [
          { source_path: "response.supplier_cache_write", target: "cache_write_tokens" },
        ],
      },
    },
  );
  expect(result.finalized).toEqual(["SETTLED"]);
  expect(result.settledUsages).toEqual([
    { input_tokens: "70", cached_input_tokens: "30", cache_write_tokens: "20", output_tokens: "2" },
  ]);
  expect(jsonFrames(result.wire).at(-1)?.response.usage).toEqual(usage);
});

test("symptom: Responses ignores cache write evidence on the terminal envelope", async () => {
  const usage = (writes?: number) => ({
    input_tokens: 100,
    input_tokens_details: { cached_tokens: 30, cache_write_tokens: writes },
    output_tokens: 2,
    total_tokens: 102,
  });
  for (const [envelope, nested] of [
    [20, undefined],
    [20, 20],
    [21, 20],
  ] as const) {
    const result = await invokeInference(
      sourceFrames([
        {
          type: "response.completed",
          usage: usage(envelope),
          response: {
            id: "resp_cache",
            object: "response",
            status: "completed",
            output: [responseAnswer],
            usage: usage(nested),
          },
        },
      ]),
      { operation: "responses", stream: true, fields: { input: "hello" } },
    );
    expect(result.finalized, result.wire).toEqual([envelope === 20 ? "SETTLED" : "UNKNOWN"]);
    if (envelope === 20) {
      expect(result.settledUsages).toEqual([
        {
          input_tokens: "50",
          cached_input_tokens: "30",
          cache_write_tokens: "20",
          output_tokens: "2",
        },
      ]);
      expect(jsonFrames(result.wire).at(-1)?.response.usage).toEqual(usage(20));
    } else expect(result.settledUsages).toEqual([]);
  }
});
