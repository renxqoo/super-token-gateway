import { dimensions } from "@gateway/ai/values";
import { DomainError } from "../errors.ts";
import {
  addRational,
  isDecimalString,
  multiplyRational,
  parseDecimalToRational,
  reduceRational,
} from "./rational.ts";
import type { ExactRational, FormulaCustomExtractor, FormulaSpec } from "./types.ts";

export type FormulaValueType = "number" | "boolean" | "string";

export type FormulaExpr =
  | { readonly kind: "number"; readonly value: ExactRational; readonly type: "number" }
  | { readonly kind: "boolean"; readonly value: boolean; readonly type: "boolean" }
  | { readonly kind: "string"; readonly value: string; readonly type: "string" }
  | {
      readonly kind: "var";
      readonly name: string;
      readonly namespace: "local" | "dim" | "req" | "attrs" | "ctx" | "custom" | "supplier";
      readonly key: string;
      readonly type: FormulaValueType;
    }
  | {
      readonly kind: "unary";
      readonly op: "-" | "!";
      readonly arg: FormulaExpr;
      readonly type: FormulaValueType;
    }
  | {
      readonly kind: "binary";
      readonly op: "+" | "-" | "*" | "/" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
      readonly left: FormulaExpr;
      readonly right: FormulaExpr;
      readonly constantDivisor?: ExactRational | undefined;
      readonly type: FormulaValueType;
    }
  | {
      readonly kind: "if";
      readonly cond: FormulaExpr;
      readonly thenExpr: FormulaExpr;
      readonly elseExpr: FormulaExpr;
      readonly type: FormulaValueType;
    }
  | {
      readonly kind: "call";
      readonly fn: "min" | "max" | "clamp" | "ceil" | "floor" | "ceil_step" | "in";
      readonly args: readonly FormulaExpr[];
      readonly constantStep?: ExactRational | undefined;
      readonly type: FormulaValueType;
    };

export type FormulaStatement = {
  readonly name: string;
  readonly expr: FormulaExpr;
  readonly type: FormulaValueType;
};

export type CompiledFormulaExpr = {
  readonly statements: readonly FormulaStatement[];
  readonly result: FormulaExpr;
  readonly usesSupplierCost: boolean;
  readonly referencedDimensions: readonly string[];
  readonly referencedRequestMetrics: readonly string[];
  readonly referencedAttrs: readonly string[];
  readonly referencedCustom: readonly string[];
};

export type CompiledFormulaSpec = {
  readonly raw: FormulaSpec;
  readonly expr: CompiledFormulaExpr;
  readonly reserveExpr: CompiledFormulaExpr | null;
  readonly customExtractors: readonly FormulaCustomExtractor[];
  readonly customByName: ReadonlyMap<string, FormulaCustomExtractor>;
  readonly usesSupplierCost: boolean;
};

export const EXTRACTOR_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/;
const PATH_SEG_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
export const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
export const DIMENSION_SET = new Set<string>([...dimensions, "reasoning_tokens"]);
export const REQ_METRIC_SET = new Set<string>([
  "n",
  "width",
  "height",
  "megapixels",
  "steps",
  "documents",
  "fps",
  "seconds",
  "est_input_tokens",
  "output_bound",
]);
export const CTX_STRING_SET = new Set<string>([
  "operation",
  "service_tier",
  "execution_mode",
  "model",
]);
const BOOL_ATTR_KEYS = new Set<string>([
  "has_audio",
  "audio",
  "hd",
  "enable_thinking",
  "thinking_mode",
]);
const NUM_ATTR_KEYS = new Set<string>([
  "width",
  "height",
  "steps",
  "fps",
  "seconds",
  "duration",
  "n",
]);

export type TokenKind =
  | "number"
  | "string"
  | "ident"
  | "op"
  | "lparen"
  | "rparen"
  | "comma"
  | "question"
  | "colon"
  | "assign"
  | "sep"
  | "eof";

