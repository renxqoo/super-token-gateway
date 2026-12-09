import { encodeSSE } from "@gateway/ai";

export type ReplayProtocol = "responses" | "messages" | "gemini";

type ReplayTool = {
  kind: "tool" | "custom";
  id: number;
  resultOrder: number;
  result: "image" | "text";
  operation?: "generate_image" | "read_image";
  error?: boolean;
};

type ReplayPart = { kind: "thought" | "text" } | ReplayTool;

export type RecordedUsage = {
  input: number;
  cached: number;
  output: number;
  reasoning?: number;
  write?: number;
  write5m?: number;
  write1h?: number;
};

export type ReplayRound = {
  parts: ReplayPart[];
  usage?: RecordedUsage;
  stop?: "tool_use" | "end_turn";
};

export type ReplayConversation = {
  model: string;
  protocol: ReplayProtocol;
  inputImages: number;
  earlierContextBytes?: number;
  rounds: ReplayRound[];
};

type RecordValue = Record<string, unknown>;
type TextPart = { kind: "text" | "thought"; value: string; signature?: string };
type ToolCall = { callId: string; name: string; arguments: string; signature?: string };
type WirePart = TextPart | (ReplayTool & ToolCall);

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQMAj4DwACdAGQbrvoUQAAAABJRU5ErkJggg==";
const imageUrl = `data:image/png;base64,${pixel}`;
const geminiImage = { inlineData: { mimeType: "image/png", data: pixel } };
const messagesImage = {
  type: "image",
  source: { type: "base64", media_type: "image/png", data: pixel },
};
const responsesImage = { type: "input_image", image_url: imageUrl, detail: "auto" };

export const geminiTestUsage: RecordedUsage = { input: 31, cached: 7, output: 9 };

export function prepareReplayParts(
  round: ReplayRound,
  roundIndex: number,
  issueId: () => string,
): WirePart[] {
  return round.parts.map((part, index) => {
    if (!("id" in part)) {
      return { kind: part.kind, value: `回放 ${roundIndex + 1}.${index + 1} ${part.kind}` };
    }
    return {
      ...part,
      callId: issueId(),
      name: part.operation ?? (part.kind === "custom" ? "custom_fixture" : "read_fixture"),
      arguments: JSON.stringify({ item: part.id }),
    };
  });
}

type ToolResultReceipt = { callId: unknown; images: number; result?: unknown };

function countReplayImages(protocol: ReplayProtocol, content: unknown): number {
  if (!Array.isArray(content)) return 0;
  return content.filter((part: RecordValue) => {
    if (protocol === "responses") {
      return (
        part.type === "input_image" &&
        typeof part.image_url === "string" &&
        /^data:image\/png;base64,[\w+/=]+$/.test(part.image_url)
      );
    }
    const source = (protocol === "messages" ? part.source : part.inlineData) as
      RecordValue | undefined;
    return (
      (protocol !== "messages" || (part.type === "image" && source?.type === "base64")) &&
      (source?.media_type ?? source?.mimeType) === "image/png" &&
      typeof source?.data === "string" &&
      source.data.length > 0
    );
  }).length;
}

export function replayRequestEvidence(
  protocol: ReplayProtocol,
  body: RecordValue,
): { inputImages: number; toolResults: ToolResultReceipt[] } {
  if (protocol === "responses") {
    const input = body.input as RecordValue[];
    return {
      inputImages: countReplayImages(protocol, input[0]?.content),
      toolResults: input
        .filter(
          (item) => item.type === "function_call_output" || item.type === "custom_tool_call_output",
        )
        .map((item) => ({
          callId: item.call_id,
          images: countReplayImages(protocol, item.output),
        })),
    };
  }
  if (protocol === "messages") {
    const messages = body.messages as { content: RecordValue[] }[];
    return {
      inputImages: countReplayImages(protocol, messages[0]?.content),
      toolResults: messages
        .flatMap((message) => message.content)
        .filter((part) => part.type === "tool_result")
        .map((part) => ({
          callId: part.tool_use_id,
          images: countReplayImages(protocol, part.content),
        })),
    };
  }
  const contents = body.contents as { parts: { functionResponse?: RecordValue }[] }[];
  return {
    inputImages: countReplayImages(protocol, contents[0]?.parts),
    toolResults: contents.flatMap((message) =>
      message.parts.flatMap(({ functionResponse }) =>
        functionResponse
          ? [
              {
                callId: functionResponse.id,
                images: countReplayImages(protocol, functionResponse.parts),
                result: (functionResponse.response as RecordValue | undefined)?.result,
              },
            ]
          : [],
      ),
    ),
  };
}

