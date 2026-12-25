import { isPlainObject, optionalObject } from "./values/errors.ts";
import type { Protocol } from "./values/vocabulary.ts";
import { numberLiteral, stringifyExact } from "./protocol/json.ts";
import { isResponsesNamespace } from "./protocol/responses-tools.ts";
import { hasInlineMessageFields } from "./message-input.ts";
import { requestFields } from "./protocol/request-policy.ts";
import type { TextInputControls } from "./provider/config.ts";
import {
  chatCacheControls,
  countImageUrl,
  hasOnlyFields,
  imagePartFields,
  imageUrlFields,
  isStringMetadata,
  isTextBlock,
  matchesTextInputControl,
  responseImageFields,
  type InlineImages,
} from "./input-estimate-media.ts";
import { geminiOverhead, messagesOverhead } from "./input-estimate-text.ts";

const textChatFields = new Set([
  ...requestFields.chat,
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "user",
]);

const textResponsesFields = new Set([
  ...requestFields.responses,
  "stop",
  "truncation",
  "metadata",
  "client_metadata",
  "user",
  "service_tier",
  "include",
]);

const textResponsesNamespaceFields = new Set(["type", "name", "description", "tools"]);
const textResponsesMemberFields = new Set([
  "type",
  "name",
  "description",
  "parameters",
  "strict",
  "defer_loading",
]);
const textResponsesFunctionCallFields = new Set([
  "type",
  "id",
  "call_id",
  "name",
  "namespace",
  "arguments",
  "status",
]);
const textResponsesFunctionOutputFields = new Set(["type", "id", "call_id", "output", "status"]);
const functionFields = new Set(["name", "description", "parameters"]);

function hasClientFunctions(payload: Record<string, unknown>): boolean {
  const { functions, function_call: choice } = payload;
  return (
    payload.tools === undefined &&
    payload.tool_choice === undefined &&
    Array.isArray(functions) &&
    functions.length > 0 &&
    functions.every(
      (fn) =>
        isPlainObject(fn) &&
        hasOnlyFields(fn, functionFields) &&
        typeof fn.name === "string" &&
        fn.name.length > 0 &&
        (fn.description === undefined || typeof fn.description === "string") &&
        (fn.parameters === undefined || isPlainObject(fn.parameters)),
    ) &&
    (choice === undefined ||
      choice === "auto" ||
      choice === "none" ||
      (isPlainObject(choice) &&
        Object.keys(choice).length === 1 &&
        typeof choice.name === "string" &&
        functions.some((fn) => fn.name === choice.name)))
  );
}

function chatOverhead(
  payload: Record<string, unknown>,
  controls?: TextInputControls,
  images?: InlineImages,
): number | "provider_template" | undefined {
  if (!Array.isArray(payload.messages) || (payload.n !== undefined && payload.n !== 1)) {
    return undefined;
  }
  if (
    (payload.store !== undefined && payload.store !== null && payload.store !== false) ||
    (payload.prompt_cache_key !== undefined &&
      payload.prompt_cache_key !== null &&
      typeof payload.prompt_cache_key !== "string")
  )
    return undefined;
  if (payload.web_search_options !== undefined) return undefined;
  const needsTemplate = payload.functions !== undefined || payload.function_call !== undefined;
  if (needsTemplate && !hasClientFunctions(payload)) return undefined;
  for (const key of Object.keys(payload)) {
    if (textChatFields.has(key)) continue;
    if (needsTemplate && (key === "functions" || key === "function_call")) continue;
    const control = controls && Object.hasOwn(controls, key) ? controls[key] : undefined;
    if (key === "metadata" && control === undefined && isStringMetadata(payload.metadata)) continue;
    if (
      control === undefined ||
      numberLiteral(payload, key) !== undefined ||
      !matchesTextInputControl(payload[key], control)
    )
      return undefined;
  }
  const tools = payload.tools;
  let toolsLen = 0;
  if (tools !== undefined) {
    if (!Array.isArray(tools)) return undefined;
    toolsLen = tools.length;
    for (let i = 0; i < toolsLen; i++) {
      if (optionalObject(tools[i]).type !== "function") return undefined;
    }
  }
  const messages = payload.messages;
  for (let i = 0; i < messages.length; i++) {
    const rawMsg = messages[i];
    if (!isPlainObject(rawMsg)) return undefined;
    if (typeof rawMsg.role !== "string" || !hasInlineMessageFields("chat", rawMsg)) {
      return undefined;
    }
    const content = rawMsg.content;
    if (content === undefined || content === null || typeof content === "string") continue;
    if (!Array.isArray(content)) return undefined;
    for (let j = 0; j < content.length; j++) {
      const rawPart = content[j];
      if (images && isPlainObject(rawPart) && rawPart.type === "image_url") {
        if (rawMsg.role !== "user" && rawMsg.role !== "tool" && rawMsg.role !== "system")
          return undefined;
        const image = rawPart.image_url;
        if (
          !hasOnlyFields(rawPart, imagePartFields) ||
          !isPlainObject(image) ||
          !hasOnlyFields(image, imageUrlFields) ||
          !countImageUrl(images, image.url, image.detail)
        )
          return undefined;
        continue;
      }
      if (!isTextBlock(rawPart, rawMsg.role === "assistant")) return undefined;
      if (
        rawPart.cache_control !== undefined &&
        !matchesTextInputControl(rawPart.cache_control, chatCacheControls)
      )
        return undefined;
    }
  }
  return needsTemplate ? "provider_template" : 128 + 32 * (messages.length + toolsLen);
}

