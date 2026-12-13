import type { ProviderBinding } from "../binding.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";
import { isConversationalOperation, operations } from "../values/vocabulary.ts";
import { isPlainObject } from "../values/errors.ts";
import { stringifyExact } from "../protocol/json.ts";
import { readUsageQuantity } from "../protocol/usage.ts";
import { applyBodyTransforms, getAtPath, resolveEndpointPath } from "./declarative.ts";
import { joinBase } from "./endpoint-url.ts";
import { assertSafeFieldPath, assertSafeRelativePath } from "./guards.ts";

const generationPaths = new WeakMap<ProviderBinding, ReadonlySet<string>>();

function comparablePath(pathname: string): string {
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {}
  return path.replace(/\/{2,}/g, "/").replace(/\/$/, "");
}

function knownGenerationPaths(binding: ProviderBinding): ReadonlySet<string> {
  const previous = generationPaths.get(binding);
  if (previous) return previous;
  const paths = new Set<string>();
  if (binding.resolved.kind === "DECLARATIVE") {
    const endpoints = binding.resolved.config.endpoints;
    for (const operation of operations) {
      const template = endpoints[operation] ?? endpoints.default;
      for (const isStream of [false, true]) {
        const options = {
          config: binding.resolved.config,
          operation,
          isStream,
          upstreamModel: binding.upstreamModel,
        };
        for (const path of [
          resolveEndpointPath(template, options),
          resolveEndpointPath(undefined, {
            ...options,
            ...(binding.overrides.path_override && {
              pathOverride: binding.overrides.path_override,
            }),
          }),
        ]) {
          if (path) paths.add(comparablePath(joinBase(binding.baseUrl, path).pathname));
        }
      }
    }
  }
  generationPaths.set(binding, paths);
  return paths;
}

export function planProviderTokenCount(
  binding: ProviderBinding,
  operation: Operation,
  protocol: Protocol | null,
  generationUrl: URL,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
) {
  if (!isConversationalOperation(operation)) return undefined;
  const config = binding.overrides.tokenCount?.[protocol ?? operation];
  if (!config) return undefined;
  const path = resolveEndpointPath(config, {
    ...(binding.resolved.kind === "DECLARATIVE" && { config: binding.resolved.config }),
    operation,
    upstreamModel: binding.upstreamModel,
    isStream: false,
  });
  if (!path || /[?#\\]/.test(path)) return undefined;
  const url = joinBase(binding.baseUrl, assertSafeRelativePath(path));
  const pathname = comparablePath(url.pathname);
  if (
    url.origin !== generationUrl.origin ||
    pathname === comparablePath(generationUrl.pathname) ||
    knownGenerationPaths(binding).has(pathname)
  )
    return undefined;
  const inputTokensPath = assertSafeFieldPath(config.input_tokens_path);
  return {
    url,
    headers: { ...headers, accept: "application/json", "content-type": "application/json" },
    body: stringifyExact(applyBodyTransforms(payload, config.request_transforms ?? [])),
    timeoutMs: config.timeout_ms ?? 250,
    inputTokensPath,
  };
}

export type ProviderTokenCountPlan = NonNullable<ReturnType<typeof planProviderTokenCount>>;

export function readProviderTokenCount(body: unknown, path: readonly string[]): number | undefined {
  const parent = getAtPath(body, path.slice(0, -1));
  const field = path.at(-1);
  if (!field || !isPlainObject(parent) || !Object.hasOwn(parent, field)) return undefined;
  const value = readUsageQuantity(parent, field, "input_tokens");
  if (value === undefined) return undefined;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : undefined;
}
