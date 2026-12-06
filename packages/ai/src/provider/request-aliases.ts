import { ModelError } from "../values/errors.ts";
import type { RequestParameterAlias } from "./config.ts";
import { compareExactNumber } from "../protocol/policy.ts";
import { copyExact, numberLiteral, setExactProperty, trackExactChild } from "../protocol/json.ts";
import { isKnownRequestParameter } from "../protocol/request-policy.ts";
import { normalizedNumber } from "../values/numbers.ts";
import type { Protocol } from "../values/vocabulary.ts";

const targets: Record<Protocol, readonly string[]> = {
  chat: ["temperature", "top_p", "parallel_tool_calls", "reasoning_effort"],
  responses: ["temperature", "top_p", "parallel_tool_calls", "reasoning.effort"],
  messages: ["temperature", "top_p", "top_k", "output_config.effort"],
  gemini: ["generationConfig.temperature", "generationConfig.topP", "generationConfig.topK"],
};

const reservedSources = new Set([
  "best_of",
  "cachedContent",
  "cached_content",
  "constructor",
  "container",
  "conversation",
  "maxOutputTokens",
  "max_output_tokens",
  "previous_response_id",
  "prompt",
  "prototype",
  "service_tier",
  "serviceTier",
]);

function acceptsValue(target: string, value: unknown): value is string | number | boolean | null {
  if (value === null) return true;
  if (target === "parallel_tool_calls") return typeof value === "boolean";
  if (target === "reasoning_effort" || target.endsWith(".effort")) {
    return (
      typeof value === "string" &&
      value.trim().length > 0 &&
      (target !== "output_config.effort" || value !== "none")
    );
  }
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    (!["top_k", "generationConfig.topK"].includes(target) ||
      (Number.isSafeInteger(value) && value > 0))
  );
}

export function validRequestParameterAlias(
  protocol: Protocol,
  rule: RequestParameterAlias,
): boolean {
  if (!targets[protocol].includes(rule.target)) return false;
  if (rule.source === "thinking" && protocol === "chat") {
    return (
      rule.target === "reasoning_effort" &&
      rule.value === "none" &&
      matches(rule.when, { type: "disabled" })
    );
  }
  return (
    !reservedSources.has(rule.source) &&
    !isKnownRequestParameter(rule.source) &&
    (rule.when === undefined || acceptsValue(rule.target, rule.value))
  );
}

function matches(value: unknown, condition: Exclude<RequestParameterAlias["when"], undefined>) {
  if (!condition || typeof condition !== "object") return value === condition;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(condition);
  return (
    Object.keys(value).length === entries.length &&
    entries.every(
      ([key, expected]) => Object.hasOwn(value, key) && Reflect.get(value, key) === expected,
    )
  );
}

function fieldConflict(field: string): never {
  throw new ModelError(400, "invalid_request", `Conflicting request parameter ${field}`);
}

function destination(
  body: Record<string, unknown>,
  target: string,
): { parent: Record<string, unknown>; container?: string; field: string } {
  const [root, child] = target.split(".") as [string, string?];
  if (!child) return { parent: body, field: root };
  const container =
    root === "generationConfig" && Object.hasOwn(body, "generation_config")
      ? "generation_config"
      : root;
  if (container !== root && Object.hasOwn(body, root)) fieldConflict(root);
  const existing = body[container];
  if (
    Object.hasOwn(body, container) &&
    (existing === null || typeof existing !== "object" || Array.isArray(existing))
  ) {
    fieldConflict(container);
  }
  const parent = (existing ?? {}) as Record<string, unknown>;
  const snake = child === "topP" ? "top_p" : child === "topK" ? "top_k" : child;
  if (snake !== child && Object.hasOwn(parent, snake)) {
    if (Object.hasOwn(parent, child)) fieldConflict(target);
    return { parent, container, field: snake };
  }
  return { parent, container, field: child };
}

function equivalent(
  parent: Record<string, unknown>,
  field: string,
  value: unknown,
  literal: string | undefined,
): boolean {
  const current = parent[field];
  if (typeof value !== "number" || typeof current !== "number") return current === value;
  const existing = numberLiteral(parent, field);
  if (!existing)
    return literal === undefined ? current === value : compareExactNumber(literal, current) === 0;
  if (!literal) return compareExactNumber(existing, value) === 0;
  const left = normalizedNumber(existing);
  const right = normalizedNumber(literal);
  return (
    left.digits === right.digits &&
    left.negative === right.negative &&
    left.exponent === right.exponent
  );
}