export function estimateInlineImageInput(
  protocol: Protocol,
  payload: Record<string, unknown>,
  wireBytes: number,
  tokensPerImage: number,
  controls?: TextInputControls,
) {
  if (!Number.isSafeInteger(tokensPerImage) || tokensPerImage <= 0) return;
  const images = { count: 0, encodedBytes: 0 };
  const overhead = textEstimators[protocol].overhead(payload, controls, images);
  if (typeof overhead !== "number" || images.count === 0) return;
  const mediaEstimateTokens = images.count * tokensPerImage;
  if (!Number.isSafeInteger(mediaEstimateTokens)) return;
  return { wireTokens: wireBytes - images.encodedBytes + overhead, mediaEstimateTokens };
}

function isResponsesPart(rawPart: unknown, images?: InlineImages): boolean {
  if (!isPlainObject(rawPart)) return false;
  if (images && rawPart.type === "input_image")
    return (
      hasOnlyFields(rawPart, responseImageFields) &&
      countImageUrl(images, rawPart.image_url, rawPart.detail)
    );
  if (
    (rawPart.type !== "input_text" && rawPart.type !== "output_text" && rawPart.type !== "text") ||
    typeof rawPart.text !== "string"
  ) {
    return false;
  }
  let count = 0;
  for (const _ in rawPart) {
    if (++count > 2) return false;
  }
  return count === 2;
}

function responsesOverhead(
  payload: Record<string, unknown>,
  _controls?: TextInputControls,
  images?: InlineImages,
): number | undefined {
  if (!hasOnlyFields(payload, textResponsesFields)) return undefined;
  if (payload.client_metadata !== undefined && !isStringMetadata(payload.client_metadata))
    return undefined;
  if (payload.instructions !== undefined && typeof payload.instructions !== "string") {
    return undefined;
  }
  const tools = payload.tools;
  let toolsLen = 0;
  if (tools !== undefined) {
    if (!Array.isArray(tools)) return undefined;
    toolsLen = tools.length;
    for (const tool of tools) {
      if (!isPlainObject(tool)) return undefined;
      if (tool.type === "function") continue;
      if (
        !isResponsesNamespace(tool) ||
        !hasOnlyFields(tool, textResponsesNamespaceFields) ||
        typeof tool.name !== "string" ||
        !tool.name ||
        (tool.description !== undefined && typeof tool.description !== "string") ||
        !Array.isArray(tool.tools)
      )
        return undefined;
      for (const member of tool.tools) {
        if (
          !isPlainObject(member) ||
          member.type !== "function" ||
          !hasOnlyFields(member, textResponsesMemberFields) ||
          typeof member.name !== "string" ||
          !member.name
        )
          return undefined;
      }
      toolsLen += tool.tools.length;
    }
  }
  const input = payload.input;
  let itemCount = 1;
  if (typeof input === "string") {
    itemCount = 1;
  } else if (Array.isArray(input)) {
    itemCount = input.length;
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      if (!isPlainObject(item)) return undefined;
      const itemType = item.type;
      if (itemType === undefined || itemType === "message") {
        if (!hasInlineMessageFields("responses", item) || typeof item.role !== "string") {
          return undefined;
        }
        const content = item.content;
        if (content === undefined || content === null || typeof content === "string") continue;
        if (!Array.isArray(content)) return undefined;
        for (let j = 0; j < content.length; j++) {
          if (!isResponsesPart(content[j], item.role === "user" ? images : undefined))
            return undefined;
        }
      } else if (itemType === "function_call") {
        if (
          !hasOnlyFields(item, textResponsesFunctionCallFields) ||
          typeof item.call_id !== "string" ||
          typeof item.name !== "string" ||
          (item.namespace !== undefined &&
            (typeof item.namespace !== "string" || !item.namespace)) ||
          typeof item.arguments !== "string"
        ) {
          return undefined;
        }
      } else if (itemType === "function_call_output") {
        if (
          !hasOnlyFields(item, textResponsesFunctionOutputFields) ||
          typeof item.call_id !== "string"
        ) {
          return undefined;
        }
        const output = item.output;
        if (typeof output === "string") continue;
        if (!Array.isArray(output)) return undefined;
        for (let j = 0; j < output.length; j++) {
          if (!isResponsesPart(output[j], images)) return undefined;
        }
      } else {
        return undefined;
      }
    }
  } else {
    return undefined;
  }
  return 128 + 32 * (itemCount + toolsLen);
}

