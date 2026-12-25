import { ModelError, providerObject } from "../values/errors.ts";
import type { Protocol, Usage } from "../values/vocabulary.ts";
import { encodeSSE } from "./sse.ts";
import { parseProviderJson, trackExactChild } from "./json.ts";
import { encodeResponse, publicUsage, type Completion } from "./response.ts";
import { offsetCitation, type UrlCitation } from "./response-citations.ts";
import { responsesToolItem, type ResponsesToolBindings } from "./responses-tools.ts";

export interface StreamDelta {
  type: "text" | "reasoning" | "tool" | "refusal";
  index: number;
  text: string;
  id?: string;
  name?: string;
}

export type StreamTool = { id: string; name: string; args: string };

type StreamIdentity = { id: string; model: string; created: number; includeChatUsage: boolean };

interface StreamEncodeState extends StreamIdentity {
  target: Protocol;
  finish: Completion["finish"];
  usage: Usage | undefined;
  estimatedInputTokens?: number | undefined;
  nextEvent: (type: string, body: Record<string, unknown>) => Uint8Array;
  bufferResponseTools?: boolean;
  responsesToolBindings?: ResponsesToolBindings | undefined;
  openBlocks?: Set<number> | undefined;
  tools?: Map<number, StreamTool> | undefined;
  textBlocks?: Map<number, string> | undefined;
  reasoningBlocks?: Map<number, string> | undefined;
  refusalBlocks?: Map<number, string> | undefined;
  responseCitations?: readonly UrlCitation[] | undefined;
}

export function encodeStreamStart(state: StreamEncodeState): Uint8Array[] {
  if (state.target === "chat") return [encodeChatStreamChunk(state, { role: "assistant" })];
  if (state.target === "messages") {
    const initialUsage: Usage =
      state.usage?.input_tokens !== undefined
        ? state.usage
        : {
            ...state.usage,
            input_tokens:
              state.estimatedInputTokens !== undefined && state.estimatedInputTokens > 0
                ? String(state.estimatedInputTokens)
                : "0",
            output_tokens: state.usage?.output_tokens ?? "0",
          };
    return [
      encodeSSE(
        {
          type: "message_start",
          message: {
            id: state.id,
            type: "message",
            role: "assistant",
            model: state.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: publicUsage(initialUsage, "messages"),
          },
        },
        "message_start",
      ),
    ];
  }
  if (state.target === "responses")
    return [
      state.nextEvent("response.created", {
        response: {
          id: state.id,
          object: "response",
          created_at: state.created,
          model: state.model,
          status: "in_progress",
          error: null,
          incomplete_details: null,
          output: [],
          metadata: {},
        },
      }),
    ];
  return [];
}

export function encodeChatStreamChunk(
  { id, model, created, includeChatUsage }: StreamIdentity,
  delta: Record<string, unknown>,
  finish: Completion["finish"] | null = null,
): Uint8Array {
  return encodeSSE({
    id,
    object: "chat.completion.chunk",
    model,
    created,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...(includeChatUsage ? { usage: null } : {}),
  });
}

export function encodeChatStreamDelta(
  identity: StreamIdentity,
  delta: StreamDelta,
  first: boolean,
  toolId: string | undefined,
): Uint8Array {
  switch (delta.type) {
    case "text":
      return encodeChatStreamChunk(identity, { content: delta.text });
    case "reasoning":
      return encodeChatStreamChunk(identity, { reasoning_content: delta.text });
    case "refusal":
      return encodeChatStreamChunk(identity, { refusal: delta.text });
    case "tool":
      return encodeChatStreamChunk(identity, {
        tool_calls: [
          {
            index: delta.index,
            ...(first ? { id: toolId, type: "function" } : {}),
            function: {
              ...(delta.name ? { name: delta.name } : {}),
              arguments: delta.text,
            },
          },
        ],
      });
  }
}

