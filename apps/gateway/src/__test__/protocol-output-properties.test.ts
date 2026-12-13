import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import {
  chat,
  chatStream,
  gemini,
  geminiFields,
  sourceFrames,
  start,
  textBlock,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const modes = [
  { stream: false, fast: false },
  { stream: true, fast: false },
  { stream: true, fast: true },
];

test.each(["custom_tool_call", "tool_search_call", "image", "audio", "reasoning_content"] as const)(
  "symptom: %s is settled despite zero output and no separate meter",
  async (kind) => {
    const responses = kind === "custom_tool_call" || kind === "tool_search_call";
    const operation = responses ? "responses" : kind === "image" ? "gemini" : "chat";
    const fields = responses ? { input: "hi" } : kind === "image" ? geminiFields : {};
    const meter =
      kind === "image"
        ? "image_output_tokens"
        : kind === "audio"
          ? "audio_output_tokens"
          : undefined;
    for (const { stream, fast } of modes) {
      for (const output of meter ? [2, 0, null] : [2, 0]) {
        const count = output ?? 0;
        const extra = output === null && meter ? { [meter]: 4 } : {};
        const usage = { input_tokens: 11, output_tokens: count, total_tokens: 11 + count };
        let wire: string;
        if (responses) {
          const item = {
            id: "tc",
            call_id: "call",
            type: kind,
            status: "completed",
            ...(kind === "custom_tool_call"
              ? { name: "custom", input: "lookup" }
              : { execution: "client", arguments: { query: "lookup" } }),
          };
          const response = {
            id: "resp",
            object: "response",
            status: "completed",
            usage,
            output: [item],
          };
          wire = stream
            ? sourceFrames([{ type: "response.completed", response }])
            : JSON.stringify(response);
        } else if (kind === "image") {
          const result = {
            ...gemini([{ inlineData: { mimeType: "image/png", data: "aQ==" } }], "STOP"),
            usageMetadata: {
              promptTokenCount: 11,
              candidatesTokenCount: count,
              totalTokenCount: 11 + count,
              ...extra,
            },
          };
          wire = stream ? sourceFrames([result]) : JSON.stringify(result);
        } else {
          const message = {
            role: "assistant",
            content: "",
            ...(kind === "audio" ? { audio: { data: "aQ==" } } : { reasoning_content: "infer" }),
          };
          const counters = { prompt_tokens: 11, completion_tokens: count, ...extra };
          wire = stream
            ? sourceFrames([chat(message), { ...chat({}, "stop"), usage: counters }], true)
            : JSON.stringify({ choices: [{ message, finish_reason: "stop" }], usage: counters });
        }
        const result = await invokeInference(wire, { operation, stream, fast, fields });
        const label = JSON.stringify({ kind, output, stream, fast, wire: result.wire });
        if (output === 0) {
          expect(result.finalized, label).toEqual(["UNKNOWN"]);
          expect(result.settledUsages, label).toEqual([]);
          expect(result.wire, label).toContain("usage_alias_conflict");
          if (stream && responses) expect(result.wire).not.toContain("response.completed");
        } else {
          expect(result.finalized, label).toEqual(["SETTLED"]);
          expect(result.settledUsages, label).toMatchObject([
            { output_tokens: String(count), ...(meter && output === null && { [meter]: "4" }) },
          ]);
        }
      }
    }
  },
);

test.each(["chat", "messages", "responses"] as const)(
  "symptom: %s conversion drops malformed text while reporting success",
  async (source) => {
    const operation = source === "chat" ? "messages" : "chat";
    const upstreamKind = source === "messages" ? "anthropic" : "openai";
    const upstreamConfig =
      source === "responses"
        ? ({
            base_dialect: "openai_responses",
            usage_dialect: "openai",
            auth: { scheme: "none" },
            endpoints: { default: { path: "/v1/responses" } },
          } as const)
        : undefined;
    for (const stream of [false, true]) {
      for (const value of ["middle", 42]) {
        const content = ["before", value, "after"].map((text) => ({
          type: source === "responses" ? "output_text" : "text",
          text,
        }));
        const usage = { input_tokens: 11, output_tokens: 8 };
        const body =
          source === "responses"
            ? {
                status: "completed",
                output: [{ type: "message", role: "assistant", content }],
                usage,
              }
            : source === "messages"
              ? { type: "message", role: "assistant", content, stop_reason: "end_turn", usage }
              : {
                  choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 11, completion_tokens: 8 },
                };
        const result = await invokeInference(
          !stream
            ? JSON.stringify(body)
            : source === "chat"
              ? chatStream({ content })
              : source === "responses"
                ? sourceFrames([{ type: "response.completed", response: body }])
                : sourceFrames([
                    start,
                    ...textBlock(0, "before"),
                    ...textBlock(1, "middle").map((frame) =>
                      frame.type === "content_block_delta"
                        ? { ...frame, delta: { type: "text_delta", text: value } }
                        : frame,
                    ),
                    ...textBlock(2, "after"),
                    {
                      type: "message_delta",
                      delta: { stop_reason: "end_turn" },
                      usage: { output_tokens: 8 },
                    },
                    { type: "message_stop" },
                  ]),
          { operation, upstreamKind, stream, ...(upstreamConfig && { upstreamConfig }) },
        );
        const label = JSON.stringify({ value, stream, wire: result.wire });
        if (typeof value === "string") {
          expect(result.finalized, label).toEqual(["SETTLED"]);
          expect(result.wire, label).toContain("middle");
        } else {
          expect(result.finalized, label).toEqual(["UNKNOWN"]);
          expect(result.wire, label).toContain("conversion_loss");
        }
      }
    }
  },
);