export type Token = {
  readonly kind: TokenKind;
  readonly text: string;
  readonly pos: number;
};

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      tokens.push({ kind: "sep", text: ch, pos: i });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", text: ch, pos: i++ });
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", text: ch, pos: i++ });
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", text: ch, pos: i++ });
      continue;
    }
    if (ch === "?") {
      tokens.push({ kind: "question", text: ch, pos: i++ });
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon", text: ch, pos: i++ });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">=" ||
      two === "&&" ||
      two === "||"
    ) {
      tokens.push({ kind: "op", text: two, pos: i });
      i += 2;
      continue;
    }
    if (ch === "=") {
      tokens.push({ kind: "assign", text: ch, pos: i++ });
      continue;
    }
    if (
      ch === "+" ||
      ch === "-" ||
      ch === "*" ||
      ch === "/" ||
      ch === "<" ||
      ch === ">" ||
      ch === "!"
    ) {
      tokens.push({ kind: "op", text: ch, pos: i++ });
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i++;
      let out = "";
      let closed = false;
      while (i < len) {
        const c = source[i++]!;
        if (c === "\\") {
          if (i >= len) throw new DomainError("invalid_formula", `Unterminated string at ${start}`);
          out += source[i++]!;
          continue;
        }
        if (c === ch) {
          closed = true;
          break;
        }
        out += c;
      }
      if (!closed) throw new DomainError("invalid_formula", `Unterminated string at ${start}`);
      tokens.push({ kind: "string", text: out, pos: start });
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      const start = i;
      while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      if (i < len && source[i] === ".") {
        i++;
        if (i >= len || source[i]! < "0" || source[i]! > "9") {
          throw new DomainError("invalid_formula", `Invalid number literal at ${start}`);
        }
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      }
      if (i < len && (source[i] === "e" || source[i] === "E")) {
        i++;
        if (i < len && (source[i] === "+" || source[i] === "-")) i++;
        if (i >= len || source[i]! < "0" || source[i]! > "9") {
          throw new DomainError("invalid_formula", `Invalid scientific literal at ${start}`);
        }
        while (i < len && source[i]! >= "0" && source[i]! <= "9") i++;
      } else if (
        i < len &&
        (source[i] === "K" || source[i] === "M" || source[i] === "k" || source[i] === "m")
      ) {
        i++;
      }
      tokens.push({ kind: "number", text: source.slice(start, i), pos: start });
      continue;
    }
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      const start = i;
      while (i < len) {
        const c = source[i]!;
        if (
          (c >= "A" && c <= "Z") ||
          (c >= "a" && c <= "z") ||
          (c >= "0" && c <= "9") ||
          c === "_" ||
          c === "."
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ kind: "ident", text: source.slice(start, i), pos: start });
      continue;
    }
    throw new DomainError("invalid_formula", `Unexpected character '${ch}' at position ${i}`);
  }
  tokens.push({ kind: "eof", text: "", pos: len });
  return tokens;
}

export function parseNumberLiteral(raw: string): ExactRational {
  const expIdx = raw.search(/[eE]/);
  if (expIdx !== -1) {
    const mantissa = raw.slice(0, expIdx);
    const expStr = raw.slice(expIdx + 1);
    if (!isDecimalString(mantissa) || !/^[+-]?[0-9]+$/.test(expStr)) {
      throw new DomainError("invalid_formula", `Invalid number literal: ${raw}`);
    }
    const exp = Number(expStr);
    if (!Number.isSafeInteger(exp) || exp < -18 || exp > 18) {
      throw new DomainError("invalid_formula", `Exponent out of range [-18, 18]: ${raw}`);
    }
    const base = parseDecimalToRational(mantissa);
    if (exp === 0) return base;
    if (exp > 0) {
      return multiplyRational(base, { numerator: 10n ** BigInt(exp), denominator: 1n });
    }
    return multiplyRational(base, { numerator: 1n, denominator: 10n ** BigInt(-exp) });
  }
  const last = raw[raw.length - 1]!;
  let scale = 1n;
  let numStr = raw;
  if (last === "K" || last === "k") {
    scale = 1_000n;
    numStr = raw.slice(0, -1);
  } else if (last === "M" || last === "m") {
    scale = 1_000_000n;
    numStr = raw.slice(0, -1);
  }
  if (!isDecimalString(numStr)) {
    throw new DomainError("invalid_formula", `Invalid number literal: ${raw}`);
  }
  const base = parseDecimalToRational(numStr);
  return scale === 1n ? base : multiplyRational(base, { numerator: scale, denominator: 1n });
}

