import { isConversationalOperation } from "./values/vocabulary.ts";
import type { ThinkingDisplay } from "./protocol/request-policy.ts";
import type { Operation, Protocol, UsageDialect } from "./values/vocabulary.ts";
import type { DeclarativeProviderConfig } from "./provider/config.ts";
import type { ResolvedProvider, WasmProviderHooks } from "./provider/resolved.ts";
import { type MergedProviderOverrides } from "./provider/request.ts";
import type { ProviderStreamFraming } from "./provider/stream-framing.ts";

export const multipartPaths = {
  transcription: "/v1/audio/transcriptions",
  translation: "/v1/audio/translations",
  image_edits: "/v1/images/edits",
  files: "/v1/files",
} as const;

export function isMultipartOperation(
  operation: Operation,
): operation is keyof typeof multipartPaths {
  return Object.hasOwn(multipartPaths, operation);
}

export function declaresProviderOperation(
  config: DeclarativeProviderConfig,
  operation: Operation,
  pathOverride?: MergedProviderOverrides["path_override"] | null,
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

export type PreparedUpstreamRequest = {
  url: URL;
  headers: Headers | Record<string, string>;
  headersValidated?: boolean;
  body: string | Uint8Array;
  outputLimit?: string | undefined;
  estimatedInputTokens?: number;
  upstreamProtocol: Protocol | null;
  usageDialect: UsageDialect;
  streamFraming: ProviderStreamFraming;
  resolvedProvider: ResolvedProvider;
  wasmHooks?: WasmProviderHooks;
  mergedOverrides: MergedProviderOverrides;
  droppedFields: string[];
  parameterAliases?: { source: string; target: string }[];
  eagerInputTools?: ReadonlySet<string>;
  thinkingDisplay?: ThinkingDisplay;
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