export function applyRequestParameterAliases(
  body: Record<string, unknown>,
  rules: readonly RequestParameterAlias[],
) {
  let result = body;
  let reasoningOff = false;
  let canonicalPolicyFields: Record<string, Record<string, unknown>> | undefined;
  const aliases: { source: string; target: string }[] = [];
  for (const rule of rules) {
    if (!Object.hasOwn(body, rule.source)) continue;
    const original = body[rule.source];
    if (rule.when !== undefined && !matches(original, rule.when)) continue;
    const value = rule.when === undefined ? original : rule.value;
    const literal = rule.when === undefined ? numberLiteral(body, rule.source) : undefined;
    if (
      !acceptsValue(rule.target, value) ||
      (literal !== undefined && ["top_k", "generationConfig.topK"].includes(rule.target))
    ) {
      throw new ModelError(400, "invalid_request", `Invalid request parameter ${rule.source}`);
    }
    if (result === body) result = copyExact(body, { ...body });
    const { parent, container, field } = destination(result, rule.target);
    if (Object.hasOwn(parent, field)) {
      if (!equivalent(parent, field, value, literal)) fieldConflict(rule.target);
    } else {
      const copy = container === undefined ? parent : copyExact(parent, { ...parent });
      copy[field] = value;
      if (literal !== undefined) setExactProperty(copy, field, literal);
      if (container !== undefined) {
        result[container] = copy;
        trackExactChild(result, copy);
      }
    }
    if (container && `${container}.${field}` !== rule.target) {
      const [root, key] = rule.target.split(".") as [string, string];
      canonicalPolicyFields ??= {};
      const canonical = (canonicalPolicyFields[root] ??= {});
      canonical[key] = value;
      if (literal !== undefined) setExactProperty(canonical, key, literal);
    }
    delete result[rule.source];
    if (
      (rule.target === "reasoning_effort" || rule.target.endsWith(".effort")) &&
      value === "none"
    ) {
      reasoningOff = true;
    }
    aliases.push({ source: rule.source, target: rule.target });
  }
  return { body: result, aliases, reasoningOff, canonicalPolicyFields };
}

type WireValue = { path: string; value: string | undefined };

export function captureAliasedParameters(
  body: Record<string, unknown>,
  protocol: Protocol,
  aliases: readonly { target: string }[],
): WireValue[] {
  const paths = new Set<string>();
  for (const { target } of aliases) {
    const field = target.split(".").at(-1)!;
    if (field === "reasoning_effort" || field === "effort") {
      if (protocol === "chat") {
        paths.add("reasoning_effort");
        paths.add("thinking.type");
      } else if (protocol === "responses") {
        paths.add("reasoning.effort");
      } else if (protocol === "messages") {
        paths.add("output_config.effort");
        paths.add("thinking.type");
        paths.add("thinking.budget_tokens");
      } else {
        for (const config of ["generationConfig", "generation_config"]) {
          for (const thinking of ["thinkingConfig", "thinking_config"]) {
            for (const key of [
              "thinkingLevel",
              "thinking_level",
              "thinkingBudget",
              "thinking_budget",
            ]) {
              paths.add(`${config}.${thinking}.${key}`);
            }
          }
        }
      }
    } else if (field === "parallel_tool_calls") {
      if (protocol === "chat" || protocol === "responses") paths.add(field);
      if (protocol === "messages") paths.add("tool_choice.disable_parallel_tool_use");
    } else if (protocol === "gemini") {
      const keys =
        field === "temperature"
          ? [field]
          : field === "top_p" || field === "topP"
            ? ["topP", "top_p"]
            : ["topK", "top_k"];
      for (const config of ["generationConfig", "generation_config"]) {
        for (const key of keys) paths.add(`${config}.${key}`);
      }
    } else {
      paths.add(field === "topP" ? "top_p" : field === "topK" ? "top_k" : field);
    }
  }
  return [...paths].map((path) => ({ path, value: wireValue(body, path) }));
}

function wireValue(body: Record<string, unknown>, path: string): string | undefined {
  const segments = path.split(".");
  const key = segments.pop()!;
  let current: unknown = body;
  for (const segment of segments) {
    if (!current || typeof current !== "object" || !Object.hasOwn(current, segment)) return;
    current = Reflect.get(current, segment);
  }
  if (!current || typeof current !== "object" || !Object.hasOwn(current, key)) return;
  const value: unknown = Reflect.get(current, key);
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(normalizedNumber(numberLiteral(current, key) ?? String(value)));
  }
  return JSON.stringify(value);
}

export function validateAliasedParameters(
  body: Record<string, unknown>,
  expected: readonly WireValue[],
) {
  for (const { path, value } of expected) {
    if (wireValue(body, path) !== value) {
      throw new ModelError(
        422,
        "conversion_loss",
        `Provider request cannot preserve aliased parameter ${path}`,
      );
    }
  }
}
