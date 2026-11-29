import { GatewayError } from "@gateway/contracts";
import type { Operation, Protocol, Usage } from "@gateway/kernel";
import type { DeclarativeProviderConfig, UsageAliasRule, UsageDialect } from "@gateway/ledger";
import {
  extractUsageAliases,
  isConversationalOperation,
  type MergedProviderOverrides,
  type ResolvedProvider,
} from "@gateway/plugin-engine";
import { validateUsageObject } from "@gateway/protocol";

export const multipartPaths = {
  transcription: "/v1/audio/transcriptions",
  translation: "/v1/audio/translations",
  image_edits: "/v1/images/edits",
} as const;

export function isMultipartOperation(
  operation: Operation,
): operation is keyof typeof multipartPaths {
  return Object.hasOwn(multipartPaths, operation);
}

export function declaresProviderOperation(
  config: DeclarativeProviderConfig,
  operation: Operation,
  pathOverride?: string | null,
): boolean {
  return Boolean(
    config.endpoints[operation] ||
    pathOverride ||
    (isConversationalOperation(operation) && config.endpoints.default),
  );
}

export function joinBase(baseUrl: string, path: string): URL {
  const base = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  return new URL(`${base}${path}`);
}

export function mergeUsageWithAliases(
  baseUsage: Usage | undefined,
  rawBody: Record<string, unknown>,
  aliasRules: readonly UsageAliasRule[],
): Usage | undefined {
  if (aliasRules.length === 0) return baseUsage;
  const aliasRaw = extractUsageAliases(rawBody, aliasRules);
  if (!aliasRaw) return baseUsage;
  return mergeUsageSources(baseUsage, validateUsageObject(aliasRaw));
}

export function mergeStreamUsageAliases(
  previous: Usage | undefined,
  event: Record<string, unknown>,
  rules: readonly UsageAliasRule[],
  outputUsageBoundary: "replace" | "ignore" | undefined,
): Usage | undefined {
  if (outputUsageBoundary === "replace" && previous) {
    delete previous.output_tokens;
    delete previous.reasoning_tokens;
  }
  const usage = mergeUsageWithAliases(previous, event, rules) ?? previous;
  if (outputUsageBoundary === "ignore" && usage) {
    delete usage.output_tokens;
    delete usage.reasoning_tokens;
  }
  return usage;
}

export function mergeUsageSources(baseUsage?: Usage, aliasUsage?: Usage): Usage | undefined {
  if (!aliasUsage) return baseUsage;
  if (!baseUsage) return aliasUsage;
  const merged: Record<string, string> = { ...(baseUsage as Record<string, string>) };
  for (const [k, v] of Object.entries(aliasUsage)) {
    if (v === undefined) continue;
    if (merged[k] !== undefined && merged[k] !== v) {
      throw new GatewayError(502, "usage_alias_conflict", `Provider usage alias conflict on ${k}`);
    }
    merged[k] = v;
  }
  return validateUsageObject(merged);
}

export type PreparedUpstreamRequest = {
  url: URL;
  headers: Headers | Record<string, string>;
  headersValidated?: boolean;
  body: string | Uint8Array;
  estimatedInputTokens?: number;
  upstreamProtocol: Protocol | null;
  usageDialect: UsageDialect;
  isBedrockStream: boolean;
  resolvedProvider: ResolvedProvider;
  mergedOverrides: MergedProviderOverrides;
  droppedFields: string[];
};

export async function encodeMultipartWithModel(
  sourceEntries: readonly [string, string | File][],
  upstreamModel: string,
): Promise<{ contentType: string; bytes: Uint8Array }> {
  const form = new FormData();
  let replaced = false;
  for (const [k, v] of sourceEntries) {
    if (k === "model") {
      form.append("model", upstreamModel);
      replaced = true;
    } else {
      form.append(k, v);
    }
  }
  if (!replaced) form.append("model", upstreamModel);
  const tmp = new Response(form);
  const contentType = tmp.headers.get("content-type") ?? "multipart/form-data";
  const bytes = new Uint8Array(await tmp.arrayBuffer());
  return { contentType, bytes };
}
