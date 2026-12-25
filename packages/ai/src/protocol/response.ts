import { ModelError, providerObject as object, optionalObject, text } from "../values/errors.ts";
import type { Operation, Protocol, UsageDialect, Usage } from "../values/vocabulary.ts";
import { extractFinalUsage } from "./usage.ts";
import { stringifyExact, parseProviderJson, trackExactChild } from "./json.ts";
import { finishReason, blockedPrompt, responsesIncompleteFinish } from "./finish.ts";
import type { Part, ThinkingDisplay } from "./request.ts";
import { readChatContent, readChatReasoning, requireResponseText } from "./conversation-text.ts";
import { signedGeminiCallId } from "./gemini-call-id.ts";
import { responsesToolItem, type ResponsesToolBindings } from "./responses-tools.ts";
import {
  chatCitation,
  offsetCitation,
  readChatCitations,
  readUrlCitation,
} from "./response-citations.ts";

type TextOutputPart = Extract<Part, { type: "text" }> & { annotations?: unknown[] };
type OutputPart = Extract<Part, { type: "reasoning" | "call" | "refusal" }> | TextOutputPart;

export function readUpstreamRefusal(value: unknown): string {
  if (typeof value !== "string")
    throw new ModelError(502, "invalid_upstream", "Invalid upstream refusal");
  return value;
}

export interface Completion {
  id: string;
  parts: OutputPart[];
  finish: "stop" | "length" | "tool_calls" | "content_filter";
  usage: Usage | undefined;
}

export function newCallId(): string {
  return `call_${crypto.randomUUID()}`;
}

export function isGeminiThoughtMetadata(part: Record<string, unknown>): boolean {
  return (
    (part.thought === true ||
      typeof part.thoughtSignature === "string" ||
      typeof part.thought_signature === "string") &&
    Object.keys(part).every(
      (key) => key === "thought" || key === "thoughtSignature" || key === "thought_signature",
    )
  );
}

export function normalizeSameProtocolUnaryResponse(
  operation: Operation,
  body: Record<string, unknown>,
  created = Math.floor(Date.now() / 1000),
): boolean {
  let modified = false;
  if (operation === "chat") {
    if (typeof body.object !== "string" || body.object.length === 0) {
      body.object = "chat.completion";
      modified = true;
    }
    if (typeof body.created !== "number" || !Number.isFinite(body.created)) {
      body.created = created;
      modified = true;
    }
  } else if (operation === "responses") {
    if (!Object.hasOwn(body, "error")) {
      body.error = null;
      modified = true;
    }
    if (!Object.hasOwn(body, "metadata")) {
      body.metadata = {};
      modified = true;
    }
  }
  return modified;
}

export function isProviderFailureResponse(
  body: Record<string, unknown>,
  source: Operation,
): boolean {
  return Boolean(
    body.error ||
    body.type === "error" ||
    (source === "responses" && (body.status === "failed" || body.status === "cancelled")),
  );
}

export function assertSuccessfulResponse(
  body: Record<string, unknown>,
  source: Protocol | "completions",
): unknown[] {
  if (isProviderFailureResponse(body, source))
    throw new ModelError(502, "provider_failed", "Provider response failed");
  if (
    source === "responses" &&
    body.status !== undefined &&
    body.status !== "completed" &&
    body.status !== "incomplete"
  )
    throw new ModelError(502, "invalid_upstream", "Provider response is not completed");

  if (source === "gemini" && blockedPrompt(body)) return [];
  const parts =
    source === "responses"
      ? body.output
      : source === "messages"
        ? body.content
        : source === "gemini"
          ? body.candidates
          : body.choices;
  if (
    !Array.isArray(parts) ||
    ((source === "chat" || source === "completions" || source === "gemini") && !parts.length)
  )
    throw new ModelError(502, "invalid_upstream", `Missing ${source} completion data`);
  for (const value of parts) {
    const part = object(value);
    if (source === "chat") {
      const message = object(part.message);
      if (
        !Object.hasOwn(message, "content") &&
        !Object.hasOwn(message, "refusal") &&
        !Object.hasOwn(message, "tool_calls") &&
        !Object.hasOwn(message, "function_call") &&
        !Object.hasOwn(message, "audio") &&
        message.role !== "assistant"
      )
        throw new ModelError(502, "invalid_upstream", "Missing chat message data");
    }
    if (source === "completions" && typeof part.text !== "string")
      throw new ModelError(502, "invalid_upstream", "Missing completion text");
    if (
      source === "gemini" &&
      !(typeof part.finishReason === "string" && part.finishReason) &&
      !Array.isArray(optionalObject(part.content).parts)
    )
      throw new ModelError(502, "invalid_upstream", "Missing Gemini candidate content");
    if (
      (source === "messages" || source === "responses") &&
      !(typeof part.type === "string" && part.type)
    )
      throw new ModelError(502, "invalid_upstream", `Missing ${source} output item type`);
  }
  return parts;
}

