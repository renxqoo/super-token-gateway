import { ModelError, isPlainObject } from "../values/errors.ts";
import { count } from "../values/numbers.ts";
import { exactInteger, hasExactLiterals } from "./json.ts";

export function agree(first?: string, second?: string): string | undefined {
  if (first !== undefined && second !== undefined && first !== second)
    throw new ModelError(502, "usage_alias_conflict", "Provider usage aliases disagree");
  return first ?? second;
}

export function quantity(
  source: Record<string, unknown>,
  key: string,
  exact = hasExactLiterals(source),
): string | undefined {
  const raw = source[key];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number" && !exact && Number.isSafeInteger(raw) && raw >= 0) {
    return String(raw);
  }
  const value = (exact ? exactInteger(source, key) : undefined) ?? count(raw);
  if (value === undefined)
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      "Provider usage must contain exact nonnegative integer quantities",
    );
  return value;
}

export function partitionQuantity(raw: Record<string, unknown>, path?: string): string | undefined {
  if (path === undefined) return undefined;
  let owner = raw;
  const parts = path.split(".");
  const key = parts.pop()!;
  for (const part of parts) {
    const next = Object.hasOwn(owner, part) ? owner[part] : undefined;
    if (!isPlainObject(next)) return undefined;
    owner = next;
  }
  return Object.hasOwn(owner, key) ? quantity(owner, key, hasExactLiterals(owner)) : undefined;
}
