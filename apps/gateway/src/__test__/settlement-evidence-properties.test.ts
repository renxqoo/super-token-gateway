import { expect, test } from "bun:test";
import { responseAnswer, chat, sourceFrames } from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const unit = { numerator: "1", denominator: "1" };
test.each([true, false].flatMap((fast) => [undefined, 0, 10].map((cached) => ({ fast, cached }))))(
  "symptom: rising cache writes hide a regression in ordinary input on Chat usage tails (buffered=$fast, cached=$cached)",
  async ({ fast, cached }) => {
    const rates = {
      input_tokens: unit,
      output_tokens: unit,
      cached_input_tokens: unit,
      cache_write_tokens: { numerator: "10", denominator: "1" },
    };
    const tail = (prompt: number, writes?: number) => ({
      choices: [],
      usage: {
        prompt_tokens: prompt,
        completion_tokens: 2,
        total_tokens: prompt + 2,
        prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: writes },
      },
    });
    for (const [first, last, prompt] of [
      [20, 20, 100],
      [20, 30, 110],
      [undefined, 30, 100],
      [20, 30, 100],
      [0, 1, 100],
    ] as const) {
      const wire = sourceFrames(
        [chat({ content: "ok" }), chat({}, "stop"), tail(100, first), tail(prompt, last)],
        true,
      );
      const result = await invokeInference(wire, {
        stream: true,
        fast,
        customerRates: rates,
        supplierRates: rates,
        fields: { max_tokens: 10 },
      });
      const tag = JSON.stringify({ first, last, prompt, wire: result.wire });
      if (first !== undefined && prompt - 100 < last - first) {
        expect(result.finalized, tag).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
      } else {
        expect(result.finalized, tag).toEqual(["SETTLED"]);
        expect(result.settledUsages).toMatchObject([
          {
            input_tokens: String(prompt - (cached ?? 0) - last),
            ...(cached !== undefined && { cached_input_tokens: String(cached) }),
            cache_write_tokens: String(last),
          },
        ]);
      }
    }
  },
);

const breakdown = { prompt_tokens: 10, completion_tokens: 2 };
const sum = { total_tokens: 12 };
test.each(
  [true, false].flatMap((fast) => [
    { fast, reason: "conflicting total", bad: [{ total_tokens: 99 }, breakdown] },
    {
      fast,
      reason: "decreasing input",
      bad: [breakdown, { prompt_tokens: 1, completion_tokens: 2 }],
    },
    {
      fast,
      reason: "zero output after text",
      bad: [{ prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 }],
    },
  ]),
)("symptom: Completions SSE settles a $reason (buffered=$fast)", async ({ fast, bad }) => {
  for (const reports of [[sum, breakdown], [breakdown, sum], [{ ...sum, ...breakdown }], bad]) {
    const wire = sourceFrames(
      [
        { choices: [{ index: 0, text: "ok", finish_reason: "stop" }] },
        ...reports.map((usage) => ({ choices: [], usage })),
      ],
      true,
    );
    const result = await invokeInference(wire, {
      operation: "completions",
      stream: true,
      fast,
      fields: { prompt: "hi", max_tokens: 10 },
    });
    const tag = JSON.stringify({ reports, wire: result.wire });
    if (reports === bad) {
      expect(result.finalized, tag).toEqual(["UNKNOWN"]);
      expect(result.settledInputs).toEqual([]);
    } else {
      expect(result.finalized, tag).toEqual(["SETTLED"]);
      expect(result.settledUsages).toMatchObject([{ input_tokens: "10", output_tokens: "2" }]);
    }
  }
});

test.each(["additional_tools", "tool_search_output"])(
  "symptom: a deferred %s declaration charges a reused interpreter container as a new session",
  async (type) => {
    const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
    for (const reused of [false, true]) {
      const id = "cntr_existing";
      const tools = [{ type: "code_interpreter", container: reused ? id : { type: "auto" } }];
      const wire = JSON.stringify({
        id: "resp",
        status: "completed",
        output: [
          { id: "ci_1", type: "code_interpreter_call", status: "completed", container_id: id },
          responseAnswer,
        ],
        usage: { input_tokens: 5, output_tokens: 4 },
      });
      const result = await invokeInference(wire, {
        operation: "responses",
        fields: {
          input: [
            { type: "message", role: "user", content: "go" },
            { type, tools },
          ],
        },
        customerRates: rates,
        supplierRates: rates,
      });
      if (reused) {
        expect(result.status, result.wire).toBe(422);
        expect(result.wire).toContain("unmetered_context");
        expect([result.holds, result.dispatches, result.settledInputs.length]).toEqual([0, 0, 0]);
      } else {
        expect(result.status, result.wire).toBe(200);
        expect(result.settledUsages).toMatchObject([{ code_interpreter_sessions: "1" }]);
      }
    }
  },
);

test.each([{ stream: false }, { stream: true }])(
  "symptom: Completions loses the output cap for reconciliation before dispatch diagnostics persist (stream=$stream)",
  async ({ stream }) => {
    for (const limit of [1, 2, 100]) {
      const choices = [{ index: 0, text: "ok", finish_reason: "stop" }];
      const usage = { prompt_tokens: 10, completion_tokens: limit, total_tokens: limit + 10 };
      const wire = stream
        ? sourceFrames([{ choices }, { choices: [], usage }], true)
        : JSON.stringify({ choices, usage });
      const result = await invokeInference(wire, {
        operation: "completions",
        stream,
        fields: { prompt: "hi", max_tokens: limit },
      });
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.settledUsages).toMatchObject([{ output_tokens: String(limit) }]);
      expect(result.holdAuthorization?.output_tokens).toBe(String(limit));
    }
  },
);
