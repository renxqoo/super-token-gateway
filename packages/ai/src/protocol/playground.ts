import { optionalObject, text } from "../values/errors.ts";
import {
  isAudioResponse,
  isConversationalOperation,
  type Operation,
  type PlaygroundOperation,
  type Usage,
  type UsageDialect,
} from "../values/vocabulary.ts";
import { readChatContent, readMessagesText } from "./conversation-text.ts";
import { hasConversationCompletion, isNamedStreamFailure } from "./finish.ts";
import { SSEParser } from "./sse.ts";
import { extractStreamUsage, openAIStreamUsageTotal, providerUsageTotal } from "./usage.ts";

export async function readPlaygroundStream(
  body: ReadableStream<Uint8Array>,
  protocol: Operation,
  onFrame: (body: Record<string, unknown>) => void,
): Promise<void> {
  const parser = new SSEParser();
  const reader = body.getReader();
  let reachedEof = false;
  let complete = false;
  try {
    while (!reachedEof) {
      const { done, value } = await reader.read();
      reachedEof = done;
      const { events, error: framingError } = parser.read(value ?? new Uint8Array(), done);
      for (const event of events) {
        const namedError = isNamedStreamFailure(event.event);
        if (!event.data) {
          if (namedError) throw new Error("Stream failed");
          continue;
        }
        if (event.data === "[DONE]" && protocol === "chat") {
          if (namedError) throw new Error("Stream failed");
          complete = true;
          continue;
        }
        const body = optionalObject(JSON.parse(event.data));
        const kind = text(body.type, event.event);
        const error = body.error ?? optionalObject(body.response).error;
        if (error || namedError || isNamedStreamFailure(kind))
          throw new Error(text(optionalObject(error).message, text(body.message, "Stream failed")));
        const typed =
          (protocol === "responses" || protocol === "messages") &&
          typeof body.type !== "string" &&
          event.event !== "message"
            ? { ...body, type: kind }
            : body;
        if (protocol === "messages") complete ||= kind === "message_stop";
        else if (protocol === "responses")
          complete ||= hasConversationCompletion("responses", typed);
        else if (protocol === "gemini") complete ||= hasConversationCompletion("gemini", typed);
        onFrame(typed);
      }
      if (framingError) throw framingError;
    }
    if (!complete || parser.incomplete) throw new Error("Stream ended before completion");
  } finally {
    if (!reachedEof) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export type PlaygroundTurn = { role: "user" | "assistant"; content: string };

export type PlaygroundText = { text: string; reasoning: string };

export function buildPlaygroundRequest(params: {
  operation: PlaygroundOperation;
  model: string;
  systemPrompt: string;
  history?: readonly PlaygroundTurn[];
  userPrompt: string;
  maxTokens: number;
  temperature: number;
  stream: boolean;
}): Record<string, unknown> {
  const { operation, model, systemPrompt, userPrompt, maxTokens, temperature, stream } = params;
  if (operation === "images") return { model, prompt: userPrompt, n: 1 };
  if (operation === "videos") return { model, prompt: userPrompt, ratio: "16:9" };
  if (operation === "speech") return { model, input: userPrompt, response_format: "mp3" };
  if (operation === "music") return { model, prompt: userPrompt };
  if (operation === "embeddings") return { model, input: userPrompt };
  if (operation === "rerank") {
    return {
      model,
      query: userPrompt,
      documents: systemPrompt
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    };
  }
  const turns = [
    ...(params.history ?? []).map(({ role, content }) => ({ role, content })),
    { role: "user" as const, content: userPrompt },
  ];
  if (operation === "responses") {
    return {
      model,
      ...(systemPrompt ? { instructions: systemPrompt } : {}),
      input: turns,
      max_output_tokens: maxTokens,
      temperature,
      stream,
    };
  }
  if (operation === "messages") {
    return {
      model,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: turns,
      max_tokens: maxTokens,
      temperature,
      stream,
    };
  }
  if (operation === "gemini") {
    return {
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents: turns.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.content }],
      })),
      generationConfig: { maxOutputTokens: maxTokens, temperature },
    };
  }
  return {
    model,
    messages: [...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []), ...turns],
    max_tokens: maxTokens,
    temperature,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  };
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(optionalObject) : [];
}

