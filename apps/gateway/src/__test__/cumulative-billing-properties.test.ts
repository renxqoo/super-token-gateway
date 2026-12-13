import { expect, test } from "bun:test";
import { prepareFlatProviderUsage } from "@gateway/kernel";
import { invokeInference } from "./proxy-response-harness.ts";
import { chat, responseAnswer, sourceFrames } from "./conversation-moderation-fixture.ts";

test.each([
  "video_input_tokens",
  "audio_input_tokens",
  "image_input_tokens",
  "search_units",
  "pages",
  "audio_ms",
  "video_ms",
  "audio_seconds",
  "video_seconds",
] as const)("symptom: OpenAI cumulative usage lost to a later tail (%s)", async (dimension) => {
  const rates = { [dimension]: { numerator: "3", denominator: "1" } };
  for (const operation of ["chat", "completions"] as const)
    for (const fast of [true, false])
      for (const after of [2, 3, 0]) {
        const tail = (value: number) => ({
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, [dimension]: value },
        });
        const wire = sourceFrames(
          [
            ...(operation === "chat"
              ? [chat({ content: "ok" }), chat({}, "stop")]
              : [{ choices: [{ index: 0, text: "ok", finish_reason: "stop" }] }]),
            tail(2),
            tail(after),
          ],
          true,
        );
        const r = await invokeInference(wire, {
          operation,
          stream: true,
          fields: operation === "chat" ? {} : { prompt: "hello", max_tokens: 8 },
          fast,
          customerRates: rates,
          supplierRates: rates,
        });
        const label = JSON.stringify({ operation, fast, after, dimension, wire: r.wire });
        expect(r.finalized, label).toEqual([after < 2 ? "UNKNOWN" : "SETTLED"]);
        if (after < 2) {
          expect(r.wire, label).toContain("usage_alias_conflict");
          expect(r.settledInputs).toEqual([]);
        } else expect(r.settledUsages, label).toMatchObject([{ [dimension]: String(after) }]);
      }
});

test.each(["file_search", "web_search", "code_interpreter"] as const)(
  "symptom: terminal output omissions erase completed %s calls from settlement",
  async (tool) => {
    const dimension =
      tool === "code_interpreter"
        ? "code_interpreter_sessions"
        : tool === "web_search"
          ? "web_search_calls"
          : "file_search_calls";
    const rates = { [dimension]: { numerator: "3", denominator: "1" } };
    for (const fast of [true, false])
      for (const count of [2, 1, 0])
        for (const containers of tool === "code_interpreter" ? [2, 1] : [2]) {
          const calls = [0, 1].map((index) => ({
            id: "tool_" + index,
            type: tool + "_call",
            status: "completed",
            ...(tool === "web_search" ? { action: { type: "search" } } : {}),
            ...(tool === "code_interpreter"
              ? { container_id: "container_" + (index % containers), code: "1+1" }
              : {}),
          }));
          const wire = sourceFrames([
            ...calls.flatMap((item, output_index) => [
              {
                type: "response.output_item.added",
                item: { ...item, status: "in_progress" },
                output_index,
              },
              { type: "response.output_item.done", item, output_index },
            ]),
            {
              type: "response.completed",
              response: {
                id: "resp",
                status: "completed",
                usage: { input_tokens: 10, output_tokens: 2 },
                output: [...calls.slice(0, count), responseAnswer],
              },
            },
          ]);
          const r = await invokeInference(wire, {
            operation: "responses",
            stream: true,
            fast,
            fields: { input: "go", tools: [{ type: tool }], max_tool_calls: 2 },
            customerRates: rates,
            supplierRates: rates,
          });
          const label = JSON.stringify({ tool, fast, count, containers, wire: r.wire });
          expect(r.finalized, label).toEqual(["SETTLED"]);
          expect(r.settledUsages, label).toMatchObject([{ [dimension]: String(containers) }]);
        }
  },
);
test.each(["audio", "video"] as const)(
  "symptom: %s duration changes below one millisecond hide a counter regression",
  async (media) => {
    const key = (media + "_seconds") as "audio_seconds" | "video_seconds";
    const rates = { [key]: { numerator: "1", denominator: "1" } };
    for (const finalSeconds of ["1.000000000000000001", "1", "0.999999999999999999"]) {
      const tail = (duration: Record<string, unknown>) => ({
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, ...duration },
      });
      const wire = sourceFrames(
        [
          chat({ content: "ok" }),
          chat({}, "stop"),
          tail({ [media + "_ms"]: 1000 }),
          tail({ [key]: finalSeconds }),
        ],
        true,
      );
      const r = await invokeInference(wire, {
        stream: true,
        customerRates: rates,
        supplierRates: rates,
      });
      if (finalSeconds.startsWith("0")) {
        expect(r.wire).toContain("usage_alias_conflict");
        expect(r.finalized).toEqual(["UNKNOWN"]);
      } else expect(r.settledUsages, r.wire).toMatchObject([{ [key]: finalSeconds }]);
    }
  },
);

test("symptom: duplicate lifecycle events and a shortened final snapshot change explicit interpreter session counts", async () => {
  const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
  for (const sessions of [1, 2])
    for (const duplicate of [false, true]) {
      const calls = ["a", "b"].flatMap((id, output_index) => {
        const complete = {
          type: "response.output_item.done",
          output_index,
          item: {
            id,
            type: "code_interpreter_call",
            status: "completed",
            container_id: "shared",
            code: "1+1",
          },
        };
        return duplicate ? [complete, complete] : [complete];
      });
      const wire = sourceFrames([
        ...calls,
        {
          type: "response.completed",
          response: {
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 2, code_interpreter_sessions: sessions },
            output: [responseAnswer],
          },
        },
      ]);
      const r = await invokeInference(wire, {
        operation: "responses",
        stream: true,
        fields: { input: "go", tools: [{ type: "code_interpreter" }], max_tool_calls: 2 },
        customerRates: rates,
        supplierRates: rates,
      });
      expect(r.settledUsages, r.wire).toMatchObject([
        { code_interpreter_sessions: String(sessions) },
      ]);
    }
});