export function decodeResponse(
  value: unknown,
  source: Protocol,
  kind: UsageDialect,
  usage: Usage | null | undefined = extractFinalUsage(value, kind),
  reasoningPath?: readonly string[],
  thinkingDisplay?: ThinkingDisplay,
): Completion {
  const body = object(value);
  const output = assertSuccessfulResponse(body, source);
  const result: Completion = {
    id: text(body.id, `gen_${crypto.randomUUID()}`),
    parts: [],
    finish: "stop",
    usage: usage ?? undefined,
  };
  const addText = (value: unknown) => {
    const content = requireResponseText(value);
    if (content) result.parts.push({ type: "text", text: content });
  };
  const addRefusal = (value: unknown) => {
    const refusal = readUpstreamRefusal(value);
    if (refusal) result.parts.push({ type: "refusal", text: refusal });
  };
  const addReasoning = (value: unknown, signature?: unknown) => {
    if (thinkingDisplay !== "omitted" && typeof value === "string" && value.length > 0) {
      result.parts.push({
        type: "reasoning",
        text: value,
        ...(typeof signature === "string" && signature.length > 0 ? { signature } : {}),
      });
    }
  };
  const addCall = (id: unknown, name: unknown, args: unknown) =>
    result.parts.push({
      type: "call",
      id: text(id) || newCallId(),
      name: text(name),
      arguments: typeof args === "string" ? args : stringifyExact(args ?? {}),
    });
  if (source === "chat") {
    if (output.length !== 1)
      throw new ModelError(
        502,
        "conversion_loss",
        "Conversion requires exactly one completion choice",
      );
    const choice = object(output[0]);
    const message = object(choice.message);
    for (const key of ["audio", "function_call"])
      if (message[key])
        throw new ModelError(502, "conversion_loss", `Conversion cannot preserve ${key}`);
    addReasoning(readChatReasoning(message, reasoningPath, true));
    const chatContent = readChatContent(message.content);
    const citations = readChatCitations(message.annotations);
    if (citations.length) {
      const content = chatContent.join("");
      const length = [...content].length;
      result.parts.push({
        type: "text",
        text: content,
        annotations: citations.map((citation) => offsetCitation(citation, 0, length)),
      });
    } else {
      for (const value of chatContent) addText(value);
    }
    if (message.refusal !== undefined && message.refusal !== null) addRefusal(message.refusal);
    if (Array.isArray(message.tool_calls))
      for (const raw of message.tool_calls) {
        const call = object(raw);
        const fn = object(call.function);
        addCall(call.id, fn.name, fn.arguments);
      }
    result.finish = finishReason("chat", choice.finish_reason) ?? result.finish;
  } else if (source === "responses") {
    for (const raw of output) {
      const item = object(raw);
      if (item.type === "function_call") addCall(item.call_id, item.name, item.arguments);
      else if (item.type === "reasoning") {
        if (thinkingDisplay === "omitted") continue;
        const summary = Array.isArray(item.summary) ? item.summary : [];
        const summaryList =
          summary.length === 0 && thinkingDisplay !== "summarized" && Array.isArray(item.content)
            ? item.content
            : summary;
        const texts: string[] = [];
        for (const rawSummary of summaryList) {
          const s = optionalObject(rawSummary);
          if (typeof s.text === "string") texts.push(s.text);
        }
        addReasoning(texts.join(""));
      } else if (item.type === "message" && Array.isArray(item.content))
        for (const rawPart of item.content) {
          const part = object(rawPart);
          if (part.type === "refusal") {
            addRefusal(part.refusal);
            continue;
          }
          if (part.type !== "output_text")
            throw new ModelError(502, "conversion_loss", "Unsupported Responses output part");
          if (part.annotations !== undefined && !Array.isArray(part.annotations))
            throw new ModelError(502, "invalid_upstream", "Invalid Responses annotations");
          const annotations = part.annotations;
          if (annotations?.length) {
            if (typeof part.text !== "string" || !part.text)
              throw new ModelError(502, "invalid_upstream", "Missing annotated Responses text");
            result.parts.push({ type: "text", text: part.text, annotations });
          } else {
            addText(part.text);
          }
        }
      else throw new ModelError(502, "conversion_loss", "Unsupported Responses output item");
    }
    if (body.status === "incomplete") result.finish = responsesIncompleteFinish(body, true);
  } else if (source === "messages") {
    for (const raw of output) {
      const part = object(raw);
      if (part.type === "text") addText(part.text);
      else if (part.type === "thinking") addReasoning(part.thinking, part.signature);
      else if (part.type === "redacted_thinking") continue;
      else if (part.type === "tool_use") addCall(part.id, part.name, part.input);
      else throw new ModelError(502, "conversion_loss", "Unsupported Anthropic response block");
    }
    result.finish = finishReason("messages", body.stop_reason) ?? result.finish;
  } else {
    if (blockedPrompt(body)) {
      result.finish = "content_filter";
      return result;
    }
    if (output.length !== 1)
      throw new ModelError(502, "conversion_loss", "Conversion requires one Gemini candidate");
    const candidate = object(output[0]);
    const content = optionalObject(candidate.content);
    if (Array.isArray(content.parts))
      for (const raw of content.parts) {
        const part = object(raw);
        if (part.thought === true && typeof part.text === "string") {
          addReasoning(part.text);
          continue;
        }
        if (typeof part.text === "string") addText(part.text);
        else if (part.functionCall) {
          const call = object(part.functionCall);
          const id = text(call.id);
          addCall(
            signedGeminiCallId(id, part.thoughtSignature ?? part.thought_signature) ?? id,
            call.name,
            call.args,
          );
        } else if (isGeminiThoughtMetadata(part)) {
          continue;
        } else throw new ModelError(502, "conversion_loss", "Unsupported Gemini response part");
      }
    result.finish = finishReason("gemini", candidate.finishReason) ?? result.finish;
  }
  if (result.parts.some((p) => p.type === "call") && result.finish === "stop")
    result.finish = "tool_calls";
  return result;
}

