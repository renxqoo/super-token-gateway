import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { invokeInference, jsonBody, messagesOkBody } from "./proxy-response-harness.ts";
import {
  chat,
  chatUsage,
  sourceFrames,
  geminiFields,
  responseAnswer,
} from "./conversation-moderation-fixture.ts";

const incomplete = 'data: {"truncated"';
const convert = {
  stream: true,
  upstreamKind: "openai",
  configOverrides: { streamEstimatedSettlement: true },
  requestPolicy: { conversion_mode: "compat" },
} as const;
const fromChat = {
  ...convert,
  overrides: { path_override: "/v1/chat/completions", upstream_protocol: "chat" },
} as const;

test.each(["chat", "responses", "messages", "gemini"] as const)(
  "symptom: breaking a converted %s stream charges envelope bytes as prompt tokens",
  async (operation) => {
    for (const fast of [false, true])
      for (const ended of [false, true]) {
        const fields =
          operation === "gemini"
            ? geminiFields
            : operation === "responses"
              ? { input: "hi" }
              : { max_tokens: 100, ...(operation === "chat" && { user: "X".repeat(800) }) };
        const body =
          sourceFrames([chat({ content: "answer" }), ...(ended ? [chat({}, "stop")] : [])], ended) +
          (ended ? "" : incomplete);
        const r = await invokeInference(body, { ...fromChat, fast, operation, fields });
        const label = JSON.stringify({ operation, fast, ended, wire: r.wire });
        expect(r.wire, label).toContain("answer");
        expect(r.finalized, label).toEqual(["SETTLED"]);
        expect(r.settledUsages, label).toMatchObject([
          { input_tokens: operation === "gemini" ? "2" : "1", output_tokens: "2" },
        ]);
        const input = operation === "gemini" ? 2 : 1;
        expect(r.settledInputs[0]?.diagnostics?.details.settlement_estimate, label).toEqual({
          input_tokens: {
            method: "prepared_text",
            initial: input,
            limited: input,
            fitted: String(input),
          },
          output_tokens: { method: "plaintext", initial: 2, limited: 2, fitted: "2" },
        });
      }
  },
);

test.each([5, 11])(
  "property: interrupted output above the dispatched %i token limit shows both the initial and limited amounts",
  async (limit) => {
    const wire = sourceFrames([chat({ content: "a".repeat(80) })]) + incomplete;
    const r = await invokeInference(wire, {
      ...fromChat,
      operation: "chat",
      fields: { max_tokens: limit },
    });
    expect(r.settledUsages, r.wire).toMatchObject([{ output_tokens: String(limit) }]);
    expect(r.settledInputs[0]?.diagnostics?.details.settlement_estimate).toMatchObject({
      output_tokens: { method: "plaintext", initial: 20, limited: limit, fitted: String(limit) },
    });
  },
);

