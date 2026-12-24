import { optionalObject } from "../values/errors.ts";
import { isConversationalOperation, type Operation, type Protocol } from "../values/vocabulary.ts";
import { stringifyExact } from "./json.ts";
import { geminiAudioFormat, inlineAudioTokenEstimate } from "./request-audio.ts";
import { isMessageExtension, messageEnvelopeFields } from "./request-policy.ts";
import { openAITextHistoryMetadata, textPartHistoryMetadata } from "./request-text-history.ts";
import { isResponsesToolResult } from "./responses-tools.ts";
function textCharacters(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  let characters = 0;
  for (const _ of value) characters++;
  return characters;
}

function sumCharacters(
  values: unknown,
  measure: (value: unknown) => number | undefined,
): number | undefined {
  if (!Array.isArray(values)) return undefined;
  let total = 0;
  for (const value of values) {
    const characters = measure(value);
    if (characters === undefined) return undefined;
    total += characters;
  }
  return total;
}

function contentCharacters(value: unknown): number | undefined {
  if (typeof value === "string") return textCharacters(value);
  return sumCharacters(value, (entry) => {
    if (typeof entry === "string") return textCharacters(entry);
    const part = optionalObject(entry);
    switch (part.type) {
      case "text":
      case "input_text":
      case "output_text":
        return textCharacters(part.text);
      case "refusal":
        return textCharacters(part.refusal);
      case "tool_result":
      case "search_result":
        return contentCharacters(part.content ?? "");
      case "image":
      case "image_url":
      case "input_image":
      case "input_audio":
      case "input_file":
      case "file":
      case "document":
      case "tool_use":
      case "thinking":
      case "redacted_thinking":
        return 0;
      default:
        return undefined;
    }
  });
}

function geminiCharacters(value: unknown): number | undefined {
  return sumCharacters(optionalObject(value).parts, (entry) => {
    const part = optionalObject(entry);
    if (typeof part.text === "string") return textCharacters(part.text);
    if (
      part.inlineData ||
      part.inline_data ||
      part.fileData ||
      part.file_data ||
      part.functionCall ||
      part.function_call ||
      part.functionResponse ||
      part.function_response
    )
      return 0;
    return undefined;
  });
}

export function requestCharacters(
  operation: Operation,
  body: Record<string, unknown>,
): number | undefined {
  switch (operation) {
    case "chat":
    case "messages": {
      const system = operation === "messages" ? contentCharacters(body.system ?? "") : 0;
      const messages = sumCharacters(body.messages, (value) => {
        const message = optionalObject(value);
        if (typeof message.role !== "string") return undefined;
        const content = contentCharacters(message.content ?? "");
        if (content === undefined || operation !== "chat" || message.role !== "assistant")
          return content;
        const refusal = textCharacters(message.refusal ?? "");
        return refusal === undefined ? undefined : content + refusal;
      });
      return system === undefined || messages === undefined ? undefined : system + messages;
    }
    case "responses": {
      const instructions = textCharacters(body.instructions ?? "");
      const rawInput = body.input ?? "";
      const input =
        textCharacters(rawInput) ??
        sumCharacters(rawInput, (entry) => {
          const item = optionalObject(entry);
          if (isResponsesToolResult(item.type)) return contentCharacters(item.output);
          if (["function_call", "item_reference", "reasoning"].includes(String(item.type)))
            return 0;
          return contentCharacters(item.content);
        });
      return instructions === undefined || input === undefined ? undefined : instructions + input;
    }
    case "gemini": {
      if (Object.hasOwn(body, "systemInstruction") && Object.hasOwn(body, "system_instruction"))
        return undefined;
      const instruction = body.systemInstruction ?? body.system_instruction;
      const system = instruction === undefined ? 0 : geminiCharacters(instruction);
      const contents = sumCharacters(body.contents, geminiCharacters);
      return system === undefined || contents === undefined ? undefined : system + contents;
    }
    case "completions":
    case "images":
    case "image_edits":
    case "videos":
      return textCharacters(body.prompt) ?? sumCharacters(body.prompt, textCharacters);
    case "music":
      return textCharacters(body.prompt) ?? textCharacters(body.lyrics);
    case "speech":
      return (
        textCharacters(body.input) ??
        textCharacters(body.text) ??
        sumCharacters(body.input, textCharacters)
      );
    case "embeddings":
      return textCharacters(body.input) ?? sumCharacters(body.input, textCharacters);
    case "moderations":
      return contentCharacters(body.input);
    case "transcription":
    case "translation":
      return textCharacters(body.prompt ?? "");
    case "rerank": {
      const query = textCharacters(body.query ?? "");
      const docs = sumCharacters(body.documents, (entry) => {
        if (typeof entry === "string") return textCharacters(entry);
        const obj = optionalObject(entry);
        return textCharacters(obj.text ?? "");
      });
      return query === undefined || docs === undefined ? undefined : query + docs;
    }
    default:
      return undefined;
  }
}

function estimateTextTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.ceil(cjk * 1.5 + other / 4);
}