function isTool(part: WirePart): part is Extract<WirePart, ReplayTool> {
  return "callId" in part;
}

type ObservedPart = TextPart | (Pick<ReplayTool, "kind"> & ToolCall);

function responsesParts(events: RecordValue[]): ObservedPart[] {
  const terminal = events.at(-1);
  if (terminal?.type !== "response.completed") throw new Error("Responses replay did not complete");
  const argumentsByItem = new Map<unknown, string>();
  for (const event of events) {
    if (
      event.type === "response.function_call_arguments.delta" ||
      event.type === "response.custom_tool_call_input.delta"
    ) {
      argumentsByItem.set(event.item_id, (argumentsByItem.get(event.item_id) ?? "") + event.delta);
    }
  }
  const output = (terminal.response as { output: RecordValue[] }).output;
  return output.flatMap((item): ObservedPart[] => {
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const kind = item.type === "custom_tool_call" ? "custom" : "tool";
      const args = argumentsByItem.get(item.id);
      if (args === undefined || args !== (kind === "custom" ? item.input : item.arguments)) {
        throw new Error("Responses replay tool arguments differ from the completed item");
      }
      return [{ kind, callId: String(item.call_id), name: String(item.name), arguments: args }];
    }
    const blocks = item.type === "reasoning" ? item.summary : item.content;
    return (blocks as { text: string }[]).map(({ text }) => ({
      kind: item.type === "reasoning" ? "thought" : "text",
      value: text,
    }));
  });
}

function anthropicReplayParts(events: RecordValue[]): ObservedPart[] {
  if (events.at(-1)?.type !== "message_stop") throw new Error("Messages replay did not complete");
  const active = new Map<unknown, { block: RecordValue; value: string; signature: string }>();
  const parts: ObservedPart[] = [];
  for (const event of events) {
    if (event.type === "content_block_start") {
      const block = event.content_block as RecordValue;
      active.set(event.index, {
        block,
        value: "",
        signature: typeof block.signature === "string" ? block.signature : "",
      });
    } else if (event.type === "content_block_delta") {
      const current = active.get(event.index);
      if (!current) throw new Error("Messages replay received a delta without an open block");
      const delta = event.delta as RecordValue;
      if (delta.type === "signature_delta") current.signature += String(delta.signature);
      else current.value += String(delta.text ?? delta.thinking ?? delta.partial_json ?? "");
    } else if (event.type === "content_block_stop") {
      const current = active.get(event.index);
      if (!current) throw new Error("Messages replay closed an unknown block");
      active.delete(event.index);
      const { block, value } = current;
      if (block.type === "tool_use") {
        parts.push({
          kind: "tool",
          callId: String(block.id),
          name: String(block.name),
          arguments: value,
        });
      } else if (block.type === "thinking") {
        parts.push({ kind: "thought", value, signature: current.signature });
      } else {
        parts.push({ kind: "text", value });
      }
    }
  }
  if (active.size > 0) throw new Error("Messages replay ended with open content blocks");
  return parts;
}

function geminiReplayParts(events: RecordValue[]): ObservedPart[] {
  type Candidate = { finishReason?: string; content?: { parts: RecordValue[] } };
  const candidates = events.flatMap((event) => (event.candidates as Candidate[] | undefined) ?? []);
  if (candidates.at(-1)?.finishReason !== "STOP") throw new Error("Gemini replay did not complete");
  return candidates.flatMap((candidate) =>
    (candidate.content?.parts ?? []).map((part): ObservedPart => {
      if (part.functionCall) {
        const call = part.functionCall as RecordValue;
        return {
          kind: "tool",
          callId: String(call.id),
          name: String(call.name),
          arguments: JSON.stringify(call.args),
          ...(typeof part.thoughtSignature === "string"
            ? { signature: part.thoughtSignature }
            : {}),
        };
      }
      return { kind: part.thought === true ? "thought" : "text", value: String(part.text) };
    }),
  );
}

