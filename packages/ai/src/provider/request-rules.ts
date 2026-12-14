import { ModelError } from "../values/errors.ts";
import type { Operation } from "../values/vocabulary.ts";
import type { AuthSchemeConfig, ProviderRequestRule } from "./config.ts";
import { applyBodyTransforms, getAtPath, matchesField } from "./declarative.ts";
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
    present: (match.present ?? []).map((path) => assertSafeFieldPath(path)),
    stringFields: (match.string_fields ?? []).map((path) => assertSafeFieldPath(path)),
    absent: (match.absent ?? []).map((path) => assertSafeFieldPath(path)),
    ...(match.array_all
      ? {
          arrayAll: {
            path: assertSafeFieldPath(match.array_all.path),
            field: assertSafeFieldPath(match.array_all.field),
            equals: match.array_all.equals,
          },
        }
      : {}),
    headers: Object.fromEntries(
      Object.entries(headers ?? {}).map(([header, value]) => {
        if (!isProviderRuleHeader(header, auth) || !/^[\t\x20-\x7e]{0,2048}$/.test(value)) {
          throw new ModelError(
            502,
            "provider_adapter_failed",
            "Invalid conditional provider request header",
          );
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
    if (!rule.fields.every(({ path, value }) => matchesField(payload, path, value))) continue;
    if (
      !rule.present.every((path) => {
        const value = getAtPath(payload, path);
        return value !== undefined && value !== null;
      })
    )
      continue;
    if (!rule.stringFields.every((path) => typeof getAtPath(payload, path) === "string")) continue;
    if (
      !rule.absent.every((path) => {
        const value = getAtPath(payload, path);
        return value === undefined || value === null;
      })
    )
      continue;
    if (rule.arrayAll) {
      const arr = getAtPath(payload, rule.arrayAll.path);
      const { field, equals } = rule.arrayAll;
      if (
        !Array.isArray(arr) ||
        arr.length === 0 ||
        !arr.every((item) => matchesField(item, field, equals))
      )
        continue;
    }
    if (rule.body_transforms) payload = applyBodyTransforms(payload, rule.body_transforms);
    Object.assign(headers, rule.headers);
  }
  return { payload, headers };
}
