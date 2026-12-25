import type { AttrValue } from "@gateway/ai/values";
import { DomainError } from "../errors.ts";
import { addRational, compareRational, multiplyRational, ZERO_RATIONAL } from "./rational.ts";
import type { FormulaExpr } from "./formula-ast.ts";
import {
  ceilExactRational,
  ceilStepRational,
  divRationalByPositive,
  floorExactRational,
  maxR,
  minR,
  negRational,
  readAttrValue,
  readCtxString,
  subRational,
} from "./formula-eval.ts";
import type { ExactRational, FormulaRuntimeContext } from "./types.ts";

export type NumInterval = { readonly lo: ExactRational; readonly hi: ExactRational };
export type BoolDomain = "true" | "false" | "both";
export type IntervalValue =
  | { readonly kind: "num"; readonly range: NumInterval }
  | { readonly kind: "bool"; readonly domain: BoolDomain }
  | { readonly kind: "str"; readonly value: string | null };

export type IntervalEnv = {
  readonly dimIntervals: ReadonlyMap<string, NumInterval>;
  readonly reqValues: ReadonlyMap<string, ExactRational>;
  readonly customIntervals: ReadonlyMap<string, NumInterval>;
  readonly attrs?: Readonly<Record<string, AttrValue>> | undefined;
  readonly runtimeContext?: FormulaRuntimeContext | undefined;
  readonly supplierInterval?: NumInterval | undefined;
};

export function pointInterval(v: ExactRational): NumInterval {
  return { lo: v, hi: v };
}

export function mulIntervals(a: NumInterval, b: NumInterval): NumInterval {
  const p1 = multiplyRational(a.lo, b.lo);
  const p2 = multiplyRational(a.lo, b.hi);
  const p3 = multiplyRational(a.hi, b.lo);
  const p4 = multiplyRational(a.hi, b.hi);
  return {
    lo: minR(minR(p1, p2), minR(p3, p4)),
    hi: maxR(maxR(p1, p2), maxR(p3, p4)),
  };
}

export function compareIntervals(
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

export function evalIntervalExpr(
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
