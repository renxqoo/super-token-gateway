import { expect, test } from "bun:test";
import type { DeclarativeProviderConfig } from "@gateway/ai";
import {
  chatStream,
  chatUsage,
  citation,
  completion,
  completionStream,
  gemini,
  geminiFields,
  jsonFrames,
  messageEnd,
  options,
  passthrough,
  sourceFrames,
  start,
  textBlock,
  usage,
} from "./conversation-moderation-fixture.ts";
import { invokeInference } from "./proxy-response-harness.ts";

const scores = [{ token: "secret", logprob: -1 }];
const part = { type: "output_text", text: "a secret", annotations: [], logprobs: scores };
const item = {
  id: "m",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [part],
};
const at = { output_index: 0, content_index: 0, item_id: "m" };

const responsesStream = sourceFrames([
  { type: "response.output_text.delta", ...at, delta: "a secret", logprobs: scores },
  { type: "response.output_text.done", ...at, text: "a secret", logprobs: scores },
  { type: "response.content_part.done", ...at, part },
  { type: "response.output_item.done", output_index: 0, item },
  {
    type: "response.completed",
    response: {
      id: "r",
      object: "response",
      model: "test-chat",
      status: "completed",
      output: [item],
      usage: { input_tokens: 11, output_tokens: 8 },
    },
  },
]);

const scoredText = gemini([{ text: "a secret" }], "STOP");

const cases: {
  name: string;
  operation: "chat" | "completions" | "messages" | "responses" | "gemini";
  fields: Record<string, unknown>;
  body: string;
  upstreamConfig?: DeclarativeProviderConfig;
  blocksBeforeMediaUsage?: boolean;
}[] = [
  {
    name: "Completions text",
    operation: "completions",
    fields: { prompt: "Hi" },
    body: completionStream(completion("a secret")),
  },
  {
    name: "the last Completions event",
    operation: "completions",
    fields: { prompt: "Hi" },
    body: sourceFrames(
      [{ ...completion("a secret", { finish_reason: "stop" }), usage: chatUsage }],
      true,
    ),
  },
  {
    name: "Completions token probabilities",
    operation: "completions",
    fields: { prompt: "Hi" },
    body: completionStream(
      completion("a secret", { logprobs: { tokens: ["a", " secret"], token_logprobs: [-1, -1] } }),
    ),
  },
  {
    name: "a Chat audio transcript",
    operation: "chat",
    fields: {},
    body: chatStream({ audio: { id: "audio_1", transcript: "a secret" } }),
  },
  {
    name: "Chat audio of a redacted transcript",
    blocksBeforeMediaUsage: true,
    operation: "chat",
    fields: {},
    body: chatStream(
      { audio: { id: "audio_1", data: "secret-audio-1" } },
      { audio: { transcript: "a secret" } },
      { audio: { data: "secret-audio-2" } },
    ),
  },
  {
    name: "a Messages citation",
    operation: "messages",
    fields: {},
    body: sourceFrames([
      start,
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Quoted" } },
      citation("a secret"),
      { type: "content_block_stop", index: 0 },
      ...messageEnd,
    ]),
  },
  {
    name: "a Messages citation in a block start",
    operation: "messages",
    fields: {},
    body: sourceFrames([
      start,
      {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "text",
          text: "Quoted",
          citations: [citation("a secret").delta.citation],
        },
      },
      { type: "content_block_stop", index: 0 },
      ...messageEnd,
    ]),
  },
  {
    name: "a passthrough Chat stream",
    operation: "chat",
    fields: {},
    body: chatStream({ content: "a secret" }),
    upstreamConfig: passthrough,
  },
  {
    name: "a passthrough Messages stream",
    operation: "messages",
    fields: {},
    body: sourceFrames([start, ...textBlock(0, "a secret"), ...messageEnd]),
    upstreamConfig: {
      ...passthrough,
      usage_dialect: "anthropic",
      usage_aliases: [{ target: "input_tokens", source_path: "message.usage.input_tokens" }],
      media_stream_terminal: { event: "message_stop" },
    },
  },
  {
    name: "a passthrough Gemini stream",
    operation: "gemini",
    fields: geminiFields,
    body: sourceFrames([scoredText]),
    upstreamConfig: { ...passthrough, usage_dialect: "gemini" },
  },
  {
    name: "a passthrough Responses stream",
    operation: "responses",
    fields: { input: "Hi" },
    body: responsesStream,
    upstreamConfig: { ...passthrough, media_stream_terminal: { event: "response.completed" } },
  },
  {
    name: "Responses token probabilities",
    operation: "responses",
    fields: { input: "Hi" },
    body: responsesStream,
  },
  {
    name: "Chat text parts",
    operation: "chat",
    fields: {},
    body: chatStream({ content: [{ type: "text", text: "a secret" }] }),
  },
  {
    name: "a Chat refusal",
    operation: "chat",
    fields: {},
    body: chatStream({ content: null, refusal: "a secret" }),
  },
  {
    name: "Gemini grounding segments",
    operation: "gemini",
    fields: geminiFields,
    body: sourceFrames([
      {
        ...scoredText,
        candidates: [
          {
            ...scoredText.candidates[0],
            groundingMetadata: {
              groundingSupports: [{ segment: { endIndex: 8, text: "a secret" } }],
            },
          },
        ],
      },
    ]),
  },
];