export function receiveReplayParts(
  protocol: ReplayProtocol,
  events: RecordValue[],
  round: ReplayRound,
): WirePart[] {
  const byId = new Map(round.parts.filter((part) => "id" in part).map((part) => [part.id, part]));
  const observed =
    protocol === "responses"
      ? responsesParts(events)
      : protocol === "messages"
        ? anthropicReplayParts(events)
        : geminiReplayParts(events);
  const parts = observed.map((part): WirePart => {
    if (!("callId" in part)) return part;
    const { item } = JSON.parse(part.arguments) as { item: number };
    const result = byId.get(item);
    if (!result || result.kind !== part.kind)
      throw new Error(`Unexpected replay tool call for item ${item}`);
    byId.delete(item);
    return { ...result, ...part };
  });
  if (byId.size > 0) throw new Error("Replay finished without emitting all recorded tool calls");
  return parts;
}

function responseItem(part: WirePart, id: string): RecordValue {
  if ("callId" in part) {
    const fields = { id, call_id: part.callId, name: part.name, status: "completed" };
    return part.kind === "custom"
      ? { type: "custom_tool_call", ...fields, input: part.arguments }
      : { type: "function_call", ...fields, arguments: part.arguments };
  }
  if (part.kind === "thought") {
    return { type: "reasoning", id, summary: [{ type: "summary_text", text: part.value }] };
  }
  return {
    type: "message",
    id,
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: part.value, annotations: [] }],
  };
}

function responseEvents(parts: WirePart[], usage: RecordedUsage, round: number): RecordValue[] {
  const response = {
    id: `resp_replay_${round}`,
    object: "response",
    status: "in_progress",
    output: [],
  };
  const output = parts.map((p, i) => responseItem(p, `item_${round}_${i}`));
  const events: RecordValue[] = [{ type: "response.created", response }];
  for (const [i, part] of parts.entries()) {
    const item = output[i]!;
    const base = { item_id: item.id, output_index: i };
    if ("callId" in part) {
      const field = part.kind === "custom" ? "input" : "arguments";
      const type =
        part.kind === "custom"
          ? "response.custom_tool_call_input"
          : "response.function_call_arguments";
      events.push({
        type: "response.output_item.added",
        output_index: i,
        item: { ...item, [field]: "", status: "in_progress" },
      });
      for (const delta of [part.arguments.slice(0, 5), part.arguments.slice(5)]) {
        events.push({ type: `${type}.delta`, ...base, delta });
      }
      events.push({ type: `${type}.done`, ...base, [field]: part.arguments });
    } else {
      const thought = part.kind === "thought";
      const type = thought ? "response.reasoning_summary_text" : "response.output_text";
      const index = thought ? { summary_index: 0 } : { content_index: 0 };
      const block = thought
        ? { type: "summary_text", text: "" }
        : { type: "output_text", text: "", annotations: [] };
      const blockEvent = thought ? "response.reasoning_summary_part" : "response.content_part";
      events.push({
        type: "response.output_item.added",
        output_index: i,
        item: { ...item, ...(thought ? { summary: [] } : { status: "in_progress", content: [] }) },
      });
      events.push({ type: `${blockEvent}.added`, ...base, ...index, part: block });
      for (const delta of [part.value.slice(0, 3), part.value.slice(3)]) {
        events.push({ type: `${type}.delta`, ...base, ...index, delta });
      }
      events.push({ type: `${type}.done`, ...base, ...index, text: part.value });
      events.push({
        type: `${blockEvent}.done`,
        ...base,
        ...index,
        part: { ...block, text: part.value },
      });
    }
    events.push({ type: "response.output_item.done", output_index: i, item });
  }
  events.push({
    type: "response.completed",
    response: {
      ...response,
      status: "completed",
      output,
      usage: {
        input_tokens: usage.input,
        input_tokens_details: { cached_tokens: usage.cached },
        output_tokens: usage.output,
        output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
        total_tokens: usage.input + usage.output,
      },
    },
  });
  return events.map((event, sequence_number) => ({ ...event, sequence_number }));
}

