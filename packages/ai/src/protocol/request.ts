import { ModelError, object, text } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { decodeSamplingParameters } from "./request-sampling.ts";
import { decodeOutputFormat } from "./request-output-format.ts";
import { bridgeResponsesTools } from "./responses-tools.ts";
import { createOpenAIContentDecoder } from "./request-openai-content.ts";
import {
  decodeGeminiMessages,
  decodeGeminiThinking,
  extractGeminiGenerationConfig,
} from "./request-gemini.ts";
import {
  type DecodeRequestOptions,
  type NormalRequest,
  type ConversionMode,
  type Part,
  type ToolResultBlock,
  messageFieldValidator,
  COMPAT_DROP_TOP_LEVEL,
  requestFields,
  type Message,
} from "./request-policy.ts";
import {
  decodeChatMessages,
  decodeChatReasoning,
  type RequestDecodeContext,
} from "./request-decode-chat.ts";
import { decodeResponsesInput, decodeResponsesReasoning } from "./request-decode-responses.ts";
import { decodeAnthropicMessages, decodeAnthropicThinking } from "./request-decode-messages.ts";
import { decodeRequestTools } from "./request-decode-tools.ts";

export type {
  ConversionMode,
  DecodeRequestOptions,
  EncodeRequestOptions,
  ThinkingDisplay,
  Part,
  Message,
  Tool,
  NormalRequest,
} from "./request-policy.ts";
export { encodeRequest } from "./request-encode.ts";

