import type { Dimension } from "@gateway/ai/values";
import type { CompiledFormulaExpr, FormulaExpr } from "./formula-ast.ts";

export const TEXT_INPUT_DIMS: readonly Dimension[] = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
];
export const TEXT_INPUT_DIM_SET = new Set<string>(TEXT_INPUT_DIMS);

type TextDimAffineKind = "const_nonneg" | "const_any" | "affine_nonneg" | "other";

function isTextIndependent(kind: TextDimAffineKind): boolean {
  return kind === "const_nonneg" || kind === "const_any";
}

function classifyExprTextAffineness(
  expr: FormulaExpr,
  locals: ReadonlyMap<string, TextDimAffineKind>,
): TextDimAffineKind {
  switch (expr.kind) {
    case "number":
      return expr.value.numerator >= 0n ? "const_nonneg" : "const_any";
    case "boolean":
    case "string":
      return "const_any";
    case "var": {
      if (expr.namespace === "local") return locals.get(expr.key) ?? "other";
      if (expr.namespace === "dim") {
        return TEXT_INPUT_DIM_SET.has(expr.key) ? "affine_nonneg" : "const_nonneg";
      }
      if (
        expr.namespace === "req" ||
        expr.namespace === "custom" ||
        expr.namespace === "supplier"
      ) {
        return "const_nonneg";
      }
      if (expr.namespace === "attrs") {
        return expr.type === "number" ? "const_nonneg" : "const_any";
      }
      return "const_any";
    }
    case "unary": {
      const arg = classifyExprTextAffineness(expr.arg, locals);
      return isTextIndependent(arg) ? "const_any" : "other";
    }
    case "binary": {
      const l = classifyExprTextAffineness(expr.left, locals);
      const r = classifyExprTextAffineness(expr.right, locals);
      if (expr.op === "+") {
        if (l === "const_nonneg" && r === "const_nonneg") return "const_nonneg";
        if (isTextIndependent(l) && isTextIndependent(r)) return "const_any";
        if (
          (l === "affine_nonneg" || isTextIndependent(l)) &&
          (r === "affine_nonneg" || isTextIndependent(r))
        ) {
          return "affine_nonneg";
        }
        return "other";
      }
      if (expr.op === "-") {
        if (isTextIndependent(l) && isTextIndependent(r)) return "const_any";
        if (l === "affine_nonneg" && isTextIndependent(r)) return "affine_nonneg";
        return "other";
      }
      if (expr.op === "*") {
        if (l === "const_nonneg" && r === "const_nonneg") return "const_nonneg";
        if (isTextIndependent(l) && isTextIndependent(r)) return "const_any";
        if (
          (l === "affine_nonneg" && r === "const_nonneg") ||
          (l === "const_nonneg" && r === "affine_nonneg")
        ) {
          return "affine_nonneg";
        }
        return "other";
      }
      if (expr.op === "/") {
        if (!expr.constantDivisor || expr.constantDivisor.numerator <= 0n) return "other";
        return l;
      }
      return isTextIndependent(l) && isTextIndependent(r) ? "const_any" : "other";
    }
    case "if": {
      const cond = classifyExprTextAffineness(expr.cond, locals);
      if (!isTextIndependent(cond)) return "other";
      const t = classifyExprTextAffineness(expr.thenExpr, locals);
      const e = classifyExprTextAffineness(expr.elseExpr, locals);
      if (t === "const_nonneg" && e === "const_nonneg") return "const_nonneg";
      if (isTextIndependent(t) && isTextIndependent(e)) return "const_any";
      if (
        (t === "affine_nonneg" || isTextIndependent(t)) &&
        (e === "affine_nonneg" || isTextIndependent(e))
      ) {
        return "affine_nonneg";
      }
      return "other";
    }
    case "call": {
      const argKinds = expr.args.map((a) => classifyExprTextAffineness(a, locals));
      if (expr.fn === "in") {
        return argKinds.every(isTextIndependent) ? "const_any" : "other";
      }
      if (expr.fn === "min" || expr.fn === "clamp") {
        if (argKinds.every((k) => k === "const_nonneg")) return "const_nonneg";
        if (argKinds.every(isTextIndependent)) return "const_any";
        return "other";
      }
      if (expr.fn === "max") {
        if (argKinds.every(isTextIndependent)) {
          return argKinds.some((k) => k === "const_nonneg") ? "const_nonneg" : "const_any";
        }
        if (argKinds.every((k) => k === "affine_nonneg" || isTextIndependent(k))) {
          return "affine_nonneg";
        }
        return "other";
      }
      const first = argKinds[0]!;
      if (first === "const_nonneg") return "const_nonneg";
      if (first === "const_any") return "const_any";
      return "other";
    }
  }
}

export function isAffineNonDecreasingInTextDims(compiled: CompiledFormulaExpr): boolean {
  const locals = new Map<string, TextDimAffineKind>();
  for (const stmt of compiled.statements) {
    locals.set(stmt.name, classifyExprTextAffineness(stmt.expr, locals));
  }
  return classifyExprTextAffineness(compiled.result, locals) !== "other";
}
