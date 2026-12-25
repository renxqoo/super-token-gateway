import { isPlainObject } from "./values/errors.ts";
import { hasInlineMessageFields } from "./message-input.ts";
import { requestFields } from "./protocol/request-policy.ts";
import type { TextInputControls } from "./provider/config.ts";
import {
  countGeminiImage,
  countMessageImage,
  hasOnlyFields,
  isTextBlock,
  type InlineImages,
} from "./input-estimate-media.ts";

const textMessagesTopFields = new Set([
  ...requestFields.messages,
  "metadata",
  "service_tier",
  "speed",
  "inference_geo",
  "cache_control",
]);

const textAnthropicThinkingBlockFields = new Set(["type", "thinking", "signature"]);
const textAnthropicToolUseFields = new Set(["type", "id", "name", "input", "cache_control"]);
const textAnthropicToolResultFields = new Set([
  "type",
  "tool_use_id",
  "content",
  "is_error",
  "cache_control",
]);

export function messagesOverhead(
  payload: Record<string, unknown>,
  _controls?: TextInputControls,
  images?: InlineImages,
): number | undefined {
  if (!Array.isArray(payload.messages) || !hasOnlyFields(payload, textMessagesTopFields)) {
    return undefined;
  }
  const system = payload.system;
  if (system !== undefined && typeof system !== "string") {
    if (!Array.isArray(system)) return undefined;
    for (let i = 0; i < system.length; i++) {
      if (!isTextBlock(system[i])) return undefined;
    }
  }
  const tools = payload.tools;
  let toolsLen = 0;
  if (tools !== undefined) {
    if (!Array.isArray(tools)) return undefined;
    toolsLen = tools.length;
    for (let i = 0; i < toolsLen; i++) {
      const tool = tools[i];
      if (!isPlainObject(tool)) return undefined;
      if (tool.type !== undefined && tool.type !== "custom") return undefined;
      if (typeof tool.name !== "string") return undefined;
    }
  }
  const messages = payload.messages;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (
      !isPlainObject(message) ||
      !hasInlineMessageFields("messages", message) ||
      typeof message.role !== "string"
    ) {
      return undefined;
    }
    const content = message.content;
    if (typeof content === "string") continue;
    if (!Array.isArray(content)) return undefined;
    for (let j = 0; j < content.length; j++) {
      const block = content[j];
      if (!isPlainObject(block) || typeof block.type !== "string") return undefined;
      if (block.type === "text") {
        if (!isTextBlock(block)) return undefined;
      } else if (block.type === "image" && message.role === "user") {
        if (!countMessageImage(images, block)) return undefined;
      } else if (block.type === "thinking") {
        if (
          !hasOnlyFields(block, textAnthropicThinkingBlockFields) ||
          typeof block.thinking !== "string" ||
          (block.signature !== undefined && typeof block.signature !== "string")
        ) {
          return undefined;
        }
      } else if (block.type === "tool_use") {
        if (
          !hasOnlyFields(block, textAnthropicToolUseFields) ||
          typeof block.id !== "string" ||
          typeof block.name !== "string" ||
          (block.cache_control !== undefined && !isPlainObject(block.cache_control))
        ) {
          return undefined;
        }
      } else if (block.type === "tool_result") {
        if (
          !hasOnlyFields(block, textAnthropicToolResultFields) ||
          typeof block.tool_use_id !== "string" ||
          (block.is_error !== undefined && typeof block.is_error !== "boolean") ||
          (block.cache_control !== undefined && !isPlainObject(block.cache_control))
        ) {
          return undefined;
        }
        const toolContent = block.content;
        if (toolContent === undefined || typeof toolContent === "string") continue;
        if (!Array.isArray(toolContent)) return undefined;
        for (let k = 0; k < toolContent.length; k++) {
          if (!isTextBlock(toolContent[k]) && !countMessageImage(images, toolContent[k]))
            return undefined;
        }
      } else {
        return undefined;
      }
    }
  }
  const promptOverhead =
    (toolsLen > 0 ? 1024 : 0) +
    (payload.thinking !== undefined ? 256 : 0) +
    (payload.output_config !== undefined ? 512 : 0);
  return 128 + 32 * (messages.length + toolsLen) + promptOverhead;
}

const textGeminiTopFields = new Set([...requestFields.gemini, "safetySettings", "safety_settings"]);
const textGeminiPartFields = new Set([
  "text",
  "thought",
  "thoughtSignature",
  "thought_signature",
  "functionCall",
  "function_call",
  "functionResponse",
  "function_response",
]);

const textGeminiFunctionCallFields = new Set(["id", "name", "args"]);
const textGeminiFunctionResponseFields = new Set(["id", "name", "response"]);