export function encodeResponsesStreamDelta(
  delta: StreamDelta,
  first: boolean,
  tool: StreamTool | undefined,
  nextEvent: StreamEncodeState["nextEvent"],
  bindings?: ResponsesToolBindings,
): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  const messagePart = delta.type === "text" || delta.type === "refusal";
  const toolItem =
    delta.type === "tool" && tool
      ? responsesToolItem(tool.name, tool.id, tool.args, delta.index, bindings, "in_progress")
      : undefined;
  if (first) {
    chunks.push(
      nextEvent("response.output_item.added", {
        output_index: delta.index,
        item: messagePart
          ? {
              id: `msg_${delta.index}`,
              type: "message",
              role: "assistant",
              content: [],
              status: "in_progress",
            }
          : delta.type === "reasoning"
            ? {
                id: `rs_${delta.index}`,
                type: "reasoning",
                summary: [],
                status: "in_progress",
              }
            : toolItem,
      }),
    );
    if (messagePart)
      chunks.push(
        nextEvent("response.content_part.added", {
          output_index: delta.index,
          item_id: `msg_${delta.index}`,
          content_index: 0,
          part:
            delta.type === "refusal"
              ? { type: "refusal", refusal: "" }
              : { type: "output_text", text: "", annotations: [] },
        }),
      );
    else if (delta.type === "reasoning")
      chunks.push(
        nextEvent("response.reasoning_summary_part.added", {
          output_index: delta.index,
          item_id: `rs_${delta.index}`,
          summary_index: 0,
          part: { type: "summary_text", text: "" },
        }),
      );
  }
  if (delta.type === "tool" && (toolItem?.type !== "function_call" || delta.text.length === 0))
    return chunks;
  chunks.push(
    nextEvent(
      delta.type === "text"
        ? "response.output_text.delta"
        : delta.type === "refusal"
          ? "response.refusal.delta"
          : delta.type === "reasoning"
            ? "response.reasoning_summary_text.delta"
            : "response.function_call_arguments.delta",
      {
        output_index: delta.index,
        item_id: `${messagePart ? "msg" : delta.type === "reasoning" ? "rs" : "fc"}_${delta.index}`,
        ...(messagePart
          ? { content_index: 0 }
          : delta.type === "reasoning"
            ? { summary_index: 0 }
            : {}),
        delta: delta.text,
      },
    ),
  );
  return chunks;
}

export function encodeGeminiStreamDelta(delta: StreamDelta): Uint8Array {
  const part =
    delta.type === "reasoning" ? { text: delta.text, thought: true } : { text: delta.text };
  return encodeSSE({ candidates: [{ index: 0, content: { role: "model", parts: [part] } }] });
}

export function encodeMessagesStreamDelta(delta: StreamDelta, first: boolean): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  if (first)
    chunks.push(
      encodeSSE(
        {
          type: "content_block_start",
          index: delta.index,
          content_block:
            delta.type === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" },
        },
        "content_block_start",
      ),
    );
  chunks.push(
    encodeSSE(
      {
        type: "content_block_delta",
        index: delta.index,
        delta:
          delta.type === "text"
            ? { type: "text_delta", text: delta.text }
            : { type: "thinking_delta", thinking: delta.text },
      },
      "content_block_delta",
    ),
  );
  return chunks;
}

export function encodeMessagesToolStart(index: number, tool: StreamTool): Uint8Array {
  return encodeSSE(
    {
      type: "content_block_start",
      index,
      content_block: { type: "tool_use", id: tool.id, name: tool.name, input: {} },
    },
    "content_block_start",
  );
}

export function encodeMessagesToolArguments(index: number, args: string): Uint8Array {
  return encodeSSE(
    { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: args } },
    "content_block_delta",
  );
}

export function readMessagesStreamToolArguments(tool: StreamTool): string {
  const args = tool.args.trim() ? tool.args : "{}";
  providerObject(parseProviderJson(args));
  return args;
}

