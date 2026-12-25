import { object, text } from "../values/errors.ts";
import { stringifyExact } from "./json.ts";
import { createOpenAIContentDecoder } from "./request-openai-content.ts";
import {
  messageEnvelopeFields,
  type ConversionMode,
  type NormalRequest,
  type Part,
  type ToolResultBlock,
} from "./request-policy.ts";
import { openAITextHistoryMetadata, validateTextHistoryMetadata } from "./request-text-history.ts";

export const jsonArguments = (value: unknown): string =>
  typeof value === "string" ? value : stringifyExact(value ?? {});

type OpenAIContentDecoder = ReturnType<typeof createOpenAIContentDecoder>;

export type RequestDecodeContext = {
  mode: ConversionMode;
  recordDrop: (field: string, metricField?: string) => void;
  unsupported: (field: string) => never;
  list: (value: unknown) => unknown[];
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void;
  onlyMessageKeys: (
    value: Record<string, unknown>,
    allowed: readonly string[],
    path: string,
  ) => void;
  imageFromData: (data: unknown, mime: unknown) => Extract<ToolResultBlock, { type: "image" }>;
  openaiMessageParts: OpenAIContentDecoder["openaiMessageParts"];
  toolResultContent: OpenAIContentDecoder["toolResultContent"];
  add: (role: unknown, parts: Part[], coalesceMode?: "assistant" | "tool_results") => void;
};

export function decodeChatReasoning(
  body: Record<string, unknown>,
  result: NormalRequest,
  unsupported: (field: string) => never,
): void {
  if (body.reasoning_effort !== undefined && body.reasoning_effort !== null) {
    if (typeof body.reasoning_effort !== "string" || body.reasoning_effort.trim().length === 0) {
      unsupported("reasoning_effort");
    }
    result.reasoningEffort = body.reasoning_effort as string;
    result.reasoningEffortField = "reasoning_effort";
  }
}

export function decodeChatMessages(body: Record<string, unknown>, ctx: RequestDecodeContext): void {
  const {
    mode,
    recordDrop,
    unsupported,
    list,
    onlyKeys,
    onlyMessageKeys,
    openaiMessageParts,
    toolResultContent,
    add,
  } = ctx;
  for (const entry of list(body.messages)) {
    const message = object(entry);
    onlyMessageKeys(message, messageEnvelopeFields("chat", message)!, "message");
    if (message.role === "assistant") {
      validateTextHistoryMetadata(
        message,
        openAITextHistoryMetadata,
        "message",
        mode,
        recordDrop,
        unsupported,
      );
    }
    if (message.name && message.role !== "tool") unsupported("message.name");
    const parts: Part[] = [];
    const reasoningRaw = message.reasoning_content;
    if (reasoningRaw !== undefined && reasoningRaw !== null) {
      if (typeof reasoningRaw !== "string") unsupported("message.reasoning_content");
      if ((reasoningRaw as string).length > 0) {
        parts.push({ type: "reasoning", text: reasoningRaw as string });
      }
    }
    if (message.role === "tool") {
      parts.push({
        type: "result",
        id: text(message.tool_call_id),
        name: text(message.name),
        ...toolResultContent(message.content ?? ""),
      });
    } else {
      parts.push(...openaiMessageParts(message.content, message.role));
      const refusal = message.refusal;
      if (refusal !== undefined && refusal !== null) {
        if (typeof refusal !== "string") unsupported("message.refusal");
        else if (refusal) parts.push({ type: "refusal", text: refusal });
      }
    }
    if (message.tool_calls)
      for (const raw of list(message.tool_calls)) {
        const call = object(raw);
        const fn = object(call.function);
        onlyKeys(call, ["id", "type", "function"], "tool_call");
        onlyKeys(fn, ["name", "arguments"], "tool_call.function");
        if (call.type !== "function") unsupported("non-function tool");
        parts.push({
          type: "call",
          id: text(call.id),
          name: text(fn.name),
          arguments: jsonArguments(fn.arguments),
        });
      }
    add(message.role, parts, message.role === "tool" ? "tool_results" : undefined);
  }
}
