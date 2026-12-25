import { ModelError, optionalObject } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { stringifyExact } from "./json.ts";
import { hasConversationCompletion } from "./finish.ts";
import { readChatReasoning } from "./conversation-text.ts";

const encoder = new TextEncoder();
const SHARED_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const SHARED_UTF8_DECODER_KEEP_BOM = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const DONE_SSE_BYTES = encoder.encode("data: [DONE]\n\n");
const nativeBuffer = (globalThis as { Buffer?: { byteLength(value: string): number } }).Buffer;
const utf8Bytes = nativeBuffer?.byteLength ?? ((value: string) => encoder.encode(value).byteLength);

export interface SSEEvent {
  event: string;
  data: string;
  id: string;
  wire: string;
  wireBytes?: Uint8Array;
}

export type StreamFrames = { events: SSEEvent[]; error?: ModelError };

function incompleteUtf8Length(bytes: Uint8Array): number {
  let index = bytes.length - 1;
  const limit = Math.max(0, bytes.length - 4);
  while (index > limit && (bytes[index]! & 0xc0) === 0x80) index--;
  const lead = bytes[index];
  if (lead === undefined || lead < 0xc2 || lead > 0xf4) return 0;
  const width = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
  const remaining = bytes.length - index;
  return remaining < width ? remaining : 0;
}

function decodeValidLines(bytes: Uint8Array, first: boolean): string {
  let start = 0;
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte !== 13 && byte !== 10) continue;
    if (byte === 13 && bytes[i + 1] === 10) i++;
    try {
      const decoder = first && start === 0 ? SHARED_UTF8_DECODER : SHARED_UTF8_DECODER_KEEP_BOM;
      lines.push(decoder.decode(bytes.subarray(start, i + 1)));
    } catch {
      break;
    }
    start = i + 1;
  }
  return lines.join("");
}

export function hasChatToolDelta(delta: Record<string, unknown>): boolean {
  const legacy = optionalObject(delta.function_call);
  if (
    (typeof legacy.name === "string" && legacy.name.length > 0) ||
    (typeof legacy.arguments === "string" && legacy.arguments.length > 0)
  )
    return true;
  return (
    Array.isArray(delta.tool_calls) &&
    delta.tool_calls.some((raw: unknown) => {
      const call = optionalObject(raw);
      const fn = optionalObject(call.function);
      return (
        (typeof call.id === "string" && call.id.length > 0) ||
        (typeof fn.name === "string" && fn.name.length > 0) ||
        (typeof fn.arguments === "string" && fn.arguments.length > 0)
      );
    })
  );
}

const nonempty = (value: unknown) => typeof value === "string" && value.length > 0;

export function hasChatTextDelta(delta: Record<string, unknown>): boolean {
  return (
    nonempty(delta.content) ||
    nonempty(delta.refusal) ||
    (Array.isArray(delta.content) &&
      delta.content.some((part) => nonempty(optionalObject(part).text)))
  );
}

export function hasSseText(event: SSEEvent, protocol: Protocol): boolean {
  if (!event.data || event.data === "[DONE]" || event.event === "error") return false;
  let body: Record<string, unknown>;
  try {
    body = optionalObject(JSON.parse(event.data));
  } catch {
    return false;
  }
  if (body.error || body.type === "error" || body.type === "response.failed") return false;
  const type = body.type ?? event.event;
  if (protocol === "chat")
    return (
      Array.isArray(body.choices) &&
      body.choices.some((choice) => hasChatTextDelta(optionalObject(optionalObject(choice).delta)))
    );
  if (protocol === "messages") {
    const delta = optionalObject(body.delta);
    const block = optionalObject(body.content_block);
    return (
      (type === "content_block_delta" && delta.type === "text_delta" && nonempty(delta.text)) ||
      (type === "content_block_start" && block.type === "text" && nonempty(block.text))
    );
  }
  if (protocol === "responses")
    return (
      (type === "response.output_text.delta" || type === "response.refusal.delta") &&
      nonempty(body.delta)
    );
  return (
    Array.isArray(body.candidates) &&
    body.candidates.some((candidate) => {
      const parts = optionalObject(optionalObject(candidate).content).parts;
      return (
        Array.isArray(parts) &&
        parts.some((item) => {
          const part = optionalObject(item);
          return part.thought !== true && nonempty(part.text);
        })
      );
    })
  );
}

