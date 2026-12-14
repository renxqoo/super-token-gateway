import { isPlainChatMessage } from "./plaintext.ts";
import { ModelError, optionalObject } from "../values/errors.ts";
import { geminiMediaKind, hasMediaUsage } from "./usage-modalities.ts";
import { isExtendedClientToolCall } from "./responses-tools.ts";
import { protocols, type Operation, type Protocol, type Usage } from "../values/vocabulary.ts";
import { copyExact } from "./json.ts";
import {
  customChatReasoningPath,
  mapChatReasoning,
  readChatReasoning,
} from "./conversation-text.ts";

export type ReviewedOperation = Protocol | "completions";

export function isReviewedOperation(operation: Operation): operation is ReviewedOperation {
  return operation === "completions" || (protocols as readonly Operation[]).includes(operation);
}

type JsonObject = Record<string, unknown>;
type MapText = (text: string) => string;

function findEditedBoundary(
  source: string,
  approved: string,
  offset: number,
  estimate: number,
): number {
  const radius = 16_384;
  const start = Math.max(0, estimate - radius);
  const window = approved.slice(start, estimate + radius);
  for (const width of [16, 8, 4]) {
    if (offset < width || source.length - offset < width) continue;
    const anchor = source.slice(offset - width, offset + width);
    const match = window.indexOf(anchor);
    if (match >= 0 && window.indexOf(anchor, match + 1) < 0) return start + match + width;
  }
  return estimate;
}