const textEstimators = {
  chat: { dialect: "openai", overhead: chatOverhead },
  responses: { dialect: "openai", overhead: responsesOverhead },
  messages: { dialect: "anthropic", overhead: messagesOverhead },
  gemini: { dialect: "gemini", overhead: geminiOverhead },
} as const;

export function matchesTextDialect(protocol: Protocol, usageDialect: string): boolean {
  return textEstimators[protocol].dialect === usageDialect;
}

export function textInputOverhead(
  protocol: Protocol,
  payload: Record<string, unknown>,
  controls?: TextInputControls,
) {
  return textEstimators[protocol].overhead(payload, controls);
}

function estimateTextInput(
  protocol: Protocol,
  payload: Record<string, unknown>,
  body?: string,
  controls?: TextInputControls,
): number | undefined {
  const overhead = textInputOverhead(protocol, payload, controls);
  if (typeof overhead !== "number") return undefined;
  return Buffer.byteLength(body ?? stringifyExact(payload)) + overhead;
}

export function estimateTextInputForProtocol(
  upstreamProtocol: Protocol | null,
  usageDialect: string,
  payload: Record<string, unknown>,
  body: string,
  controls?: TextInputControls,
): number | undefined {
  if (!upstreamProtocol || !matchesTextDialect(upstreamProtocol, usageDialect)) return undefined;
  return estimateTextInput(upstreamProtocol, payload, body, controls);
}

export function estimateTextChatInput(
  payload: Record<string, unknown>,
  body?: string,
  controls?: TextInputControls,
) {
  return estimateTextInput("chat", payload, body, controls);
}

export function estimateTextResponsesInput(payload: Record<string, unknown>, body?: string) {
  return estimateTextInput("responses", payload, body);
}

export function estimateTextMessagesInput(payload: Record<string, unknown>, body?: string) {
  return estimateTextInput("messages", payload, body);
}

export function estimateTextGeminiInput(payload: Record<string, unknown>, body?: string) {
  return estimateTextInput("gemini", payload, body);
}

const plainChatFields = new Set([
  "model",
  "messages",
  "stream",
  "stream_options",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "n",
]);

export function isPlainTextChatRequest(body: string, model: string): boolean {
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return false;
  }
  if (
    !isPlainObject(payload) ||
    payload.model !== model ||
    !hasOnlyFields(payload, plainChatFields)
  )
    return false;
  const options = payload.stream_options;
  if (
    options !== undefined &&
    (!isPlainObject(options) ||
      Object.keys(options).some((key) => key !== "include_usage") ||
      options.include_usage !== true)
  )
    return false;
  return (
    (payload.n === undefined || payload.n === 1) &&
    (payload.stream === undefined || typeof payload.stream === "boolean") &&
    Object.entries(payload).every(
      ([key, value]) =>
        ["model", "messages", "stream", "stream_options"].includes(key) ||
        (typeof value === "number" && Number.isFinite(value)),
    ) &&
    Array.isArray(payload.messages) &&
    payload.messages.length > 0 &&
    payload.messages.every(
      (message) =>
        isPlainObject(message) &&
        Object.keys(message).length === 2 &&
        typeof message.content === "string" &&
        typeof message.role === "string" &&
        ["system", "developer", "user", "assistant"].includes(message.role),
    )
  );
}
