import { decodeInlineAudio, geminiAudioFormat } from "./request-audio.ts";
import { object, optionalObject, text } from "../values/errors.ts";
import { normalizedNumber } from "../values/numbers.ts";
import {
  clearExactProperty,
  copyExact,
  numberLiteral,
  setExactProperty,
  stringifyExact,
  trackExactChild,
} from "./json.ts";
import {
  geminiThinkingLevels,
  geminiThinkingPath,
  type GeminiThinkingConfig,
} from "./request-reasoning.ts";
import type { ConversionMode, NormalRequest, Part, Tool } from "./request-policy.ts";
import { messageEnvelopeFields } from "./request-policy.ts";

interface GeminiDecodeHelpers {
  mode: ConversionMode;
  recordDrop: (field: string) => void;
  unsupported: (field: string) => never;
  list: (value: unknown) => unknown[];
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void;
  onlyMessageKeys: GeminiDecodeHelpers["onlyKeys"];
  imageMime: (mime: unknown) => string;
  imageFromData: (data: unknown, mime: unknown) => Part;
  add: (role: unknown, parts: Part[]) => void;
}

const jsonArguments = (value: unknown): string =>
  typeof value === "string" ? value : stringifyExact(value ?? {});

const isPresent = (value: unknown): boolean => value !== undefined && value !== null;

function pickAlias(
  obj: Record<string, unknown>,
  camel: string,
  snake: string,
  label: string,
  unsupported: (field: string) => never,
): unknown {
  if (isPresent(obj[camel]) && isPresent(obj[snake])) {
    unsupported(label);
  }
  return isPresent(obj[camel]) ? obj[camel] : isPresent(obj[snake]) ? obj[snake] : undefined;
}

