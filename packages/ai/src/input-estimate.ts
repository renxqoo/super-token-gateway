import { isPlainObject, optionalObject } from "./values/errors.ts";
import type { Protocol } from "./values/vocabulary.ts";
import { numberLiteral, stringifyExact } from "./protocol/json.ts";
import { isResponsesNamespace } from "./protocol/responses-tools.ts";
import { isValidToolResultImageUrl } from "./protocol/request-openai-content.ts";
import { isUrlCitation } from "./protocol/response-citations.ts";
import { hasInlineMessageFields } from "./message-input.ts";
import { requestFields } from "./protocol/request-policy.ts";
import type { TextInputControls } from "./provider/config.ts";

const textChatFields = new Set([
  ...requestFields.chat,
  "frequency_penalty",
  "presence_penalty",
  "seed",
  "user",
]);

const textBlockFields = new Set(["type", "text", "cache_control"]);
const assistantTextBlockFields = new Set([...textBlockFields, "annotations"]);
const chatCacheControls = [
  { type: "ephemeral" },
  { type: "ephemeral", ttl: "5m" },
  { type: "ephemeral", ttl: "1h" },
] as const;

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

function hasOnlyFields(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in record) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

function isStringMetadata(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const key in value) if (typeof value[key] !== "string") return false;
  return true;
}

function isTextBlock(block: unknown, chatAssistant = false): boolean {
  if (!isPlainObject(block) || block.type !== "text" || typeof block.text !== "string")
    return false;
  return (
    hasOnlyFields(block, chatAssistant ? assistantTextBlockFields : textBlockFields) &&
    (block.annotations === undefined ||
      (Array.isArray(block.annotations) &&
        block.annotations.every(
          (item) => isUrlCitation(item) && Object.keys(item).length === 5,
        ))) &&
    (block.cache_control === undefined || isPlainObject(block.cache_control))
  );
}

function matchesTextInputControl(
  value: unknown,
  control: NonNullable<TextInputControls[string]>,
): boolean {
  if (control === "boolean") return typeof value === "boolean";
  if (control === "nonnegative_integer")
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  return control.some((allowed) => {
    if (allowed === null) return value === null;
    if (!isPlainObject(value)) return false;
    const fields = Object.keys(allowed);
    return (
      Object.keys(value).length === fields.length &&
      fields.every((key) => Object.hasOwn(value, key) && value[key] === allowed[key])
    );
  });
}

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

type InlineImages = { count: number; encodedBytes: number };

const imagePartFields = new Set(["type", "image_url"]);
const imageUrlFields = new Set(["url", "detail"]);
const responseImageFields = new Set(["type", "image_url", "detail"]);
const imageDetails = new Set(["auto", "low", "high", "original"]);
const messageImageFields = new Set(["type", "source", "cache_control"]);
const imageSourceFields = new Set(["type", "media_type", "data"]);

function countImage(images: InlineImages, bytes: number): boolean {
  if (bytes <= 0 || bytes % 4 !== 0) return false;
  images.count++;
  images.encodedBytes += bytes;
  return true;
}

function countImageUrl(images: InlineImages, url: unknown, detail: unknown): boolean {
  if (detail !== undefined && (typeof detail !== "string" || !imageDetails.has(detail)))
    return false;
  if (typeof url !== "string" || !url.startsWith("data:image/") || !isValidToolResultImageUrl(url))
    return false;
  return countImage(images, url.length - url.indexOf(",") - 1);
}

function countImageData(images: InlineImages, mime: unknown, data: unknown): boolean {
  return (
    typeof mime === "string" &&
    /^image\/(?:png|jpeg|gif|webp)$/.test(mime) &&
    typeof data === "string" &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(data) &&
    countImage(images, data.length)
  );
}

function countMessageImage(images: InlineImages | undefined, part: unknown): boolean {
  if (
    !images ||
    !isPlainObject(part) ||
    part.type !== "image" ||
    !hasOnlyFields(part, messageImageFields)
  )
    return false;
  const { source, cache_control } = part;
  return (
    (cache_control === undefined || matchesTextInputControl(cache_control, chatCacheControls)) &&
    isPlainObject(source) &&
    source.type === "base64" &&
    hasOnlyFields(source, imageSourceFields) &&
    countImageData(images, source.media_type, source.data)
  );
}

function countGeminiImage(images: InlineImages | undefined, part: unknown): boolean {
  if (!images || !isPlainObject(part) || Object.keys(part).length !== 1) return false;
  const inline = part.inlineData ?? part.inline_data;
  if (!isPlainObject(inline) || Object.keys(inline).length !== 2) return false;
  return countImageData(images, inline.mimeType ?? inline.mime_type, inline.data);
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

function messagesOverhead(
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

function geminiOverhead(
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