function promptCacheWrites(usage: Usage): bigint {
  return usage.cache_write_tokens === undefined
    ? BigInt(usage.cache_write_5m_tokens ?? "0") + BigInt(usage.cache_write_1h_tokens ?? "0")
    : BigInt(usage.cache_write_tokens);
}

export function publicPromptTokens(usage: Usage): bigint {
  return (
    BigInt(usage.input_tokens ?? "0") +
    BigInt(usage.cached_input_tokens ?? "0") +
    promptCacheWrites(usage)
  );
}

export function publicUsage(usage: Usage | undefined, target: Protocol): Record<string, unknown> {
  if (!usage) return {};
  const value = (key: keyof Usage) => BigInt(usage[key] ?? "0");
  const number = (quantity: bigint): unknown => {
    if (quantity < 0n)
      throw new ModelError(502, "invalid_upstream_usage", "Usage subtraction is negative");
    return quantity <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(quantity)
      : (JSON as JSON & { rawJSON: (source: string) => unknown }).rawJSON(quantity.toString());
  };
  const input = value("input_tokens"),
    cached = value("cached_input_tokens"),
    reasoning = value("reasoning_tokens"),
    output = usage.output_tokens === undefined ? reasoning : value("output_tokens"),
    write = promptCacheWrites(usage),
    totalInput = publicPromptTokens(usage);
  if (target === "messages") {
    const has5m = usage.cache_write_5m_tokens !== undefined;
    const has1h = usage.cache_write_1h_tokens !== undefined;
    return {
      input_tokens: number(input),
      output_tokens: number(output),
      cache_read_input_tokens: number(cached),
      cache_creation_input_tokens: number(write),
      ...(has5m || has1h
        ? {
            cache_creation: {
              ...(has5m
                ? { ephemeral_5m_input_tokens: number(value("cache_write_5m_tokens")) }
                : {}),
              ...(has1h
                ? { ephemeral_1h_input_tokens: number(value("cache_write_1h_tokens")) }
                : {}),
            },
          }
        : {}),
    };
  }
  if (target === "gemini") {
    const promptTokensDetails = (
      [
        ["AUDIO", "audio_input_tokens"],
        ["IMAGE", "image_input_tokens"],
        ["VIDEO", "video_input_tokens"],
      ] as const
    )
      .filter(([, dimension]) => usage[dimension] !== undefined)
      .map(([modality, dimension]) => ({ modality, tokenCount: number(value(dimension)) }));
    const candidatesTokensDetails = (
      [
        ["AUDIO", "audio_output_tokens"],
        ["IMAGE", "image_output_tokens"],
      ] as const
    )
      .filter(([, dimension]) => usage[dimension] !== undefined)
      .map(([modality, dimension]) => ({ modality, tokenCount: number(value(dimension)) }));
    return {
      promptTokenCount: number(totalInput),
      candidatesTokenCount: number(output - reasoning),
      thoughtsTokenCount: number(reasoning),
      cachedContentTokenCount: number(cached),
      totalTokenCount: number(totalInput + output),
      ...(promptTokensDetails.length && { promptTokensDetails }),
      ...(candidatesTokensDetails.length && { candidatesTokensDetails }),
    };
  }
  const inputDetails = {
    cached_tokens: number(cached),
    ...(usage.cache_write_tokens === undefined ? {} : { cache_write_tokens: number(write) }),
    ...(usage.cache_write_12h_tokens === undefined
      ? {}
      : {
          cache_write_tokens_details: { ttl_12h_tokens: number(value("cache_write_12h_tokens")) },
        }),
    ...(usage.audio_input_tokens === undefined
      ? {}
      : { audio_tokens: number(value("audio_input_tokens")) }),
    ...(usage.image_input_tokens === undefined
      ? {}
      : { image_tokens: number(value("image_input_tokens")) }),
  };
  const outputDetails = {
    reasoning_tokens: number(reasoning),
    ...(usage.audio_output_tokens === undefined
      ? {}
      : { audio_tokens: number(value("audio_output_tokens")) }),
    ...(usage.image_output_tokens === undefined
      ? {}
      : { image_tokens: number(value("image_output_tokens")) }),
  };
  if (target === "responses")
    return {
      input_tokens: number(totalInput),
      output_tokens: number(output),
      total_tokens: number(totalInput + output),
      input_tokens_details: inputDetails,
      output_tokens_details: outputDetails,
    };
  return {
    prompt_tokens: number(totalInput),
    completion_tokens: number(output),
    total_tokens: number(totalInput + output),
    prompt_tokens_details: inputDetails,
    completion_tokens_details: outputDetails,
  };
}