export function decodeGeminiMessages(
  body: Record<string, unknown>,
  helpers: GeminiDecodeHelpers,
): void {
  const { mode, recordDrop, unsupported, list, onlyKeys, imageMime, imageFromData, add } = helpers;
  const sysRaw = pickAlias(
    body,
    "systemInstruction",
    "system_instruction",
    "systemInstruction",
    unsupported,
  );
  const system = optionalObject(sysRaw);
  onlyKeys(system, ["parts", "role"], "systemInstruction");
  if (system.parts) {
    add(
      "system",
      list(system.parts).map((raw) => {
        const part = object(raw);
        onlyKeys(part, ["text"], "systemInstruction.parts");
        return { type: "text", text: text(part.text) };
      }),
    );
  }
  const unanswered: { id: string; sourceId: string; name: string }[] = [];
  const usedIds = new Set<string>();
  let generatedIds = 0;
  function allocateId(sourceId: string) {
    let id = sourceId;
    while (!id || usedIds.has(id)) id = `gemini_call_${generatedIds++}`;
    usedIds.add(id);
    return id;
  }
  for (const raw of list(body.contents)) {
    const message = object(raw);
    const role = message.role === "" ? "user" : (message.role ?? "user");
    helpers.onlyMessageKeys(message, messageEnvelopeFields("gemini", message)!, "content");
    const parts: Part[] = [];
    for (const value of list(message.parts)) {
      const part = object(value);
      const working: Record<string, unknown> = { ...part };
      if (isPresent(working.thoughtSignature) && isPresent(working.thought_signature)) {
        unsupported("Gemini thought/signature");
      }
      if (working.thoughtSignature === null) delete working.thoughtSignature;
      if (working.thought_signature === null) delete working.thought_signature;
      const sigKey =
        working.thoughtSignature !== undefined
          ? "thoughtSignature"
          : working.thought_signature !== undefined
            ? "thought_signature"
            : undefined;
      if (sigKey !== undefined) {
        if (mode === "compat") {
          recordDrop("part.thoughtSignature");
          delete working[sigKey];
        } else {
          unsupported("Gemini thought/signature");
        }
      }
      if (working.thought !== undefined) {
        if (working.thought === true) {
          onlyKeys(working, ["thought", "text"], "part");
          if (typeof working.text !== "string") unsupported("Gemini thought/signature");
          parts.push({ type: "reasoning", text: working.text as string });
          continue;
        }
        if (working.thought === false) {
          delete working.thought;
        } else {
          unsupported("Gemini thought/signature");
        }
      }
      if (Object.keys(working).length === 0) continue;
      onlyKeys(
        working,
        [
          "text",
          "inlineData",
          "inline_data",
          "fileData",
          "file_data",
          "functionCall",
          "function_call",
          "functionResponse",
          "function_response",
        ],
        "part",
      );
      if (Object.keys(working).length !== 1) unsupported("combined Gemini part fields");
      const inlineData = working.inlineData ?? working.inline_data;
      const fileData = working.fileData ?? working.file_data;
      const functionCall = working.functionCall ?? working.function_call;
      const functionResponse = working.functionResponse ?? working.function_response;
      if (typeof working.text === "string") {
        parts.push({ type: "text", text: working.text });
      } else if (inlineData) {
        const data = object(inlineData);
        onlyKeys(data, ["mimeType", "mime_type", "data"], "inlineData");
        const mime = pickAlias(data, "mimeType", "mime_type", "inlineData.mimeType", unsupported);
        if (typeof mime === "string" && mime.startsWith("audio/")) {
          if (role !== "user") unsupported("inlineData audio role");
          parts.push(
            decodeInlineAudio(geminiAudioFormat(mime), data.data, "inlineData audio", unsupported),
          );
        } else {
          parts.push(imageFromData(data.data, mime));
        }
      } else if (fileData) {
        const data = object(fileData);
        onlyKeys(data, ["mimeType", "mime_type", "fileUri", "file_uri"], "fileData");
        const uri = pickAlias(data, "fileUri", "file_uri", "fileData.fileUri", unsupported);
        const mime = pickAlias(data, "mimeType", "mime_type", "fileData.mimeType", unsupported);
        parts.push({
          type: "image",
          url: text(uri),
          mime: imageMime(mime),
        });
      } else if (functionCall) {
        const call = object(functionCall);
        onlyKeys(call, ["id", "name", "args"], "functionCall");
        const sourceId = text(call.id);
        if (
          sourceId &&
          usedIds.has(sourceId) &&
          unanswered.some((call) => call.sourceId === sourceId)
        )
          unsupported("duplicate pending Gemini call ID");
        const id = allocateId(sourceId);
        const name = text(call.name);
        unanswered.push({ id, sourceId, name });
        parts.push({ type: "call", id, name, arguments: jsonArguments(call.args) });
      } else if (functionResponse) {
        const response = object(functionResponse);
        onlyKeys(response, ["id", "name", "response"], "functionResponse");
        const result = response.response;
        if (!result || typeof result !== "object" || Array.isArray(result))
          unsupported("functionResponse.response");
        const id = text(response.id);
        const name = text(response.name);
        let index = unanswered.findIndex((call) =>
          id ? call.sourceId === id : !call.sourceId && call.name === name,
        );
        if (!id && index < 0) index = unanswered.findIndex((call) => call.name === name);
        const answered = index < 0 ? undefined : unanswered.splice(index, 1)[0];
        if (id && !answered && usedIds.has(id))
          unsupported("Gemini tool result without a pending call");
        parts.push({
          type: "result",
          id: answered?.id ?? id,
          name,
          content: result,
        });
      } else {
        unsupported("Gemini part");
      }
    }
    add(role, parts);
  }
}

const GEMINI_CONFIG_KEYS = new Set([
  "maxOutputTokens",
  "max_output_tokens",
  "temperature",
  "topP",
  "top_p",
  "topK",
  "top_k",
  "stopSequences",
  "stop_sequences",
  "responseMimeType",
  "response_mime_type",
  "responseSchema",
  "response_schema",
  "responseJsonSchema",
  "response_json_schema",
  "responseFormat",
  "response_format",
  "thinkingConfig",
  "thinking_config",
]);

const GEMINI_CONFIG_ALIAS_PAIRS: readonly [string, string][] = [
  ["maxOutputTokens", "max_output_tokens"],
  ["topP", "top_p"],
  ["topK", "top_k"],
  ["stopSequences", "stop_sequences"],
  ["responseMimeType", "response_mime_type"],
  ["responseSchema", "response_schema"],
  ["responseJsonSchema", "response_json_schema"],
  ["responseFormat", "response_format"],
];

export function readGeminiGenerationConfig(
  body: Record<string, unknown>,
  unsupported: (field: string) => never,
): Record<string, unknown> {
  return optionalObject(
    pickAlias(body, "generationConfig", "generation_config", "generationConfig", unsupported),
  );
}

