import { optionalObject } from "../values/errors.ts";
import type { Operation } from "../values/vocabulary.ts";

const SYSTEM_LIMIT = 4096;
const TURN_LIMIT = 4096;
const TURN_HEAD = 3072;
const TURN_TAIL = 1024;
const TOOLS_LIMIT = 2048;
const MEDIA_EDGE = 256;
const AUTO_MIN_CHARS = 3000;

export type ConversationPrefixSignal = {
  previousResponseId?: string | undefined;
  hasExplicitCacheControl: boolean;
  extendedCacheTtl: boolean;
  fingerprintSource?: string | undefined;
};

function clipLinear(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit);
}

function clipTurn(text: string): string {
  if (text.length <= TURN_LIMIT) return text;
  return `${text.slice(0, TURN_HEAD)}\u001f${text.slice(text.length - TURN_TAIL)}`;
}

function mediaPlaceholder(mime: string, data: string): string {
  const head = data.slice(0, MEDIA_EDGE);
  const tail = data.length > MEDIA_EDGE ? data.slice(data.length - MEDIA_EDGE) : "";
  return `[media:${mime}:${data.length}:${head}:${tail}]`;
}

function inspectCacheMarkers(
  value: unknown,
  flags: { explicit: boolean; extended: boolean },
  depth = 0,
): void {
  if (!value || typeof value !== "object" || depth > 5) return;
  if (Array.isArray(value)) {
    const bound = Math.min(value.length, 64);
    for (let i = 0; i < bound; i++) inspectCacheMarkers(value[i], flags, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  if (obj.cache_control && typeof obj.cache_control === "object") {
    flags.explicit = true;
    const ttl = (obj.cache_control as Record<string, unknown>).ttl;
    if (ttl === "1h" || ttl === "12h" || ttl === "24h") flags.extended = true;
  }
  if (obj.prompt_cache_options && typeof obj.prompt_cache_options === "object") {
    flags.explicit = true;
    const ttl = (obj.prompt_cache_options as Record<string, unknown>).ttl;
    if (ttl === "1h" || ttl === "12h" || ttl === "24h") flags.extended = true;
  }
  if (typeof obj.prompt_cache_retention === "string") {
    flags.explicit = true;
    if (obj.prompt_cache_retention === "24h") flags.extended = true;
  }
  if (obj.content !== undefined) inspectCacheMarkers(obj.content, flags, depth + 1);
  if (obj.parts !== undefined) inspectCacheMarkers(obj.parts, flags, depth + 1);
}

function extractPartText(entry: unknown, flags: { explicit: boolean; extended: boolean }): string {
  if (typeof entry === "string") return entry;
  const part = optionalObject(entry);
  inspectCacheMarkers(part, flags, 0);
  if (typeof part.text === "string") return part.text;
  if (typeof part.refusal === "string") return part.refusal;
  if (part.type === "image_url") {
    const img = optionalObject(part.image_url);
    const url = typeof img.url === "string" ? img.url : "";
    return url ? mediaPlaceholder("image_url", url) : "[image_url]";
  }
  if (part.type === "image" || part.type === "document") {
    const src = optionalObject(part.source);
    const mime = typeof src.media_type === "string" ? src.media_type : String(part.type);
    const data =
      typeof src.data === "string" ? src.data : typeof src.url === "string" ? src.url : "";
    return mediaPlaceholder(mime, data);
  }
  if (part.type === "input_image" || part.type === "input_file" || part.type === "input_audio") {
    const raw =
      typeof part.image_url === "string"
        ? part.image_url
        : typeof part.file_data === "string"
          ? part.file_data
          : typeof part.file_url === "string"
            ? part.file_url
            : typeof part.data === "string"
              ? part.data
              : "";
    return mediaPlaceholder(String(part.type), raw);
  }
  const inline = optionalObject(part.inlineData ?? part.inline_data);
  if (typeof inline.data === "string") {
    const mime =
      typeof inline.mimeType === "string"
        ? inline.mimeType
        : typeof inline.mime_type === "string"
          ? inline.mime_type
          : "inline";
    return mediaPlaceholder(mime, inline.data);
  }
  const fileData = optionalObject(part.fileData ?? part.file_data);
  if (typeof fileData.fileUri === "string" || typeof fileData.file_uri === "string") {
    const uri = String(fileData.fileUri ?? fileData.file_uri);
    return mediaPlaceholder("file_uri", uri);
  }
  if (part.type === "tool_result" || part.type === "search_result") {
    return extractContentText(part.content, flags, TURN_LIMIT);
  }
  return "";
}

function extractContentText(
  content: unknown,
  flags: { explicit: boolean; extended: boolean },
  budget: number,
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const pieces: string[] = [];
  let length = 0;
  for (let i = 0; i < content.length; i++) {
    const piece = extractPartText(content[i], flags);
    if (!piece) continue;
    pieces.push(piece);
    length += piece.length;
    if (length > budget * 2 && i < content.length - 1) {
      const tail = extractPartText(content[content.length - 1], flags);
      if (tail) pieces.push(tail);
      break;
    }
  }
  return pieces.join("\n");
}

function extractToolsSignature(
  rawTools: unknown,
  flags: { explicit: boolean; extended: boolean },
): string {
  if (!Array.isArray(rawTools) || rawTools.length === 0) return "";
  const entries: string[] = [];
  for (const raw of rawTools) {
    const tool = optionalObject(raw);
    inspectCacheMarkers(tool, flags, 0);
    if (Array.isArray(tool.functionDeclarations)) {
      for (const declRaw of tool.functionDeclarations) {
        const decl = optionalObject(declRaw);
        const name = typeof decl.name === "string" ? decl.name : "";
        const props = optionalObject(optionalObject(decl.parameters).properties);
        const keys = Object.keys(props).sort().join(",");
        if (name) entries.push(`${name}(${keys})`);
      }
      continue;
    }
    if (Array.isArray(tool.function_declarations)) {
      for (const declRaw of tool.function_declarations) {
        const decl = optionalObject(declRaw);
        const name = typeof decl.name === "string" ? decl.name : "";
        const props = optionalObject(optionalObject(decl.parameters).properties);
        const keys = Object.keys(props).sort().join(",");
        if (name) entries.push(`${name}(${keys})`);
      }
      continue;
    }
    const fn = optionalObject(tool.function);
    const name =
      typeof fn.name === "string"
        ? fn.name
        : typeof tool.name === "string"
          ? tool.name
          : typeof tool.type === "string"
            ? tool.type
            : "";
    const schema = optionalObject(fn.parameters ?? tool.input_schema ?? tool.parameters);
    const props = optionalObject(schema.properties);
    const keys = Object.keys(props).sort().join(",");
    if (name) entries.push(`${name}(${keys})`);
  }
  if (entries.length === 0) return "";
  entries.sort();
  return clipLinear(entries.join(";"), TOOLS_LIMIT);
}

export function extractConversationPrefixSignal(
  operation: Operation,
  body: Record<string, unknown>,
  initialChars?: number,
): ConversationPrefixSignal {
  const flags = { explicit: false, extended: false };
  inspectCacheMarkers(body, flags, 0);

  if (
    operation !== "chat" &&
    operation !== "responses" &&
    operation !== "messages" &&
    operation !== "gemini"
  ) {
    return {
      hasExplicitCacheControl: flags.explicit,
      extendedCacheTtl: flags.extended,
    };
  }

  let previousResponseId: string | undefined;
  let systemRaw = "";
  let firstTurnRaw = "";

  if (operation === "chat") {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const sysChunks: string[] = [];
    for (const raw of messages) {
      const msg = optionalObject(raw);
      const role = typeof msg.role === "string" ? msg.role : "";
      if (role === "system" || role === "developer") {
        if (!firstTurnRaw) {
          const txt = extractContentText(msg.content, flags, SYSTEM_LIMIT);
          if (txt) sysChunks.push(txt);
        }
      } else if (!firstTurnRaw) {
        const txt = extractContentText(msg.content, flags, TURN_LIMIT);
        if (txt) firstTurnRaw = txt;
      } else {
        inspectCacheMarkers(msg, flags, 0);
      }
    }
    systemRaw = sysChunks.join("\n");
  } else if (operation === "messages") {
    systemRaw = extractContentText(body.system, flags, SYSTEM_LIMIT);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    for (let i = 0; i < messages.length; i++) {
      const msg = optionalObject(messages[i]);
      if (!firstTurnRaw) {
        const txt = extractContentText(msg.content, flags, TURN_LIMIT);
        if (txt) firstTurnRaw = txt;
      } else {
        inspectCacheMarkers(msg, flags, 0);
      }
    }
  } else if (operation === "responses") {
    if (typeof body.previous_response_id === "string" && body.previous_response_id.trim()) {
      previousResponseId = body.previous_response_id.trim().slice(0, 128);
    }
    const sysChunks: string[] = [];
    if (typeof body.instructions === "string" && body.instructions) {
      sysChunks.push(body.instructions);
    }
    const rawInput = body.input;
    if (typeof rawInput === "string") {
      firstTurnRaw = rawInput;
    } else if (Array.isArray(rawInput)) {
      for (const raw of rawInput) {
        const item = optionalObject(raw);
        const role = typeof item.role === "string" ? item.role : "";
        if (role === "system" || role === "developer") {
          if (!firstTurnRaw) {
            const txt = extractContentText(item.content, flags, SYSTEM_LIMIT);
            if (txt) sysChunks.push(txt);
          }
        } else if (!firstTurnRaw) {
          const txt = extractContentText(item.content ?? item.text ?? raw, flags, TURN_LIMIT);
          if (txt) firstTurnRaw = txt;
        } else {
          inspectCacheMarkers(item, flags, 0);
        }
      }
    }
    systemRaw = sysChunks.join("\n");
  } else if (operation === "gemini") {
    const sysObj = optionalObject(body.systemInstruction ?? body.system_instruction);
    systemRaw = extractContentText(sysObj.parts ?? sysObj, flags, SYSTEM_LIMIT);
    const contents = Array.isArray(body.contents) ? body.contents : [];
    for (let i = 0; i < contents.length; i++) {
      const content = optionalObject(contents[i]);
      if (!firstTurnRaw) {
        const txt = extractContentText(content.parts ?? content, flags, TURN_LIMIT);
        if (txt) firstTurnRaw = txt;
      } else {
        inspectCacheMarkers(content, flags, 0);
      }
    }
  }

  const toolsSig = extractToolsSignature(body.tools, flags);

  const shortWithoutCache =
    !flags.explicit &&
    !previousResponseId &&
    initialChars !== undefined &&
    initialChars < AUTO_MIN_CHARS;
  if (shortWithoutCache) {
    return {
      hasExplicitCacheControl: false,
      extendedCacheTtl: false,
    };
  }

  const systemPart = clipLinear(systemRaw, SYSTEM_LIMIT);
  const firstTurnPart = clipTurn(firstTurnRaw);
  const hasAnchor = Boolean(systemPart || firstTurnPart || toolsSig);
  return {
    ...(previousResponseId ? { previousResponseId } : {}),
    hasExplicitCacheControl: flags.explicit,
    extendedCacheTtl: flags.extended,
    ...(hasAnchor ? { fingerprintSource: `${systemPart}\0${firstTurnPart}\0${toolsSig}` } : {}),
  };
}
