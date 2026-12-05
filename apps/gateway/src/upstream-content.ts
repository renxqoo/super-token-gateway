import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import { copyExact, hasChatToolDelta, readChatReasoning } from "@gateway/protocol";
import { appendNoticeMessage, withoutTokenScores } from "./responses-moderation.ts";
import { splitApprovedText, withoutGeminiSourceText } from "./upstream-stream.ts";
import type { ReviewedOperation } from "./upstream-stream.ts";

function copyRequestObject(value: unknown): Record<string, unknown> {
  const source = optionalObject(value);
  return copyExact(source, { ...source });
}

type TextTransform = (text: string) => Promise<{ blocked: boolean; text: string }>;

async function transformJsonValueTexts(
  value: unknown,
  transform: TextTransform,
): Promise<{ blocked: true } | { blocked: false; changed: boolean; value: unknown }> {
  if (typeof value === "string") {
    if (!value) return { blocked: false, changed: false, value };
    const res = await transform(value);
    if (res.blocked) return { blocked: true };
    return { blocked: false, changed: res.text !== value, value: res.text };
  }
  if (Array.isArray(value)) {
    const next = copyExact(value, [...value]);
    let changed = false;
    for (let i = 0; i < next.length; i++) {
      const child = await transformJsonValueTexts(next[i], transform);
      if (child.blocked) return { blocked: true };
      if (child.changed) {
        next[i] = child.value;
        changed = true;
      }
    }
    return { blocked: false, changed, value: changed ? next : value };
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const next = copyExact(source, { ...source });
    let changed = false;
    for (const [k, v] of Object.entries(next)) {
      const child = await transformJsonValueTexts(v, transform);
      if (child.blocked) return { blocked: true };
      if (child.changed) {
        next[k] = child.value;
        changed = true;
      }
    }
    return { blocked: false, changed, value: changed ? next : value };
  }
  return { blocked: false, changed: false, value };
}

async function transformTextParts(
  source: unknown[],
  transform: TextTransform,
  reviewUnsignedThinking = false,
): Promise<{ blocked: true } | { blocked: false; parts: Record<string, unknown>[] | null }> {
  const parts = source.map(copyRequestObject);
  let changed = false;
  for (const part of parts) {
    const fields =
      part.type === "refusal"
        ? ["text", "refusal"]
        : reviewUnsignedThinking && part.type === "thinking" && part.signature === undefined
          ? ["thinking"]
          : ["text"];
    for (const field of fields) {
      const sourceText = part[field];
      if (typeof sourceText === "string" && sourceText.length > 0) {
        const res = await transform(sourceText);
        if (res.blocked) return { blocked: true };
        if (res.text !== sourceText) {
          part[field] = res.text;
          changed = true;
        }
      } else if (part.type === "tool_result") {
        if (typeof part.content === "string" && part.content.length > 0) {
          const res = await transform(part.content);
          if (res.blocked) return { blocked: true };
          if (res.text !== part.content) {
            part.content = res.text;
            changed = true;
          }
        } else if (Array.isArray(part.content)) {
          const nested = await transformTextParts(part.content, transform);
          if (nested.blocked) return { blocked: true };
          if (nested.parts) {
            part.content = nested.parts;
            changed = true;
          }
        }
      }
    }
    for (const fnKey of ["functionResponse", "function_response"] as const) {
      const rawFn = part[fnKey];
      if (rawFn !== null && typeof rawFn === "object" && !Array.isArray(rawFn)) {
        const fnObj = rawFn as Record<string, unknown>;
        if (fnObj.response !== undefined) {
          const transformed = await transformJsonValueTexts(fnObj.response, transform);
          if (transformed.blocked) return { blocked: true };
          if (transformed.changed) {
            part[fnKey] = copyExact(fnObj, { ...fnObj, response: transformed.value });
            changed = true;
          }
        }
      }
    }
  }
  return { blocked: false, parts: changed ? parts : null };
}

function hasTokenIds(value: unknown): boolean {
  return typeof value === "number" || (Array.isArray(value) && value.some(hasTokenIds));
}