export function extractGeminiGenerationConfig(
  body: Record<string, unknown>,
  mode: ConversionMode,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
): Record<string, unknown> {
  const config = readGeminiGenerationConfig(body, unsupported);
  for (const key of Object.keys(config)) {
    if (GEMINI_CONFIG_KEYS.has(key)) continue;
    if (mode === "compat" && key === "seed") {
      recordDrop("generationConfig.seed");
      continue;
    }
    unsupported(`generationConfig.${key}`);
  }
  for (const [camel, snake] of GEMINI_CONFIG_ALIAS_PAIRS) {
    if (isPresent(config[camel]) && isPresent(config[snake])) {
      unsupported(`generationConfig.${camel}`);
    }
  }
  return config;
}

const schemaTypes = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
const legacySchemaCounts = [
  ["minItems", "min_items"],
  ["maxItems", "max_items"],
  ["minLength", "min_length"],
  ["maxLength", "max_length"],
  ["minProperties", "min_properties"],
  ["maxProperties", "max_properties"],
] as const;
const optionalLegacySchemaFields = [
  "type",
  "nullable",
  "items",
  "properties",
  "required",
  "enum",
  "format",
  "title",
  "description",
  "minimum",
  "maximum",
  "pattern",
];
const maxLegacyInt64 = 9223372036854775807n;

function outputSchemaObject(
  value: unknown,
  path: string,
  unsupported: GeminiDecodeHelpers["unsupported"],
): Record<string, unknown> {
  if (!isPresent(value) || typeof value !== "object" || Array.isArray(value))
    return unsupported(path);
  return optionalObject(value);
}

function legacySchemaCount(
  literal: string,
  path: string,
  unsupported: GeminiDecodeHelpers["unsupported"],
): bigint {
  let normalized: ReturnType<typeof normalizedNumber>;
  try {
    normalized = normalizedNumber(literal);
  } catch {
    return unsupported(path);
  }
  const { digits, exponent, negative } = normalized;
  if (negative || exponent < 0 || digits.length + exponent > 19) return unsupported(path);
  const count = BigInt(digits + "0".repeat(exponent));
  return count <= maxLegacyInt64 ? count : unsupported(path);
}

function normalizeLegacyOutputSchema(
  value: unknown,
  path: string,
  unsupported: GeminiDecodeHelpers["unsupported"],
): Record<string, unknown> {
  const source = outputSchemaObject(value, path, unsupported);
  const schema = copyExact(source, { ...source });
  if (isPresent(source.propertyOrdering) || isPresent(source.property_ordering))
    return unsupported(`${path}.propertyOrdering`);
  delete schema.propertyOrdering;
  delete schema.property_ordering;
  for (const field of optionalLegacySchemaFields) if (schema[field] === null) delete schema[field];

  if (isPresent(source.type)) {
    const type = typeof source.type === "string" ? source.type.toLowerCase() : "";
    if (!schemaTypes.has(type)) return unsupported(`${path}.type`);
    schema.type = source.nullable === true && type !== "null" ? [type, "null"] : type;
  } else if (source.nullable === true) return unsupported(`${path}.nullable`);
  if (isPresent(source.nullable) && typeof source.nullable !== "boolean")
    return unsupported(`${path}.nullable`);
  delete schema.nullable;

  for (const [field, alias] of legacySchemaCounts) {
    const countPath = `${path}.${field}`;
    const raw = pickAlias(source, field, alias, countPath, unsupported);
    delete schema[field];
    delete schema[alias];
    clearExactProperty(schema, field);
    if (raw === undefined) continue;
    const key = isPresent(source[field]) ? field : alias;
    const literal = typeof raw === "number" ? (numberLiteral(source, key) ?? String(raw)) : raw;
    if (typeof literal !== "string") return unsupported(countPath);
    const count = legacySchemaCount(literal, countPath, unsupported);
    const number = Number(count);
    schema[field] = number;
    if (!Number.isSafeInteger(number)) setExactProperty(schema, field, count.toString());
  }

  if (isPresent(source.items)) {
    const items = normalizeLegacyOutputSchema(source.items, `${path}.items`, unsupported);
    schema.items = items;
    trackExactChild(schema, items);
  }
  if (isPresent(source.properties)) {
    const properties = outputSchemaObject(source.properties, `${path}.properties`, unsupported);
    const entries = Object.entries(properties).map(
      ([key, node]) =>
        [key, normalizeLegacyOutputSchema(node, `${path}.properties`, unsupported)] as const,
    );
    const normalized = Object.fromEntries(entries);
    for (const [, node] of entries) trackExactChild(normalized, node);
    schema.properties = normalized;
    trackExactChild(schema, normalized);
  }
  const anyOf = pickAlias(source, "anyOf", "any_of", `${path}.anyOf`, unsupported);
  delete schema.anyOf;
  delete schema.any_of;
  if (anyOf !== undefined) {
    if (!Array.isArray(anyOf)) return unsupported(`${path}.anyOf`);
    const branches = anyOf.map((node) =>
      normalizeLegacyOutputSchema(node, `${path}.anyOf`, unsupported),
    );
    for (const branch of branches) trackExactChild(branches, branch);
    schema.anyOf = branches;
    trackExactChild(schema, branches);
  }
  return schema;
}

