import { expect, test } from "bun:test";
import { parseClientJson, parseProviderJson, stringifyExact } from "@gateway/protocol";
import {
  applyBodyTransforms,
  evaluateErrorRules,
  extractUpstreamTaskId,
  interpretAsyncTaskPoll,
} from "../index.ts";

type Exact = { negative: boolean; coefficient: bigint; exponent: number };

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

function compareExact(a: Exact, b: Exact): number {
  const scale = Math.min(a.exponent, b.exponent);
  const left = (a.negative ? -1n : 1n) * a.coefficient * 10n ** BigInt(a.exponent - scale);
  const right = (b.negative ? -1n : 1n) * b.coefficient * 10n ** BigInt(b.exponent - scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function integerText(value: Exact): string {
  if (value.exponent < 0) throw new Error("not an integer");
  return `${value.negative ? "-" : ""}${value.coefficient}${"0".repeat(value.exponent)}`;
}

function spell(value: Exact, rng: () => number): string {
  const digits = value.coefficient.toString();
  const sign = value.negative ? "-" : "";
  const style = Math.floor(rng() * 5);
  if (style === 0 || value.coefficient === 0n) {
    if (value.exponent >= 0) return `${sign}${digits}${"0".repeat(value.exponent)}`;
    const padded = digits.padStart(-value.exponent + 1, "0");
    return `${sign}${padded.slice(0, value.exponent)}.${padded.slice(value.exponent)}`;
  }
  if (style === 1) {
    const mantissa = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    return `${sign}${mantissa}e${value.exponent + digits.length - 1}`;
  }
  if (style === 2) return `${sign}${digits}E${value.exponent >= 0 ? "+" : ""}${value.exponent}`;
  if (style === 3) {
    const zeros = 1 + Math.floor(rng() * 3);
    return `${sign}${digits}${"0".repeat(zeros)}e${value.exponent - zeros}`;
  }
  const extra = 1 + Math.floor(rng() * 4);
  if (value.exponent >= 0)
    return `${sign}${digits}${"0".repeat(value.exponent)}.${"0".repeat(extra)}`;
  return `${spell({ ...value }, () => 0)}${"0".repeat(extra)}`;
}

function randomInteger(rng: () => number): Exact {
  const pick = rng();
  let magnitude: bigint;
  if (pick < 0.3) magnitude = 2n ** 53n + BigInt(Math.floor(rng() * 9) - 4);
  else if (pick < 0.5)
    magnitude = 10n ** BigInt(16 + Math.floor(rng() * 10)) * BigInt(1 + Math.floor(rng() * 9));
  else if (pick < 0.65) magnitude = 2n ** BigInt(54 + Math.floor(rng() * 40));
  else {
    let text = String(1 + Math.floor(rng() * 9));
    const length = 1 + Math.floor(rng() * 30);
    for (let i = 1; i < length; i++) text += String(Math.floor(rng() * 10));
    magnitude = BigInt(text);
  }
  return exactOf(`${rng() < 0.1 ? "-" : ""}${magnitude}`);
}

function randomNear(bound: Exact, rng: () => number): Exact {
  const pick = rng();
  if (pick < 0.3) return bound;
  const shift = 15 + Math.floor(rng() * 10);
  const scale = Math.min(bound.exponent, 0) - shift;
  const base =
    (bound.negative ? -1n : 1n) * bound.coefficient * 10n ** BigInt(bound.exponent - scale);
  const delta = BigInt(1 + Math.floor(rng() * 9));
  const value = pick < 0.65 ? base + delta : base - delta;
  return exactOf(`${value < 0n ? "-" : ""}${value < 0n ? -value : value}e${scale}`);
}

const SEED = 20261130;

test("property: provider task IDs keep the exact integer value of any JSON spelling (seed 20261130)", () => {
  const rng = makeRng(SEED);
  for (let i = 0; i < 2000; i++) {
    const value = randomInteger(rng);
    const literal = spell(value, rng);
    const body = parseProviderJson(`{"task_id":${literal}}`) as Record<string, unknown>;
    const id = extractUpstreamTaskId(body, null);
    if (id !== integerText(value)) {
      throw new Error(`literal ${literal} produced task ID ${id}, expected ${integerText(value)}`);
    }
  }
});

test("property: task error codes classify by exact value, never by a float64 neighbour (seed 20261130)", () => {
  const rng = makeRng(SEED + 1);
  for (let i = 0; i < 2000; i++) {
    const actual = randomInteger(rng);
    const neighbour = exactOf(
      `${actual.negative ? "-" : ""}${BigInt(integerText({ ...actual, negative: false })) + 1n}`,
    );
    const literal = spell(actual, rng);
    const body = parseProviderJson(`{"status":"failed","error":{"code":${literal}}}`) as Record<
      string,
      unknown
    >;
    const refundableActual = rng() < 0.5;
    const result = interpretAsyncTaskPoll(body, {
      query_path: "/video/status",
      refundable_system_error_codes: [integerText(refundableActual ? actual : neighbour)],
      non_refundable_error_codes: [integerText(refundableActual ? neighbour : actual)],
    });
    const expected = refundableActual
      ? { status: "FAILED", evidence: "system_error", code: integerText(actual) }
      : { status: "FAILED", evidence: "policy_or_client_error" };
    if (JSON.stringify(result) !== JSON.stringify(expected)) {
      throw new Error(
        `literal ${literal}: got ${JSON.stringify(result)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
});

test("property: a numeric task error rule matches only an exactly equal safe value (seed 20261130)", () => {
  const rng = makeRng(SEED + 2);
  const ruleValues = [0, 1, 4.5, 42, 1e-7, 123456.789, Number.MAX_SAFE_INTEGER, 2 ** 53, 1e21];
  for (let i = 0; i < 2000; i++) {
    const configured = ruleValues[Math.floor(rng() * ruleValues.length)]!;
    const literal = spell(randomNear(exactOf(String(configured)), rng), rng);
    const body = parseProviderJson(`{"status":"failed","error_code":${literal}}`) as Record<
      string,
      unknown
    >;
    const result = interpretAsyncTaskPoll(body, {
      query_path: "/video/status",
      refundable_system_error_codes: [configured],
    });
    const matches =
      Math.abs(configured) <= Number.MAX_SAFE_INTEGER &&
      compareExact(exactOf(literal), exactOf(String(configured))) === 0;
    if (("evidence" in result && result.evidence === "system_error") !== matches) {
      throw new Error(`rule ${configured} vs literal ${literal}: got ${JSON.stringify(result)}`);
    }
  }
});

test("property: an error rule claims NOT_EXECUTED only for an exactly equal safe integer (seed 20261130)", () => {
  const rng = makeRng(SEED + 3);
  const ruleValues = [0, 1, 429, 503, Number.MAX_SAFE_INTEGER, 1.5];
  for (let i = 0; i < 2000; i++) {
    const configured = ruleValues[Math.floor(rng() * ruleValues.length)]!;
    const literal = spell(randomNear(exactOf(String(configured)), rng), rng);
    const viaIn = rng() < 0.5;
    const match = evaluateErrorRules(503, parseProviderJson(`{"error":{"code":${literal}}}`), [
      {
        path: "error.code",
        ...(viaIn ? { in: [configured] } : { equals: configured }),
        when_http_status: [503],
        retry_kind: "retryable",
        execution: "NOT_EXECUTED",
      },
    ]);
    const exactSafeEqual =
      Number.isSafeInteger(configured) &&
      compareExact(exactOf(literal), exactOf(String(configured))) === 0;
    if ((match?.execution === "NOT_EXECUTED") !== exactSafeEqual) {
      throw new Error(`rule ${configured} vs literal ${literal}: got ${JSON.stringify(match)}`);
    }
  }
});

test("property: clamp bounds the exact client value and otherwise preserves it exactly (seed 20261130)", () => {
  const rng = makeRng(SEED + 4);
  const bounds: [number | undefined, number | undefined][] = [
    [0, 1],
    [0, 2],
    [undefined, 1],
    [-2, undefined],
    [1, 9007199254740992],
    [0.1, 0.7],
  ];
  for (let i = 0; i < 3000; i++) {
    const [min, max] = bounds[Math.floor(rng() * bounds.length)]!;
    const pivot = exactOf(String((rng() < 0.5 ? min : max) ?? min ?? max));
    const literal = spell(randomNear(pivot, rng), rng);
    const input = parseClientJson(`{"value":${literal}}`) as Record<string, unknown>;
    const output = applyBodyTransforms(input, [
      {
        op: "clamp",
        path: "value",
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      },
    ]);
    const written = /^\{"value":(.*)\}$/.exec(stringifyExact(output))![1]!;
    const value = exactOf(literal);
    const expected =
      min !== undefined && compareExact(value, exactOf(String(min))) < 0
        ? exactOf(String(min))
        : max !== undefined && compareExact(value, exactOf(String(max))) > 0
          ? exactOf(String(max))
          : value;
    if (compareExact(exactOf(written), expected) !== 0) {
      throw new Error(`clamp [${min}, ${max}] of ${literal} wrote ${written}`);
    }
  }
});

test("exact-number oracle distinguishes values that share a float64", () => {
  expect(compareExact(exactOf("9007199254740993"), exactOf("9007199254740992"))).toBe(1);
  expect(compareExact(exactOf("1.00000000000000001"), exactOf("1"))).toBe(1);
  expect(compareExact(exactOf("10e-1"), exactOf("1.000"))).toBe(0);
  expect(integerText(exactOf("1.0000000000000001e16"))).toBe("10000000000000001");
});