export async function transformRequestTexts(
  body: Record<string, unknown>,
  operation: Operation,
  transform: TextTransform,
): Promise<{ blocked: boolean; body: Record<string, unknown> }> {
  if (operation === "messages" || (operation === "chat" && Array.isArray(body.messages))) {
    let changed = false;
    let nextSystem = body.system;
    if (operation === "messages" && typeof body.system === "string" && body.system.length > 0) {
      const res = await transform(body.system);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.system) {
        nextSystem = res.text;
        changed = true;
      }
    } else if (operation === "messages" && Array.isArray(body.system)) {
      const sys = await transformTextParts(body.system, transform);
      if (sys.blocked) return { blocked: true, body };
      if (sys.parts) {
        nextSystem = sys.parts;
        changed = true;
      }
    }
    const messages = Array.isArray(body.messages) ? body.messages.map(copyRequestObject) : null;
    if (messages) {
      for (const msg of messages) {
        if (typeof msg.content === "string" && msg.content.length > 0) {
          const res = await transform(msg.content);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== msg.content) {
            msg.content = res.text;
            changed = true;
          }
        } else if (Array.isArray(msg.content)) {
          const transformed = await transformTextParts(
            msg.content,
            transform,
            operation === "messages" && msg.role === "assistant",
          );
          if (transformed.blocked) return { blocked: true, body };
          if (transformed.parts) {
            msg.content = transformed.parts;
            changed = true;
          }
        }
        if (
          operation === "chat" &&
          msg.role === "assistant" &&
          typeof msg.refusal === "string" &&
          msg.refusal
        ) {
          const res = await transform(msg.refusal);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== msg.refusal) {
            msg.refusal = res.text;
            changed = true;
          }
        }
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...(nextSystem !== body.system ? { system: nextSystem } : {}),
        ...(messages ? { messages } : {}),
      }),
    };
  }

  if (operation === "responses") {
    let changed = false;
    let nextInstructions = body.instructions;
    if (typeof body.instructions === "string" && body.instructions.length > 0) {
      const res = await transform(body.instructions);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.instructions) {
        nextInstructions = res.text;
        changed = true;
      }
    }
    let nextInput = body.input;
    if (typeof body.input === "string" && body.input.length > 0) {
      const res = await transform(body.input);
      if (res.blocked) return { blocked: true, body };
      if (res.text !== body.input) {
        nextInput = res.text;
        changed = true;
      }
    } else if (Array.isArray(body.input)) {
      const items = body.input.map(copyRequestObject);
      let inputChanged = false;
      for (const item of items) {
        const field = item.type === "function_call_output" ? "output" : "content";
        const content = item[field];
        if (typeof content === "string" && content.length > 0) {
          const res = await transform(content);
          if (res.blocked) return { blocked: true, body };
          if (res.text !== content) {
            item[field] = res.text;
            inputChanged = true;
          }
        } else if (Array.isArray(content)) {
          const transformed = await transformTextParts(content, transform);
          if (transformed.blocked) return { blocked: true, body };
          if (transformed.parts) {
            item[field] = transformed.parts;
            inputChanged = true;
          }
        }
      }
      if (inputChanged) {
        nextInput = items;
        changed = true;
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...(nextInstructions !== body.instructions ? { instructions: nextInstructions } : {}),
        ...(nextInput !== body.input ? { input: nextInput } : {}),
      }),
    };
  }

  if (operation === "gemini") {
    let changed = false;
    const systemUpdates: Record<string, unknown> = {};
    for (const key of ["systemInstruction", "system_instruction"] as const) {
      const sysObj = optionalObject(body[key]);
      if (Array.isArray(sysObj.parts)) {
        const sys = await transformTextParts(sysObj.parts, transform);
        if (sys.blocked) return { blocked: true, body };
        if (sys.parts) {
          systemUpdates[key] = copyExact(sysObj, { ...sysObj, parts: sys.parts });
          changed = true;
        }
      }
    }
    const contents = Array.isArray(body.contents) ? body.contents.map(copyRequestObject) : null;
    if (contents) {
      for (const c of contents) {
        if (Array.isArray(c.parts)) {
          const transformed = await transformTextParts(c.parts, transform);
          if (transformed.blocked) return { blocked: true, body };
          if (transformed.parts) {
            c.parts = transformed.parts;
            changed = true;
          }
        }
      }
    }
    if (!changed) return { blocked: false, body };
    return {
      blocked: false,
      body: copyExact(body, {
        ...body,
        ...systemUpdates,
        ...(contents ? { contents } : {}),
      }),
    };
  }

  if (hasTokenIds(body.prompt)) {
    throw new GatewayError(
      400,
      "invalid_request",
      "Token ID prompts are not supported while input review is enabled",
    );
  }
  let next = body;
  for (const field of ["prompt", "suffix", "input", "text", "lyrics"]) {
    const value = body[field];
    const texts: unknown[] = Array.isArray(value) ? copyExact(value, [...value]) : [value];
    let changed = false;
    for (const [index, text] of texts.entries()) {
      if (typeof text !== "string" || text.length === 0) continue;
      const res = await transform(text);
      if (res.blocked) return { blocked: true, body };
      if (res.text === text) continue;
      texts[index] = res.text;
      changed = true;
    }
    if (changed)
      next = copyExact(next, { ...next, [field]: Array.isArray(value) ? texts : texts[0] });
  }
  return { blocked: false, body: next };
}

type JsonObject = Record<string, unknown>;
type MapText = (text: string) => string;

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
  const reasoningKey =
    reasoningPath?.length === 1 && reasoningPath[0] !== "reasoning_content"
      ? reasoningPath[0]
      : undefined;
  const [message] = mapObjects([choice.message], (source) => {
    const withStandardReasoning = mapText(source, "reasoning_content", map);
    const withReasoning = reasoningKey
      ? mapText(withStandardReasoning, reasoningKey, map)
      : withStandardReasoning;
    const content: JsonObject = Array.isArray(withReasoning.content)
      ? copyExact(withReasoning, {
          ...withReasoning,
          content: mapObjects(withReasoning.content, (part) => mapText(part, "text", map)),
        })
      : mapText(withReasoning, "content", map);
    if (typeof withReasoning.content === "string" && content.content !== withReasoning.content)
      delete content.annotations;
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
): boolean {
  const has = (items: unknown, matches: (item: JsonObject) => boolean) =>
    Array.isArray(items) && items.some((item) => matches(optionalObject(item)));
  if (extractResponseText(body, operation, reasoningPath)) return true;
  if (operation === "chat") {
    return has(body.choices, (choice) => {
      const message = optionalObject(choice.message);
      return hasChatToolDelta(message) || Boolean(readChatReasoning(message, reasoningPath));
    });
  }
  if (operation === "responses")
    return has(
      body.output,
      (item) => item.type === "function_call" || item.type === "custom_tool_call",
    );
  if (operation === "messages")
    return has(
      body.content,
      (part) => part.type === "tool_use" || Boolean(part.type === "thinking" && part.thinking),
    );
  if (operation === "gemini")
    return has(body.candidates, (candidate) =>
      has(optionalObject(candidate.content).parts, (part) =>
        Boolean(part.functionCall || (part.thought && part.text)),
      ),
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
  const first = copyRequestObject(entries[0]);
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
