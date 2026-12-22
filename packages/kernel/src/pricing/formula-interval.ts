import {
  dimensions,
  hostedToolDimensions,
  type AttrValue,
  type Dimension,
} from "@gateway/ai/values";
import { DomainError } from "../errors.ts";
import {
  addRational,
  compareRational,
  multiplyRational,
  UNIT_RATIONAL,
  ZERO_RATIONAL,
} from "./rational.ts";
import type { CompiledFormulaSpec, FormulaExpr } from "./formula-ast.ts";
import {
  ceilExactRational,
  ceilStepRational,
  divRationalByPositive,
  floorExactRational,
  maxR,
  minR,
  negRational,
  parseQtyString,
  readAttrValue,
  readCtxString,
  subRational,
} from "./formula-eval.ts";
import type {
  ExactRational,
  FormulaRuntimeContext,
  SnapshotReservationMeasurement,
} from "./types.ts";

type NumInterval = { readonly lo: ExactRational; readonly hi: ExactRational };
type BoolDomain = "true" | "false" | "both";
type IntervalValue =
  | { readonly kind: "num"; readonly range: NumInterval }
  | { readonly kind: "bool"; readonly domain: BoolDomain }
  | { readonly kind: "str"; readonly value: string | null };

const TEXT_INPUT_DIMS: readonly Dimension[] = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
];
const HOSTED_TOOL_SET = new Set<string>(hostedToolDimensions);
const DIMENSION_SET = new Set<string>(dimensions);

function pointInterval(v: ExactRational): NumInterval {
  return { lo: v, hi: v };
}

function mulIntervals(a: NumInterval, b: NumInterval): NumInterval {
  const p1 = multiplyRational(a.lo, b.lo);
  const p2 = multiplyRational(a.lo, b.hi);
  const p3 = multiplyRational(a.hi, b.lo);
  const p4 = multiplyRational(a.hi, b.hi);
  return {
    lo: minR(minR(p1, p2), minR(p3, p4)),
    hi: maxR(maxR(p1, p2), maxR(p3, p4)),
  };
}

function compareIntervals(
  op: "<" | "<=" | ">" | ">=" | "==" | "!=",
  a: NumInterval,
  b: NumInterval,
): BoolDomain {
  if (op === "==") {
    if (
      compareRational(a.lo, a.hi) === 0 &&
      compareRational(b.lo, b.hi) === 0 &&
      compareRational(a.lo, b.lo) === 0
    ) {
      return "true";
    }
    if (compareRational(a.hi, b.lo) < 0 || compareRational(b.hi, a.lo) < 0) return "false";
    return "both";
  }
  if (op === "!=") {
    const eq = compareIntervals("==", a, b);
    return eq === "true" ? "false" : eq === "false" ? "true" : "both";
  }
  if (op === "<") {
    if (compareRational(a.hi, b.lo) < 0) return "true";
    if (compareRational(a.lo, b.hi) >= 0) return "false";
    return "both";
  }
  if (op === "<=") {
    if (compareRational(a.hi, b.lo) <= 0) return "true";
    if (compareRational(a.lo, b.hi) > 0) return "false";
    return "both";
  }
  if (op === ">") {
    if (compareRational(a.lo, b.hi) > 0) return "true";
    if (compareRational(a.hi, b.lo) <= 0) return "false";
    return "both";
  }
  if (compareRational(a.lo, b.hi) >= 0) return "true";
  if (compareRational(a.hi, b.lo) < 0) return "false";
  return "both";
}

type IntervalEnv = {
  readonly dimIntervals: ReadonlyMap<string, NumInterval>;
  readonly reqValues: ReadonlyMap<string, ExactRational>;
  readonly customIntervals: ReadonlyMap<string, NumInterval>;
  readonly attrs?: Readonly<Record<string, AttrValue>> | undefined;
  readonly runtimeContext?: FormulaRuntimeContext | undefined;
  readonly supplierInterval?: NumInterval | undefined;
};

