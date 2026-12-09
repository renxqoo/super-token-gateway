import { ModelError, optionalObject, providerObject, text } from "../values/errors.ts";

export function readChatContent(content: unknown, requireTextParts = true): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((raw) => {
    const part = requireTextParts ? providerObject(raw) : optionalObject(raw);
    if (part.type === "text") return typeof part.text === "string" ? [part.text] : [];
    if (requireTextParts) throw new ModelError(502, "conversion_loss", "Unsupported response part");
    return [];
  });
}

export function readChatReasoning(
  message: Record<string, unknown>,
  path?: readonly string[],
  requireText = false,
): string | undefined {
  let configured: unknown;
  if (path) {
    configured = message;
    for (const part of path) {
      const record = optionalObject(configured);
      configured = Object.hasOwn(record, part) ? record[part] : undefined;
      if (configured === undefined) break;
    }
  }
  if (typeof configured === "string") return configured;
  if (requireText && configured !== undefined && configured !== null)
    throw new ModelError(502, "conversion_loss", "Conversion cannot preserve upstream reasoning");
  return undefined;
}

export function readMessagesText(part: Record<string, unknown>, delta = false) {
  if (part.type === (delta ? "text_delta" : "text"))
    return { type: "text", value: text(part.text) } as const;
  if (part.type === (delta ? "thinking_delta" : "thinking"))
    return { type: "reasoning", value: text(part.thinking) } as const;
}
