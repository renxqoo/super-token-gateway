import { object, optionalObject, text } from "@gateway/contracts";
import { numberLiteral, stringifyExact } from "./json.ts";
import {
  geminiThinkingLevels,
  geminiThinkingPath,
  type GeminiThinkingConfig,
} from "./request-reasoning.ts";
import type { ConversionMode, Part, Tool } from "./request-policy.ts";

interface GeminiDecodeHelpers {
  mode: ConversionMode;
  recordDrop: (field: string) => void;
  unsupported: (field: string) => never;
  list: (value: unknown) => unknown[];
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void;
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
    onlyKeys(message, ["role", "parts"], "content");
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
        parts.push(imageFromData(data.data, mime));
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
    add(message.role ?? "user", parts);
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
      tools.push({
        name: text(fn.name),
        description: text(fn.description),
        schema: optionalObject(fn.parameters ?? jsonSchema),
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