function evalIntervalExpr(
  expr: FormulaExpr,
  locals: Map<string, IntervalValue>,
  env: IntervalEnv,
): IntervalValue {
  switch (expr.kind) {
    case "number":
      return { kind: "num", range: pointInterval(expr.value) };
    case "boolean":
      return { kind: "bool", domain: expr.value ? "true" : "false" };
    case "string":
      return { kind: "str", value: expr.value };
    case "var": {
      if (expr.namespace === "local") return locals.get(expr.key)!;
      if (expr.namespace === "dim") {
        return {
          kind: "num",
          range: env.dimIntervals.get(expr.key) ?? pointInterval(ZERO_RATIONAL),
        };
      }
      if (expr.namespace === "req") {
        return { kind: "num", range: pointInterval(env.reqValues.get(expr.key) ?? ZERO_RATIONAL) };
      }
      if (expr.namespace === "custom") {
        return {
          kind: "num",
          range: env.customIntervals.get(expr.key) ?? pointInterval(ZERO_RATIONAL),
        };
      }
      if (expr.namespace === "attrs") {
        const attrs = env.attrs ?? env.runtimeContext?.attrs;
        if (!attrs || !Object.hasOwn(attrs, expr.key)) {
          if (expr.type === "boolean") return { kind: "bool", domain: "false" };
          if (expr.type === "number") return { kind: "num", range: pointInterval(ZERO_RATIONAL) };
          return { kind: "str", value: "" };
        }
        const v = readAttrValue(attrs, expr.key, expr.type);
        if (expr.type === "boolean") return { kind: "bool", domain: v ? "true" : "false" };
        if (expr.type === "number") {
          return { kind: "num", range: pointInterval(v as ExactRational) };
        }
        return { kind: "str", value: v as string };
      }
      if (expr.namespace === "ctx") {
        return { kind: "str", value: readCtxString(env.runtimeContext, expr.key) };
      }
      if (expr.namespace === "supplier") {
        if (!env.supplierInterval) {
          throw new DomainError(
            "tariff_unavailable",
            "Baseline supplier pricing snapshot is required for supplier_cost reservation",
          );
        }
        return { kind: "num", range: env.supplierInterval };
      }
      return { kind: "num", range: pointInterval(ZERO_RATIONAL) };
    }
    case "unary": {
      const v = evalIntervalExpr(expr.arg, locals, env);
      if (expr.op === "-") {
        const r = (v as { kind: "num"; range: NumInterval }).range;
        return { kind: "num", range: { lo: negRational(r.hi), hi: negRational(r.lo) } };
      }
      const d = (v as { kind: "bool"; domain: BoolDomain }).domain;
      return { kind: "bool", domain: d === "true" ? "false" : d === "false" ? "true" : "both" };
    }
    case "binary": {
      const l = evalIntervalExpr(expr.left, locals, env);
      const r = evalIntervalExpr(expr.right, locals, env);
      if (expr.op === "&&") {
        const ld = (l as { kind: "bool"; domain: BoolDomain }).domain;
        const rd = (r as { kind: "bool"; domain: BoolDomain }).domain;
        if (ld === "false" || rd === "false") return { kind: "bool", domain: "false" };
        if (ld === "true" && rd === "true") return { kind: "bool", domain: "true" };
        return { kind: "bool", domain: "both" };
      }
      if (expr.op === "||") {
        const ld = (l as { kind: "bool"; domain: BoolDomain }).domain;
        const rd = (r as { kind: "bool"; domain: BoolDomain }).domain;
        if (ld === "true" || rd === "true") return { kind: "bool", domain: "true" };
        if (ld === "false" && rd === "false") return { kind: "bool", domain: "false" };
        return { kind: "bool", domain: "both" };
      }
      if (expr.op === "==" || expr.op === "!=") {
        if (l.kind === "num" && r.kind === "num") {
          return { kind: "bool", domain: compareIntervals(expr.op, l.range, r.range) };
        }
        if (l.kind === "bool" && r.kind === "bool") {
          if (l.domain === "both" || r.domain === "both") return { kind: "bool", domain: "both" };
          const eq = l.domain === r.domain;
          return { kind: "bool", domain: (expr.op === "==" ? eq : !eq) ? "true" : "false" };
        }
        if (l.kind === "str" && r.kind === "str") {
          if (l.value === null || r.value === null) return { kind: "bool", domain: "both" };
          const eq = l.value === r.value;
          return { kind: "bool", domain: (expr.op === "==" ? eq : !eq) ? "true" : "false" };
        }
        return { kind: "bool", domain: "both" };
      }
      const lr = (l as { kind: "num"; range: NumInterval }).range;
      const rr = (r as { kind: "num"; range: NumInterval }).range;
      if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
        return { kind: "bool", domain: compareIntervals(expr.op, lr, rr) };
      }
      if (expr.op === "+") {
        return {
          kind: "num",
          range: { lo: addRational(lr.lo, rr.lo), hi: addRational(lr.hi, rr.hi) },
        };
      }
      if (expr.op === "-") {
        return {
          kind: "num",
          range: { lo: subRational(lr.lo, rr.hi), hi: subRational(lr.hi, rr.lo) },
        };
      }
      if (expr.op === "*") return { kind: "num", range: mulIntervals(lr, rr) };
      return {
        kind: "num",
        range: {
          lo: divRationalByPositive(lr.lo, expr.constantDivisor!),
          hi: divRationalByPositive(lr.hi, expr.constantDivisor!),
        },
      };
    }
    case "if": {
      const c = evalIntervalExpr(expr.cond, locals, env) as { kind: "bool"; domain: BoolDomain };
      if (c.domain === "true") return evalIntervalExpr(expr.thenExpr, locals, env);
      if (c.domain === "false") return evalIntervalExpr(expr.elseExpr, locals, env);
      const t = evalIntervalExpr(expr.thenExpr, locals, env);
      const e = evalIntervalExpr(expr.elseExpr, locals, env);
      if (t.kind === "num" && e.kind === "num") {
        return {
          kind: "num",
          range: { lo: minR(t.range.lo, e.range.lo), hi: maxR(t.range.hi, e.range.hi) },
        };
      }
      if (t.kind === "bool" && e.kind === "bool") {
        return { kind: "bool", domain: t.domain === e.domain ? t.domain : "both" };
      }
      if (t.kind === "str" && e.kind === "str") {
        return { kind: "str", value: t.value === e.value ? t.value : null };
      }
      return t;
    }
    case "call": {
      if (expr.fn === "in") {
        const target = evalIntervalExpr(expr.args[0]!, locals, env);
        let anyTrue = false;
        let anyUncertain = false;
        for (let i = 1; i < expr.args.length; i++) {
          const opt = evalIntervalExpr(expr.args[i]!, locals, env);
          let d: BoolDomain = "both";
          if (target.kind === "num" && opt.kind === "num") {
            d = compareIntervals("==", target.range, opt.range);
          } else if (target.kind === "str" && opt.kind === "str") {
            d =
              target.value === null || opt.value === null
                ? "both"
                : target.value === opt.value
                  ? "true"
                  : "false";
          } else if (target.kind === "bool" && opt.kind === "bool") {
            d =
              target.domain === "both" || opt.domain === "both"
                ? "both"
                : target.domain === opt.domain
                  ? "true"
                  : "false";
          }
          if (d === "true") anyTrue = true;
          else if (d === "both") anyUncertain = true;
        }
        return { kind: "bool", domain: anyTrue ? "true" : anyUncertain ? "both" : "false" };
      }
      if (expr.fn === "min" || expr.fn === "max") {
        let acc = (
          evalIntervalExpr(expr.args[0]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        for (let i = 1; i < expr.args.length; i++) {
          const cur = (
            evalIntervalExpr(expr.args[i]!, locals, env) as { kind: "num"; range: NumInterval }
          ).range;
          acc =
            expr.fn === "min"
              ? { lo: minR(acc.lo, cur.lo), hi: minR(acc.hi, cur.hi) }
              : { lo: maxR(acc.lo, cur.lo), hi: maxR(acc.hi, cur.hi) };
        }
        return { kind: "num", range: acc };
      }
      if (expr.fn === "clamp") {
        const x = (
          evalIntervalExpr(expr.args[0]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        const lo = (
          evalIntervalExpr(expr.args[1]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        const hi = (
          evalIntervalExpr(expr.args[2]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        return {
          kind: "num",
          range: { lo: minR(maxR(x.lo, lo.lo), hi.lo), hi: minR(maxR(x.hi, lo.hi), hi.hi) },
        };
      }
      if (expr.fn === "ceil") {
        const x = (
          evalIntervalExpr(expr.args[0]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        return { kind: "num", range: { lo: ceilExactRational(x.lo), hi: ceilExactRational(x.hi) } };
      }
      if (expr.fn === "floor") {
        const x = (
          evalIntervalExpr(expr.args[0]!, locals, env) as { kind: "num"; range: NumInterval }
        ).range;
        return {
          kind: "num",
          range: { lo: floorExactRational(x.lo), hi: floorExactRational(x.hi) },
        };
      }
      const x = (
        evalIntervalExpr(expr.args[0]!, locals, env) as { kind: "num"; range: NumInterval }
      ).range;
      return {
        kind: "num",
        range: {
          lo: ceilStepRational(x.lo, expr.constantStep!),
          hi: ceilStepRational(x.hi, expr.constantStep!),
        },
      };
    }
  }
}

function defaultReserveCeiling(
  dim: string,
  ceilings: Partial<Record<Dimension, string>>,
): ExactRational {
  if (DIMENSION_SET.has(dim)) {
    const raw = ceilings[dim as Dimension];
    if (raw !== undefined) return parseQtyString(raw);
  }
  switch (dim) {
    case "output_tokens":
    case "reasoning_tokens":
      return { numerator: 16_384n, denominator: 1n };
    case "images":
      return { numerator: 10n, denominator: 1n };
    case "video_seconds":
      return { numerator: 600n, denominator: 1n };
    case "audio_seconds":
      return { numerator: 3_600n, denominator: 1n };
    case "audio_ms":
    case "video_ms":
    case "music_ms":
      return { numerator: 3_600_000n, denominator: 1n };
    case "characters":
      return { numerator: 1_000_000n, denominator: 1n };
    case "requests":
      return UNIT_RATIONAL;
    case "pages":
      return { numerator: 1_000n, denominator: 1n };
    case "search_units":
    case "web_search_calls":
    case "code_interpreter_sessions":
    case "file_search_calls":
      return { numerator: 100n, denominator: 1n };
    default:
      return { numerator: 128_000n, denominator: 1n };
  }
}

export function evaluateFormulaReservationMajor(input: {
  readonly formula: CompiledFormulaSpec;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly measurement: SnapshotReservationMeasurement;
  readonly outputBound: number | "zero";
  readonly runtimeContext?: FormulaRuntimeContext | undefined;
  readonly supplierReserveMajor?: ExactRational | undefined;
}): ExactRational {
  const { formula, ceilings, measurement, outputBound, runtimeContext, supplierReserveMajor } =
    input;
  const activeExpr = formula.reserveExpr ?? formula.expr;

  const outCap =
    outputBound === "zero"
      ? ZERO_RATIONAL
      : { numerator: BigInt(Math.max(0, Math.trunc(outputBound))), denominator: 1n };
  const baseDims = new Map<string, NumInterval>();
  baseDims.set("requests", pointInterval(UNIT_RATIONAL));
  baseDims.set("output_tokens", { lo: ZERO_RATIONAL, hi: outCap });
  baseDims.set("reasoning_tokens", { lo: ZERO_RATIONAL, hi: outCap });

  if (measurement.inputCharacters !== undefined) {
    baseDims.set("characters", pointInterval(parseQtyString(measurement.inputCharacters)));
  } else if (activeExpr.referencedDimensions.includes("characters")) {
    baseDims.set("characters", {
      lo: ZERO_RATIONAL,
      hi: defaultReserveCeiling("characters", ceilings),
    });
  }

  if (measurement.images !== undefined) {
    const imgCount =
      typeof measurement.images === "number" &&
      Number.isSafeInteger(measurement.images) &&
      measurement.images >= 0
        ? { numerator: BigInt(measurement.images), denominator: 1n }
        : typeof measurement.images === "string"
          ? parseQtyString(measurement.images)
          : UNIT_RATIONAL;
    baseDims.set("images", pointInterval(imgCount));
  } else if (activeExpr.referencedDimensions.includes("images")) {
    baseDims.set("images", { lo: ZERO_RATIONAL, hi: defaultReserveCeiling("images", ceilings) });
  }

  if (measurement.pages !== undefined) {
    baseDims.set(
      "pages",
      pointInterval({
        numerator: BigInt(Math.max(0, Math.trunc(measurement.pages))),
        denominator: 1n,
      }),
    );
  } else if (activeExpr.referencedDimensions.includes("pages")) {
    baseDims.set("pages", { lo: ZERO_RATIONAL, hi: defaultReserveCeiling("pages", ceilings) });
  }

  if (measurement.searchUnits !== undefined) {
    baseDims.set(
      "search_units",
      pointInterval({
        numerator: BigInt(Math.max(0, Math.trunc(measurement.searchUnits))),
        denominator: 1n,
      }),
    );
  } else if (activeExpr.referencedDimensions.includes("search_units")) {
    baseDims.set("search_units", {
      lo: ZERO_RATIONAL,
      hi: defaultReserveCeiling("search_units", ceilings),
    });
  }

  for (const dim of ["audio_seconds", "video_seconds"] as const) {
    const explicit = measurement.durationSeconds?.[dim];
    if (explicit !== undefined) {
      baseDims.set(dim, pointInterval(parseQtyString(explicit)));
    } else if (activeExpr.referencedDimensions.includes(dim)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }
  for (const dim of ["audio_ms", "music_ms", "video_ms"] as const) {
    const explicit = measurement.durationMs?.[dim];
    if (explicit !== undefined) {
      baseDims.set(
        dim,
        pointInterval({ numerator: BigInt(Math.max(0, Math.trunc(explicit))), denominator: 1n }),
      );
    } else if (activeExpr.referencedDimensions.includes(dim)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }

  for (const dim of activeExpr.referencedDimensions) {
    if (HOSTED_TOOL_SET.has(dim)) {
      const authorized =
        measurement.authorizedHostedTools === undefined ||
        measurement.authorizedHostedTools === null ||
        measurement.authorizedHostedTools.has(dim as (typeof hostedToolDimensions)[number]);
      if (!authorized) {
        baseDims.set(dim, pointInterval(ZERO_RATIONAL));
      } else {
        const cap = measurement.maxToolCalls?.[dim as (typeof hostedToolDimensions)[number]];
        const hi =
          cap !== undefined
            ? { numerator: BigInt(Math.max(0, Math.trunc(cap))), denominator: 1n }
            : defaultReserveCeiling(dim, ceilings);
        baseDims.set(dim, { lo: ZERO_RATIONAL, hi });
      }
      continue;
    }
    if (!baseDims.has(dim) && !TEXT_INPUT_DIMS.includes(dim as Dimension)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }

  const reqValues = new Map<string, ExactRational>();
  reqValues.set(
    "n",
    measurement.requestMetrics?.n !== undefined
      ? parseQtyString(measurement.requestMetrics.n)
      : UNIT_RATIONAL,
  );
  reqValues.set(
    "est_input_tokens",
    measurement.estimatedInputTokens !== undefined && measurement.estimatedInputTokens > 0
      ? { numerator: BigInt(Math.trunc(measurement.estimatedInputTokens)), denominator: 1n }
      : ZERO_RATIONAL,
  );
  reqValues.set("output_bound", outCap);
  if (measurement.requestMetrics) {
    for (const [k, v] of Object.entries(measurement.requestMetrics)) {
      reqValues.set(k, parseQtyString(v));
    }
  }

  const customIntervals = new Map<string, NumInterval>();
  for (const ext of formula.customExtractors) {
    if (ext.source === "request") {
      const v = parseQtyString(measurement.customMetrics?.[ext.name] ?? ext.default_value);
      customIntervals.set(ext.name, pointInterval(v));
    } else {
      const ceilVal = parseQtyString(ext.ceiling);
      customIntervals.set(ext.name, { lo: ZERO_RATIONAL, hi: ceilVal });
    }
  }

  const referencedTextDims = TEXT_INPUT_DIMS.filter((d) =>
    activeExpr.referencedDimensions.includes(d),
  );
  const corners: Map<string, NumInterval>[] = [];
  if (referencedTextDims.length === 0) {
    corners.push(baseDims);
  } else if (
    measurement.estimatedInputTokens !== undefined &&
    measurement.estimatedInputTokens > 0
  ) {
    const est = {
      numerator: BigInt(Math.trunc(measurement.estimatedInputTokens)),
      denominator: 1n,
    };
    for (const activeDim of referencedTextDims) {
      const corner = new Map(baseDims);
      for (const d of referencedTextDims) {
        corner.set(d, d === activeDim ? pointInterval(est) : pointInterval(ZERO_RATIONAL));
      }
      corners.push(corner);
    }
  } else {
    const corner = new Map(baseDims);
    for (const d of referencedTextDims) {
      corner.set(d, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(d, ceilings) });
    }
    corners.push(corner);
  }

  const supplierInterval = supplierReserveMajor
    ? { lo: ZERO_RATIONAL, hi: supplierReserveMajor }
    : undefined;
  const attrs = measurement.attrs ?? runtimeContext?.attrs;

  let bestHi = ZERO_RATIONAL;
  for (const dimIntervals of corners) {
    const locals = new Map<string, IntervalValue>();
    const iEnv: IntervalEnv = {
      dimIntervals,
      reqValues,
      customIntervals,
      attrs,
      runtimeContext,
      supplierInterval,
    };
    for (const stmt of activeExpr.statements) {
      locals.set(stmt.name, evalIntervalExpr(stmt.expr, locals, iEnv));
    }
    const res = evalIntervalExpr(activeExpr.result, locals, iEnv) as {
      kind: "num";
      range: NumInterval;
    };
    if (compareRational(res.range.hi, bestHi) > 0) {
      bestHi = res.range.hi;
    }
  }
  return bestHi;
}