function collectTokenUnits(value: unknown): number {
  if (typeof value === "string") return estimateTextTokens(value);
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) total += collectTokenUnits(item);
    return total;
  }
  let total = 0;
  for (const child of Object.values(optionalObject(value))) total += collectTokenUnits(child);
  return total;
}

function geminiPartTokenUnits(entry: unknown): number {
  const part = optionalObject(entry);
  const call = part.functionCall ?? part.function_call;
  const response = part.functionResponse ?? part.function_response;
  if (!call && !response) return collectTokenUnits(entry);
  let total = 0;
  for (const child of Object.values(part)) {
    if (child !== call && child !== response) {
      total += collectTokenUnits(child);
      continue;
    }
    const payload = child === call ? "args" : "response";
    for (const [key, value] of Object.entries(optionalObject(child))) {
      total +=
        key === payload && value !== null && value !== undefined
          ? estimateTextTokens(stringifyExact(value))
          : collectTokenUnits(value);
    }
  }
  return total;
}

function attachmentDataTokenUnits(value: unknown): number {
  let total = 0;
  for (const [key, child] of Object.entries(optionalObject(value))) {
    total +=
      key === "data" && typeof child === "string" && child.length > 256
        ? 256
        : collectTokenUnits(child);
  }
  return total;
}

export type RequestInputTokenEstimate = {
  visibleTokens: number;
  mediaEstimateTokens: number;
  tokenizerInputTokens?: number;
  providerInputTokens?: number;
};

export function estimatedTotalInputTokens(estimate: RequestInputTokenEstimate): number {
  const { visibleTokens, mediaEstimateTokens, providerInputTokens } = estimate;
  const known =
    (mediaEstimateTokens > 0 ? Math.max(1, visibleTokens) : visibleTokens) + mediaEstimateTokens;
  return Math.max(known, providerInputTokens ?? 0);
}

function contentTokenUnits(
  value: unknown,
  protocol: Protocol,
  media: { tokens: number },
  omitMessageExtensions = false,
): number {
  if (!Array.isArray(value)) return collectTokenUnits(value);
  let total = 0;
  for (const entry of value) {
    const part = optionalObject(entry);
    if (protocol === "gemini") {
      const inlineData = part.inlineData ?? part.inline_data;
      if (inlineData || part.fileData || part.file_data) {
        const inline = optionalObject(inlineData);
        const mime = inline.mimeType ?? inline.mime_type;
        const format = typeof mime === "string" ? geminiAudioFormat(mime) : undefined;
        media.tokens += format ? inlineAudioTokenEstimate(format, inline.data) : 256;
      } else total += geminiPartTokenUnits(entry);
      continue;
    }
    if (part.type === "image" || part.type === "image_url" || part.type === "input_image") {
      media.tokens += 256;
      continue;
    }
    if (typeof entry === "string") {
      total += collectTokenUnits(entry);
      continue;
    }
    const omitTextHistory = omitMessageExtensions
      ? textPartHistoryMetadata(protocol, part.type)
      : [];
    for (const [key, child] of Object.entries(part)) {
      if (key === "type") continue;
      if (omitTextHistory.includes(key)) continue;
      if (
        protocol === "messages" &&
        key === "content" &&
        (part.type === "tool_result" || part.type === "search_result")
      ) {
        total += contentTokenUnits(child, protocol, media, omitMessageExtensions);
      } else if (
        protocol === "messages" &&
        (part.type === "tool_use" || part.type === "server_tool_use") &&
        key === "input" &&
        child !== null &&
        child !== undefined
      ) {
        total += estimateTextTokens(stringifyExact(child));
      } else if (part.type === "input_audio" && key === "input_audio") {
        const audio = optionalObject(child);
        media.tokens += inlineAudioTokenEstimate(
          typeof audio.format === "string" ? audio.format : "",
          audio.data,
        );
      } else if (part.type === "document" && key === "source") {
        media.tokens += attachmentDataTokenUnits(child);
      } else if (
        (part.type === "file" && key === "file" && optionalObject(child).file_data) ||
        (part.type === "input_file" &&
          (key === "file_data" || key === "file_url" || key === "file_id"))
      ) {
        media.tokens += 256;
      } else {
        total += collectTokenUnits(child);
      }
    }
  }
  return total;
}

function turnTokenUnits(
  value: unknown,
  protocol: Protocol,
  media: { tokens: number },
  omitMessageExtensions = false,
): number {
  if (typeof value === "string" || Array.isArray(value)) return collectTokenUnits(value);
  const turn = optionalObject(value);
  const envelope = omitMessageExtensions ? messageEnvelopeFields(protocol, turn) : undefined;
  let total = 0;
  for (const [key, child] of Object.entries(turn)) {
    if (key === "role" || key === "type" || key === "id") continue;
    if (envelope && isMessageExtension(key, envelope)) continue;
    if (
      envelope &&
      protocol === "chat" &&
      turn.role === "assistant" &&
      openAITextHistoryMetadata.some((field) => field === key)
    )
      continue;
    if (
      (protocol === "gemini" ? key === "parts" : key === "content") ||
      (protocol === "responses" && isResponsesToolResult(turn.type) && key === "output")
    )
      total += contentTokenUnits(child, protocol, media, omitMessageExtensions);
    else total += collectTokenUnits(child);
  }
  return total;
}

