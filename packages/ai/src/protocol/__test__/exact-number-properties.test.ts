import { expect, test } from "bun:test";
import { decodeResponse, encodeResponse } from "../response.ts";
import { parseClientJson, parseProviderJson, stringifyExact } from "../../index.ts";
import { decodeRequest, encodeRequest } from "../request.ts";

type Exact = { negative: boolean; coefficient: bigint; exponent: number };
type Protocol = "chat" | "messages" | "gemini" | "responses";

const TAG = "\u0000number:";
const SEED = 20261130;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function exactOf(literal: string): Exact {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  if (!match) throw new Error(`not a JSON number: ${literal}`);
  let coefficient = BigInt(`${match[2]}${match[3] ?? ""}`);
  let exponent = Number(match[4] ?? "0") - (match[3]?.length ?? 0);
  if (coefficient === 0n) return { negative: false, coefficient: 0n, exponent: 0 };
  while (coefficient % 10n === 0n) {
    coefficient /= 10n;
    exponent++;
  }
  return { negative: match[1] === "-", coefficient, exponent };
}

function sameExact(a: string, b: string): boolean {
  const x = exactOf(a);
  const y = exactOf(b);
  return x.negative === y.negative && x.coefficient === y.coefficient && x.exponent === y.exponent;
}

function randomLiteral(rng: () => number): string {
  const sign = rng() < 0.2 ? "-" : "";
  const pick = rng();
  if (pick < 0.25) return `${sign}${2n ** 53n + BigInt(Math.floor(rng() * 9) - 4)}`;
  if (pick < 0.4) return `${sign}${2n ** BigInt(60 + Math.floor(rng() * 40))}`;
  let digits = String(1 + Math.floor(rng() * 9));
  const length = 1 + Math.floor(rng() * 25);
  for (let i = 1; i < length; i++) digits += String(Math.floor(rng() * 10));
  if (pick < 0.6) return `${sign}${digits}`;
  if (pick < 0.8) {
    const point = Math.max(1, Math.floor(rng() * digits.length));
    return `${sign}${digits.slice(0, point)}.${digits.slice(point) || "0"}`;
  }
  const exponent = Math.floor(rng() * 60) - 40;
  return `${sign}${digits[0]}.${digits.slice(1) || "0"}${rng() < 0.5 ? "e" : "E"}${exponent}`;
}

function randomArgumentsText(rng: () => number, depth = 0): string {
  const fields: string[] = [];
  const count = 1 + Math.floor(rng() * 4);
  for (let i = 0; i < count; i++) {
    const pick = rng();
    let value: string;
    if (pick < 0.55 || depth >= 2) value = randomLiteral(rng);
    else if (pick < 0.75) value = `[${randomLiteral(rng)},"x",${randomLiteral(rng)}]`;
    else if (pick < 0.9) value = randomArgumentsText(rng, depth + 1);
    else value = rng() < 0.5 ? '"text"' : "null";
    fields.push(`"k${depth}_${i}":${value}`);
  }
  return `{${fields.join(",")}}`;
}

function tagged(text: string): unknown {
  const parse = JSON.parse as (
    source: string,
    reviver: (key: string, value: unknown, context?: { source?: string }) => unknown,
  ) => unknown;
  return parse(text, (_key, value, context) =>
    typeof value === "number" ? `${TAG}${context!.source}` : value,
  );
}

function numericLeaves(value: unknown, path = "$", out = new Map<string, string>()) {
  if (typeof value === "string" && value.startsWith(TAG)) out.set(path, value.slice(TAG.length));
  else if (Array.isArray(value))
    value.forEach((item, i) => numericLeaves(item, `${path}[${i}]`, out));
  else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) numericLeaves(item, `${path}.${key}`, out);
  }
  return out;
}

