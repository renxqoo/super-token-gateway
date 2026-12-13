import { ModelError, optionalObject } from "../values/errors.ts";
import type { Operation } from "../values/vocabulary.ts";
import { copyExact } from "./json.ts";
import { isResponsesToolResult } from "./responses-tools.ts";

function copyRequestObject(value: unknown): Record<string, unknown> {
  const source = optionalObject(value);
  return copyExact(source, { ...source });
}

export type TextTransform = (text: string) => Promise<{ blocked: boolean; text: string }>;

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
        const field = isResponsesToolResult(item.type) ? "output" : "content";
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
    throw new ModelError(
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