function joinText(texts: string[], thoughts: string[]): PlaygroundText {
  return { text: texts.join(""), reasoning: thoughts.join("\n") };
}

function geminiText(body: Record<string, unknown>): PlaygroundText {
  const texts: string[] = [];
  const thoughts: string[] = [];
  for (const part of records(optionalObject(records(body.candidates)[0]?.content).parts)) {
    if (typeof part.text !== "string") continue;
    if (part.thought === true) thoughts.push(part.text);
    else texts.push(part.text);
  }
  return joinText(texts, thoughts);
}

export function readPlaygroundResponse(
  operation: PlaygroundOperation,
  body: Record<string, unknown>,
): PlaygroundText {
  if (operation === "chat") {
    const message = optionalObject(records(body.choices)[0]?.message);
    return {
      text: readChatContent(message.content, false).join(""),
      reasoning: text(message.reasoning_content),
    };
  }
  if (operation === "responses") {
    const texts: string[] = [];
    const thoughts: string[] = [];
    for (const item of records(body.output)) {
      if (item.type === "reasoning")
        for (const summary of records(item.summary))
          if (typeof summary.text === "string") thoughts.push(summary.text);
      if (item.type === "message")
        for (const part of records(item.content))
          if (typeof part.text === "string") texts.push(part.text);
    }
    return joinText(texts, thoughts);
  }
  if (operation === "messages") {
    const texts: string[] = [];
    const thoughts: string[] = [];
    for (const block of records(body.content)) {
      const content = readMessagesText(block);
      if (content?.value) (content.type === "text" ? texts : thoughts).push(content.value);
    }
    return joinText(texts, thoughts);
  }
  if (operation === "gemini") return geminiText(body);
  if (operation === "images") {
    const summary = JSON.stringify(
      body,
      (key, value: unknown) =>
        typeof value === "string" && (key === "b64_json" || /^data:image\//i.test(value))
          ? "[image data omitted]"
          : value,
      2,
    );
    return { text: summary, reasoning: "" };
  }
  return { text: JSON.stringify(body, null, 2), reasoning: "" };
}

export function readPlaygroundDelta(
  operation: PlaygroundOperation,
  body: Record<string, unknown>,
): PlaygroundText {
  if (operation === "chat") {
    const delta = optionalObject(records(body.choices)[0]?.delta);
    return {
      text: readChatContent(delta.content, false).join(""),
      reasoning: text(delta.reasoning_content),
    };
  }
  if (operation === "responses") {
    const delta = text(body.delta);
    if (body.type === "response.output_text.delta") return { text: delta, reasoning: "" };
    if (
      body.type === "response.reasoning_summary_text.delta" ||
      body.type === "response.reasoning_text.delta"
    )
      return { text: "", reasoning: delta };
    return { text: "", reasoning: "" };
  }
  if (operation === "messages") {
    const part =
      body.type === "content_block_start"
        ? readMessagesText(optionalObject(body.content_block))
        : body.type === "content_block_delta"
          ? readMessagesText(optionalObject(body.delta), true)
          : undefined;
    return {
      text: part?.type === "text" ? part.value : "",
      reasoning: part?.type === "reasoning" ? part.value : "",
    };
  }
  return geminiText(body);
}

export function playgroundImageUrls(body: Record<string, unknown>): string[] {
  const urls: string[] = [];
  for (const item of Array.isArray(body.data) ? body.data : []) {
    if (typeof item === "string") urls.push(item);
    else {
      const image = optionalObject(item);
      if (typeof image.url === "string") urls.push(image.url);
      else if (typeof image.b64_json === "string")
        urls.push(`data:image/png;base64,${image.b64_json}`);
    }
  }
  for (const url of Array.isArray(optionalObject(body.data).image_urls)
    ? (optionalObject(body.data).image_urls as unknown[])
    : [])
    if (typeof url === "string") urls.push(url);
  return urls;
}

export const playgroundLabels = {
  chat: "OpenAI Chat",
  responses: "OpenAI Responses",
  messages: "Anthropic Messages",
  gemini: "Google Gemini",
  images: "图像生成",
  videos: "视频生成",
  speech: "语音合成 TTS",
  music: "音乐生成",
  embeddings: "向量嵌入",
  rerank: "语义重排",
} as const satisfies Record<PlaygroundOperation, string>;

export function playgroundProtocolHeaders(operation: Operation): Record<string, string> {
  return operation === "messages" ? { "anthropic-version": "2023-06-01" } : {};
}

export function preparePlaygroundForwardBody(
  operation: PlaygroundOperation,
  model: string,
  body: Record<string, unknown>,
  stream?: boolean,
): Record<string, unknown> {
  if (operation === "gemini") {
    const { stream: _, model: _model, ...geminiBody } = body;
    return geminiBody;
  }
  return {
    ...body,
    ...(isConversationalOperation(operation) && stream !== undefined ? { stream } : {}),
    model,
  };
}

export function playgroundExampleBody(operation: Operation): Record<string, unknown> {
  switch (operation) {
    case "chat":
      return { messages: [{ role: "user", content: "Hello" }] };
    case "responses":
      return { input: "Hello" };
    case "messages":
      return { max_tokens: 256, messages: [{ role: "user", content: "Hello" }] };
    case "gemini":
      return { contents: [{ role: "user", parts: [{ text: "Hello" }] }] };
    case "completions":
      return { prompt: "Hello", max_tokens: 64 };
    case "embeddings":
    case "moderations":
      return { input: "Hello" };
    case "images":
    case "image_edits":
    case "music":
      return { prompt: "Hello" };
    case "videos":
      return { prompt: "Hello", ratio: "16:9" };
    case "speech":
      return { input: "Hello", response_format: "mp3" };
    case "rerank":
      return { query: "Hello", documents: ["Sample document"] };
    default:
      return {};
  }
}

function shellSingleQuote(value: string): string {
  const clean = value.replace(/[\r\n\0]/g, "");
  return `'${clean.replaceAll("'", "'\\''")}'`;
}

function shellDoubleQuoteLiteral(input: string): string {
  return input.replace(/[\r\n\0]/g, "").replace(/[\\"`$]/g, "\\$&");
}

const AUTH_PLACEHOLDER_HEADERS = new Set(["authorization", "x-api-key", "x-goog-api-key"]);

function shellDoubleQuoteHeader(name: string, value: string): string {
  const cleanValue = value.replace(/[\r\n\0]/g, "");
  const formattedValue =
    AUTH_PLACEHOLDER_HEADERS.has(name.toLowerCase()) &&
    /^(?:Bearer )?\$[A-Z_][A-Z0-9_]*$/.test(cleanValue)
      ? cleanValue
      : shellDoubleQuoteLiteral(cleanValue);
  return `"${shellDoubleQuoteLiteral(name)}: ${formattedValue}"`;
}

export function buildPlaygroundCurl(options: {
  url: string;
  authHeaders: Record<string, string>;
  operation: PlaygroundOperation;
  model: string;
  systemPrompt?: string;
  history?: readonly PlaygroundTurn[];
  userPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  stream?: boolean;
  body?: Record<string, unknown>;
  outputFile?: string;
}): string {
  const payload =
    options.body ??
    buildPlaygroundRequest({
      operation: options.operation,
      model: options.model,
      systemPrompt: options.systemPrompt ?? "",
      ...(options.history ? { history: options.history } : {}),
      userPrompt: options.userPrompt ?? "",
      maxTokens: options.maxTokens ?? 512,
      temperature: options.temperature ?? 0.7,
      stream: options.stream === true && isConversationalOperation(options.operation),
    });
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.authHeaders)) {
    headers[name.toLowerCase() === "authorization" ? "Authorization" : name] = value;
  }
  for (const [name, value] of Object.entries(playgroundProtocolHeaders(options.operation))) {
    headers[name] = value;
  }
  headers["Content-Type"] = "application/json";
  const lines = [
    `curl -X POST ${shellSingleQuote(options.url)}`,
    ...Object.entries(headers).map(
      ([name, value]) => `  -H ${shellDoubleQuoteHeader(name, value)}`,
    ),
    `  -d ${shellSingleQuote(JSON.stringify(payload))}`,
    ...(options.outputFile ? [`  --output ${shellSingleQuote(options.outputFile)}`] : []),
  ];
  return lines.join(" \\\n");
}

export type PlaygroundRequest = {
  protocol: PlaygroundOperation;
  model: string;
  api_key?: string;
  stream: boolean;
  body: Record<string, unknown>;
};

type PlaygroundResponseInfo = {
  status: number;
  latencyMs: number;
  requestId?: string;
  routedModel?: string;
  cost?: string;
};

type PlaygroundProgress = PlaygroundText & { ttftMs?: number };
type PlaygroundRun = PlaygroundProgress & {
  meta: PlaygroundResponseInfo;
  elapsedMs: number;
  raw?: unknown;
  audio?: Blob;
  imageUrls?: string[];
};

const MAX_ERROR_BODY_BYTES = 65_536;
const MAX_ERROR_FALLBACK_CHARS = 400;

async function readBoundedErrorText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return (await response.text()).slice(0, maxBytes);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let reachedEof = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    if (!reachedEof) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function responseInfo(response: Response, started: number): PlaygroundResponseInfo {
  const latency = response.headers.get("x-playground-latency-ms");
  const requestId = response.headers.get("x-request-id");
  const routedModel = response.headers.get("x-gateway-routed-model");
  const costDecimal = response.headers.get("x-gateway-cost-decimal");
  const costCurrency = response.headers.get("x-gateway-cost-currency");
  return {
    status: response.status,
    latencyMs:
      latency !== null && Number.isFinite(Number(latency))
        ? Number(latency)
        : Math.round(performance.now() - started),
    ...(requestId && { requestId }),
    ...(routedModel && { routedModel }),
    ...(costDecimal && { cost: [costDecimal, costCurrency].filter(Boolean).join(" ") }),
  };
}

export async function runPlayground(options: {
  operation: PlaygroundOperation;
  model: string;
  apiKey?: string;
  systemPrompt: string;
  history?: readonly PlaygroundTurn[];
  userPrompt: string;
  maxTokens: string;
  temperature: string;
  stream: boolean;
  send(request: PlaygroundRequest, signal: AbortSignal): Promise<Response>;
  signal: AbortSignal;
  captureFrames?: boolean;
  onResponse?: (info: PlaygroundResponseInfo) => void;
  onProgress?: (progress: PlaygroundProgress) => void;
}): Promise<PlaygroundRun> {
  const { operation, model, signal } = options;
  const apiKey = options.apiKey?.trim();
  const stream = options.stream && isConversationalOperation(operation);
  const parsedTemperature = Number(options.temperature);
  const body = buildPlaygroundRequest({
    ...options,
    stream,
    systemPrompt: options.systemPrompt.trim(),
    maxTokens: Math.max(1, Number(options.maxTokens) || 512),
    temperature: Number.isFinite(parsedTemperature) ? parsedTemperature : 0.7,
  });
  const started = performance.now();
  const requestSignal =
    stream || operation === "speech"
      ? signal
      : AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  const response = await options.send(
    {
      protocol: operation,
      model,
      stream,
      ...(apiKey && { api_key: apiKey }),
      body,
    },
    requestSignal,
  );
  if (requestSignal.aborted) {
    await response.body?.cancel().catch(() => undefined);
    requestSignal.throwIfAborted();
  }
  const meta = responseInfo(response, started);
  options.onResponse?.(meta);
  const elapsed = () => Math.round(performance.now() - started);
  if (!response.ok) {
    const raw = await readBoundedErrorText(response, MAX_ERROR_BODY_BYTES);
    const fallback = raw.trim().slice(0, MAX_ERROR_FALLBACK_CHARS) || "Request failed";
    let message = fallback;
    let code: string | undefined;
    try {
      const parsed = optionalObject(JSON.parse(raw));
      const errObj = optionalObject(parsed.error);
      const extractedMessage = text(errObj.message, text(parsed.message));
      if (extractedMessage) message = extractedMessage;
      const extractedCode = text(errObj.code, text(parsed.code));
      if (extractedCode) code = extractedCode;
    } catch {}
    const error = new Error(
      code && !message.includes(code)
        ? `HTTP ${response.status} (${code}): ${message}`
        : `HTTP ${response.status}: ${message}`,
    ) as Error & { code?: string };
    if (code) error.code = code;
    throw error;
  }
  if (isAudioResponse(operation, response.headers.get("content-type") ?? "")) {
    const audio = await response.blob();
    requestSignal.throwIfAborted();
    return {
      meta,
      elapsedMs: elapsed(),
      audio,
      text: `Audio generated (${audio.size} bytes, ${audio.type || "audio/mpeg"})`,
      reasoning: "",
    };
  }
  if (!stream) {
    const raw: unknown = await response.json();
    requestSignal.throwIfAborted();
    const parsed = optionalObject(raw);
    const elapsedMs = elapsed();
    return {
      meta: { ...meta, latencyMs: elapsedMs },
      elapsedMs,
      raw,
      ...readPlaygroundResponse(operation, parsed),
      ...(operation === "images" && { imageUrls: playgroundImageUrls(parsed) }),
    };
  }
  if (!response.body) throw new Error("Empty response stream");
  if (!/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body.cancel().catch(() => undefined);
    throw new Error("Gateway did not return an SSE response");
  }
  let output = "";
  let reasoning = "";
  let ttftMs: number | undefined;
  const frames: Record<string, unknown>[] | undefined = options.captureFrames ? [] : undefined;
  await readPlaygroundStream(response.body, operation, (frame) => {
    signal.throwIfAborted();
    frames?.push(frame);
    const delta = readPlaygroundDelta(operation, frame);
    if (!delta.text && !delta.reasoning) return;
    ttftMs ??= Math.round(performance.now() - started);
    output += delta.text;
    reasoning += delta.reasoning;
    options.onProgress?.({ text: output, reasoning, ttftMs });
  });
  signal.throwIfAborted();
  const elapsedMs = elapsed();
  return {
    meta: { ...meta, latencyMs: elapsedMs },
    elapsedMs,
    text: output,
    reasoning,
    ...(ttftMs !== undefined && { ttftMs }),
    raw: frames,
  };
}

export type PlaygroundUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
};