function messagesPart(part: WirePart): RecordValue {
  if ("callId" in part) {
    return {
      type: "tool_use",
      id: part.callId,
      name: part.name,
      input: JSON.parse(part.arguments),
    };
  }
  return part.kind === "thought"
    ? { type: "thinking", thinking: part.value, signature: part.signature }
    : { type: "text", text: part.value };
}

function messageEvents(
  parts: WirePart[],
  usage: RecordedUsage,
  round: number,
  stop: ReplayRound["stop"],
): RecordValue[] {
  const events: RecordValue[] = [
    {
      type: "message_start",
      message: {
        id: `msg_replay_${round}`,
        type: "message",
        role: "assistant",
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: usage.input,
          output_tokens: 0,
          cache_read_input_tokens: usage.cached,
          cache_creation_input_tokens: usage.write ?? 0,
          ...(usage.write5m === undefined
            ? {}
            : {
                cache_creation: {
                  ephemeral_5m_input_tokens: usage.write5m,
                  ephemeral_1h_input_tokens: usage.write1h,
                },
              }),
        },
      },
    },
  ];
  for (const [index, part] of parts.entries()) {
    const block = messagesPart(part);
    const [field, value, type] =
      "callId" in part
        ? ["partial_json", part.arguments, "input_json_delta"]
        : part.kind === "thought"
          ? ["thinking", part.value, "thinking_delta"]
          : ["text", part.value, "text_delta"];
    const initial =
      "callId" in part
        ? { ...block, input: {} }
        : part.kind === "thought"
          ? { ...block, thinking: "", signature: "" }
          : { ...block, text: "" };
    events.push({ type: "content_block_start", index, content_block: initial });
    for (const delta of [value.slice(0, 3), value.slice(3)]) {
      events.push({ type: "content_block_delta", index, delta: { type, [field]: delta } });
    }
    if (part.kind === "thought") {
      if (!part.signature) throw new Error("Missing upstream thinking signature");
      const cut = (round + index) % part.signature.length;
      for (const signature of [part.signature.slice(0, cut), part.signature.slice(cut)]) {
        if (signature)
          events.push({
            type: "content_block_delta",
            index,
            delta: { type: "signature_delta", signature },
          });
      }
    }
    events.push({ type: "content_block_stop", index });
  }
  events.push(
    { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: usage.output } },
    { type: "message_stop" },
  );
  return events;
}

function geminiPart(part: WirePart): RecordValue {
  if ("callId" in part) {
    return {
      functionCall: { id: part.callId, name: part.name, args: JSON.parse(part.arguments) },
      ...(part.signature ? { thoughtSignature: part.signature } : {}),
    };
  }
  return part.kind === "thought" ? { text: part.value, thought: true } : { text: part.value };
}

function geminiEvents(parts: WirePart[], usage: RecordedUsage, complete: boolean): RecordValue[] {
  const events = parts.map((part) => ({
    candidates: [{ index: 0, content: { role: "model", parts: [geminiPart(part)] } }],
  })) as RecordValue[];
  if (complete) {
    events.push({
      candidates: [{ index: 0, finishReason: "STOP" }],
      usageMetadata: {
        promptTokenCount: usage.input,
        cachedContentTokenCount: usage.cached,
        candidatesTokenCount: usage.output,
      },
    });
  }
  return events;
}

export function replayEvents(
  protocol: ReplayProtocol,
  parts: WirePart[],
  usage: RecordedUsage,
  round: number,
  stop?: ReplayRound["stop"],
  complete = true,
): RecordValue[] {
  if (protocol === "responses") return responseEvents(parts, usage, round);
  if (protocol === "messages") return messageEvents(parts, usage, round, stop);
  return geminiEvents(parts, usage, complete);
}

