import { expect, test } from "bun:test";
import { decodeResponse, encodeResponse } from "../response.ts";

type Protocol = "chat" | "messages" | "gemini" | "responses";
type Json = Record<string, unknown>;
type Finish = "stop" | "length" | "content_filter";
type Segment =
  | { kind: "text" | "reasoning"; text: string }
  | { kind: "call"; id: string; name: string; args: Json };
type Tokens = { input: number; cached: number; output: number; reasoning: number };

const SEED = 20261204;
const ROUNDS = 200;
const protocols = ["chat", "messages", "gemini", "responses"] as const;
const kinds = {
  chat: "openai",
  messages: "anthropic",
  gemini: "gemini",
  responses: "openai",
} as const;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * max);
  };
}

function randomSegments(pick: (max: number) => number): Segment[] {
  return Array.from({ length: 1 + pick(5) }, (_, index): Segment => {
    const kind = (["text", "reasoning", "call"] as const)[pick(3)]!;
    if (kind !== "call") return { kind, text: `${kind} ${index} 界🙂;` };
    const args = pick(3) === 0 ? {} : { q: `值${index}`, list: [pick(9), null, true] };
    return { kind, id: `tool_${index}`, name: `fn_${pick(2)}`, args };
  });
}

const finishes: Record<Protocol, Record<Finish, unknown> & { call: unknown }> = {
  chat: { stop: "stop", length: "length", content_filter: "content_filter", call: "tool_calls" },
  messages: { stop: "end_turn", length: "max_tokens", content_filter: "refusal", call: "tool_use" },
  gemini: { stop: "STOP", length: "MAX_TOKENS", content_filter: "SAFETY", call: "STOP" },
  responses: {
    stop: ["completed", undefined],
    length: ["incomplete", "max_output_tokens"],
    content_filter: ["incomplete", "content_filter"],
    call: ["completed", undefined],
  },
};

function buildUsage(source: Protocol, { input, cached, output, reasoning }: Tokens): Json {
  if (source === "messages") {
    return { input_tokens: input, cache_read_input_tokens: cached, output_tokens: output };
  }
  if (source === "gemini") {
    return {
      promptTokenCount: input + cached,
      cachedContentTokenCount: cached,
      candidatesTokenCount: output - reasoning,
      thoughtsTokenCount: reasoning,
      totalTokenCount: input + cached + output,
    };
  }
  const prefix =
    source === "chat" ? (["prompt", "completion"] as const) : (["input", "output"] as const);
  return {
    [`${prefix[0]}_tokens`]: input + cached,
    [`${prefix[1]}_tokens`]: output,
    [`${prefix[0]}_tokens_details`]: { cached_tokens: cached },
    [`${prefix[1]}_tokens_details`]: { reasoning_tokens: reasoning },
  };
}

function join(segments: Segment[], kind: "text" | "reasoning"): string {
  return segments.map((segment) => (segment.kind === kind ? segment.text : "")).join("");
}

function buildResponse(
  source: Protocol,
  segments: Segment[],
  finish: Finish,
  tokens: Tokens,
): Json {
  const hasCall = segments.some((segment) => segment.kind === "call");
  const reason = finishes[source][finish === "stop" && hasCall ? "call" : finish];
  const usage = buildUsage(source, tokens);
  if (source === "chat") {
    const calls = segments.flatMap((segment) =>
      segment.kind === "call"
        ? [
            {
              id: segment.id,
              type: "function",
              function: { name: segment.name, arguments: JSON.stringify(segment.args) },
            },
          ]
        : [],
    );
    const message = {
      role: "assistant",
      content: join(segments, "text") || null,
      reasoning_content: join(segments, "reasoning") || null,
      ...(calls.length ? { tool_calls: calls } : {}),
    };
    return { id: "r", choices: [{ index: 0, message, finish_reason: reason }], usage };
  }
  if (source === "responses") {
    const [status, incomplete] = reason as [string, string | undefined];
    const output = segments.map((segment) => {
      if (segment.kind === "call") {
        const { id, name, args } = segment;
        return { type: "function_call", call_id: id, name, arguments: JSON.stringify(args) };
      }
      return segment.kind === "reasoning"
        ? { type: "reasoning", summary: [{ type: "summary_text", text: segment.text }] }
        : {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: segment.text, annotations: [] }],
          };
    });
    const incomplete_details = incomplete ? { reason: incomplete } : null;
    return { id: "r", status, incomplete_details, output, usage };
  }
  if (source === "messages") {
    const content = segments.map((segment) => {
      if (segment.kind === "call") {
        return { type: "tool_use", id: segment.id, name: segment.name, input: segment.args };
      }
      return segment.kind === "reasoning"
        ? { type: "thinking", thinking: segment.text }
        : { type: "text", text: segment.text };
    });
    return { id: "r", type: "message", role: "assistant", content, stop_reason: reason, usage };
  }
  const parts = segments.map((segment) => {
    if (segment.kind === "call") {
      return { functionCall: { id: segment.id, name: segment.name, args: segment.args } };
    }
    return segment.kind === "reasoning"
      ? { thought: true, text: segment.text }
      : { text: segment.text };
  });
  return {
    candidates: [{ content: { role: "model", parts }, finishReason: reason }],
    usageMetadata: usage,
  };
}