export function decodeRequest(
  sourceBody: Record<string, unknown>,
  source: Protocol,
  options: DecodeRequestOptions = {},
): NormalRequest {
  const mode: ConversionMode = options.mode ?? "strict";
  let dropped: Set<string> | undefined;
  const recordDrop = (field: string, metricField?: string) => {
    if (!dropped?.has(field)) {
      (dropped ??= new Set()).add(field);
      options.onFieldDropped?.(field, metricField);
    }
  };
  const unsupported = (field: string): never => {
    options.onFieldRejected?.(field);
    throw new ModelError(
      422,
      "conversion_loss",
      `Cross-protocol conversion cannot preserve ${field}`,
    );
  };
  const bridge =
    source === "responses"
      ? bridgeResponsesTools(sourceBody, unsupported, mode, recordDrop)
      : undefined;
  const body = bridge?.body ?? sourceBody;
  const list = (value: unknown): unknown[] => {
    if (!Array.isArray(value)) return unsupported("non-array content");
    return value;
  };
  const onlyKeys = (value: Record<string, unknown>, allowed: readonly string[], path: string) => {
    for (const key of Object.keys(value)) {
      if (!allowed.includes(key)) unsupported(`${path}.${key}`);
    }
  };
  const onlyMessageKeys = messageFieldValidator(mode, recordDrop, unsupported);
  const imageMime = (mime: unknown): string => {
    if (typeof mime !== "string" || !/^image\/(?:png|jpeg|gif|webp)$/.test(mime))
      return unsupported("image media type");
    return mime;
  };
  const imageFromData = (
    data: unknown,
    mime: unknown,
  ): Extract<ToolResultBlock, { type: "image" }> => {
    if (typeof data !== "string" || typeof mime !== "string") return unsupported("image source");
    return { type: "image", url: `data:${imageMime(mime)};base64,${data}`, mime };
  };
  const { openaiMessageParts, toolResultContent } = createOpenAIContentDecoder(
    source,
    mode,
    list,
    onlyKeys,
    recordDrop,
    unsupported,
  );

  for (const key of Object.keys(body)) {
    if (requestFields[source].has(key)) continue;
    if (source === "responses" && key === "client_metadata") {
      recordDrop(key);
      continue;
    }
    if (source === "messages" && key === options.diagnosticField) {
      recordDrop(key);
      continue;
    }
    if (mode === "compat" && COMPAT_DROP_TOP_LEVEL[source].has(key)) {
      recordDrop(key);
      continue;
    }
    unsupported(key);
  }
  if (body.output_config)
    onlyKeys(object(body.output_config), ["format", "effort"], "output_config");
  if (body.text) {
    const textObj = object(body.text);
    onlyKeys(textObj, ["format", ...(mode === "compat" ? ["verbosity"] : [])], "text");
    if (textObj.verbosity !== undefined && textObj.verbosity !== null) {
      if (typeof textObj.verbosity !== "string") unsupported("text.verbosity");
      recordDrop("text.verbosity");
    }
  }
  if (body.stream_options)
    onlyKeys(object(body.stream_options), ["include_usage"], "stream_options");
  if (body.n !== undefined && body.n !== null && body.n !== 1) unsupported("n > 1");
  if (body.store !== undefined && body.store !== null) {
    if (body.store === true) unsupported("stored response continuation");
    if (body.store !== false) unsupported("store");
  }

  const result: NormalRequest = { messages: [], tools: [], stream: body.stream === true };
  if (bridge?.bindings) result.responsesToolBindings = bridge.bindings;
  if (body.prompt_cache_key !== undefined) {
    if (typeof body.prompt_cache_key !== "string" && body.prompt_cache_key !== null)
      unsupported("prompt_cache_key");
    result.promptCacheKey = body.prompt_cache_key as string | null;
  }
  if (body.parallel_tool_calls !== undefined && body.parallel_tool_calls !== null) {
    if (typeof body.parallel_tool_calls !== "boolean") unsupported("parallel_tool_calls");
    result.parallelToolCalls = body.parallel_tool_calls as boolean;
  }

  const calls = new Map<string, string>();
  const answered = new Set<string>();
  const add = (role: unknown, parts: Part[], coalesceMode?: "assistant" | "tool_results") => {
    if (!["user", "assistant", "system", "developer", "model", "tool"].includes(text(role)))
      unsupported("message role");
    const normalized = (
      role === "model" ? "assistant" : role === "tool" ? "user" : role
    ) as Message["role"];
    if (source !== "gemini")
      for (const part of parts) {
        if (part.type === "call") {
          if (!part.id.trim()) unsupported("tool call without ID");
          if (calls.has(part.id)) unsupported("duplicate tool call ID");
          calls.set(part.id, part.name);
          answered.delete(part.id);
        }
        if (part.type === "result") {
          if (!part.id.trim()) unsupported("tool result without call ID");
          const name = calls.get(part.id);
          if (name === undefined && (calls.size || answered.has(part.id)))
            unsupported("tool result without matching call");
          if (name !== undefined) part.name = name;
          calls.delete(part.id);
          answered.add(part.id);
        }
      }
    const last = result.messages.at(-1);
    if (
      coalesceMode === "assistant" &&
      last &&
      last.role === "assistant" &&
      normalized === "assistant"
    ) {
      last.parts.push(...parts);
      return;
    }
    if (
      coalesceMode === "tool_results" &&
      last &&
      last.role === "user" &&
      normalized === "user" &&
      last.parts.length > 0 &&
      last.parts.every((p) => p.type === "result") &&
      parts.every((p) => p.type === "result")
    ) {
      last.parts.push(...parts);
      return;
    }
    result.messages.push({ role: normalized, parts });
  };

  const ctx: RequestDecodeContext = {
    mode,
    recordDrop,
    unsupported,
    list,
    onlyKeys,
    onlyMessageKeys,
    imageFromData,
    openaiMessageParts,
    toolResultContent,
    add,
  };

  if (source === "chat") {
    decodeChatReasoning(body, result, unsupported);
    decodeChatMessages(body, ctx);
  } else if (source === "responses") {
    decodeResponsesReasoning(body, result, ctx);
    decodeResponsesInput(body, ctx);
  } else if (source === "messages") {
    decodeAnthropicThinking(body, result, options, ctx);
    decodeAnthropicMessages(body, ctx);
  } else {
    decodeGeminiMessages(body, {
      mode,
      recordDrop,
      unsupported,
      list,
      onlyKeys,
      onlyMessageKeys,
      imageMime,
      imageFromData,
      add,
    });
  }

  const config =
    source === "gemini" ? extractGeminiGenerationConfig(body, mode, recordDrop, unsupported) : body;
  if (source === "gemini") {
    const thinking = decodeGeminiThinking(config, unsupported, onlyKeys);
    if (thinking !== undefined) {
      result.geminiThinking = thinking;
      if (thinking.includeThoughts === false) result.thinkingDisplay = "omitted";
    }
  }
  if (
    source === "chat" &&
    config.max_tokens !== undefined &&
    config.max_tokens !== null &&
    config.max_completion_tokens !== undefined &&
    config.max_completion_tokens !== null
  ) {
    unsupported("conflicting output token limits");
  }
  const max =
    config.maxOutputTokens ??
    config.max_completion_tokens ??
    config.max_tokens ??
    config.max_output_tokens;
  if (max !== undefined && max !== null) {
    if (!Number.isSafeInteger(max) || Number(max) <= 0) unsupported("output token limit");
    result.maxTokens = Number(max);
  }
  decodeSamplingParameters(config, result, unsupported, list);
  decodeRequestTools(body, source, result, ctx);
  const outputFormat = decodeOutputFormat(body, source, config, unsupported, onlyKeys);
  if (outputFormat) result.outputFormat = outputFormat;
  if (dropped) result.droppedFields = [...dropped];
  return result;
}
