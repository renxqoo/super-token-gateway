import type { Dimension } from "@gateway/ai/values";
import { DomainError } from "../errors.ts";
import {
  CTX_STRING_SET,
  DIMENSION_SET,
  EXTRACTOR_NAME_RE,
  FORBIDDEN_PATH_SEGMENTS,
  inferAttrType,
  parseNumberLiteral,
  REQ_METRIC_SET,
  tokenize,
  tryEvalConstantNumber,
  validateCustomExtractors,
  type CompiledFormulaExpr,
  type CompiledFormulaSpec,
  type FormulaExpr,
  type FormulaStatement,
  type FormulaValueType,
} from "./formula-lexer.ts";
import type { FormulaCustomExtractor, FormulaSpec, PricingSide } from "./types.ts";

export {
  validateCustomExtractors,
  type CompiledFormulaExpr,
  type CompiledFormulaSpec,
  type FormulaExpr,
  type FormulaStatement,
  type FormulaValueType,
};

const MAX_EXPR_LENGTH = 4_096;
const MAX_STATEMENTS = 32;
const MAX_AST_NODES = 256;
const MAX_NESTING_DEPTH = 24;

export function compileFormulaExpression(input: {
  readonly source: string;
  readonly side: PricingSide;
  readonly customByName: ReadonlyMap<string, FormulaCustomExtractor>;
}): CompiledFormulaExpr {
  const { source, side, customByName } = input;
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new DomainError("invalid_formula", "Formula expression must be non-empty");
  }
  if (source.length > MAX_EXPR_LENGTH) {
    throw new DomainError("invalid_formula", `Formula exceeds ${MAX_EXPR_LENGTH} characters`);
  }
  const tokens = tokenize(source);
  let pos = 0;
  let nodeCount = 0;
  let usesSupplierCost = false;
  const refDims = new Set<string>();
  const refReq = new Set<string>();
  const refAttrs = new Set<string>();
  const refCustom = new Set<string>();
  const locals = new Map<string, FormulaValueType>();

  const peek = () => tokens[pos]!;
  const next = () => tokens[pos++]!;
  const bumpNode = () => {
    if (++nodeCount > MAX_AST_NODES) {
      throw new DomainError("invalid_formula", `Formula exceeds ${MAX_AST_NODES} AST nodes`);
    }
  };
  const checkDepth = (depth: number) => {
    if (depth > MAX_NESTING_DEPTH) {
      throw new DomainError(
        "invalid_formula",
        `Formula exceeds nesting depth ${MAX_NESTING_DEPTH}`,
      );
    }
  };

  function resolveIdentifier(name: string): FormulaExpr {
    bumpNode();
    if (name === "true") return { kind: "boolean", value: true, type: "boolean" };
    if (name === "false") return { kind: "boolean", value: false, type: "boolean" };
    if (name === "supplier_cost") {
      if (side !== "CUSTOMER") {
        throw new DomainError(
          "invalid_formula",
          "supplier_cost is only allowed on CUSTOMER rate cards",
        );
      }
      usesSupplierCost = true;
      return { kind: "var", name, namespace: "supplier", key: "supplier_cost", type: "number" };
    }
    const localType = locals.get(name);
    if (localType) {
      return { kind: "var", name, namespace: "local", key: name, type: localType };
    }
    if (DIMENSION_SET.has(name)) {
      refDims.add(name);
      return { kind: "var", name, namespace: "dim", key: name, type: "number" };
    }
    const dot = name.indexOf(".");
    if (dot > 0) {
      const ns = name.slice(0, dot);
      const key = name.slice(dot + 1);
      if (!key || key.includes(".") || FORBIDDEN_PATH_SEGMENTS.has(key)) {
        throw new DomainError("invalid_formula", `Invalid variable reference: ${name}`);
      }
      if (ns === "req") {
        if (!REQ_METRIC_SET.has(key)) {
          throw new DomainError("invalid_formula", `Unknown request metric: ${name}`);
        }
        refReq.add(key);
        return { kind: "var", name, namespace: "req", key, type: "number" };
      }
      if (ns === "attrs") {
        refAttrs.add(key);
        return { kind: "var", name, namespace: "attrs", key, type: inferAttrType(key) };
      }
      if (ns === "ctx") {
        if (!CTX_STRING_SET.has(key)) {
          throw new DomainError("invalid_formula", `Unknown context variable: ${name}`);
        }
        return { kind: "var", name, namespace: "ctx", key, type: "string" };
      }
      if (ns === "custom") {
        if (!customByName.has(key)) {
          throw new DomainError("invalid_formula", `Undeclared custom metric: ${name}`);
        }
        refCustom.add(key);
        return { kind: "var", name, namespace: "custom", key, type: "number" };
      }
    }
    throw new DomainError("invalid_formula", `Unknown variable: ${name}`);
  }

  function parseCall(fnName: string, depth: number): FormulaExpr {
    next();
    const args: FormulaExpr[] = [];
    if (peek().kind !== "rparen") {
      args.push(parseTernary(depth + 1));
      while (peek().kind === "comma") {
        next();
        args.push(parseTernary(depth + 1));
      }
    }
    if (peek().kind !== "rparen") {
      throw new DomainError("invalid_formula", `Expected ')' after arguments to ${fnName}`);
    }
    next();
    bumpNode();

    if (fnName === "if") {
      if (args.length !== 3) {
        throw new DomainError(
          "invalid_formula",
          "if(cond, thenExpr, elseExpr) requires 3 arguments",
        );
      }
      if (args[0]!.type !== "boolean") {
        throw new DomainError("invalid_formula", "if() condition must be boolean");
      }
      if (args[1]!.type !== args[2]!.type) {
        throw new DomainError("invalid_formula", "if() branches must have the same type");
      }
      return {
        kind: "if",
        cond: args[0]!,
        thenExpr: args[1]!,
        elseExpr: args[2]!,
        type: args[1]!.type,
      };
    }
    if (fnName === "min" || fnName === "max") {
      if (args.length < 2) {
        throw new DomainError("invalid_formula", `${fnName}() requires at least 2 arguments`);
      }
      for (const a of args) {
        if (a.type !== "number")
          throw new DomainError("invalid_formula", `${fnName}() requires numeric arguments`);
      }
      return { kind: "call", fn: fnName, args, type: "number" };
    }
    if (fnName === "clamp") {
      if (args.length !== 3 || args.some((a) => a.type !== "number")) {
        throw new DomainError("invalid_formula", "clamp(x, lo, hi) requires 3 numeric arguments");
      }
      return { kind: "call", fn: "clamp", args, type: "number" };
    }
    if (fnName === "ceil" || fnName === "floor") {
      if (args.length !== 1 || args[0]!.type !== "number") {
        throw new DomainError("invalid_formula", `${fnName}(x) requires 1 numeric argument`);
      }
      return { kind: "call", fn: fnName, args, type: "number" };
    }
    if (fnName === "ceil_step") {
      if (args.length !== 2 || args[0]!.type !== "number" || args[1]!.type !== "number") {
        throw new DomainError("invalid_formula", "ceil_step(x, step) requires 2 numeric arguments");
      }
      const stepConst = tryEvalConstantNumber(args[1]!);
      if (!stepConst || stepConst.numerator <= 0n) {
        throw new DomainError("invalid_formula", "ceil_step() step must be a positive constant");
      }
      return { kind: "call", fn: "ceil_step", args, constantStep: stepConst, type: "number" };
    }
    if (fnName === "in") {
      if (args.length < 2) {
        throw new DomainError(
          "invalid_formula",
          "in(val, opt1, ...) requires at least 2 arguments",
        );
      }
      const targetType = args[0]!.type;
      for (let idx = 1; idx < args.length; idx++) {
        if (args[idx]!.type !== targetType) {
          throw new DomainError(
            "invalid_formula",
            "in() option types must match target value type",
          );
        }
      }
      return { kind: "call", fn: "in", args, type: "boolean" };
    }
    throw new DomainError("invalid_formula", `Unknown function: ${fnName}`);
  }

  function parsePrimary(depth: number): FormulaExpr {
    checkDepth(depth);
    const tok = peek();
    if (tok.kind === "number") {
      next();
      bumpNode();
      return { kind: "number", value: parseNumberLiteral(tok.text), type: "number" };
    }
    if (tok.kind === "string") {
      next();
      bumpNode();
      return { kind: "string", value: tok.text, type: "string" };
    }
    if (tok.kind === "lparen") {
      next();
      const inner = parseTernary(depth + 1);
      if (peek().kind !== "rparen") {
        throw new DomainError("invalid_formula", `Expected ')' at position ${peek().pos}`);
      }
      next();
      return inner;
    }
    if (tok.kind === "ident") {
      next();
      if (peek().kind === "lparen") return parseCall(tok.text, depth + 1);
      return resolveIdentifier(tok.text);
    }
    throw new DomainError(
      "invalid_formula",
      `Unexpected token '${tok.text || tok.kind}' at position ${tok.pos}`,
    );
  }

  function parseUnary(depth: number): FormulaExpr {
    checkDepth(depth);
    const tok = peek();
    if (tok.kind === "op" && tok.text === "+") {
      next();
      const arg = parseUnary(depth + 1);
      if (arg.type !== "number")
        throw new DomainError("invalid_formula", "Unary '+' requires numeric operand");
      return arg;
    }
    if (tok.kind === "op" && tok.text === "-") {
      next();
      const arg = parseUnary(depth + 1);
      if (arg.type !== "number")
        throw new DomainError("invalid_formula", "Unary '-' requires numeric operand");
      bumpNode();
      return { kind: "unary", op: "-", arg, type: "number" };
    }
    if (tok.kind === "op" && tok.text === "!") {
      next();
      const arg = parseUnary(depth + 1);
      if (arg.type !== "boolean")
        throw new DomainError("invalid_formula", "Unary '!' requires boolean operand");
      bumpNode();
      return { kind: "unary", op: "!", arg, type: "boolean" };
    }
    return parsePrimary(depth);
  }

  function parseMul(depth: number): FormulaExpr {
    let left = parseUnary(depth);
    while (peek().kind === "op" && (peek().text === "*" || peek().text === "/")) {
      const op = next().text as "*" | "/";
      const right = parseUnary(depth + 1);
      if (left.type !== "number" || right.type !== "number") {
        throw new DomainError("invalid_formula", `Operator '${op}' requires numeric operands`);
      }
      bumpNode();
      if (op === "/") {
        const constantDivisor = tryEvalConstantNumber(right);
        if (!constantDivisor || constantDivisor.numerator <= 0n) {
          throw new DomainError("invalid_formula", "Division requires a positive constant divisor");
        }
        left = { kind: "binary", op, left, right, constantDivisor, type: "number" };
      } else {
        left = { kind: "binary", op, left, right, type: "number" };
      }
    }
    return left;
  }

  function parseAdd(depth: number): FormulaExpr {
    let left = parseMul(depth);
    while (peek().kind === "op" && (peek().text === "+" || peek().text === "-")) {
      const op = next().text as "+" | "-";
      const right = parseMul(depth + 1);
      if (left.type !== "number" || right.type !== "number") {
        throw new DomainError("invalid_formula", `Operator '${op}' requires numeric operands`);
      }
      bumpNode();
      left = { kind: "binary", op, left, right, type: "number" };
    }
    return left;
  }

  function parseCompare(depth: number): FormulaExpr {
    let left = parseAdd(depth);
    while (
      peek().kind === "op" &&
      (peek().text === "<" ||
        peek().text === "<=" ||
        peek().text === ">" ||
        peek().text === ">=" ||
        peek().text === "==" ||
        peek().text === "!=")
    ) {
      const op = next().text as "<" | "<=" | ">" | ">=" | "==" | "!=";
      const right = parseAdd(depth + 1);
      if (op === "==" || op === "!=") {
        if (left.type !== right.type) {
          throw new DomainError(
            "invalid_formula",
            `Operator '${op}' requires matching operand types`,
          );
        }
      } else if (left.type !== "number" || right.type !== "number") {
        throw new DomainError("invalid_formula", `Operator '${op}' requires numeric operands`);
      }
      bumpNode();
      left = { kind: "binary", op, left, right, type: "boolean" };
    }
    return left;
  }

  function parseAnd(depth: number): FormulaExpr {
    let left = parseCompare(depth);
    while (peek().kind === "op" && peek().text === "&&") {
      next();
      const right = parseCompare(depth + 1);
      if (left.type !== "boolean" || right.type !== "boolean") {
        throw new DomainError("invalid_formula", "Operator '&&' requires boolean operands");
      }
      bumpNode();
      left = { kind: "binary", op: "&&", left, right, type: "boolean" };
    }
    return left;
  }

  function parseOr(depth: number): FormulaExpr {
    let left = parseAnd(depth);
    while (peek().kind === "op" && peek().text === "||") {
      next();
      const right = parseAnd(depth + 1);
      if (left.type !== "boolean" || right.type !== "boolean") {
        throw new DomainError("invalid_formula", "Operator '||' requires boolean operands");
      }
      bumpNode();
      left = { kind: "binary", op: "||", left, right, type: "boolean" };
    }
    return left;
  }

  function parseTernary(depth: number): FormulaExpr {
    const cond = parseOr(depth);
    if (peek().kind === "question") {
      next();
      if (cond.type !== "boolean") {
        throw new DomainError("invalid_formula", "Ternary condition must be boolean");
      }
      const thenExpr = parseTernary(depth + 1);
      if (peek().kind !== "colon") {
        throw new DomainError(
          "invalid_formula",
          `Expected ':' in ternary expression at ${peek().pos}`,
        );
      }
      next();
      const elseExpr = parseTernary(depth + 1);
      if (thenExpr.type !== elseExpr.type) {
        throw new DomainError("invalid_formula", "Ternary branches must have the same type");
      }
      bumpNode();
      return { kind: "if", cond, thenExpr, elseExpr, type: thenExpr.type };
    }
    return cond;
  }

  const statements: FormulaStatement[] = [];
  let resultExpr: FormulaExpr | null = null;
  let stmtCount = 0;

  while (peek().kind === "sep") next();
  while (peek().kind !== "eof") {
    if (++stmtCount > MAX_STATEMENTS) {
      throw new DomainError("invalid_formula", `Formula exceeds ${MAX_STATEMENTS} statements`);
    }
    if (peek().kind === "ident" && tokens[pos + 1]?.kind === "assign") {
      const nameTok = next();
      const varName = nameTok.text;
      if (
        !EXTRACTOR_NAME_RE.test(varName) ||
        DIMENSION_SET.has(varName) ||
        varName === "supplier_cost" ||
        varName === "true" ||
        varName === "false"
      ) {
        throw new DomainError("invalid_formula", `Invalid local variable name: ${varName}`);
      }
      if (locals.has(varName)) {
        throw new DomainError("invalid_formula", `Duplicate local variable assignment: ${varName}`);
      }
      next();
      const expr = parseTernary(0);
      locals.set(varName, expr.type);
      statements.push({ name: varName, expr, type: expr.type });
      resultExpr = {
        kind: "var",
        name: varName,
        namespace: "local",
        key: varName,
        type: expr.type,
      };
    } else {
      resultExpr = parseTernary(0);
      while (peek().kind === "sep") next();
      if (peek().kind !== "eof") {
        throw new DomainError(
          "invalid_formula",
          "Only the final statement may be a bare expression",
        );
      }
      break;
    }
    while (peek().kind === "sep") next();
  }

  if (!resultExpr) {
    throw new DomainError("invalid_formula", "Formula contains no expression");
  }
  if (resultExpr.type !== "number") {
    throw new DomainError("invalid_formula", "Formula result must evaluate to a number");
  }

  return {
    statements,
    result: resultExpr,
    usesSupplierCost,
    referencedDimensions: [...refDims].sort() as Dimension[],
    referencedRequestMetrics: [...refReq].sort(),
    referencedAttrs: [...refAttrs].sort(),
    referencedCustom: [...refCustom].sort(),
  };
}

export function compileFormulaSpec(spec: FormulaSpec, side: PricingSide): CompiledFormulaSpec {
  if (spec.version !== 1) {
    throw new DomainError(
      "invalid_formula",
      `Unsupported formula version: ${String(spec.version)}`,
    );
  }
  if (spec.mode !== "expression" && spec.mode !== "cost_plus") {
    throw new DomainError("invalid_formula", `Invalid formula mode: ${String(spec.mode)}`);
  }
  const customExtractors = spec.custom_extractors ?? [];
  const customByName = validateCustomExtractors(customExtractors);
  const expr = compileFormulaExpression({ source: spec.expr, side, customByName });
  if (spec.mode === "cost_plus" && !expr.usesSupplierCost) {
    throw new DomainError("invalid_formula", "cost_plus formula must reference supplier_cost");
  }
  const reserveExpr =
    spec.reserve_expr !== undefined && spec.reserve_expr.trim().length > 0
      ? compileFormulaExpression({ source: spec.reserve_expr, side, customByName })
      : null;
  return {
    raw: spec,
    expr,
    reserveExpr,
    customExtractors,
    customByName,
    usesSupplierCost: expr.usesSupplierCost || (reserveExpr?.usesSupplierCost ?? false),
  };
}