test.each(["on_stream_chunk", "on_stream_end"] as const)(
  "symptom: %s moderation bills non-prompt metadata",
  async (outputPolicy) => {
    const body = sourceFrames([chat({ content: "answer" }), chat({}, "stop")], true);
    for (const length of [1, 800]) {
      const r = await invokeInference(body, {
        stream: true,
        fields: { user: "t".repeat(length) },
        outputPolicy,
        transformStreamContent: () => null,
      });
      expect(r.wire).toContain("content_blocked");
      expect(r.settledUsages, JSON.stringify({ length, outputPolicy })).toMatchObject([
        { input_tokens: "1", output_tokens: "2" },
      ]);
      expect(r.settledInputs[0]?.diagnostics?.details.settlement_estimate).toMatchObject({
        input_tokens: { method: "prepared_text", initial: 1, fitted: "1" },
        output_tokens: { method: "plaintext", initial: 2, fitted: "2" },
      });
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: %s output format instructions bypass the input ceiling",
  async (operation) => {
    const answer =
      operation === "chat"
        ? JSON.parse(jsonBody)
        : { output: [responseAnswer], usage: { output_tokens: 2 }, status: "completed" };
    delete answer.usage.prompt_tokens;
    for (const field of ["name", "description"]) {
      const run = (size: number) => {
        const format = {
          name: "format",
          description: "x",
          [field]: "Z".repeat(size),
          schema: { type: "object", properties: { word: { type: "string" } } },
        };
        const fields =
          operation === "chat"
            ? { response_format: { type: "json_schema", json_schema: format } }
            : { input: "hi", text: { format: { type: "json_schema", ...format } } };
        return invokeInference(JSON.stringify(answer), {
          operation,
          fields,
          configOverrides: { streamEstimatedSettlement: true },
        });
      };
      const small = await run(1);
      const larger = await run(41);
      for (const r of [small, larger]) expect(r.finalized, r.wire).toEqual(["SETTLED"]);
      expect(
        Number(larger.settledUsages[0]!.input_tokens) -
          Number(small.settledUsages[0]!.input_tokens),
        field,
      ).toBe(10);
      if (field === "description") {
        const excessive = await run(8000);
        expect(excessive.status).toBe(422);
        expect(excessive.wire).toContain("billing_ceiling");
        expect([excessive.holds, excessive.dispatches]).toEqual([0, 0]);
      }
    }
  },
);

test.each([false, true])(
  "symptom: omitted reasoning is counted when visible text follows it before an interruption (fast=%s)",
  async (fast) => {
    for (const size of [0, 40, 400]) {
      const r = await invokeInference(
        sourceFrames([
          ...(size ? [chat({ reasoning_content: "Z".repeat(size) })] : []),
          chat({ content: "answer" }),
        ]) + incomplete,
        {
          ...convert,
          operation: "messages",
          fast,
          upstreamConfig: {
            ...getBuiltinProvider("openai")!.provider_config,
            reasoning_field: "reasoning_content",
          },
          fields: { thinking: { type: "adaptive", display: "omitted" } },
        },
      );
      expect(r.wire).not.toContain("ZZ");
      expect(r.wire).toContain("answer");
      expect(r.wire).toContain("stream_interrupted");
      expect(r.settledUsages, JSON.stringify({ fast, size })).toMatchObject([
        { output_tokens: "2" },
      ]);
    }
  },
);

test.each(["responses", "messages", "chat", "gemini"] as const)(
  "symptom: %s opening frames count an unflushed tool as delivered",
  async (operation) => {
    for (const fast of [false, true])
      for (const role of [false, true])
        for (const complete of [true, false]) {
          const frames = [
            ...(role ? [chat({ role: "assistant" })] : []),
            chat({
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  type: "function",
                  function: { name: "lookup", arguments: '{"a":1}' },
                },
              ],
            }),
            ...(complete ? [{ ...chat({}, "tool_calls"), usage: chatUsage }] : []),
          ];
          const r = await invokeInference(
            sourceFrames(frames, complete) + (complete ? "" : incomplete),
            {
              ...fromChat,
              operation,
              fast,
              fields:
                operation === "gemini"
                  ? geminiFields
                  : operation === "responses"
                    ? { input: "hello", max_output_tokens: 50 }
                    : { max_tokens: 50 },
            },
          );
          const label = JSON.stringify({ operation, role, complete, fast, wire: r.wire });
          const sent = complete || operation === "chat";
          expect(r.wire.includes("lookup"), label).toBe(sent);
          expect(r.finalized, label).toEqual([sent ? "SETTLED" : "UNKNOWN"]);
          if (!sent) {
            expect(r.deliveryReviews, label).toMatchObject([{ reason: "NO_OUTPUT" }]);
            expect(r.settledInputs).toEqual([]);
          }
          if (complete)
            expect(r.settledUsages).toMatchObject([{ input_tokens: "11", output_tokens: "8" }]);
        }
  },
);

test.each([false, true])(
  "symptom: a Responses tool flushed by item.done loses its delivery evidence (fast=%s)",
  async (fast) => {
    const item = {
      type: "function_call",
      name: "lookup",
      id: "fc_1",
      call_id: "call_1",
      arguments: '{"a":1}',
      status: "completed",
    };
    for (const delta of [false, true]) {
      const frames = [
        { type: "response.created", response: { id: "resp_1", status: "in_progress", output: [] } },
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { ...item, arguments: "", status: "in_progress" },
        },
        ...(delta
          ? [
              {
                type: "response.function_call_arguments.delta",
                output_index: 0,
                item_id: "fc_1",
                delta: item.arguments,
              },
            ]
          : []),
        { type: "response.output_item.done", output_index: 0, item },
      ];
      const r = await invokeInference(sourceFrames(frames) + incomplete, {
        ...convert,
        operation: "messages",
        fast,
        overrides: { path_override: "/v1/responses", upstream_protocol: "responses" },
        fields: { max_tokens: 50 },
      });
      expect(r.wire).toContain("lookup");
      expect(r.wire).toContain("content_block_stop");
      expect(r.wire).toContain("stream_interrupted");
      expect(r.settledUsages, JSON.stringify({ delta, fast })).toMatchObject([
        { output_tokens: "4" },
      ]);
      expect(r.deliveryReviews).toEqual([]);
    }
  },
);

test.each(["functions", "server_tool_use"] as const)(
  "symptom: %s payloads bypass the declared input ceiling",
  async (kind) => {
    for (const size of [1, 2000]) {
      const values = Array<number>(size).fill(132123);
      const chatRequest = kind === "functions";
      const fields = chatRequest
        ? { functions: [{ name: "lookup", parameters: { type: "number", enum: values } }] }
        : {
            max_tokens: 20,
            messages: [
              { role: "user", content: "X" },
              {
                role: "assistant",
                content: [{ type: "server_tool_use", name: "lookup", id: "t1", input: { values } }],
              },
              {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
              },
            ],
          };
      const result = await invokeInference(chatRequest ? jsonBody : messagesOkBody, {
        operation: chatRequest ? "chat" : "messages",
        fields,
      });
      if (size === 1) {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.dispatchedBodies[0]).toContain("132123");
      } else {
        expect(result.status, result.wire).toBe(422);
        expect(result.wire).toContain("billing_ceiling");
        expect([result.holds, result.dispatches]).toEqual([0, 0]);
      }
    }
  },
);