export function tryEvalConstantNumber(expr: FormulaExpr): ExactRational | null {
  if (expr.type !== "number") return null;
  if (expr.kind === "number") return expr.value;
  if (expr.kind === "unary" && expr.op === "-") {
    const inner = tryEvalConstantNumber(expr.arg);
    return inner ? { numerator: -inner.numerator, denominator: inner.denominator } : null;
  }
  if (expr.kind === "binary") {
    const l = tryEvalConstantNumber(expr.left);
    const r = tryEvalConstantNumber(expr.right);
    if (!l || !r) return null;
    if (expr.op === "+") return addRational(l, r);
    if (expr.op === "-") {
      return addRational(l, { numerator: -r.numerator, denominator: r.denominator });
    }
    if (expr.op === "*") return multiplyRational(l, r);
    if (expr.op === "/" && r.numerator > 0n) {
      return reduceRational(l.numerator * r.denominator, l.denominator * r.numerator);
    }
  }
  return null;
}

export function inferAttrType(key: string): FormulaValueType {
  if (BOOL_ATTR_KEYS.has(key)) return "boolean";
  if (NUM_ATTR_KEYS.has(key)) return "number";
  return "string";
}

export function validateCustomExtractors(
  extractors: readonly FormulaCustomExtractor[] | undefined,
): ReadonlyMap<string, FormulaCustomExtractor> {
  const byName = new Map<string, FormulaCustomExtractor>();
  if (!extractors) return byName;
  if (extractors.length > 16) {
    throw new DomainError("invalid_formula", "At most 16 custom extractors are allowed");
  }
  for (const ext of extractors) {
    if (!EXTRACTOR_NAME_RE.test(ext.name)) {
      throw new DomainError("invalid_formula", `Invalid custom extractor name: ${ext.name}`);
    }
    if (byName.has(ext.name)) {
      throw new DomainError("invalid_formula", `Duplicate custom extractor: ${ext.name}`);
    }
    if (ext.source !== "request" && ext.source !== "response") {
      throw new DomainError("invalid_formula", `Invalid custom extractor source: ${ext.source}`);
    }
    const segs = ext.path.split(".");
    if (segs.length === 0 || segs.length > 6) {
      throw new DomainError("invalid_formula", `Invalid custom extractor path: ${ext.path}`);
    }
    for (const seg of segs) {
      if (!PATH_SEG_RE.test(seg) || FORBIDDEN_PATH_SEGMENTS.has(seg)) {
        throw new DomainError("invalid_formula", `Unsafe custom extractor path segment: ${seg}`);
      }
    }
    if (ext.default_value !== undefined && !isDecimalString(ext.default_value)) {
      throw new DomainError("invalid_formula", `Invalid default_value for ${ext.name}`);
    }
    if (ext.source === "response") {
      if (ext.ceiling === undefined || !isDecimalString(ext.ceiling)) {
        throw new DomainError(
          "invalid_formula",
          `Response custom extractor ${ext.name} requires a valid numeric ceiling`,
        );
      }
    } else if (ext.ceiling !== undefined && !isDecimalString(ext.ceiling)) {
      throw new DomainError("invalid_formula", `Invalid ceiling for ${ext.name}`);
    }
    byName.set(ext.name, ext);
  }
  return byName;
}