export function decodeGeminiOutputFormat(
  config: Record<string, unknown>,
  unsupported: GeminiDecodeHelpers["unsupported"],
  onlyKeys: GeminiDecodeHelpers["onlyKeys"],
): NormalRequest["outputFormat"] {
  const format = config.responseFormat ?? config.response_format;
  const mime = config.responseMimeType ?? config.response_mime_type;
  const jsonSchema = config.responseJsonSchema ?? config.response_json_schema;
  const legacySchema = config.responseSchema ?? config.response_schema;
  if (isPresent(format)) {
    const path = "generationConfig.responseFormat";
    if ([mime, jsonSchema, legacySchema].some(isPresent)) return unsupported(path);
    if (typeof format !== "object" || Array.isArray(format)) return unsupported(path);
    const modalities = optionalObject(format);
    onlyKeys(modalities, ["text"], path);
    if (!isPresent(modalities.text)) return undefined;
    if (typeof modalities.text !== "object" || Array.isArray(modalities.text))
      return unsupported(`${path}.text`);
    const output = optionalObject(modalities.text);
    onlyKeys(output, ["mimeType", "mime_type", "schema"], `${path}.text`);
    const textMime = pickAlias(
      output,
      "mimeType",
      "mime_type",
      `${path}.text.mimeType`,
      unsupported,
    );
    if (textMime === "APPLICATION_JSON") {
      const schema = outputSchemaObject(output.schema, `${path}.text.schema`, unsupported);
      return { type: "json_schema", schema };
    }
    if (
      isPresent(output.schema) ||
      (isPresent(textMime) && textMime !== "TEXT_PLAIN" && textMime !== "MIME_TYPE_UNSPECIFIED")
    )
      return unsupported(`${path}.text`);
    return undefined;
  }
  if (isPresent(mime) && mime !== "application/json" && mime !== "text/plain")
    return unsupported("generationConfig.responseMimeType");
  if (isPresent(jsonSchema) && isPresent(legacySchema))
    return unsupported("generationConfig.responseSchema");
  if (isPresent(jsonSchema) || isPresent(legacySchema)) {
    if (mime !== "application/json") return unsupported("generationConfig.responseMimeType");
    const schema = isPresent(jsonSchema)
      ? outputSchemaObject(jsonSchema, "generationConfig.responseJsonSchema", unsupported)
      : normalizeLegacyOutputSchema(legacySchema, "generationConfig.responseSchema", unsupported);
    return { type: "json_schema", schema };
  }
  if (mime === "application/json")
    return unsupported("generationConfig JSON output without a schema");
  return undefined;
}

