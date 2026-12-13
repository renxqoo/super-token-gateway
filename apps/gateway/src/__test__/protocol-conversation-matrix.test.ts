import { expect, test } from "bun:test";
import type { Protocol } from "@gateway/ai/values";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import {
  chat,
  chatUsage,
  gemini,
  jsonFrames,
  sourceFrames,
  start,
  textBlock,
  usage,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const protocols = ["chat", "responses", "messages", "gemini"] as const;
const prompt = "Hi";
const answer = "A🙂中";
const counters = { input_tokens: 11, output_tokens: 8 };
const response = {
  object: "response",
  id: "resp",
  status: "completed",
  usage: counters,
  output: [
    {
      id: "msg",
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: answer, annotations: [] }],
    },
  ],
};

const providers = {
  chat: { upstreamKind: "deepseek", upstreamModel: "deepseek-flash" },
  responses: {
    upstreamKind: "openai",
    upstreamModel: "gpt-5.2",
    upstreamConfig: {
      ...getBuiltinProvider("openai")!.provider_config,
      base_dialect: "openai_responses",
      endpoints: { default: { path: "/v1/responses" } },
    },
  },
  messages: { upstreamKind: "anthropic", upstreamModel: "claude-sonnet-4-6" },
  gemini: { upstreamKind: "gemini", upstreamModel: "models/gemini-2.5-flash" },
} as const;
const requestFields = {
  chat: { messages: [{ role: "user", content: prompt }], stream_options: { include_usage: true } },
  responses: { input: prompt },
  messages: { messages: [{ role: "user", content: prompt }], max_tokens: 256 },
  gemini: { contents: [{ role: "user", parts: [{ text: prompt }] }] },
};

function upstream(source: Protocol, stream: boolean) {
  const message = { role: "assistant", content: answer };
  switch (source) {
    case "chat":
      return stream
        ? sourceFrames([chat(message), { ...chat({}, "stop"), usage: chatUsage }], true)
        : JSON.stringify({
            id: "chat",
            choices: [{ index: 0, message, finish_reason: "stop" }],
            usage: chatUsage,
          });
    case "responses":
      return stream
        ? sourceFrames([
            {
              type: "response.output_text.delta",
              item_id: "msg",
              output_index: 0,
              content_index: 0,
              delta: answer,
            },
            { type: "response.completed", response },
          ])
        : JSON.stringify(response);
    case "messages":
      return stream
        ? sourceFrames([
            start,
            ...textBlock(0, answer),
            {
              type: "message_delta",
              delta: { stop_reason: "end_turn" },
              usage: { output_tokens: 8 },
            },
            { type: "message_stop" },
          ])
        : JSON.stringify({
            ...start.message,
            stop_reason: "end_turn",
            content: [{ type: "text", text: answer }],
            usage: counters,
          });
    case "gemini": {
      const result = gemini([{ text: answer }], "STOP");
      return stream ? sourceFrames([result]) : JSON.stringify(result);
    }
  }
}

function assertClient(operation: Protocol, wire: string, stream: boolean) {
  const frames = stream ? jsonFrames(wire) : [JSON.parse(wire)];
  let text = "";
  const finishes: string[] = [];
  for (const frame of frames) {
    if (operation === "chat") {
      const choice = frame.choices?.[0];
      text += (stream ? choice?.delta : choice?.message)?.content ?? "";
      if (choice?.finish_reason) finishes.push(choice.finish_reason);
    } else if (operation === "responses") {
      if (!stream || frame.type === "response.completed") {
        const value = stream ? frame.response : frame;
        finishes.push(value.status);
        expect(value.output, wire).toMatchObject([
          { type: "message", content: [{ type: "output_text", text: answer }] },
        ]);
        if (!stream) text = value.output[0].content[0].text;
      } else if (frame.type === "response.output_text.delta") text += frame.delta;
    } else if (operation === "messages") {
      if (!stream) {
        text = frame.content.map((part: { text: string }) => part.text).join("");
        finishes.push(frame.stop_reason);
      } else if (frame.type === "content_block_delta") text += frame.delta.text;
      else if (frame.type === "message_delta") finishes.push(frame.delta.stop_reason);
    } else {
      const candidate = frame.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) text += part.text ?? "";
      if (candidate?.finishReason) finishes.push(candidate.finishReason);
    }
  }
  expect(text, wire).toBe(answer);
  expect(finishes, wire).toEqual([
    { chat: "stop", responses: "completed", messages: "end_turn", gemini: "STOP" }[operation],
  ]);
  if (stream && operation === "chat") expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
  if (stream && operation === "messages") expect(frames.at(-1)?.type).toBe("message_stop");
}

test.each(protocols.flatMap((source) => protocols.map((operation) => ({ source, operation }))))(
  "property: $source to $operation preserves Unicode, one finish and one settlement regardless of framing",
  async ({ source, operation }) => {
    for (const mode of ["unary", "stream", "buffered", "bytewise"]) {
      const stream = mode !== "unary";
      const wire = upstream(source, stream);
      const fields =
        operation === "chat" && !stream
          ? { messages: requestFields.chat.messages }
          : requestFields[operation];
      const result = await invokeInference(wire, {
        ...providers[source],
        operation,
        fields,
        stream,
        fast: mode === "buffered",
        ...(mode === "bytewise" && {
          streamChunks: Array.from(new TextEncoder().encode(wire), (byte) => Uint8Array.of(byte)),
        }),
      });
      const label = JSON.stringify({ source, operation, mode, wire: result.wire });
      expect([result.status, result.holds, result.dispatches], label).toEqual([200, 1, 1]);
      const sent = JSON.parse(result.dispatchedBodies[0]!);
      const history =
        source === "gemini" ? sent.contents : source === "responses" ? sent.input : sent.messages;
      expect(JSON.stringify(history).split('"Hi"').length, label).toBe(2);
      expect(result.finalized, label).toEqual(["SETTLED"]);
      expect(result.settledUsages, label).toEqual([usage]);
      assertClient(operation, result.wire, stream);
    }
  },
);