export function encodeMessagesStreamTool(
  index: number,
  tool: StreamTool,
  truncated: boolean,
): Uint8Array[] {
  const rawArgs = truncated ? tool.args : readMessagesStreamToolArguments(tool);
  return [
    encodeMessagesToolStart(index, tool),
    ...(rawArgs ? [encodeMessagesToolArguments(index, rawArgs)] : []),
    encodeSSE({ type: "content_block_stop", index }, "content_block_stop"),
  ];
}

export function encodeGeminiStreamTool(tool: StreamTool): Uint8Array {
  const args = providerObject(parseProviderJson(tool.args.trim() ? tool.args : "{}"));
  return encodeSSE(
    trackExactChild(
      {
        candidates: [
          {
            index: 0,
            content: {
              role: "model",
              parts: [{ functionCall: { id: tool.id, name: tool.name, args } }],
            },
          },
        ],
      },
      args,
    ),
  );
}

export function encodeStreamComplete(state: StreamEncodeState): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  if (state.target === "chat") {
    chunks.push(encodeChatStreamChunk(state, {}, state.finish));
    if (state.usage && state.includeChatUsage)
      chunks.push(
        encodeSSE({
          id: state.id,
          object: "chat.completion.chunk",
          model: state.model,
          created: state.created,
          choices: [],
          usage: publicUsage(state.usage, "chat"),
        }),
      );
    chunks.push(encodeSSE("[DONE]"));
  } else if (state.target === "messages") {
    chunks.push(
      encodeSSE(
        {
          type: "message_delta",
          delta: {
            stop_reason:
              state.finish === "content_filter"
                ? "refusal"
                : state.finish === "length"
                  ? "max_tokens"
                  : state.tools?.size
                    ? "tool_use"
                    : "end_turn",
            stop_sequence: null,
          },
          usage: publicUsage(state.usage ?? { input_tokens: "0", output_tokens: "0" }, "messages"),
        },
        "message_delta",
      ),
    );
    chunks.push(encodeSSE({ type: "message_stop" }, "message_stop"));
  } else if (state.target === "responses") {
    const parts: Completion["parts"] = [];
    const sortedBlocks = state.openBlocks ? [...state.openBlocks].sort((a, b) => a - b) : [];
    const blockIndicesByOutput: number[] = [];
    let textCursor = 0;
    const totalTextLength = sortedBlocks.reduce((sum, idx) => {
      if (state.tools?.has(idx) || state.reasoningBlocks?.has(idx) || state.refusalBlocks?.has(idx))
        return sum;
      let len = 0;
      for (const _ of state.textBlocks?.get(idx) ?? "") len++;
      return sum + len;
    }, 0);
    for (const index of sortedBlocks) {
      const tool = state.tools?.get(index);
      if (tool) {
        parts.push({ type: "call", id: tool.id, name: tool.name, arguments: tool.args });
        blockIndicesByOutput.push(index);
        const item = responsesToolItem(
          tool.name,
          tool.id,
          tool.args,
          index,
          state.responsesToolBindings,
          ["length", "content_filter"].includes(state.finish) ? "incomplete" : "completed",
        );
        const position = { output_index: index, item_id: item.id };
        if (item.type === "tool_search_call") {
          if (state.bufferResponseTools) {
            chunks.push(
              state.nextEvent("response.output_item.added", {
                output_index: index,
                item: { ...item, arguments: {}, status: "in_progress" },
              }),
            );
          }
          continue;
        }
        const custom = item.type === "custom_tool_call";
        const content = custom ? item.input : item.arguments;
        const event = custom
          ? "response.custom_tool_call_input"
          : "response.function_call_arguments";
        if (state.bufferResponseTools) {
          chunks.push(
            state.nextEvent("response.output_item.added", {
              output_index: index,
              item: responsesToolItem(
                tool.name,
                tool.id,
                tool.args,
                index,
                state.responsesToolBindings,
                "in_progress",
              ),
            }),
          );
        }
        if (content && (state.bufferResponseTools || custom))
          chunks.push(state.nextEvent(`${event}.delta`, { ...position, delta: content }));
        chunks.push(
          state.nextEvent(`${event}.done`, {
            ...position,
            ...(custom ? { input: content } : { name: item.name, arguments: content }),
          }),
        );
      } else if (state.reasoningBlocks?.has(index)) {
        const value = state.reasoningBlocks.get(index) ?? "";
        parts.push({ type: "reasoning", text: value });
        blockIndicesByOutput.push(index);
        chunks.push(
          state.nextEvent("response.reasoning_summary_text.done", {
            output_index: index,
            item_id: `rs_${index}`,
            summary_index: 0,
            text: value,
          }),
        );
        chunks.push(
          state.nextEvent("response.reasoning_summary_part.done", {
            output_index: index,
            item_id: `rs_${index}`,
            summary_index: 0,
            part: { type: "summary_text", text: value },
          }),
        );
      } else {
        const locator = { output_index: index, item_id: `msg_${index}`, content_index: 0 };
        const refusal = state.refusalBlocks?.get(index);
        let part: Record<string, unknown>;
        blockIndicesByOutput.push(index);
        if (refusal !== undefined) {
          parts.push({ type: "refusal", text: refusal });
          part = { type: "refusal", refusal };
          chunks.push(state.nextEvent("response.refusal.done", { ...locator, refusal }));
        } else {
          const value = state.textBlocks?.get(index) ?? "";
          let length = 0;
          for (const _ of value) length++;
          const blockStart = textCursor;
          const blockEnd = blockStart + length;
          textCursor = blockEnd;
          const annotations = [];
          if (state.responseCitations?.length) {
            for (const citation of state.responseCitations) {
              if (citation.end_index > totalTextLength)
                throw new ModelError(
                  502,
                  "invalid_upstream",
                  "URL citation exceeds the associated text",
                );
              if (citation.start_index >= blockStart && citation.end_index <= blockEnd) {
                annotations.push(offsetCitation(citation, -blockStart, blockEnd));
              }
            }
          }
          parts.push({ type: "text", text: value, ...(annotations.length ? { annotations } : {}) });
          part = { type: "output_text", text: value, annotations };
          annotations.forEach((annotation, annotation_index) =>
            chunks.push(
              state.nextEvent("response.output_text.annotation.added", {
                ...locator,
                annotation_index,
                annotation,
              }),
            ),
          );
          chunks.push(state.nextEvent("response.output_text.done", { ...locator, text: value }));
        }
        chunks.push(state.nextEvent("response.content_part.done", { ...locator, part }));
      }
    }
    if (state.responseCitations?.length && !state.textBlocks?.size)
      throw new ModelError(502, "invalid_upstream", "Chat citations require output text");

    const response = encodeResponse(
      { id: state.id, parts, finish: state.finish, usage: state.usage },
      "responses",
      state.model,
      state.created,
      state.responsesToolBindings,
    );
    const output = Array.isArray(response.output) ? response.output : [];
    for (let i = 0; i < output.length; i++)
      chunks.push(
        state.nextEvent("response.output_item.done", {
          output_index: blockIndicesByOutput[i] ?? sortedBlocks[i] ?? i,
          item: output[i],
        }),
      );
    chunks.push(
      state.nextEvent(
        ["length", "content_filter"].includes(state.finish)
          ? "response.incomplete"
          : "response.completed",
        { response },
      ),
    );
  } else {
    chunks.push(
      encodeSSE({
        candidates: [
          {
            index: 0,
            content: { role: "model", parts: [] },
            finishReason:
              state.finish === "content_filter"
                ? "SAFETY"
                : state.finish === "length"
                  ? "MAX_TOKENS"
                  : "STOP",
          },
        ],
        ...(state.usage ? { usageMetadata: publicUsage(state.usage, "gemini") } : {}),
      }),
    );
  }
  return chunks;
}