export function textBoundaryMap(source: string, approved: string): (offset: number) => number {
  if (source === approved) return (offset) => offset;
  const contained = approved.indexOf(source);
  if (contained >= 0)
    return (offset) => (offset === source.length ? approved.length : contained + offset);

  let prefix = 0;
  while (prefix < source.length && prefix < approved.length && source[prefix] === approved[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < source.length - prefix &&
    suffix < approved.length - prefix &&
    source[source.length - 1 - suffix] === approved[approved.length - 1 - suffix]
  )
    suffix++;
  return (offset) => {
    if (offset === source.length) return approved.length;
    if (offset <= prefix) return offset;
    if (offset >= source.length - suffix) return approved.length - (source.length - offset);
    const sourceWidth = source.length - prefix - suffix;
    const approvedWidth = approved.length - prefix - suffix;
    const estimate = prefix + Math.floor(((offset - prefix) * approvedWidth) / sourceWidth);
    return findEditedBoundary(source, approved, offset, estimate);
  };
}

export function scalarBoundary(text: string, offset: number): number {
  const unit = text.charCodeAt(offset);
  const previous = text.charCodeAt(offset - 1);
  return unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? offset + 1
    : offset;
}

function splitApprovedText(source: string, approved: string): (part: string) => string {
  const boundary = textBoundaryMap(source, approved);
  let sourceEnd = 0;
  let delivered = 0;
  return (part) => {
    sourceEnd += part.length;
    const end = Math.max(delivered, scalarBoundary(approved, boundary(sourceEnd)));
    const text = approved.slice(delivered, end);
    delivered = end;
    return text;
  };
}

export function withoutGeminiSourceText(candidate: JsonObject): JsonObject {
  const result = copyExact(candidate, { ...candidate });
  delete result.avgLogprobs;
  delete result.logprobsResult;
  const grounding = optionalObject(candidate.groundingMetadata);
  if (Array.isArray(grounding.groundingSupports)) {
    result.groundingMetadata = copyExact(grounding, {
      ...grounding,
      groundingSupports: grounding.groundingSupports.map((raw) => {
        const support = optionalObject(raw);
        const segment = optionalObject(support.segment);
        if (segment.text === undefined) return raw;
        const position: JsonObject = copyExact(segment, { ...segment });
        delete position.text;
        return copyExact(support, { ...support, segment: position });
      }),
    });
  }
  return result;
}

export function withoutTokenScores(value: JsonObject): JsonObject {
  if (Array.isArray(value.logprobs)) value.logprobs = [];
  return value;
}

export function appendNoticeMessage(response: JsonObject, text: string, requestId: string) {
  const output = response.output === undefined ? [] : response.output;
  if (!Array.isArray(output)) {
    throw new ModelError(502, "invalid_upstream", "Responses terminal output must be an array");
  }
  const occupied = new Set(output.map((item) => optionalObject(item).id));
  const prefix = `msg_${requestId.replaceAll("-", "")}`;
  let id = prefix;
  for (let suffix = 1; occupied.has(id); suffix++) id = `${prefix}_${suffix}`;
  const message = { id, type: "message", role: "assistant" };
  const part = { type: "output_text", text, annotations: [] };
  const item = { ...message, status: "completed", content: [part] };
  response.output = [...output, item];
  if (typeof response.output_text === "string") response.output_text += text;
  return { index: output.length, message, part, item };
}

function copyObject(value: unknown): JsonObject {
  const source = optionalObject(value);
  return copyExact(source, { ...source });
}

function mapObjects(source: unknown, map: (entry: JsonObject) => JsonObject): unknown {
  if (!Array.isArray(source)) return source;
  return source.map((entry) =>
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? map(entry as JsonObject)
      : entry,
  );
}

function mapText(source: JsonObject, field: string, map: MapText): JsonObject {
  const text = source[field];
  return typeof text === "string" && text
    ? copyExact(source, { ...source, [field]: map(text) })
    : source;
}

function mapChatChoice(
  choice: JsonObject,
  map: MapText,
  reasoningPath?: readonly string[],
): JsonObject {
  const result: JsonObject = copyExact(choice, { ...choice });
  delete result.logprobs;
  const customPath = customChatReasoningPath(reasoningPath);
  const [message] = mapObjects([choice.message], (source) => {
    const withStandardReasoning = mapText(source, "reasoning_content", map);
    const withReasoning = customPath
      ? mapChatReasoning(withStandardReasoning, customPath, map)
      : withStandardReasoning;
    let edited = false;
    const mapContent = (value: string) => {
      const replacement = map(value);
      edited ||= replacement !== value;
      return replacement;
    };
    const content: JsonObject = Array.isArray(withReasoning.content)
      ? copyExact(withReasoning, {
          ...withReasoning,
          content: mapObjects(withReasoning.content, (part) => mapText(part, "text", mapContent)),
        })
      : mapText(withReasoning, "content", mapContent);
    if (edited) delete content.annotations;
    const spoken = mapText(content, "refusal", map);
    const [audio] = mapObjects([spoken.audio], (sound) => {
      const transcribed = mapText(sound, "transcript", map);
      return typeof sound.data === "string"
        ? copyExact(transcribed, { ...transcribed, data: "" })
        : transcribed;
    }) as unknown[];
    return audio === undefined ? spoken : copyExact(spoken, { ...spoken, audio });
  }) as unknown[];
  if (message !== undefined) result.message = message;
  return result;
}

function mapCompletionChoice(choice: JsonObject, map: MapText): JsonObject {
  const result: JsonObject = copyExact(choice, { ...choice });
  delete result.logprobs;
  return mapText(result, "text", map);
}

function mapMessagesContent(source: unknown, map: MapText): unknown {
  const content = mapObjects(source, (block) =>
    block.type === "text" ? mapText(block, "text", map) : block,
  );
  return mapObjects(content, (block) => {
    if (!Array.isArray(block.citations)) return block;
    const citations = mapObjects(block.citations, (entry) => mapText(entry, "cited_text", map));
    return copyExact(block, { ...block, citations });
  });
}

function mapGeminiCandidate(candidate: JsonObject, map: MapText): JsonObject {
  const result = withoutGeminiSourceText(candidate);
  const content = optionalObject(candidate.content);
  if (Array.isArray(content.parts)) {
    const parts = mapObjects(content.parts, (part) =>
      part.thought === true ? part : mapText(part, "text", map),
    );
    result.content = copyExact(content, { ...content, parts });
  }
  return result;
}

function mapResponsesBody(body: JsonObject, map: MapText): JsonObject {
  let source = "";
  let approved = "";
  const mapPart = (part: JsonObject) => {
    const result = mapText(mapText(part, "text", map), "refusal", map);
    if (part.type === "output_text" && typeof part.text === "string") {
      source += part.text;
      approved += String(result.text);
      if (result.text !== part.text && Array.isArray(part.annotations)) result.annotations = [];
    }
    return withoutTokenScores(copyExact(result, { ...result }));
  };
  const output = mapObjects(body.output, (item) => {
    const result: JsonObject = copyExact(item, { ...item });
    for (const field of ["summary", "content"])
      if (Array.isArray(item[field])) result[field] = mapObjects(item[field], mapPart);
    return result;
  });
  const result: JsonObject = copyExact(body, { ...body, output });
  return body.output_text === source
    ? { ...result, output_text: approved }
    : mapText(result, "output_text", map);
}

function mapResponseTexts(
  body: JsonObject,
  operation: ReviewedOperation,
  map: MapText,
  reasoningPath?: readonly string[],
): JsonObject {
  if (operation === "responses") return mapResponsesBody(body, map);
  if (operation === "messages")
    return copyExact(body, { ...body, content: mapMessagesContent(body.content, map) });
  if (operation === "chat" || operation === "completions") {
    const choices = mapObjects(body.choices, (choice) =>
      operation === "chat"
        ? mapChatChoice(choice, map, reasoningPath)
        : mapCompletionChoice(choice, map),
    );
    return copyExact(body, { ...body, choices });
  }
  const candidates = mapObjects(body.candidates, (entry) => mapGeminiCandidate(entry, map));
  return copyExact(body, { ...body, candidates });
}

export function extractResponseText(
  body: JsonObject,
  operation: ReviewedOperation,
  reasoningPath?: readonly string[],
): string {
  const texts: string[] = [];
  mapResponseTexts(
    body,
    operation,
    (text) => {
      texts.push(text);
      return text;
    },
    reasoningPath,
  );
  return texts.join("");
}

export function hasGeneratedResponseOutput(
  body: JsonObject,
  operation: ReviewedOperation,
  reasoningPath?: readonly string[],
  usage?: Usage,
): boolean {
  const has = (items: unknown, matches: (item: JsonObject) => boolean) =>
    Array.isArray(items) && items.some((item) => matches(optionalObject(item)));
  const named = (name: unknown) => typeof name === "string" && name.trim().length > 0;
  if (extractResponseText(body, operation, reasoningPath)) return true;
  if (operation === "chat") {
    return has(body.choices, (choice) => {
      const message = optionalObject(choice.message);
      const data = optionalObject(message.audio).data;
      return (
        named(optionalObject(message.function_call).name) ||
        has(message.tool_calls, (call) => named(optionalObject(call.function).name)) ||
        Boolean(readChatReasoning(message, reasoningPath)) ||
        (typeof data === "string" && data.length > 0 && !hasMediaUsage("audio", usage))
      );
    });
  }
  if (operation === "responses")
    return has(
      body.output,
      (item) =>
        (item.type === "function_call" && named(item.name)) || isExtendedClientToolCall(item),
    );
  if (operation === "messages")
    return has(
      body.content,
      (part) =>
        (part.type === "tool_use" && named(part.name)) ||
        Boolean(part.type === "thinking" && part.thinking),
    );
  if (operation === "gemini")
    return has(body.candidates, (candidate) =>
      has(optionalObject(candidate.content).parts, (part) => {
        const media = geminiMediaKind(part);
        return Boolean(
          named(optionalObject(part.functionCall ?? part.function_call).name) ||
          (part.thought && part.text) ||
          (media && !hasMediaUsage(media, usage)),
        );
      }),
    );
  return false;
}

function appendResponseText(
  body: JsonObject,
  operation: ReviewedOperation,
  text: string,
  requestId: string,
): JsonObject {
  const result: JsonObject = copyExact(body, { ...body });
  if (operation === "responses") {
    appendNoticeMessage(result, text, requestId);
    return result;
  }
  if (operation === "messages") {
    const content = Array.isArray(body.content) ? body.content : [];
    result.content = [...content, { type: "text", text }];
    return result;
  }
  const field = operation === "gemini" ? "candidates" : "choices";
  const entries = Array.isArray(body[field]) ? body[field] : [];
  if (!entries.length) return body;
  const first = copyObject(entries[0]);
  if (operation === "completions") first.text = text;
  else if (operation === "chat") {
    const message = optionalObject(first.message);
    first.message = copyExact(message, { ...message, content: text });
  } else {
    const content = optionalObject(first.content);
    const parts = Array.isArray(content.parts) ? content.parts : [];
    first.content = copyExact(content, { role: "model", ...content, parts: [...parts, { text }] });
  }
  result[field] = [first, ...entries.slice(1)];
  return result;
}

export function replaceResponseText(
  body: JsonObject,
  operation: ReviewedOperation,
  source: string,
  approved: string,
  requestId: string,
  reasoningPath?: readonly string[],
): JsonObject {
  return source
    ? mapResponseTexts(body, operation, splitApprovedText(source, approved), reasoningPath)
    : appendResponseText(body, operation, approved, requestId);
}

export function optionalChatUsage(body: Record<string, unknown>, usage: Usage | undefined) {
  const choice =
    Array.isArray(body.choices) && body.choices.length === 1 ? body.choices[0] : undefined;
  if (
    !choice ||
    !["stop", "length"].includes(choice.finish_reason) ||
    choice.message?.role !== "assistant" ||
    typeof choice.message?.content !== "string" ||
    !choice.message.content ||
    !isPlainChatMessage(choice.message)
  )
    return false;
  if (!usage) return body.usage === undefined;
  const reported = body.usage as Record<string, unknown> | undefined;
  if (
    !reported ||
    ![reported.prompt_tokens, reported.completion_tokens, reported.total_tokens].every(
      Number.isSafeInteger,
    )
  )
    return false;
  return (
    String(reported.prompt_tokens) === usage.input_tokens &&
    String(reported.completion_tokens) === usage.output_tokens &&
    String(reported.total_tokens) ===
      String(BigInt(usage.input_tokens!) + BigInt(usage.output_tokens!))
  );
}
