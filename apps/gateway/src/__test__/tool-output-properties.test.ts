import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  chat,
  chatUsage,
  sourceFrames,
  gemini,
  geminiFields,
  messageEnd,
  start,
} from "./conversation-moderation-fixture.ts";

function toolReply(operation: "chat" | "messages" | "gemini" | "responses", valid: boolean) {
  const named = valid ? { name: "lookup" } : {};
  if (operation === "messages") {
    const block = { type: "tool_use", ...(valid && { id: "tool", ...named, input: {} }) };
    return {
      fields: { max_tokens: 20 },
      body: {
        ...start.message,
        content: [block],
        stop_reason: "tool_use",
        usage: { input_tokens: 11, output_tokens: 8 },
      },
      wire: sourceFrames([
        start,
        { type: "content_block_start", index: 0, content_block: block },
        { type: "content_block_stop", index: 0 },
        ...messageEnd,
      ]),
    };
  }
  if (operation === "gemini") {
    const body = gemini([{ functionCall: valid ? { ...named, args: {} } : {} }], "STOP");
    return { fields: geminiFields, body, wire: sourceFrames([body]) };
  }
  if (operation === "chat") {
    const call = {
      id: "tool",
      ...(valid && { type: "function", function: { ...named, arguments: "{}" } }),
    };
    return {
      fields: { max_tokens: 20 },
      body: {
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: null, tool_calls: [call] },
            finish_reason: "tool_calls",
          },
        ],
        usage: chatUsage,
      },
      wire: sourceFrames(
        [
          chat({ tool_calls: [{ index: 0, ...call }] }),
          { ...chat({}, "tool_calls"), usage: chatUsage },
        ],
        true,
      ),
    };
  }
  const item = {
    type: "custom_tool_call",
    ...(valid && { ...named, call_id: "tool", input: "run" }),
  };
  const body = {
    status: "completed",
    output: [item],
    usage: { input_tokens: 11, output_tokens: 8 },
  };
  return {
    fields: { input: "hello", max_output_tokens: 20 },
    body,
    wire: sourceFrames([
      { type: "response.output_item.added", output_index: 0, item },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: body },
    ]),
  };
}

test.each(["chat", "messages", "gemini", "responses"] as const)(
  "symptom: an empty %s tool placeholder is charged like a named tool",
  async (operation) => {
    for (const stream of [false, true])
      for (const fast of [false, true])
        for (const valid of [true, false]) {
          const { fields, wire, body } = toolReply(operation, valid);
          const result = await invokeInference(stream ? wire : JSON.stringify(body), {
            operation,
            fields,
            stream,
            fast,
          });
          const label = JSON.stringify({ operation, stream, fast, valid, wire: result.wire });
          expect(result.finalized, label).toEqual([valid ? "SETTLED" : "UNKNOWN"]);
          if (!valid) {
            expect(result.deliveryReviews, label).toMatchObject([{ reason: "NO_OUTPUT" }]);
            expect(result.settledInputs).toEqual([]);
          }
        }
  },
);

test.each(["chat", "messages", "responses", "custom"] as const)(
  "symptom: %s argument fragments alone are treated as a delivered tool call",
  async (kind) => {
    for (const name of ["lookup", "  ", undefined]) {
      const named = { ...(name !== undefined && { name }) };
      const custom = kind === "custom";
      const item = {
        type: custom ? "custom_tool_call" : "function_call",
        call_id: "tool",
        ...named,
      };
      const finished = { ...item, [custom ? "input" : "arguments"]: "{}" };
      const wire =
        kind === "chat"
          ? sourceFrames(
              [
                chat({ tool_calls: [{ index: 0, id: "tool", type: "function", function: named }] }),
                ...["{", "}"].map((fragment) =>
                  chat({ tool_calls: [{ index: 0, function: { arguments: fragment } }] }),
                ),
                { ...chat({}, "tool_calls"), usage: chatUsage },
              ],
              true,
            )
          : kind === "messages"
            ? sourceFrames([
                start,
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "tool_use", id: "tool", ...named, input: {} },
                },
                ...["{", "}"].map((partial_json) => ({
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "input_json_delta", partial_json },
                })),
                { type: "content_block_stop", index: 0 },
                ...messageEnd,
              ])
            : sourceFrames([
                { type: "response.output_item.added", output_index: 0, item },
                ...["{", "}"].map((delta) => ({
                  type: custom
                    ? "response.custom_tool_call_input.delta"
                    : "response.function_call_arguments.delta",
                  output_index: 0,
                  delta,
                })),
                { type: "response.output_item.done", output_index: 0, item: finished },
                {
                  type: "response.completed",
                  response: {
                    status: "completed",
                    output: [finished],
                    usage: { input_tokens: 11, output_tokens: 8 },
                  },
                },
              ]);
      const operation = kind === "custom" ? "responses" : kind;
      const result = await invokeInference(wire, {
        stream: true,
        operation,
        fields:
          operation === "responses"
            ? { input: "hello", max_output_tokens: 20 }
            : { max_tokens: 20 },
      });
      const label = JSON.stringify({ kind, name, wire: result.wire });
      expect(result.finalized, label).toEqual([name?.trim() ? "SETTLED" : "UNKNOWN"]);
      if (!name?.trim())
        expect(result.deliveryReviews, label).toMatchObject([{ reason: "NO_OUTPUT" }]);
    }
  },
);
