import { optionalObject } from "../values/errors.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";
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
          if (item.type === "function_call_output") return contentCharacters(item.output);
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

function contentTokenUnits(value: unknown, protocol: Protocol): number {
  if (!Array.isArray(value)) return collectTokenUnits(value);
  let total = 0;
  for (const entry of value) {
    const part = optionalObject(entry);
    if (protocol === "gemini") {
      total +=
        part.inlineData || part.inline_data || part.fileData || part.file_data
          ? 256
          : collectTokenUnits(entry);
      continue;
    }
    if (part.type === "image" || part.type === "image_url" || part.type === "input_image") {
      total += 256;
      continue;
    }
    if (typeof entry === "string") {
      total += collectTokenUnits(entry);
      continue;
    }
    for (const [key, child] of Object.entries(part)) {
      if (
        protocol === "messages" &&
        key === "content" &&
        (part.type === "tool_result" || part.type === "search_result")
      ) {
        total += contentTokenUnits(child, protocol);
      } else if (
        (part.type === "input_audio" && key === "input_audio") ||
        (part.type === "document" && key === "source")
      ) {
        total += attachmentDataTokenUnits(child);
      } else if (part.type === "file" && key === "file" && optionalObject(child).file_data) {
        total += 256;
      } else {
        total += collectTokenUnits(child);
      }
    }
  }
  return total;
}

function turnTokenUnits(value: unknown, protocol: Protocol): number {
  if (typeof value === "string" || Array.isArray(value)) return collectTokenUnits(value);
  const turn = optionalObject(value);
  let total = 0;
  for (const [key, child] of Object.entries(turn)) {
    if (
      (protocol === "gemini" ? key === "parts" : key === "content") ||
      (protocol === "responses" && turn.type === "function_call_output" && key === "output")
    )
      total += contentTokenUnits(child, protocol);
    else total += collectTokenUnits(child);
  }
  return total;
}

function requestTurnTokenUnits(turns: unknown, protocol: Protocol): number {
  if (!Array.isArray(turns)) return collectTokenUnits(turns);
  let total = 0;
  for (const turn of turns) total += turnTokenUnits(turn, protocol);
  return total;
}

export function estimateRequestTokens(operation: Operation, body: Record<string, unknown>): number {
  let total = 0;
  if (operation === "chat" || operation === "messages") {
    total += contentTokenUnits(body.system, operation);
    total += requestTurnTokenUnits(body.messages, operation);
    if (Array.isArray(body.tools)) total += collectTokenUnits(body.tools);
  } else if (operation === "responses") {
    total += collectTokenUnits(body.instructions);
    total += requestTurnTokenUnits(body.input, operation);
    if (Array.isArray(body.tools)) total += collectTokenUnits(body.tools);
  } else if (operation === "gemini") {
    total += turnTokenUnits(body.systemInstruction ?? body.system_instruction, operation);
    total += requestTurnTokenUnits(body.contents, operation);
    if (Array.isArray(body.tools)) total += collectTokenUnits(body.tools);
  } else {
    const chars = requestCharacters(operation, body) ?? 0;
    total = Math.ceil(chars / 4);
  }
  return Math.max(1, total);
}

export function encodeTokenCount(
  protocol: "messages" | "responses" | "gemini",
  tokens: number,
): Record<string, unknown> {
  if (protocol === "gemini") return { totalTokens: tokens };
  if (protocol === "responses") return { object: "response.input_tokens", input_tokens: tokens };
  return { input_tokens: tokens };
}
