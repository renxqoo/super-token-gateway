import type { Operation } from "../values/vocabulary.ts";
import { numberLiteral } from "../protocol/json.ts";
import { compareExactNumber } from "../protocol/policy.ts";
import type { AuthSchemeConfig, ProviderRequestRule } from "./config.ts";
import { applyBodyTransforms, getAtPath } from "./declarative.ts";
import { assertSafeFieldPath, isProviderRuleHeader } from "./guards.ts";

export function compileProviderRequestRules(
  rules: readonly ProviderRequestRule[],
  auth: AuthSchemeConfig,
) {
  return rules.map(({ match, headers, body_transforms }) => ({
    operation: match.operation,
    upstreamModel: match.upstream_model,
    fields: Object.entries(match.fields ?? {}).map(([path, value]) => ({
      path: assertSafeFieldPath(path),
      value,
    })),
    headers: Object.fromEntries(
      Object.entries(headers ?? {}).map(([header, value]) => {
        if (!isProviderRuleHeader(header, auth) || !/^[\t\x20-\x7e]{0,2048}$/.test(value)) {
          throw new Error("Invalid conditional provider request header");
        }
        return [header.toLowerCase(), value];
      }),
    ),
    body_transforms,
  }));
}

export function applyProviderRequestRules(
  payload: Record<string, unknown>,
  rules: ReturnType<typeof compileProviderRequestRules>,
  operation: Operation,
  upstreamModel: string,
) {
  const headers: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.operation !== undefined && rule.operation !== operation) continue;
    if (rule.upstreamModel !== undefined && rule.upstreamModel !== upstreamModel) continue;
    if (
      !rule.fields.every(({ path, value }) => {
        const field = path.at(-1)!;
        const parent = getAtPath(payload, path.slice(0, -1));
        if (getAtPath(parent, [field]) !== value) return false;
        if (typeof value !== "number" || parent === null || typeof parent !== "object") return true;
        const literal = numberLiteral(parent, field);
        return literal === undefined || compareExactNumber(literal, value) === 0;
      })
    )
      continue;
    if (rule.body_transforms) payload = applyBodyTransforms(payload, rule.body_transforms);
    Object.assign(headers, rule.headers);
  }
  return { payload, headers };
}