function playgroundUsageDialect(protocol: PlaygroundOperation): UsageDialect {
  if (protocol === "gemini") return "gemini";
  if (protocol === "messages") return "anthropic";
  return "openai";
}

function toSafeUsageCount(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export function extractPlaygroundUsage(
  protocol: PlaygroundOperation,
  payload: unknown,
): PlaygroundUsage | undefined {
  const dialect = playgroundUsageDialect(protocol);
  const items = Array.isArray(payload) ? payload : [payload];
  let acc: Usage | undefined;
  let reportedTotal: number | undefined;
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    try {
      const extracted = extractStreamUsage(record, protocol, dialect, acc);
      if (extracted.usage) acc = extracted.usage;
    } catch {}
    try {
      const totalStr =
        dialect === "openai"
          ? openAIStreamUsageTotal(record, protocol)
          : providerUsageTotal(record, dialect);
      const parsedTotal = toSafeUsageCount(totalStr);
      if (parsedTotal !== undefined) reportedTotal = parsedTotal;
    } catch {}
  }
  const inputTokens = toSafeUsageCount(acc?.input_tokens);
  const outputTokens = toSafeUsageCount(acc?.output_tokens);
  const reasoningTokens = toSafeUsageCount(acc?.reasoning_tokens);
  const cacheReadTokens = toSafeUsageCount(acc?.cached_input_tokens);
  const cacheWriteTokens = toSafeUsageCount(acc?.cache_write_tokens);
  const cacheWrite5mTokens = toSafeUsageCount(acc?.cache_write_5m_tokens);
  const cacheWrite1hTokens = toSafeUsageCount(acc?.cache_write_1h_tokens);
  if (inputTokens === undefined && outputTokens === undefined && reportedTotal === undefined) {
    return undefined;
  }
  const totalTokens =
    reportedTotal ??
    (inputTokens !== undefined && outputTokens !== undefined
      ? inputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) + outputTokens
      : undefined);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(cacheWrite5mTokens !== undefined ? { cacheWrite5mTokens } : {}),
    ...(cacheWrite1hTokens !== undefined ? { cacheWrite1hTokens } : {}),
  };
}