export function hasSseSubstantiveContent(
  event: SSEEvent,
  protocol: Protocol,
  {
    includeCompletion = false,
    chatReasoningPath,
  }: { includeCompletion?: boolean; chatReasoningPath?: readonly string[] | undefined } = {},
): boolean {
  if (!event.data || event.data === "[DONE]" || event.event === "error" || event.event === "ping") {
    return false;
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(event.data);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    body = optionalObject(parsed);
  } catch {
    return false;
  }
  if (body.error || body.type === "error" || body.type === "response.failed") return false;
  const type = body.type ?? event.event;
  if (type === "ping") return false;
  if (
    includeCompletion &&
    (protocol === "messages"
      ? type === "message_stop"
      : protocol !== "chat" && hasConversationCompletion(protocol, body, type))
  ) {
    return true;
  }
  if (protocol === "chat") {
    return (
      Array.isArray(body.choices) &&
      body.choices.some((choice) => {
        const delta = optionalObject(optionalObject(choice).delta);
        const audio = optionalObject(delta.audio);
        return (
          hasChatTextDelta(delta) ||
          hasChatToolDelta(delta) ||
          nonempty(audio.data) ||
          nonempty(audio.transcript) ||
          nonempty(delta.reasoning_content) ||
          nonempty(delta.reasoning) ||
          nonempty(readChatReasoning(delta, chatReasoningPath))
        );
      })
    );
  }
  if (protocol === "messages") {
    const delta = optionalObject(body.delta);
    const block = optionalObject(body.content_block);
    return (
      (type === "content_block_delta" &&
        ((delta.type === "text_delta" && nonempty(delta.text)) ||
          (delta.type === "thinking_delta" && nonempty(delta.thinking)) ||
          (delta.type === "input_json_delta" && nonempty(delta.partial_json)))) ||
      (type === "content_block_start" &&
        ((block.type === "text" && nonempty(block.text)) ||
          (block.type === "thinking" && nonempty(block.thinking)) ||
          block.type === "tool_use"))
    );
  }
  if (protocol === "responses") {
    if (
      (type === "response.output_text.delta" ||
        type === "response.refusal.delta" ||
        type === "response.reasoning_summary_text.delta" ||
        type === "response.reasoning_text.delta" ||
        type === "response.custom_tool_call_input.delta" ||
        type === "response.code_interpreter_call_code.delta" ||
        type === "response.function_call_arguments.delta") &&
      nonempty(body.delta)
    ) {
      return true;
    }
    if (
      ((type === "response.output_text.done" ||
        type === "response.reasoning_text.done" ||
        type === "response.reasoning_summary_text.done") &&
        nonempty(body.text)) ||
      (type === "response.refusal.done" && nonempty(body.refusal))
    )
      return true;
    if (
      type === "response.content_part.added" ||
      type === "response.content_part.done" ||
      type === "response.reasoning_summary_part.added" ||
      type === "response.reasoning_summary_part.done"
    ) {
      const part = optionalObject(body.part);
      return nonempty(part.text) || nonempty(part.refusal);
    }
    if (type === "response.output_item.added" || type === "response.output_item.done") {
      const item = optionalObject(body.item);
      return (
        item.type === "function_call" ||
        item.type === "reasoning" ||
        (Array.isArray(item.content) &&
          item.content.some((value) => {
            const part = optionalObject(value);
            return nonempty(part.text) || nonempty(part.refusal);
          }))
      );
    }
    return false;
  }
  return (
    Array.isArray(body.candidates) &&
    body.candidates.some((candidate) => {
      const parts = optionalObject(optionalObject(candidate).content).parts;
      return (
        Array.isArray(parts) &&
        parts.some((item) => {
          const part = optionalObject(item);
          const media = optionalObject(
            part.inlineData ?? part.inline_data ?? part.fileData ?? part.file_data,
          );
          return (
            nonempty(part.text) ||
            Boolean(part.functionCall || part.function_call) ||
            nonempty(media.data) ||
            nonempty(media.fileUri ?? media.file_uri)
          );
        })
      );
    })
  );
}