function readSegments(target: Protocol, body: Json): Segment[] {
  const parse = (value: unknown) => JSON.parse(String(value)) as Json;
  if (target === "chat") {
    const { message } = (body.choices as [{ message: Json }])[0];
    const segments: Segment[] = [];
    if (message.reasoning_content) {
      segments.push({ kind: "reasoning", text: String(message.reasoning_content) });
    }
    if (message.content) segments.push({ kind: "text", text: String(message.content) });
    for (const call of (message.tool_calls ?? []) as { id: string; function: Json }[]) {
      const { name, arguments: args } = call.function;
      segments.push({ kind: "call", id: call.id, name: String(name), args: parse(args) });
    }
    return segments;
  }
  if (target === "responses") {
    return (body.output as Json[]).map((item): Segment => {
      if (item.type === "function_call") {
        const { call_id, name, arguments: args } = item;
        return { kind: "call", id: String(call_id), name: String(name), args: parse(args) };
      }
      const [part] = (item.type === "reasoning" ? item.summary : item.content) as [Json];
      return { kind: item.type === "reasoning" ? "reasoning" : "text", text: String(part.text) };
    });
  }
  const parts = (
    target === "messages" ? body.content : (body.candidates as [{ content: Json }])[0].content.parts
  ) as Json[];
  return parts.map((part): Segment => {
    const call = (part.type === "tool_use" ? part : part.functionCall) as Json | undefined;
    if (call) {
      const args = (call.input ?? call.args) as Json;
      return { kind: "call", id: String(call.id), name: String(call.name), args };
    }
    const reasoning = part.type === "thinking" || part.thought === true;
    return {
      kind: reasoning ? "reasoning" : "text",
      text: String(part.thinking ?? part.text),
    };
  });
}

function readFinish(target: Protocol, body: Json): unknown {
  if (target === "chat") return (body.choices as [Json])[0].finish_reason;
  if (target === "messages") return body.stop_reason;
  if (target === "gemini") return (body.candidates as [Json])[0].finishReason;
  return [body.status, (body.incomplete_details as Json | null)?.reason];
}

function readUsage(target: Protocol, body: Json): Json {
  const usage = (target === "gemini" ? body.usageMetadata : body.usage) as Json;
  if (target === "messages") {
    return {
      total: Number(usage.input_tokens) + Number(usage.cache_read_input_tokens),
      cached: usage.cache_read_input_tokens,
      output: usage.output_tokens,
    };
  }
  if (target === "gemini") {
    return {
      total: usage.promptTokenCount,
      cached: usage.cachedContentTokenCount,
      output: Number(usage.candidatesTokenCount) + Number(usage.thoughtsTokenCount),
    };
  }
  const [input, output] = target === "chat" ? ["prompt", "completion"] : ["input", "output"];
  return {
    total: usage[`${input}_tokens`],
    cached: (usage[`${input}_tokens_details`] as Json).cached_tokens,
    output: usage[`${output}_tokens`],
  };
}

function expectedSegments(source: Protocol, target: Protocol, segments: Segment[]): Segment[] {
  if (source !== "chat" && target !== "chat") return segments;
  const grouped = (["reasoning", "text"] as const).map((kind) => ({
    kind,
    text: join(segments, kind),
  }));
  return [
    ...grouped.filter((segment) => segment.text),
    ...segments.filter((segment) => segment.kind === "call"),
  ];
}

const routes = protocols.flatMap((source) =>
  protocols.filter((target) => target !== source).map((target) => ({ source, target })),
);

test.each(routes)(
  `property: $source responses converted to $target keep content, order, finish reason and usage (seed ${SEED})`,
  ({ source, target }) => {
    const pick = makeRng(SEED);
    for (let round = 0; round < ROUNDS; round++) {
      const segments = randomSegments(pick);
      const finish = (["stop", "length", "content_filter"] as const)[pick(3)]!;
      const reasoning = source === "messages" ? 0 : pick(50);
      const tokens = {
        input: pick(1000),
        cached: pick(1000),
        reasoning,
        output: reasoning + pick(500),
      };
      const body = buildResponse(source, segments, finish, tokens);
      const encoded = encodeResponse(
        decodeResponse(
          body,
          source,
          kinds[source],
          undefined,
          source === "chat" ? ["reasoning_content"] : undefined,
        ),
        target,
        "model",
      );
      const label = `round ${round}: ${JSON.stringify(body)} -> ${JSON.stringify(encoded)}`;
      expect(readSegments(target, encoded), label).toEqual(
        expectedSegments(source, target, segments),
      );
      const called = finish === "stop" && segments.some((segment) => segment.kind === "call");
      expect(readFinish(target, encoded), label).toEqual(
        finishes[target][called ? "call" : finish],
      );
      expect(readUsage(target, encoded), label).toEqual({
        total: tokens.input + tokens.cached,
        cached: tokens.cached,
        output: tokens.output,
      });
    }
  },
);