function encodeChatAnnotations(parts: readonly OutputPart[]): Record<string, unknown>[] {
  const annotations: Record<string, unknown>[] = [];
  let offset = 0;
  for (const part of parts) {
    if (part.type !== "text") continue;
    let length = 0;
    for (const _ of part.text) length++;
    for (const raw of part.annotations ?? [])
      annotations.push(chatCitation(offsetCitation(readUrlCitation(raw), offset, length)));
    offset += length;
  }
  return annotations;
}

export function encodeResponse(
  result: Completion,
  target: Protocol,
  model: string,
  created = Math.floor(Date.now() / 1000),
  responsesToolBindings?: ResponsesToolBindings,
): Record<string, unknown> {
  const parts = result.parts;
  const hasAnnotations = parts.some((part) => part.type === "text" && part.annotations?.length);
  if (hasAnnotations && target !== "chat" && target !== "responses")
    throw new ModelError(502, "conversion_loss", "Target cannot preserve Responses annotations");
  const refusal = parts.flatMap((part) => (part.type === "refusal" ? [part.text] : [])).join("");
  if (refusal && target !== "chat" && target !== "responses")
    throw new ModelError(502, "conversion_loss", "Target cannot preserve model refusal");
  const calls = parts.flatMap((p) =>
    p.type === "call"
      ? [{ id: p.id, type: "function", function: { name: p.name, arguments: p.arguments } }]
      : [],
  );
  const content = parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  const reasoning = parts.flatMap((p) => (p.type === "reasoning" ? [p.text] : [])).join("");
  const usage = publicUsage(result.usage, target);
  if (target === "chat")
    return {
      id: result.id,
      object: "chat.completion",
      created,
      model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: content || null,
            ...(refusal ? { refusal } : {}),
            ...(hasAnnotations ? { annotations: encodeChatAnnotations(parts) } : {}),
            ...(reasoning ? { reasoning_content: reasoning } : {}),
            ...(calls.length ? { tool_calls: calls } : {}),
          },
          finish_reason: result.finish,
        },
      ],
      ...(result.usage ? { usage } : {}),
    };
  if (target === "responses") {
    const response = {
      id: result.id,
      object: "response",
      created_at: created,
      model,
      status: ["length", "content_filter"].includes(result.finish) ? "incomplete" : "completed",
      error: null,
      incomplete_details:
        result.finish === "content_filter"
          ? { reason: "content_filter" }
          : result.finish === "length"
            ? { reason: "max_output_tokens" }
            : null,
      output: parts.map((part, index) =>
        part.type === "call"
          ? responsesToolItem(
              part.name,
              part.id,
              part.arguments,
              index,
              responsesToolBindings,
              ["length", "content_filter"].includes(result.finish) ? "incomplete" : "completed",
            )
          : part.type === "reasoning"
            ? {
                id: `rs_${index}`,
                type: "reasoning",
                summary: [{ type: "summary_text", text: part.text }],
              }
            : {
                id: `msg_${index}`,
                type: "message",
                role: "assistant",
                status: "completed",
                content: [
                  part.type === "refusal"
                    ? { type: "refusal", refusal: part.text }
                    : {
                        type: "output_text",
                        text: part.text,
                        annotations: part.annotations ?? [],
                      },
                ],
              },
      ),
      metadata: {},
      ...(result.usage ? { usage } : {}),
    };
    if (responsesToolBindings) for (const item of response.output) trackExactChild(response, item);
    return response;
  }
  if (target === "messages") {
    const exactInputs: object[] = [];
    const encoded = {
      id: result.id,
      type: "message",
      role: "assistant",
      model,
      content: parts.map((part) => {
        if (part.type === "call") {
          const input = object(parseProviderJson(part.arguments.trim() ? part.arguments : "{}"));
          exactInputs.push(input);
          return {
            type: "tool_use",
            id: part.id,
            name: part.name,
            input,
          };
        }
        return part.type === "reasoning"
          ? {
              type: "thinking",
              thinking: part.text,
              ...(part.signature ? { signature: part.signature } : {}),
            }
          : { type: "text", text: part.type === "text" ? part.text : "" };
      }),
      stop_reason:
        result.finish === "content_filter"
          ? "refusal"
          : result.finish === "length"
            ? "max_tokens"
            : calls.length
              ? "tool_use"
              : "end_turn",
      stop_sequence: null,
      ...(result.usage ? { usage } : {}),
    };
    for (const input of exactInputs) trackExactChild(encoded, input);
    return encoded;
  }
  const exactArgs: object[] = [];
  const encoded = {
    candidates: [
      {
        index: 0,
        content: {
          role: "model",
          parts: parts.map((part) => {
            if (part.type === "call") {
              const args = object(parseProviderJson(part.arguments.trim() ? part.arguments : "{}"));
              exactArgs.push(args);
              return {
                functionCall: {
                  id: part.id,
                  name: part.name,
                  args,
                },
              };
            }
            return part.type === "reasoning"
              ? { text: part.text, thought: true }
              : { text: part.type === "text" ? part.text : "" };
          }),
        },
        finishReason:
          result.finish === "length"
            ? "MAX_TOKENS"
            : result.finish === "content_filter"
              ? "SAFETY"
              : "STOP",
      },
    ],
    ...(result.usage ? { usageMetadata: usage } : {}),
  };
  for (const args of exactArgs) trackExactChild(encoded, args);
  return encoded;
}