const CONTEXT_WINDOW_ERROR_CODES = new Set([
  "context_length_exceeded",
  "string_above_max_length",
  "max_tokens_exceeded",
  "prompt_too_long",
  "input_too_long",
  "request_too_large",
]);
const CONTEXT_WINDOW_ERROR_MESSAGE =
  /\b(?:maximum context length|context length exceeded|prompt is too long|exceeds the maximum number of tokens|input is too long|token count exceeds|too many tokens|context window)\b/i;
const CONTENT_POLICY_ERROR_CODES = new Set([
  "content_policy_violation",
  "content_filter",
  "content_filtered",
  "prohibited_content",
  "safety",
  "moderation_blocked",
]);
const CONTENT_POLICY_ERROR_MESSAGE =
  /\b(?:content policy|content management policy|safety policy|violates?[^.\n]{0,40}safety|flagged by[^.\n]{0,40}moderation|blocked by[^.\n]{0,40}safety)\b/i;

export type UpstreamSemanticErrorKind = "context_window_exceeded" | "content_policy_violation";

export function classifyUpstreamSemanticError(
  status: number,
  body: unknown,
): UpstreamSemanticErrorKind | null {
  if (status !== 400 && status !== 403 && status !== 413 && status !== 422) return null;
  const root = optionalObject(body);
  const errObj = optionalObject(root.error ?? root);
  const codes = [errObj.code, errObj.type, errObj.status, root.code, root.type].flatMap((value) =>
    typeof value === "string" ? [value.toLowerCase()] : [],
  );
  const message =
    typeof errObj.message === "string"
      ? errObj.message
      : typeof root.message === "string"
        ? root.message
        : "";
  if (
    status !== 403 &&
    (codes.some((code) => CONTEXT_WINDOW_ERROR_CODES.has(code)) ||
      CONTEXT_WINDOW_ERROR_MESSAGE.test(message))
  ) {
    return "context_window_exceeded";
  }
  if (
    status !== 413 &&
    (codes.some((code) => CONTENT_POLICY_ERROR_CODES.has(code)) ||
      CONTENT_POLICY_ERROR_MESSAGE.test(message))
  ) {
    return "content_policy_violation";
  }
  return null;
}

const QUOTA_DEPLETED_PATTERN =
  /\b(?:insufficient_quota|quota_exceeded|billing_hard_limit|credit_balance|credit balance is too low|exceeded your current quota|spending limit|insufficient balance|account balance)\b/i;

const AUTH_FAILURE_PATTERN =
  /\b(?:invalid_api_key|authentication_error|invalid_x_api_key|api_key_invalid|expired_api_key|unauthorized|permission_error)\b/i;