test.each([false, true])(
  "property: a conflicting container identity cannot authorize an estimated debit after text (fast=%s)",
  async (fast) => {
    const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
    const item = {
      type: "code_interpreter_call",
      id: "ci_0",
      container_id: "first",
      status: "completed",
      code: "1+1",
    };
    for (const container_id of ["first", "different"]) {
      const wire = sourceFrames([
        { type: "response.output_item.done", item: responseAnswer, output_index: 0 },
        { type: "response.output_item.done", item, output_index: 1 },
        {
          type: "response.completed",
          response: {
            id: "resp",
            status: "completed",
            usage: { input_tokens: 10, output_tokens: 2 },
            output: [responseAnswer, { ...item, container_id }],
          },
        },
      ]);
      const result = await invokeInference(wire, {
        operation: "responses",
        stream: true,
        fast,
        fields: { input: "go", tools: [{ type: "code_interpreter" }], max_tool_calls: 2 },
        customerRates: rates,
        supplierRates: rates,
      });
      if (container_id === "first")
        expect(result.settledUsages, result.wire).toMatchObject([
          { code_interpreter_sessions: "1" },
        ]);
      else {
        expect(result.wire).toContain("usage_alias_conflict");
        expect(result.finalized).toEqual(["UNKNOWN"]);
        expect(result.settledInputs).toEqual([]);
      }
    }
  },
);

test.each([false, true])(
  "symptom: a non-completed interpreter item infers a paid session from a container alone (stream=%s)",
  async (stream) => {
    const rates = { code_interpreter_sessions: { numerator: "3", denominator: "1" } };
    for (const status of ["completed", "in_progress", "cancelled", "failed"]) {
      for (const reported of [undefined, 0, 1]) {
        const item = {
          type: "code_interpreter_call",
          id: "ci_0",
          container_id: "cn_1",
          status,
          code: "1+1",
        };
        const response = {
          id: "resp",
          status: "completed",
          usage: { input_tokens: 10, output_tokens: 2, code_interpreter_sessions: reported },
          output: [item, responseAnswer],
        };
        const wire = stream
          ? sourceFrames([
              {
                type: "response.output_item.added",
                item: { ...item, status: "in_progress" },
                output_index: 0,
              },
              { type: "response.completed", response },
            ])
          : JSON.stringify(response);
        const r = await invokeInference(wire, {
          operation: "responses",
          stream,
          fields: { input: "go", tools: [{ type: "code_interpreter" }], max_tool_calls: 1 },
          customerRates: rates,
          supplierRates: rates,
        });
        const label = JSON.stringify({ status, reported, wire: r.wire });
        if (status === "completed" || reported !== undefined) {
          expect(r.settledUsages, label).toMatchObject([
            { code_interpreter_sessions: String(reported ?? 1) },
          ]);
        } else {
          expect(r.settledUsages, label).toHaveLength(1);
          const usage = r.settledUsages[0]!;
          expect(usage.code_interpreter_sessions, label).toBeUndefined();
          expect(() => prepareFlatProviderUsage(usage, { currency: "USD", rates })).toThrow(
            "Upstream omitted usage required by pricing",
          );
        }
      }
    }
  },
);

test.each([
  ["AAA", "1"],
  ["AAB", "2"],
  ["ABA", "2"],
  ["ABB", "2"],
  ["ABC", "3"],
] as const)(
  "property: three tool invocations retain their count and distinct sessions for containers %s after replay and pruning",
  async (containers, expected) => {
    const rates = { code_interpreter_sessions: { numerator: "10", denominator: "1" } };
    const items = [...containers].map((container_id, index) => ({
      id: "call_" + index,
      type: "code_interpreter_call",
      status: "completed",
      container_id,
      code: "2*3",
    }));
    const started = items.map((item, output_index) => ({
      type: "response.output_item.added",
      item: { ...item, status: "in_progress" },
      output_index,
    }));
    for (const order of [
      [0, 1, 2],
      [1, 0, 2],
      [2, 1, 0],
    ])
      for (const replay of [false, true]) {
        const done = order.flatMap((output_index) => {
          const frame = {
            type: "response.output_item.done",
            item: items[output_index],
            output_index,
          };
          return replay ? [frame, frame] : [frame];
        });
        for (let mask = 0; mask < 8; mask++) {
          const kept = items.filter((_, i) => mask & (1 << i));
          const wire = sourceFrames([
            ...started,
            ...done,
            {
              type: "response.completed",
              response: {
                id: "resp",
                status: "completed",
                usage: { input_tokens: 10, output_tokens: 4 },
                output: [...kept, responseAnswer],
              },
            },
          ]);
          for (const fast of [false, true]) {
            const result = await invokeInference(wire, {
              operation: "responses",
              fields: { input: "go", tools: [{ type: "code_interpreter" }], max_tool_calls: 3 },
              stream: true,
              fast,
              customerRates: rates,
              supplierRates: rates,
            });
            const label = JSON.stringify({ fast, containers, mask, replay, order });
            const billed = result.settledInputs.map(({ diagnostics, usage }) => ({
              invocations: diagnostics?.details.upstream_hosted_tool_calls,
              sessions: usage.code_interpreter_sessions,
            }));
            expect(billed, label).toEqual([{ invocations: 3, sessions: expected }]);
          }
        }
      }
  },
);
