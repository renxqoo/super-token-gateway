import { expect, test } from "bun:test";
import {
  geminiOkBody,
  invokeInference,
  jsonBody,
  messagesOkBody,
} from "./proxy-response-harness.ts";

const SEED = 20261206;
const ROUNDS = 150;
const MODEL_LIMIT = 100;

const upstreamBodies = { openai: jsonBody, anthropic: messagesOkBody, gemini: geminiOkBody };
const routes = [
  { operation: "chat", upstreamKind: "openai" },
  { operation: "chat", upstreamKind: "anthropic" },
  { operation: "chat", upstreamKind: "gemini" },
  { operation: "messages", upstreamKind: "anthropic" },
  { operation: "messages", upstreamKind: "openai" },
  { operation: "gemini", upstreamKind: "gemini" },
  { operation: "gemini", upstreamKind: "openai" },
] as const;

const limits = [
  "1",
  "50",
  "100",
  "101",
  "5000",
  "1e2",
  "5E1",
  "50.0",
  "50.5",
  "99.99999999999999999999",
  "100.00000000000000000001",
  "0",
  "-5",
  '"50"',
  "null",
  "true",
  "[]",
  "1e400",
  "9007199254740993",
];

const invalidLimits = new Set([
  "50.5",
  "99.99999999999999999999",
  "100.00000000000000000001",
  "0",
  "-5",
  '"50"',
  "true",
  "[]",
  "1e400",
]);

function readLimits(body: string): string[] {
  return [
    ...body.matchAll(
      /"(?:max_tokens|max_completion_tokens|max_output_tokens|maxOutputTokens)"\s*:\s*([^,}]+)/g,
    ),
  ].map((match) => match[1]!.trim());
}

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (max: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * max);
  };
}

function buildBody(operation: (typeof routes)[number]["operation"], pick: (max: number) => number) {
  const literal = () => limits[pick(limits.length)]!;
  const fields = ["max_tokens", "max_completion_tokens", "max_output_tokens"];
  const own = { chat: pick(2) ? fields[0]! : fields[1]!, messages: fields[0]!, gemini: "" };
  const members = [
    `"model":"test-chat"`,
    operation === "gemini"
      ? `"contents":[{"role":"user","parts":[{"text":"Hi"}]}]`
      : `"messages":[{"role":"user","content":"Hi"}]`,
  ];
  if (operation === "gemini") {
    const config = pick(3) === 0 ? "generation_config" : "generationConfig";
    const key = pick(3) === 0 ? "max_output_tokens" : "maxOutputTokens";
    const count = pick(3);
    const entries = Array.from({ length: count }, () => `"${key}":${literal()}`);
    if (pick(6) === 0) entries.push(`"max_output_tokens":${literal()}`);
    if (entries.length) members.push(`"${config}":{${entries.join(",")}}`);
  } else {
    const count = pick(3);
    for (let i = 0; i < count; i++) {
      const field = pick(5) === 0 ? fields[pick(fields.length)]! : own[operation];
      members.push(`"${field}":${literal()}`);
    }
  }
  return `{${members.join(",")}}`;
}

test.each(routes)(
  `property: $operation to $upstreamKind never forwards an output limit above the reserved output (seed ${SEED})`,
  async ({ operation, upstreamKind }) => {
    const pick = makeRng(SEED);
    let dispatched = 0;
    let rejected = 0;
    let honored = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const rawJsonBody = buildBody(operation, pick);
      const result = await invokeInference(upstreamBodies[upstreamKind], {
        operation,
        upstreamKind,
        rawJsonBody,
        modelMaxOutputTokens: MODEL_LIMIT,
        customerRates: { output_tokens: { numerator: "1", denominator: "1" } },
      });
      const label = `round ${round}: ${rawJsonBody} -> ${result.status} ${result.dispatchedBodies[0]}`;
      const sent = readLimits(rawJsonBody);
      if (sent.length === 1 && invalidLimits.has(sent[0]!)) {
        expect(result.dispatches, label).toBe(0);
      }
      if (result.dispatches === 0) {
        expect(result.holds, label).toBe(0);
        expect(result.status >= 400 && result.status < 500, label).toBe(true);
        rejected++;
        continue;
      }
      dispatched++;
      expect(result.holds, label).toBe(1);
      const reserved = Number(result.requestedCustomerAtoms);
      expect(reserved >= 1 && reserved <= MODEL_LIMIT, `${label} reserved ${reserved}`).toBe(true);
      const forwarded = readLimits(result.dispatchedBodies[0]!).filter((limit) => limit !== "null");
      expect(forwarded.length, label).toBe(1);
      expect(forwarded[0], label).toMatch(/^[1-9][0-9]*$/);
      expect(Number(forwarded[0]) <= reserved, `${label} reserved ${reserved}`).toBe(true);
      if (sent.length === 1 && /^[1-9][0-9]{0,14}$/.test(sent[0]!)) {
        expect(Number(forwarded[0]), label).toBe(Math.min(Number(sent[0]), MODEL_LIMIT));
        honored++;
      }
    }
    expect(dispatched).toBeGreaterThan(20);
    expect(rejected).toBeGreaterThan(20);
    expect(honored).toBeGreaterThan(5);
  },
);