export function replayResponse(events: RecordValue[]): Response {
  const bytes = Buffer.concat(
    events.map((event) =>
      Buffer.from(encodeSSE(event, typeof event.type === "string" ? event.type : undefined)),
    ),
  );
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset === bytes.length) {
        controller.close();
      } else {
        const end = Math.min(offset + 113, bytes.length);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const parameters = {
  type: "object",
  properties: { item: { type: "integer" } },
  required: ["item"],
};
const declarations = ["read_fixture", "read_image", "generate_image"].map((name) => ({
  name,
  description: "Returns a deterministic replay result",
  parameters,
}));

export function initialReplayHistory(
  protocol: ReplayProtocol,
  images: number,
  earlierContextBytes = 0,
): RecordValue[] {
  const context = "Fixture context. ";
  const prompt =
    context.repeat(Math.ceil(earlierContextBytes / context.length)).slice(0, earlierContextBytes) +
    "Run the replay fixture";
  switch (protocol) {
    case "responses":
      return [
        {
          type: "message",
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            ...Array.from({ length: images }, () => responsesImage),
          ],
        },
      ];
    case "messages":
      return [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            ...Array.from({ length: images }, () => messagesImage),
          ],
        },
      ];
    case "gemini":
      return [
        {
          role: "user",
          parts: [{ text: prompt }, ...Array.from({ length: images }, () => geminiImage)],
        },
      ];
  }
}

export function replayRequestBody(
  protocol: ReplayProtocol,
  model: string,
  history: RecordValue[],
): RecordValue {
  switch (protocol) {
    case "responses":
      return {
        model,
        stream: true,
        store: false,
        max_output_tokens: 32768,
        input: history,
        tools: [
          ...declarations
            .filter((d) => d.name !== "generate_image")
            .map((d) => ({ type: "function", ...d })),
          { type: "custom", name: "custom_fixture" },
          { type: "custom", name: "generate_image" },
        ],
      };
    case "messages":
      return {
        model,
        stream: true,
        max_tokens: 32768,
        messages: history,
        tools: declarations.map((d) => ({
          name: d.name,
          description: d.description,
          input_schema: d.parameters,
        })),
      };
    case "gemini":
      return {
        contents: history,
        generationConfig: { maxOutputTokens: 32768 },
        tools: [{ functionDeclarations: declarations }],
      };
  }
}

export function extendReplayHistory(
  protocol: ReplayProtocol,
  history: RecordValue[],
  parts: WirePart[],
  round: number,
): void {
  const results = parts.filter(isTool).sort((a, b) => a.resultOrder - b.resultOrder);
  switch (protocol) {
    case "responses":
      history.push(
        ...parts
          .filter((p) => p.kind !== "thought")
          .map((p, i) => responseItem(p, `history_${round}_${i}`)),
      );
      for (const tool of results) {
        history.push({
          type: tool.kind === "custom" ? "custom_tool_call_output" : "function_call_output",
          call_id: tool.callId,
          output: tool.result === "image" ? [responsesImage] : "fixture result",
        });
      }
      break;
    case "messages":
      history.push({ role: "assistant", content: parts.map(messagesPart) });
      if (results.length) {
        history.push({
          role: "user",
          content: results.map((tool) => ({
            type: "tool_result",
            tool_use_id: tool.callId,
            ...(tool.error ? { is_error: true } : {}),
            content: tool.result === "image" ? [messagesImage] : "fixture result",
          })),
        });
      }
      break;
    case "gemini":
      history.push({ role: "model", parts: parts.map(geminiPart) });
      if (results.length) {
        history.push({
          role: "user",
          parts: results.map((tool) => ({
            functionResponse: {
              id: tool.callId,
              name: tool.name,
              response: { result: `fixture result for item ${tool.id}` },
              ...(tool.result === "image" ? { parts: [geminiImage] } : {}),
            },
          })),
        });
      }
      break;
  }
}
