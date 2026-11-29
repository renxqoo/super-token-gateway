import { sse } from "../../../mock-providers/src/providers/http.ts";

const usage = { prompt_tokens: 7, completion_tokens: 5, total_tokens: 12 };
const claudeUsage = { input_tokens: 7, output_tokens: 5 };
const toolCalls = [
  { id: "call_beijing", city: "北京" },
  { id: "call_shanghai", city: "上海" },
];

export function parallelWeatherResponse(
  body: Record<string, unknown>,
  dialect: "openai" | "anthropic",
): Response | undefined {
  const messages = body.messages as { role: string; content: unknown }[];
  if (messages.some((message) => message.role === "assistant")) return;
  const model = body.model;
  if (dialect === "anthropic") {
    const message = {
      id: "msg_parallel",
      type: "message",
      model,
      role: "assistant",
      content: toolCalls.map(({ id, city }) => ({
        type: "tool_use",
        id,
        name: "weather",
        input: { city },
      })),
      stop_reason: "tool_use",
      usage: claudeUsage,
    };
    if (!body.stream) return Response.json(message);
    const frames = [
      {
        type: "message_start",
        message: {
          ...message,
          content: [],
          stop_reason: null,
          usage: { input_tokens: 7, output_tokens: 0 },
        },
      },
      ...toolCalls.flatMap(({ id, city }, index) => [
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id, name: "weather", input: {} },
        },
        ...['{"city":', JSON.stringify(city) + "}"].map((partial_json) => ({
          type: "content_block_delta",
          index,
          delta: { type: "input_json_delta", partial_json },
        })),
        { type: "content_block_stop", index },
      ]),
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ];
    return new Response(frames.map((frame) => sse(frame, frame.type)).join(""), {
      headers: { "content-type": "text/event-stream" },
    });
  }

  const id = "chatcmpl_parallel";
  const calls = toolCalls.map(({ id, city }) => ({
    id,
    type: "function",
    function: { name: "weather", arguments: JSON.stringify({ city }) },
  }));
  if (!body.stream) {
    return Response.json({
      id,
      model,
      object: "chat.completion",
      created: 1,
      usage,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null, tool_calls: calls },
          finish_reason: "tool_calls",
        },
      ],
    });
  }
  const chunk = (delta: Record<string, unknown>, finish_reason: string | null = null) =>
    sse({
      id,
      model,
      object: "chat.completion.chunk",
      created: 1,
      choices: [{ index: 0, delta, finish_reason }],
    });
  const frames = [
    ...calls.map((call, index) =>
      chunk({
        tool_calls: [{ ...call, index, function: { ...call.function, arguments: '{"city":' } }],
      }),
    ),
    ...toolCalls
      .map(({ city }, index) =>
        chunk({
          tool_calls: [{ index, function: { arguments: JSON.stringify(city) + "}" } }],
        }),
      )
      .reverse(),
    chunk({}, "tool_calls"),
    sse({ id, model, object: "chat.completion.chunk", created: 1, choices: [], usage }),
    sse("[DONE]"),
  ];
  return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
}

export function pausedChatStream(text: string, onCancel: () => void): Response {
  const frame = sse({
    id: "chatcmpl_paused",
    object: "chat.completion.chunk",
    model: "paused-model",
    created: 1,
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  });
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frame));
      },
      cancel() {
        onCancel();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

export function chatJson() {
  return Response.json({
    id: "chatcmpl_unexpected_json",
    object: "chat.completion",
    created: 1,
    model: "unexpected-json",
    choices: [
      { index: 0, message: { role: "assistant", content: "Unary result" }, finish_reason: "stop" },
    ],
    usage,
  });
}