function requestTurnTokenUnits(
  turns: unknown,
  protocol: Protocol,
  media: { tokens: number },
  omitMessageExtensions: boolean,
): number {
  if (!Array.isArray(turns)) return collectTokenUnits(turns);
  let total = 0;
  for (const turn of turns) total += turnTokenUnits(turn, protocol, media, omitMessageExtensions);
  return total;
}

function structuredOutputTokens(operation: Operation, body: Record<string, unknown>): number {
  if (operation === "chat" || operation === "responses") {
    const format =
      operation === "chat"
        ? optionalObject(optionalObject(body.response_format).json_schema)
        : optionalObject(optionalObject(body.text).format);
    if (format.schema === undefined || format.schema === null) return 0;
    return (
      estimateTextTokens(stringifyExact(format.schema)) +
      collectTokenUnits(format.name) +
      collectTokenUnits(format.description)
    );
  }
  let schema: unknown;
  if (operation === "messages")
    schema = optionalObject(optionalObject(body.output_config).format).schema;
  if (operation === "gemini") {
    const config = optionalObject(body.generationConfig ?? body.generation_config);
    const format = optionalObject(config.responseFormat ?? config.response_format);
    schema =
      optionalObject(format.text).schema ??
      config.responseJsonSchema ??
      config.response_json_schema ??
      config.responseSchema ??
      config.response_schema;
  }
  return schema === undefined || schema === null ? 0 : estimateTextTokens(stringifyExact(schema));
}

function countConversationMessages(operation: Operation, body: Record<string, unknown>): number {
  if (operation === "chat") {
    return Array.isArray(body.messages) ? body.messages.length : 0;
  }
  if (operation === "messages") {
    const base = Array.isArray(body.messages) ? body.messages.length : 0;
    const hasSystem =
      (typeof body.system === "string" && body.system.length > 0) ||
      (Array.isArray(body.system) && body.system.length > 0);
    return base + (hasSystem ? 1 : 0);
  }
  if (operation === "responses") {
    const base = Array.isArray(body.input)
      ? body.input.length
      : typeof body.input === "string" && body.input.length > 0
        ? 1
        : 0;
    const hasInstructions = typeof body.instructions === "string" && body.instructions.length > 0;
    return base + (hasInstructions ? 1 : 0);
  }
  if (operation === "gemini") {
    const base = Array.isArray(body.contents) ? body.contents.length : 0;
    const sys = body.systemInstruction ?? body.system_instruction;
    const sysParts = optionalObject(sys).parts;
    const hasSystem = Array.isArray(sysParts) && sysParts.length > 0;
    return base + (hasSystem ? 1 : 0);
  }
  return 0;
}

export function measureRequestInputTokens(
  operation: Operation,
  body: Record<string, unknown>,
  omitMessageExtensions = false,
): RequestInputTokenEstimate {
  let total = 0;
  const media = { tokens: 0 };
  if (operation === "chat" || operation === "messages") {
    total += contentTokenUnits(body.system, operation, media);
    total += requestTurnTokenUnits(body.messages, operation, media, omitMessageExtensions);
  } else if (operation === "responses") {
    total += collectTokenUnits(body.instructions);
    total += requestTurnTokenUnits(body.input, operation, media, omitMessageExtensions);
  } else if (operation === "gemini") {
    total += turnTokenUnits(body.systemInstruction ?? body.system_instruction, operation, media);
    total += requestTurnTokenUnits(body.contents, operation, media, omitMessageExtensions);
  } else {
    const chars = requestCharacters(operation, body) ?? 0;
    total = Math.ceil(chars / 4);
  }
  if (isConversationalOperation(operation)) {
    const messageCount = countConversationMessages(operation, body);
    if (messageCount > 0) total += messageCount * 4 + 3;
  }
  if (isConversationalOperation(operation) && Array.isArray(body.tools) && body.tools.length > 0) {
    total += estimateTextTokens(stringifyExact(body.tools));
  }
  if (operation === "chat" && Array.isArray(body.functions) && body.functions.length > 0)
    total += estimateTextTokens(stringifyExact(body.functions));
  total += structuredOutputTokens(operation, body);
  return { visibleTokens: total, mediaEstimateTokens: media.tokens };
}

export function estimateTokensFromChars(chars: number): number {
  return Math.max(1, Math.ceil(chars / 4));
}

export function estimateRequestTokens(
  operation: Operation,
  body: Record<string, unknown>,
  omitMessageExtensions = false,
): number {
  const { visibleTokens, mediaEstimateTokens } = measureRequestInputTokens(
    operation,
    body,
    omitMessageExtensions,
  );
  return Math.max(1, visibleTokens) + mediaEstimateTokens;
}

export function encodeTokenCount(
  protocol: "messages" | "responses" | "gemini",
  tokens: number,
): Record<string, unknown> {
  if (protocol === "gemini") return { totalTokens: tokens };
  if (protocol === "responses") return { object: "response.input_tokens", input_tokens: tokens };
  return { input_tokens: tokens };
}