export function decodeGeminiThinking(
  generation: Record<string, unknown>,
  unsupported: GeminiDecodeHelpers["unsupported"],
  onlyKeys?: GeminiDecodeHelpers["onlyKeys"],
): GeminiThinkingConfig | undefined {
  const path = geminiThinkingPath;
  const raw = pickAlias(generation, "thinkingConfig", "thinking_config", path, unsupported);
  if (!isPresent(raw)) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return unsupported(path);
  const config = object(raw);
  onlyKeys?.(
    config,
    [
      "thinkingLevel",
      "thinking_level",
      "thinkingBudget",
      "thinking_budget",
      "includeThoughts",
      "include_thoughts",
    ],
    path,
  );
  const level = pickAlias(
    config,
    "thinkingLevel",
    "thinking_level",
    `${path}.thinkingLevel`,
    unsupported,
  );
  const budget = pickAlias(
    config,
    "thinkingBudget",
    "thinking_budget",
    `${path}.thinkingBudget`,
    unsupported,
  );
  const thoughts = pickAlias(
    config,
    "includeThoughts",
    "include_thoughts",
    `${path}.includeThoughts`,
    unsupported,
  );
  if (level !== undefined && budget !== undefined) return unsupported(path);
  const normalized: GeminiThinkingConfig = {};
  if (level !== undefined && level !== "THINKING_LEVEL_UNSPECIFIED") {
    const match = geminiThinkingLevels.find(
      (value) => typeof level === "string" && value === level.toUpperCase(),
    );
    if (!match) return unsupported(`${path}.thinkingLevel`);
    normalized.thinkingLevel = match;
  }
  if (budget !== undefined) {
    const budgetKey = isPresent(config.thinkingBudget) ? "thinkingBudget" : "thinking_budget";
    if (
      typeof budget !== "number" ||
      !Number.isInteger(budget) ||
      budget < -1 ||
      budget > 2147483647 ||
      numberLiteral(config, budgetKey) !== undefined
    )
      return unsupported(`${path}.thinkingBudget`);
    normalized.thinkingBudget = budget;
  }
  if (thoughts !== undefined) {
    if (typeof thoughts !== "boolean") return unsupported(`${path}.includeThoughts`);
    normalized.includeThoughts = thoughts;
  }
  return normalized;
}

export function decodeGeminiTools(
  rawTools: unknown,
  helpers: Pick<GeminiDecodeHelpers, "list" | "onlyKeys" | "unsupported">,
): Tool[] {
  const { list, onlyKeys, unsupported } = helpers;
  const tools: Tool[] = [];
  for (const value of list(rawTools)) {
    const tool = object(value);
    onlyKeys(tool, ["functionDeclarations", "function_declarations"], "tool");
    const declarations = pickAlias(
      tool,
      "functionDeclarations",
      "function_declarations",
      "tool.functionDeclarations",
      unsupported,
    );
    if (!declarations) unsupported("hosted tools");
    for (const raw of list(declarations)) {
      const fn = object(raw);
      onlyKeys(
        fn,
        ["name", "description", "parameters", "parametersJsonSchema", "parameters_json_schema"],
        "tool.functionDeclarations",
      );
      const jsonSchema = pickAlias(
        fn,
        "parametersJsonSchema",
        "parameters_json_schema",
        "tool.functionDeclarations.parametersJsonSchema",
        unsupported,
      );
      if (isPresent(fn.parameters) && isPresent(jsonSchema))
        unsupported("tool.functionDeclarations.parameters");
      const schema = isPresent(jsonSchema)
        ? outputSchemaObject(
            jsonSchema,
            "tool.functionDeclarations.parametersJsonSchema",
            unsupported,
          )
        : isPresent(fn.parameters)
          ? normalizeLegacyOutputSchema(
              fn.parameters,
              "tool.functionDeclarations.parameters",
              unsupported,
            )
          : {};
      tools.push({
        name: text(fn.name),
        description: text(fn.description),
        schema,
      });
    }
  }
  return tools;
}

export function extractGeminiToolChoice(
  body: Record<string, unknown>,
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void,
  unsupported: (field: string) => never,
): Record<string, unknown> | undefined {
  const toolConfigRaw = pickAlias(body, "toolConfig", "tool_config", "toolConfig", unsupported);
  if (!toolConfigRaw) return undefined;
  const toolConfig = object(toolConfigRaw);
  onlyKeys(toolConfig, ["functionCallingConfig", "function_calling_config"], "toolConfig");
  const fcc = pickAlias(
    toolConfig,
    "functionCallingConfig",
    "function_calling_config",
    "toolConfig.functionCallingConfig",
    unsupported,
  );
  return fcc === undefined ? undefined : object(fcc);
}

export function parseGeminiActionPath(action: string): { model: string; stream: boolean } | null {
  const colon = action.lastIndexOf(":");
  if (colon <= 0) return null;
  const method = action.slice(colon + 1);
  if (method !== "generateContent" && method !== "streamGenerateContent") return null;
  try {
    const model = decodeURIComponent(action.slice(0, colon));
    return model ? { model, stream: method === "streamGenerateContent" } : null;
  } catch {
    return null;
  }
}

export function parseGeminiCountTokensModel(action: string): string | null {
  const colon = action.lastIndexOf(":");
  if (colon <= 0) return null;
  if (action.slice(colon + 1) !== "countTokens") return null;
  try {
    const model = decodeURIComponent(action.slice(0, colon));
    return model || null;
  } catch {
    return null;
  }
}