test.each(["zhipu", "minimax"])(
  "symptom: auto-injected usage options block a valid %s stream before dispatch",
  async (name) => {
    const upstreamConfig = getBuiltinProvider(name)!.provider_config;
    for (const operation of ["chat", "responses", "messages", "gemini"] as const) {
      const fields =
        operation === "responses" ? { input: "hi" } : operation === "gemini" ? geminiFields : {};
      const result = await invokeInference(chatStream({ content: "ok" }), {
        operation,
        stream: true,
        fields,
        upstreamKind: "openai",
        upstreamConfig,
        requestPolicy: { upstream: { chat: { blocked_parameters: ["stream_options"] } } },
      });
      expect(result.finalized, operation + result.wire).toEqual(["SETTLED"]);
      expect(JSON.parse(result.dispatchedBodies[0]!)).not.toHaveProperty("stream_options");
      expect(result.settledUsages).toMatchObject([{ input_tokens: "11", output_tokens: "8" }]);
    }
  },
);

test("symptom: Responses output text delta with a non-string value vanishes during conversion", async () => {
  for (const delta of ["ok", 42]) {
    const wire = sourceFrames([
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta },
      {
        type: "response.completed",
        response: {
          id: "resp",
          status: "completed",
          usage: { input_tokens: 11, output_tokens: 8 },
        },
      },
    ]);
    const result = await invokeInference(wire, {
      operation: "chat",
      stream: true,
      upstreamConfig: {
        base_dialect: "openai_responses",
        usage_dialect: "openai",
        auth: { scheme: "none" },
        endpoints: { default: { path: "/v1/responses" } },
      },
    });
    if (delta === "ok") {
      expect(result.finalized, result.wire).toEqual(["SETTLED"]);
      expect(result.wire).toContain('"content":"ok"');
    } else {
      expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
      expect(result.wire).toContain("conversion_loss");
    }
  }
});

test.each([{ stream: false }, { stream: true }])(
  "symptom: Chat non-text content container is silently converted into an empty answer (stream=$stream)",
  async ({ stream }) => {
    for (const content of ["hello", { text: "hello" }]) {
      const wire = stream
        ? chatStream({ content })
        : JSON.stringify({
            choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
            usage: { prompt_tokens: 11, completion_tokens: 8 },
          });
      const result = await invokeInference(wire, {
        operation: "messages",
        upstreamKind: "openai",
        stream,
      });
      if (typeof content === "string") {
        expect(result.finalized, result.wire).toEqual(["SETTLED"]);
        expect(result.wire).toContain("hello");
      } else {
        expect(result.finalized, result.wire).toEqual(["UNKNOWN"]);
        expect(result.wire).toContain("conversion_loss");
      }
    }
  },
);
