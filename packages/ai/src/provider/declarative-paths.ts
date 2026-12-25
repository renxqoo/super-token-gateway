import { compareExactNumber } from "../protocol/policy.ts";
import {
  clearExactProperty,
  copyExact,
  numberLiteral,
  setExactProperty,
  trackExactChild,
} from "../protocol/json.ts";
import type {
  DeclarativeProviderConfig,
  EndpointTemplate,
  ProviderAdapterOverrides,
} from "./config.ts";
import { joinBase } from "./endpoint-url.ts";
import { assertSafeFieldPath, assertSafeRelativePath } from "./guards.ts";

export function getAtPath(obj: unknown, parts: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const seg of parts) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export function literalAtPath(body: unknown, path: readonly string[]): string | undefined {
  const parent = getAtPath(body, path.slice(0, -1));
  return parent !== null && typeof parent === "object"
    ? numberLiteral(parent, path.at(-1)!)
    : undefined;
}

export function matchesField(body: unknown, path: readonly string[], expected: unknown): boolean {
  if (getAtPath(body, path) !== expected) return false;
  if (typeof expected !== "number") return true;
  const literal = literalAtPath(body, path);
  return literal === undefined || compareExactNumber(literal, expected) === 0;
}

export function setAtPath(
  root: Record<string, unknown>,
  parts: readonly string[],
  value: unknown,
  literal?: string,
): void {
  const ancestors: Record<string, unknown>[] = [];
  const carryExact = literal !== undefined || (value !== null && typeof value === "object");
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (carryExact) ancestors.push(cur);
    const existing = Object.hasOwn(cur, seg) ? cur[seg] : undefined;
    if (existing !== null && typeof existing === "object" && !Array.isArray(existing)) {
      const cloned = copyExact(existing, { ...(existing as Record<string, unknown>) });
      cur[seg] = cloned;
      cur = cloned;
    } else {
      const created: Record<string, unknown> = {};
      cur[seg] = created;
      cur = created;
    }
  }
  const key = parts[parts.length - 1]!;
  clearExactProperty(cur, key);
  cur[key] = value;
  if (literal !== undefined) setExactProperty(cur, key, literal);
  if (value !== null && typeof value === "object") trackExactChild(cur, value);
  for (const parent of ancestors.reverse()) {
    trackExactChild(parent, cur);
    cur = parent;
  }
}

export function deleteAtPath(root: Record<string, unknown>, parts: readonly string[]): void {
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (!Object.hasOwn(cur, seg)) return;
    const next = cur[seg];
    if (next === null || typeof next !== "object" || Array.isArray(next)) return;
    const cloned = copyExact(next, { ...(next as Record<string, unknown>) });
    cur[seg] = cloned;
    cur = cloned;
  }
  const key = parts[parts.length - 1]!;
  clearExactProperty(cur, key);
  delete cur[key];
}

export function isUnset(value: unknown): boolean {
  return value === undefined || value === null;
}

function isStrictPathPrefix(prefix: readonly string[], target: readonly string[]): boolean {
  if (prefix.length >= target.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== target[i]) return false;
  }
  return true;
}

export function moveAtPath(
  root: Record<string, unknown>,
  from: string,
  to: string,
  overwrite?: boolean,
): void {
  const fromParts = assertSafeFieldPath(from);
  const toParts = assertSafeFieldPath(to);
  if (from === to) return;
  const value = getAtPath(root, fromParts);
  if (value === undefined) return;
  const willWrite = overwrite || isUnset(getAtPath(root, toParts));
  if (willWrite) {
    const literal = typeof value === "number" ? literalAtPath(root, fromParts) : undefined;
    deleteAtPath(root, fromParts);
    setAtPath(root, toParts, value, literal);
    return;
  }
  if (!isStrictPathPrefix(fromParts, toParts)) {
    deleteAtPath(root, fromParts);
  }
}

export type MediaStreamTerminal =
  { event: string } | { parts: string[]; equals: string | number | boolean };

export function matchesMediaStreamTerminal(
  terminal: MediaStreamTerminal | undefined,
  event: string,
  body?: unknown,
): boolean {
  if (!terminal) return false;
  return "event" in terminal
    ? terminal.event === event
    : matchesField(body, terminal.parts, terminal.equals);
}

export function selectEndpointPath(
  path: ProviderAdapterOverrides["path_override"],
  isStream: boolean,
): string | undefined {
  return typeof path === "string"
    ? path
    : ((isStream ? path?.stream_path : undefined) ?? path?.path);
}

export function resolveEndpointPath(
  template: EndpointTemplate | undefined,
  options: {
    config?: Pick<DeclarativeProviderConfig, "base_dialect">;
    operation: string;
    upstreamModel: string;
    isStream: boolean;
    pathOverride?: ProviderAdapterOverrides["path_override"];
  },
): string | undefined {
  const { operation, upstreamModel, isStream, pathOverride } = options;
  const path = selectEndpointPath(pathOverride ?? template, isStream);
  if (!path?.includes("${")) return path;
  const model =
    options.config?.base_dialect === "gemini" &&
    /^models\/[^/]+$/.test(upstreamModel) &&
    /^[^?#]*\/models\/\$\{(?:encoded_)?model\}:/.test(path)
      ? upstreamModel.slice("models/".length)
      : upstreamModel;
  const vars: Record<string, string> = {
    model,
    encoded_model: encodeURIComponent(model),
    operation,
  };
  return path.replace(/\$\{([a-z_]+)\}/g, (_, key: string) => {
    if (!Object.hasOwn(vars, key))
      throw new Error(`Unsupported endpoint template variable: ${key}`);
    return vars[key]!;
  });
}

export function renderEndpointUrl(options: {
  baseUrl: string;
  config: DeclarativeProviderConfig;
  operation: string;
  upstreamModel: string;
  isStream: boolean;
  pathOverride?: ProviderAdapterOverrides["path_override"];
  extraQuery?: Record<string, string>;
}): URL {
  const tpl =
    options.config.endpoints[options.operation as keyof DeclarativeProviderConfig["endpoints"]] ??
    options.config.endpoints.default;
  const renderedPath = resolveEndpointPath(tpl, options);
  if (renderedPath === undefined) {
    throw new Error(`Provider missing endpoint template for operation ${options.operation}`);
  }
  assertSafeRelativePath(renderedPath);
  const url = joinBase(options.baseUrl, renderedPath);
  for (const [k, v] of Object.entries(tpl?.query ?? {})) {
    url.searchParams.set(k, v);
  }
  if (options.isStream) {
    for (const [k, v] of Object.entries(tpl?.stream_query ?? {})) {
      url.searchParams.set(k, v);
    }
  }
  for (const [k, v] of Object.entries(options.extraQuery ?? {})) {
    url.searchParams.set(k, v);
  }
  return url;
}
