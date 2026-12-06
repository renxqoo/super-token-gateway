import { expect, test } from "bun:test";
import type { Usage } from "../../values/vocabulary.ts";
import { extractUsage, parseProviderJson } from "../../index.ts";
import { extractStreamUsage } from "../usage.ts";

const SEED = 20261130;
type Rng = () => number;
type Fields = Map<string, string>;
type Dialect = "openai" | "anthropic" | "gemini";

const promptKeys = ["prompt_tokens", "input_tokens"];
const outputKeys = ["completion_tokens", "output_tokens"];
const cachedKeys = ["prompt_tokens_details/cached_tokens", "input_tokens_details/cached_tokens"];
const native: Record<Dialect, { prompt: string; output: string; cached: string }> = {
  openai: {
    prompt: "prompt_tokens",
    output: "completion_tokens",
    cached: "prompt_tokens_details/cached_tokens",
  },
  anthropic: {
    prompt: "input_tokens",
    output: "output_tokens",
    cached: "cache_read_input_tokens",
  },
  gemini: {
    prompt: "promptTokenCount",
    output: "candidatesTokenCount",
    cached: "cachedContentTokenCount",
  },
};

function makeRng(seed: number): Rng {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const int = (rng: Rng, low: number, high: number) => low + Math.floor(rng() * (high - low + 1));

function quantity(rng: Rng): bigint {
  const pick = rng();
  if (pick < 0.1) return 0n;
  if (pick < 0.6) return BigInt(int(rng, 1, 100_000));
  if (pick < 0.8) return 9007199254740991n + BigInt(int(rng, 0, 4));
  return BigInt(int(rng, 1, 1_000_000)) * 10n ** BigInt(int(rng, 10, 28)) + BigInt(int(rng, 0, 1));
}

const upTo = (rng: Rng, max: bigint) => (max * BigInt(int(rng, 0, 1000))) / 1000n;

function literal(rng: Rng, value: bigint): string {
  const digits = value.toString();
  const pick = rng();
  if (pick < 0.15) return JSON.stringify(digits);
  if (pick < 0.3) return `${digits}.0`;
  const zeros = digits.length - digits.replace(/0+$/, "").length;
  if (pick < 0.5 && value > 0n && zeros > 0) return `${digits.slice(0, -zeros)}e${zeros}`;
  if (pick < 0.6 && digits.length > 1)
    return `${digits[0]}.${digits.slice(1)}E+${digits.length - 1}`;
  return digits;
}

function put(rng: Rng, fields: Fields, keys: string[], key: string, value: bigint): void {
  fields.set(key, literal(rng, value));
  for (const alias of keys) {
    if (rng() < 0.15) fields.set(alias, literal(rng, value));
  }
}

function encode(dialect: Dialect, rng: Rng, fields: Fields): Record<string, unknown> {
  const nested = new Map<string, string[]>();
  const flat: string[] = [];
  for (const [path, value] of fields) {
    const [key, child] = path.split("/");
    if (child === undefined) flat.push(`"${key}":${value}`);
    else nested.set(key!, [...(nested.get(key!) ?? []), `"${child}":${value}`]);
  }
  for (const [key, children] of nested) flat.push(`"${key}":{${children.join(",")}}`);
  const usage = `{${flat.join(",")}}`;
  if (dialect === "gemini")
    return parseProviderJson(`{"usageMetadata":${usage}}`) as Record<string, unknown>;
  return parseProviderJson(
    dialect === "openai" && rng() < 0.4 ? `{"response":{"usage":${usage}}}` : `{"usage":${usage}}`,
  ) as Record<string, unknown>;
}

function scenario(dialect: Dialect, rng: Rng) {
  const frames: Fields[] = Array.from({ length: int(rng, 1, 5) }, () => new Map());
  const anyFrame = () => frames[int(rng, 0, frames.length - 1)]!;
  const keys = native[dialect];
  const openaiAliases = (aliases: string[]) => (dialect === "openai" ? aliases : []);
  const expected: Usage = {};

  const prompt = quantity(rng);
  put(rng, anyFrame(), openaiAliases(promptKeys), keys.prompt, prompt);
  let input = prompt;
  if (dialect === "gemini" && rng() < 0.6) {
    const tool = quantity(rng);
    anyFrame().set("toolUsePromptTokenCount", literal(rng, tool));
    input += tool;
  }
  if (rng() < 0.7) {
    const cached = upTo(rng, prompt);
    put(rng, anyFrame(), openaiAliases(cachedKeys), keys.cached, cached);
    expected.cached_input_tokens = cached.toString();
    if (dialect !== "anthropic") input -= cached;
  }
  expected.input_tokens = input.toString();

  let output = quantity(rng);
  const reasoning = dialect !== "anthropic" && rng() < 0.6 ? upTo(rng, output) : undefined;
  if (reasoning !== undefined) {
    anyFrame().set(
      dialect === "gemini"
        ? "thoughtsTokenCount"
        : `${rng() < 0.5 ? "completion" : "output"}_tokens_details/reasoning_tokens`,
      literal(rng, reasoning),
    );
    expected.reasoning_tokens = reasoning.toString();
  }
  const first = int(rng, 0, frames.length - 1);
  put(rng, frames[first]!, openaiAliases(outputKeys), keys.output, output);
  for (const frame of frames.slice(first + 1)) {
    if (rng() < 0.4) {
      output += BigInt(int(rng, 0, 1000));
      put(rng, frame, openaiAliases(outputKeys), keys.output, output);
    }
  }
  expected.output_tokens = (
    dialect === "gemini" && reasoning !== undefined ? output + reasoning : output
  ).toString();

  if (dialect === "anthropic") {
    for (const frame of frames) {
      if (rng() < 0.5) continue;
      const shape = int(rng, 0, 3);
      const fiveMinutes = shape === 0 ? undefined : quantity(rng);
      const oneHour = shape === 1 ? undefined : quantity(rng);
      const partial = (fiveMinutes ?? 0n) + (oneHour ?? 0n);
      const complete = fiveMinutes !== undefined && oneHour !== undefined;
      const total =
        shape === 3 ? undefined : complete ? partial : partial + BigInt(int(rng, 0, 100));
      if (fiveMinutes !== undefined) {
        frame.set("cache_creation/ephemeral_5m_input_tokens", literal(rng, fiveMinutes));
      }
      if (oneHour !== undefined) {
        frame.set("cache_creation/ephemeral_1h_input_tokens", literal(rng, oneHour));
      }
      if (total !== undefined) frame.set("cache_creation_input_tokens", literal(rng, total));
      delete expected.cache_write_5m_tokens;
      delete expected.cache_write_1h_tokens;
      expected.cache_write_tokens = (total ?? partial).toString();
      if (fiveMinutes !== undefined) expected.cache_write_5m_tokens = fiveMinutes.toString();
      if (oneHour !== undefined) expected.cache_write_1h_tokens = oneHour.toString();
    }
  }
  return { frames, expected };
}

const show = (frames: Fields[]) => JSON.stringify(frames.map((frame) => Object.fromEntries(frame)));

test.each(["openai", "anthropic", "gemini"] as const)(
  "property: %s usage split across cumulative snapshots meters the same exact quantities (seed 20261130)",
  (dialect) => {
    const rng = makeRng(SEED);
    let split = 0;
    for (let i = 0; i < 3000; i++) {
      const { frames, expected } = scenario(dialect, rng);
      let usage: Usage | undefined;
      for (const frame of frames) {
        const wire =
          dialect === "openai" ? "responses" : dialect === "anthropic" ? "messages" : "gemini";
        usage =
          extractStreamUsage(encode(dialect, rng, frame), wire, dialect, usage).usage ?? usage;
      }
      if (frames.filter((frame) => frame.size > 0).length > 1) split++;
      expect(usage, `case ${i}: ${show(frames)}`).toEqual(expected);
    }
    expect(split).toBeGreaterThan(1500);
  },
);

test.each([
  { name: "prompt", keys: promptKeys },
  { name: "output", keys: outputKeys },
  { name: "cached", keys: cachedKeys },
  {
    name: "reasoning",
    keys: ["output_tokens_details/reasoning_tokens", "completion_tokens_details/reasoning_tokens"],
  },
])(
  "property: native OpenAI $name aliases is accepted when equal and rejected when one unit apart",
  ({ keys }) => {
    const dialect = "openai";
    for (const value of [1n, 9007199254740992n, 10n ** 30n]) {
      for (const left of keys) {
        for (const right of keys.filter((key) => key !== left)) {
          const read = (other: bigint) =>
            extractUsage(
              encode(
                dialect,
                () => 0.99,
                new Map([
                  [left, value.toString()],
                  [right, other.toString()],
                ]),
              ),
              dialect,
            );
          const label = `${dialect} ${left}=${value} ${right}`;
          expect(Object.values(read(value) ?? {}), label).toContain(value.toString());
          expect(() => read(value + 1n), label).toThrow(
            expect.objectContaining({ status: 502, code: "usage_alias_conflict" }),
          );
        }
      }
    }
  },
);

test.each([
  { dialect: "openai", field: "prompt_tokens" },
  { dialect: "openai", field: "completion_tokens" },
  { dialect: "openai", field: "prompt_tokens_details/cached_tokens" },
  { dialect: "openai", field: "completion_tokens_details/reasoning_tokens" },
  { dialect: "anthropic", field: "cache_read_input_tokens" },
  { dialect: "anthropic", field: "cache_creation_input_tokens" },
  { dialect: "anthropic", field: "cache_creation/ephemeral_5m_input_tokens" },
  { dialect: "anthropic", field: "cache_creation/ephemeral_1h_input_tokens" },
  { dialect: "gemini", field: "promptTokenCount" },
  { dialect: "gemini", field: "candidatesTokenCount" },
  { dialect: "gemini", field: "thoughtsTokenCount" },
] as const)(
  "property: $dialect $field accepts a whole quantity but never one that only rounds to it",
  ({ dialect, field }) => {
    for (const value of ["1", "5", "100000", "4503599627370497"]) {
      const read = (text: string) =>
        extractUsage(
          encode(dialect, () => 0.99, new Map([[field, text]])),
          dialect,
        );
      expect(Object.values(read(`${value}.000`) ?? {}), value).toContain(value);
      for (const inexact of [`${value}.0000000000000000001`, `${value}0000000000000000001e-19`]) {
        expect(Number(inexact), inexact).toBe(Number(value));
        expect(() => read(inexact), inexact).toThrow(
          expect.objectContaining({ status: 502, code: "invalid_upstream_usage" }),
        );
      }
    }
  },
);