export function classifyUpstreamErrorSubcode(
  status: number,
  body: unknown,
): "upstream_quota_depleted" | "auth_error" | "rate_limited_429" | null {
  if (status === 402) return "upstream_quota_depleted";
  const root = optionalObject(body);
  const errObj = optionalObject(root.error ?? root);
  const combined = [
    typeof errObj.code === "string" ? errObj.code : "",
    typeof errObj.type === "string" ? errObj.type : "",
    typeof errObj.status === "string" ? errObj.status : "",
    typeof errObj.message === "string" ? errObj.message : "",
    typeof root.message === "string" ? root.message : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (combined && QUOTA_DEPLETED_PATTERN.test(combined)) {
    return "upstream_quota_depleted";
  }
  if (status === 401 || (status === 403 && (!combined || AUTH_FAILURE_PATTERN.test(combined)))) {
    return "auth_error";
  }
  if (status === 429) return "rate_limited_429";
  return null;
}

export class SSEParser {
  private utf8Tail: Uint8Array | undefined;
  private error: ModelError | undefined;
  private seenBytes = false;
  private buffer = "";
  private eventLines: string[] = [];
  private eventSize = 0;
  private trailingBytes = 0;
  constructor(private readonly maxBytes = 1_048_576) {}

  feed(chunk: Uint8Array, flush = false): SSEEvent[] {
    const { events, error } = this.read(chunk, flush);
    if (error) throw error;
    return events;
  }

  read(chunk: Uint8Array, flush = false): StreamFrames {
    if (this.error) return { events: [], error: this.error };
    const hadBuffered = this.buffer.length > 0;
    const combined = this.utf8Tail ? new Uint8Array(this.utf8Tail.length + chunk.length) : chunk;
    if (this.utf8Tail) {
      combined.set(this.utf8Tail);
      combined.set(chunk, this.utf8Tail.length);
    }
    const pending = flush ? 0 : incompleteUtf8Length(combined);
    const bytes = pending ? combined.subarray(0, combined.length - pending) : combined;
    this.utf8Tail = pending ? combined.slice(-pending) : undefined;
    const decoder = this.seenBytes ? SHARED_UTF8_DECODER_KEEP_BOM : SHARED_UTF8_DECODER;
    let invalidUtf8 = false;
    let decoded: string;
    try {
      decoded = bytes.length ? decoder.decode(bytes) : "";
    } catch {
      decoded = decodeValidLines(bytes, !this.seenBytes);
      invalidUtf8 = true;
    }
    this.seenBytes ||= bytes.length > 0;
    const canSliceAscii = !hadBuffered && bytes === chunk && decoded.length === chunk.byteLength;
    if (decoded.length > 0) this.buffer = hadBuffered ? this.buffer + decoded : decoded;
    const buf = this.buffer;
    const len = buf.length;
    const events: SSEEvent[] = [];
    let start = 0;
    const hasCr = buf.indexOf("\r") !== -1;
    const sliceAscii = canSliceAscii && !hasCr;
    let eventStart = -1;
    while (start < len) {
      let i: number;
      if (!hasCr) {
        i = buf.indexOf("\n", start);
        if (i === -1) break;
      } else {
        const nl = buf.indexOf("\n", start);
        const cr = buf.indexOf("\r", start);
        if (nl === -1 && cr === -1) break;
        i = nl === -1 ? cr : cr === -1 ? nl : nl < cr ? nl : cr;
        if (i === cr && i + 1 === len && !flush && !invalidUtf8 && pending === 0) break;
      }
      const lineStart = start;
      const line = buf.slice(start, i);
      start = hasCr && buf.charCodeAt(i) === 13 && buf.charCodeAt(i + 1) === 10 ? i + 2 : i + 1;
      this.eventSize += sliceAscii ? start - lineStart : utf8Bytes(line) + start - i;
      if (this.eventSize > this.maxBytes) return this.fail(events, "SSE event exceeds limit");
      if (line !== "") {
        if (this.eventLines.length === 0) eventStart = sliceAscii ? lineStart : -1;
        this.eventLines.push(line);
        continue;
      }
      if (this.eventLines.length) {
        const lines = this.eventLines;
        this.eventLines = [];
        this.eventSize = 0;
        if (lines.length === 1 && lines[0]!.startsWith("data: ")) {
          const single = lines[0]!;
          const ev: SSEEvent = {
            event: "message",
            id: "",
            data: single.slice(6),
            wire: `${single}\n\n`,
          };
          if (eventStart >= 0) ev.wireBytes = chunk.subarray(eventStart, start);
          events.push(ev);
        } else if (
          lines.length === 2 &&
          lines[0]!.startsWith("event: ") &&
          lines[1]!.startsWith("data: ")
        ) {
          const first = lines[0]!;
          const second = lines[1]!;
          const ev: SSEEvent = {
            event: first.slice(7),
            id: "",
            data: second.slice(6),
            wire: `${first}\n${second}\n\n`,
          };
          if (eventStart >= 0) ev.wireBytes = chunk.subarray(eventStart, start);
          events.push(ev);
        } else {
          const data: string[] = [];
          let event = "message";
          let id = "";
          for (let j = 0; j < lines.length; j++) {
            const current = lines[j]!;
            const colon = current.indexOf(":");
            const name = colon < 0 ? current : current.slice(0, colon);
            const raw = colon < 0 ? "" : current.slice(colon + 1);
            const value = raw.startsWith(" ") ? raw.slice(1) : raw;
            if (name === "data") data.push(value);
            else if (name === "event") event = value;
            else if (name === "id" && !value.includes("\0")) id = value;
          }
          const ev: SSEEvent = {
            event,
            id,
            data: data.join("\n"),
            wire: `${lines.join("\n")}\n\n`,
          };
          if (eventStart >= 0) ev.wireBytes = chunk.subarray(eventStart, start);
          events.push(ev);
        }
        eventStart = -1;
      } else {
        this.eventSize = 0;
        eventStart = -1;
      }
    }
    this.buffer = start === 0 ? buf : start >= len ? "" : buf.slice(start);
    this.trailingBytes = this.buffer.length === 0 ? 0 : utf8Bytes(this.buffer);
    if (this.bufferedBytes > this.maxBytes) return this.fail(events, "SSE event exceeds limit");
    if (invalidUtf8) return this.fail(events, "Invalid UTF-8 in upstream SSE");
    return { events };
  }

  private fail(events: SSEEvent[], message: string): StreamFrames {
    this.error = new ModelError(502, "invalid_upstream", message);
    this.utf8Tail = undefined;
    this.buffer = "";
    this.eventLines = [];
    this.eventSize = 0;
    this.trailingBytes = 0;
    return { events, error: this.error };
  }
  get bufferedBytes(): number {
    return this.trailingBytes + this.eventSize + (this.utf8Tail?.length ?? 0);
  }
  get incomplete(): boolean {
    return (
      (this.buffer.length > 0 && !this.buffer.startsWith(":")) ||
      this.eventLines.some((line) => !line.startsWith(":"))
    );
  }
}

export function encodeSSE(data: unknown, event?: string): Uint8Array {
  const safeEvent = event ? event.replace(/[\r\n]/g, "") : "";
  if (!safeEvent && data === "[DONE]") return DONE_SSE_BYTES.slice();
  const payload =
    typeof data === "string"
      ? data
          .split(/\r\n|\r|\n/)
          .map((line) => `data: ${line}`)
          .join("\n")
      : `data: ${stringifyExact(data)}`;
  return encoder.encode(`${safeEvent ? `event: ${safeEvent}\n` : ""}${payload}\n\n`);
}

export function hasAdaptedStreamContent(
  chunk: Record<string, unknown>,
  protocol: Protocol,
  chatReasoningPath?: readonly string[],
): boolean {
  return hasSseSubstantiveContent(
    {
      event: typeof chunk.type === "string" ? chunk.type : "message",
      data: stringifyExact(chunk),
      id: "",
      wire: "",
    },
    protocol,
    { chatReasoningPath },
  );
}

export const STREAM_TERMINAL_BUFFER_BYTES = 2 * 1024 * 1024;

export function createTerminalBuffer(maxBytes = STREAM_TERMINAL_BUFFER_BYTES) {
  const frames: Uint8Array[] = [];
  let size = 0;
  return {
    push(...chunks: Uint8Array[]) {
      for (const chunk of chunks) {
        size += chunk.byteLength;
        if (size > maxBytes) {
          throw new ModelError(502, "stream_interrupted", "Upstream terminal frames exceed limit");
        }
        frames.push(chunk);
      }
    },
    get length() {
      return frames.length;
    },
    [Symbol.iterator]() {
      return frames.values();
    },
  };
}