function toolPayload(value: unknown): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = toolPayload(item);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value === null || typeof value !== "object") return undefined;
  const node = value as Record<string, unknown>;
  if (node.type === "tool_use" && "input" in node) return node.input;
  if (node.functionCall && typeof node.functionCall === "object") {
    return (node.functionCall as Record<string, unknown>).args;
  }
  if (typeof node.arguments === "string") return tagged(node.arguments);
  for (const item of Object.values(node)) {
    const found = toolPayload(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

function assertSameNumbers(source: string, encoded: unknown, label: string) {
  const expected = numericLeaves(tagged(source));
  const actual = numericLeaves(toolPayload(tagged(stringifyExact(encoded))));
  expect([...actual.keys()].sort(), label).toEqual([...expected.keys()].sort());
  for (const [path, literal] of expected) {
    if (!sameExact(actual.get(path)!, literal)) {
      throw new Error(`${label}: ${path} was ${literal}, became ${actual.get(path)}`);
    }
  }
}

function chatRequest(args: string) {
  return parseClientJson(
    JSON.stringify({
      messages: [
        { role: "user", content: "run" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call_1", type: "function", function: { name: "lookup", arguments: args } },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "done" },
      ],
    }),
  ) as Record<string, unknown>;
}

function messagesRequest(args: string) {
  return parseClientJson(
    `{"max_tokens":16,"messages":[{"role":"user","content":"run"},{"role":"assistant","content":[{"type":"tool_use","id":"call_1","name":"lookup","input":${args}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"call_1","content":"done"}]}]}`,
  ) as Record<string, unknown>;
}

function chatResponse(args: string) {
  return parseProviderJson(
    JSON.stringify({
      id: "chat_tool",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "lookup", arguments: args } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    }),
  ) as Record<string, unknown>;
}

function messagesResponse(args: string) {
  return parseProviderJson(
    `{"id":"msg_1","type":"message","role":"assistant","model":"claude-1","content":[{"type":"tool_use","id":"call_1","name":"lookup","input":${args}}],"stop_reason":"tool_use","usage":{"input_tokens":1,"output_tokens":1}}`,
  ) as Record<string, unknown>;
}

const requestCases: [Protocol, (args: string) => Record<string, unknown>, Protocol[]][] = [
  ["chat", chatRequest, ["chat", "messages", "gemini", "responses"]],
  ["messages", messagesRequest, ["chat", "messages", "gemini", "responses"]],
];

const responseCases: [Protocol, (args: string) => Record<string, unknown>, string, Protocol[]][] = [
  ["chat", chatResponse, "openai", ["chat", "messages", "gemini", "responses"]],
  ["messages", messagesResponse, "anthropic", ["chat", "messages", "gemini", "responses"]],
];

test.each(requestCases)(
  "property: %s request tool arguments keep every exact number in each target protocol (seed 20261130)",
  (source, build, targets) => {
    const rng = makeRng(SEED + source.length);
    for (let i = 0; i < 300; i++) {
      const args = randomArgumentsText(rng);
      const decoded = decodeRequest(build(args), source);
      for (const target of targets) {
        assertSameNumbers(
          args,
          encodeRequest(decoded, target, "model-1"),
          `${source}->${target} ${args}`,
        );
      }
    }
  },
);

test.each(["chat", "responses"] as const)(
  "symptom: %s history rejects empty arguments or reinterprets non-object arguments as tools",
  (source) => {
    const decode = (args: string) =>
      decodeRequest(
        source === "chat"
          ? chatRequest(args)
          : {
              input: [
                { role: "user", content: "run" },
                { type: "function_call", call_id: "call_1", name: "lookup", arguments: args },
                { type: "function_call_output", call_id: "call_1", output: "done" },
              ],
            },
        source,
      );
    const invalid = [null, false, true, 0, -1.5, "", "{}", [], [{ valid: true }]];
    for (const target of ["messages", "gemini"] as const) {
      for (const [wire, expected] of [
        ["", {}],
        [" \t\n", {}],
        ["{}", {}],
        ['{"fields":[true,0]}', { fields: [true, 0] }],
      ] as const) {
        const encoded = encodeRequest(decode(wire), target, "model-1");
        expect(toolPayload(encoded)).toEqual(expected);
      }
      for (const malformed of [...invalid.map((value) => JSON.stringify(value)), "{", "{}[]"]) {
        expect(
          () => encodeRequest(decode(malformed), target, "model-1"),
          `${source}->${target}: ${malformed}`,
        ).toThrow(expect.objectContaining({ status: 400, code: "invalid_request" }));
      }
    }
  },
);

test.each(responseCases)(
  "property: %s response tool arguments keep every exact number in each target protocol (seed 20261130)",
  (source, build, dialect, targets) => {
    const rng = makeRng(SEED + 7 * source.length);
    for (let i = 0; i < 300; i++) {
      const args = randomArgumentsText(rng);
      const decoded = decodeResponse(build(args), source, dialect as never);
      for (const target of targets) {
        assertSameNumbers(
          args,
          encodeResponse(decoded, target, "model-1"),
          `${source}->${target} ${args}`,
        );
      }
    }
  },
);
