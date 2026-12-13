import { ModelError, optionalObject, providerObject, text } from "../values/errors.ts";
import { copyExact } from "./json.ts";

export function requireResponseText(value: unknown): string {
  if (typeof value !== "string")
    throw new ModelError(502, "conversion_loss", "Invalid response text");
  return value;
}

export function readChatContent(content: unknown, requireTextParts = true): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) {
    if (requireTextParts && content !== null && content !== undefined)
      throw new ModelError(502, "conversion_loss", "Unsupported Chat response content");
    return [];
  }
  return content.flatMap((raw) => {
    const part = requireTextParts ? providerObject(raw) : optionalObject(raw);
    if (part.type === "text" && typeof part.text === "string") return [part.text];
    if (requireTextParts) throw new ModelError(502, "conversion_loss", "Unsupported response part");
    return [];
  });
}

export function customChatReasoningPath(path?: readonly string[]): readonly string[] | undefined {
  if (!path?.length) return undefined;
  if (path.length === 1 && path[0] === "reasoning_content") return undefined;
  return path;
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

export function mapChatReasoning(
  message: Record<string, unknown>,
  path: readonly string[],
  map: (value: string) => string,
): Record<string, unknown> {
  if (!path.length) return message;
  const current = readChatReasoning(message, path);
  if (!current) return message;
  const replacement = map(current);
  const update = (node: Record<string, unknown>, depth: number): Record<string, unknown> => {
    const key = path[depth]!;
    if (depth === path.length - 1) return copyExact(node, { ...node, [key]: replacement });
    const child = optionalObject(node[key]);
    return copyExact(node, { ...node, [key]: update(child, depth + 1) });
  };
  return update(message, 0);
}

export function omitChatPath(
  source: Record<string, unknown>,
  path: readonly string[],
): Record<string, unknown> {
  if (!path.length) return source;
  const key = path[0]!;
  if (!Object.hasOwn(source, key)) return source;
  const next: Record<string, unknown> = copyExact(source, { ...source });
  if (path.length === 1) {
    delete next[key];
    return next;
  }
  const child = optionalObject(source[key]);
  if (!Object.keys(child).length) return source;
  const pruned = omitChatPath(child, path.slice(1));
  if (Object.keys(pruned).length) next[key] = pruned;
  else delete next[key];
  return next;
}

export function nestChatPath(path: readonly string[], value: unknown): Record<string, unknown> {
  let result: unknown = value;
  for (let i = path.length - 1; i >= 0; i--) {
    result = { [path[i]!]: result };
  }
  return result as Record<string, unknown>;
}

export function readMessagesText(part: Record<string, unknown>, delta = false, convert = false) {
  if (part.type === (delta ? "text_delta" : "text"))
    return {
      type: "text",
      value:
        convert && (delta || part.text !== undefined)
          ? requireResponseText(part.text)
          : text(part.text),
    } as const;
  if (part.type === (delta ? "thinking_delta" : "thinking"))
    return { type: "reasoning", value: text(part.thinking) } as const;
}
