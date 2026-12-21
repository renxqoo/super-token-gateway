import { expect, test } from "bun:test";
import { decodeResponse, encodeResponse } from "../response.ts";
import { SSEParser } from "../sse.ts";
import { StreamTranslator } from "../stream.ts";

type Target = "chat" | "messages" | "gemini" | "responses";
type Json = Record<string, unknown>;

const CALLS = 3;
const calls = Array.from({ length: CALLS }, (_, index) => index);
const kinds = { chat: "openai", gemini: "gemini" } as const;

const unaryBodies = {
  chat: {
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: calls.map((n) => ({
            type: "function",
            function: { name: "lookup", arguments: JSON.stringify({ n }) },
          })),
        },
        finish_reason: "tool_calls",
      },
    ],
  },
  gemini: {
    candidates: [
      {
        content: {
          role: "model",
          parts: calls.map((n) => ({ functionCall: { name: "lookup", args: { n } } })),
        },
        finishReason: "STOP",
      },
    ],
  },
};

const streamBodies = {
  chat: [
    ...calls.map((n) => ({
      id: "c",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: n,
                type: "function",
                function: { name: "lookup", arguments: JSON.stringify({ n }) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })),
    { id: "c", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ],
  gemini: [unaryBodies.gemini],
};

function findCallIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(findCallIds);
  if (value === null || typeof value !== "object") return [];
  const node = value as Json;
  if (node.type === "function_call") return [String(node.call_id)];
  if (node.type === "tool_use") return [String(node.id)];
  if (node.functionCall) return [String((node.functionCall as Json).id)];
  if (node.function) return node.id === undefined ? [] : [String(node.id)];
  return Object.values(node).flatMap(findCallIds);
}

function convert(source: keyof typeof kinds, target: Target, stream: boolean): Set<string> {
  if (!stream) {
    const decoded = decodeResponse(unaryBodies[source], source, kinds[source]);
    return new Set(findCallIds(encodeResponse(decoded, target, "model")));
  }
  const translator = new StreamTranslator(source, target, kinds[source], "model");
  const frames = streamBodies[source].map((body) => JSON.stringify(body));
  if (source === "chat") frames.push("[DONE]");
  const chunks = frames.flatMap(
    (data) => translator.consume({ event: "message", data, id: "", wire: "" }).chunks,
  );
  const events = new SSEParser()
    .feed(Buffer.concat([...chunks, ...translator.finalize()]), true)
    .filter(({ data }) => data !== "[DONE]");
  return new Set(events.flatMap(({ data }) => findCallIds(JSON.parse(data))));
}

const routes = (["chat", "gemini"] as const).flatMap((source) =>
  (["chat", "messages", "gemini", "responses"] as const)
    .filter((target) => target !== source)
    .flatMap((target) =>
      [false, true].map((stream) => ({
        source,
        target,
        stream,
        mode: stream ? "streaming" : "non-streaming",
      })),
    ),
);

test.each(routes)(
  "symptom: calls that $source sends without IDs repeat their IDs across $mode $target responses",
  ({ source, target, stream }) => {
    const first = convert(source, target, stream);
    const second = convert(source, target, stream);
    expect([first.size, second.size]).toEqual([CALLS, CALLS]);
    expect([...first, ...second].every((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id))).toBe(true);
    expect([...first].filter((id) => second.has(id))).toEqual([]);
  },
);
