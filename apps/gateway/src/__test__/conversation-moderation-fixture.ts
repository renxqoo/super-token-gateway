import { type DeclarativeProviderConfig, SSEParser } from "@gateway/ai";

const encoder = new TextEncoder();
export const responseAnswer = {
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: "ok" }],
};
export const usage = { input_tokens: "11", output_tokens: "8" };
export const chatUsage = { prompt_tokens: 11, completion_tokens: 8 };
export const geminiUsage = { promptTokenCount: 11, candidatesTokenCount: 8, totalTokenCount: 19 };
export const options = {
  stream: true,
  configOverrides: { streamEstimatedSettlement: false },
} as const;
export const policy = {
  outputPolicy: "on_stream_end",
  transformStreamContent: (text: string) => `approved(${text})`,
} as const;
export const geminiFields = { contents: [{ role: "user", parts: [{ text: "hello" }] }] };

export function sourceFrames(frames: readonly Record<string, unknown>[], chatEnd = false) {
  return (
    frames
      .map(
        (frame) =>
          (frame.type ? `event: ${frame.type}\n` : "") + `data: ${JSON.stringify(frame)}\n\n`,
      )
      .join("") + (chatEnd ? "data: [DONE]\n\n" : "")
  );
}

export function jsonFrames(wire: string, maxFrameBytes?: number) {
  return new SSEParser(maxFrameBytes)
    .feed(encoder.encode(wire), true)
    .filter(({ data }) => data && data !== "[DONE]")
    .map(({ data }) => JSON.parse(data));
}

export const start = {
  type: "message_start",
  message: {
    id: "msg_upstream",
    type: "message",
    role: "assistant",
    content: [],
    usage: { input_tokens: 11, output_tokens: 0 },
  },
};
export const messageEnd = [
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 8 } },
  { type: "message_stop" },
];
const stopBlock = (index: number) => ({ type: "content_block_stop", index });
export const textBlock = (index: number, text: string) => [
  { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index, delta: { type: "text_delta", text } },
  stopBlock(index),
];
export const toolBlock = (index: number) => [
  {
    type: "content_block_start",
    index,
    content_block: { type: "tool_use", id: "call_x", name: "lookup", input: {} },
  },
  { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: "{}" } },
  stopBlock(index),
];

export const chat = (delta: Record<string, unknown>, finish_reason: string | null = null) => ({
  id: "chat_upstream",
  object: "chat.completion.chunk",
  created: 132,
  model: "test-chat",
  choices: [{ index: 0, delta, finish_reason }],
});
export const gemini = (parts: Record<string, unknown>[], finishReason?: string) => ({
  responseId: "gemini_upstream",
  modelVersion: "test-version",
  candidates: [
    { index: 0, content: { role: "model", parts }, ...(finishReason ? { finishReason } : {}) },
  ],
  ...(finishReason ? { usageMetadata: geminiUsage } : {}),
});

export function chatStream(...deltas: Record<string, unknown>[]) {
  return sourceFrames(
    [
      chat({ role: "assistant" }),
      ...deltas.map((delta) => chat(delta)),
      { ...chat({}, "stop"), usage: chatUsage },
    ],
    true,
  );
}

export const passthrough: DeclarativeProviderConfig = {
  base_dialect: "passthrough",
  usage_dialect: "openai",
  auth: { scheme: "none" },
  endpoints: { default: { path: "/v1/chat/completions" } },
};

export const completion = (text: string, rest: Record<string, unknown> = {}) => ({
  id: "cmpl_upstream",
  object: "text_completion",
  created: 132,
  model: "test-chat",
  choices: [{ index: 0, text, logprobs: null, finish_reason: null, ...rest }],
});

export function completionStream(...frames: Record<string, unknown>[]) {
  return sourceFrames(
    [...frames, { ...completion("", { finish_reason: "stop" }), usage: chatUsage }],
    true,
  );
}

export const citation = (citedText: string) => ({
  type: "content_block_delta",
  index: 0,
  delta: {
    type: "citations_delta",
    citation: { type: "char_location", cited_text: citedText, document_index: 0 },
  },
});