const hooks = ["on_stream_chunk", "on_stream_end"] as const;
const matrix = cases.flatMap((c) => hooks.map((hook) => ({ ...c, hook })));

test.each(matrix)(
  "symptom: redacted streamed output still reaches the client through $name ($hook)",
  async ({ operation, fields, body, hook, upstreamConfig }) => {
    const result = await invokeInference(body, {
      ...options,
      operation,
      fields,
      ...(upstreamConfig ? { upstreamConfig } : {}),
      outputPolicy: hook,
      transformStreamContent: (text) => text.replaceAll("secret", "[hidden]"),
    });
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    expect(result.settledUsages).toEqual([usage]);
    expect(result.wire).toContain("[hidden]");
    expect(result.wire).not.toContain("secret");
  },
);

test.each(matrix)(
  "property: stream review can block text delivered as $name ($hook)",
  async ({ operation, fields, body, hook, upstreamConfig, blocksBeforeMediaUsage }) => {
    const result = await invokeInference(body, {
      ...options,
      operation,
      fields,
      ...(upstreamConfig ? { upstreamConfig } : {}),
      outputPolicy: hook,
      transformStreamContent: (text) => (text.includes("secret") ? null : text),
    });
    const waitsForUsage = blocksBeforeMediaUsage && hook === "on_stream_chunk";
    expect(result.finalized, result.wire).toEqual([waitsForUsage ? "UNKNOWN" : "SETTLED"]);
    if (waitsForUsage) expect(result.settledUsages).toEqual([]);
    expect(result.wire).toContain("content_blocked");
    expect(result.wire).not.toContain("secret");
  },
);

test.each(hooks)(
  "property: Chat text, text parts and refusals keep their order and fields during review (%s)",
  async (outputPolicy) => {
    const thinking = { type: "thinking", thinking: [{ type: "text", text: "plan" }] };
    const result = await invokeInference(
      chatStream(
        { content: "first secret part " },
        { content: [thinking, { type: "text", text: "second secret part " }] },
        { content: "third secret part " },
        { content: "last text ", refusal: "declined the request" },
      ),
      {
        ...options,
        outputPolicy,
        transformStreamContent: (text) => text.replaceAll("secret", "hidden"),
      },
    );
    expect(result.finalized, result.wire).toEqual(["SETTLED"]);
    const runs: [string, string][] = [];
    for (const { choices } of jsonFrames(result.wire)) {
      const { content, refusal } = choices[0].delta;
      const pieces: [string, string][] = [
        ...(Array.isArray(content)
          ? content.map((raw): [string, string] =>
              raw.type === "text" ? ["part", raw.text] : ["raw", JSON.stringify(raw)],
            )
          : typeof content === "string"
            ? [["content", content] as [string, string]]
            : []),
        ...(typeof refusal === "string" ? [["refusal", refusal] as [string, string]] : []),
      ];
      for (const [kind, text] of pieces) {
        const last = runs.at(-1);
        if (last?.[0] === kind) last[1] += text;
        else runs.push([kind, text]);
      }
    }
    expect(runs).toEqual([
      ["content", "first hidden part "],
      ["raw", JSON.stringify(thinking)],
      ["part", "second hidden part "],
      ["content", "third hidden part last text "],
      ["refusal", "declined the request"],
    ]);
  },
);