function isGeminiTextOnlyPart(rawPart: unknown): boolean {
  if (!isPlainObject(rawPart) || !hasOnlyFields(rawPart, textGeminiPartFields)) return false;
  if (rawPart.text !== undefined && typeof rawPart.text !== "string") return false;
  if (rawPart.thought !== undefined && typeof rawPart.thought !== "boolean") return false;
  if (rawPart.thoughtSignature !== undefined && typeof rawPart.thoughtSignature !== "string") {
    return false;
  }
  if (rawPart.thought_signature !== undefined && typeof rawPart.thought_signature !== "string") {
    return false;
  }
  if (rawPart.functionCall !== undefined && rawPart.function_call !== undefined) return false;
  if (rawPart.functionResponse !== undefined && rawPart.function_response !== undefined) {
    return false;
  }
  for (const fc of [rawPart.functionCall, rawPart.function_call]) {
    if (
      fc !== undefined &&
      (!isPlainObject(fc) || !hasOnlyFields(fc, textGeminiFunctionCallFields))
    ) {
      return false;
    }
  }
  for (const fr of [rawPart.functionResponse, rawPart.function_response]) {
    if (
      fr !== undefined &&
      (!isPlainObject(fr) || !hasOnlyFields(fr, textGeminiFunctionResponseFields))
    ) {
      return false;
    }
  }
  return (
    rawPart.text !== undefined ||
    rawPart.functionCall !== undefined ||
    rawPart.function_call !== undefined ||
    rawPart.functionResponse !== undefined ||
    rawPart.function_response !== undefined
  );
}

export function geminiOverhead(
  payload: Record<string, unknown>,
  _controls?: TextInputControls,
  images?: InlineImages,
): number | undefined {
  if (!Array.isArray(payload.contents) || !hasOnlyFields(payload, textGeminiTopFields)) {
    return undefined;
  }
  if (
    payload.generationConfig !== undefined &&
    payload.generationConfig !== null &&
    payload.generation_config !== undefined &&
    payload.generation_config !== null
  ) {
    return undefined;
  }
  if (
    payload.systemInstruction !== undefined &&
    payload.systemInstruction !== null &&
    payload.system_instruction !== undefined &&
    payload.system_instruction !== null
  ) {
    return undefined;
  }
  let hasStructuredSchema = false;
  for (const cfgRaw of [payload.generationConfig, payload.generation_config]) {
    if (cfgRaw === undefined || cfgRaw === null) continue;
    if (!isPlainObject(cfgRaw)) return undefined;
    if (cfgRaw.candidateCount !== undefined && cfgRaw.candidateCount !== 1) return undefined;
    if (cfgRaw.candidate_count !== undefined && cfgRaw.candidate_count !== 1) return undefined;
    if (
      cfgRaw.responseSchema !== undefined ||
      cfgRaw.response_schema !== undefined ||
      cfgRaw.responseJsonSchema !== undefined ||
      cfgRaw.response_json_schema !== undefined ||
      cfgRaw.responseFormat !== undefined ||
      cfgRaw.response_format !== undefined
    ) {
      hasStructuredSchema = true;
    }
  }
  for (const sysRaw of [payload.systemInstruction, payload.system_instruction]) {
    if (sysRaw === undefined || sysRaw === null) continue;
    if (!isPlainObject(sysRaw) || !hasInlineMessageFields("gemini", sysRaw)) return undefined;
    if (!Array.isArray(sysRaw.parts)) return undefined;
    for (let i = 0; i < sysRaw.parts.length; i++) {
      const part = sysRaw.parts[i];
      if (!isPlainObject(part) || typeof part.text !== "string") return undefined;
      for (const key in part) {
        if (key !== "text") return undefined;
      }
    }
  }
  const tools = payload.tools;
  let toolsLen = 0;
  if (tools !== undefined) {
    if (!Array.isArray(tools)) return undefined;
    for (let i = 0; i < tools.length; i++) {
      const tool = tools[i];
      if (!isPlainObject(tool)) return undefined;
      for (const key in tool) {
        if (key !== "functionDeclarations" && key !== "function_declarations") return undefined;
      }
      if (tool.functionDeclarations !== undefined && tool.function_declarations !== undefined) {
        return undefined;
      }
      const decls = tool.functionDeclarations ?? tool.function_declarations;
      if (!Array.isArray(decls)) return undefined;
      toolsLen += decls.length;
    }
  }
  const contents = payload.contents;
  for (let i = 0; i < contents.length; i++) {
    const content = contents[i];
    if (!isPlainObject(content) || !hasInlineMessageFields("gemini", content)) {
      return undefined;
    }
    if (!Array.isArray(content.parts)) return undefined;
    for (let j = 0; j < content.parts.length; j++) {
      if (!isGeminiTextOnlyPart(content.parts[j]) && !countGeminiImage(images, content.parts[j]))
        return undefined;
    }
  }
  return (
    128 +
    32 * (contents.length + toolsLen) +
    (toolsLen > 0 ? 512 : 0) +
    (hasStructuredSchema ? 256 : 0)
  );
}
