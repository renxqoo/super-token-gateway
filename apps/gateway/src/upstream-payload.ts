import { hasPositivePromptCache, type ThinkingDisplay } from "@gateway/protocol";
import type { Operation, Protocol, Usage, UsageDialect } from "@gateway/kernel";
import type { DeclarativeProviderConfig, UsageAliasRule } from "@gateway/ledger";
import { GatewayError } from "@gateway/contracts";
import {
  mergeUsageSources,
  mergeUsageWithAliases,
  isConversationalOperation,
  type MergedProviderOverrides,
  type ProviderStreamFraming,
  type PinnedProvider,
} from "@gateway/plugin-engine";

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

export type StreamAliasedUsage = {
  usage: Usage | undefined;
  lastOutput: string | undefined;
  lastChatOutput: string | undefined;
  finalOutputUsage: boolean;
  latestFinalOutput: { source: "native" | "alias" | "both"; count: string } | undefined;
  inlineChatOutputUsage: boolean;
  finalInputUsage: boolean;
};

export function mergeStreamUsageAliases(
  previous: StreamAliasedUsage | undefined,
  event: Record<string, unknown>,
  rules: readonly UsageAliasRule[],
  frame: {
    outputUsageBoundary?: "replace" | "ignore";
    finalUsageFrame?: true;
    inlineChatUsageFrame?: true;
  },
  nativeFinalOutput: string | undefined,
  chatSample?: { nativeOutput: string | undefined },
): StreamAliasedUsage | undefined {
  const reported = mergeUsageWithAliases(undefined, event, rules);
  if (
    !reported &&
    !previous &&
    nativeFinalOutput === undefined &&
    chatSample?.nativeOutput === undefined
  )
    return undefined;
  const priorUsage = previous?.usage;
  const boundary = frame.outputUsageBoundary;
  if (boundary === "replace" && priorUsage) {
    delete priorUsage.output_tokens;
    delete priorUsage.reasoning_tokens;
  }
  const output = boundary === "ignore" ? undefined : reported?.output_tokens;
  if (
    reported?.input_tokens === "0" &&
    !hasPositivePromptCache({ ...priorUsage, ...reported }) &&
    !frame.finalUsageFrame &&
    !frame.inlineChatUsageFrame
  )
    delete reported.input_tokens;
  if (
    frame.finalUsageFrame &&
    priorUsage?.input_tokens === "0" &&
    !hasPositivePromptCache({ ...priorUsage, ...reported }) &&
    !previous?.finalInputUsage &&
    reported?.input_tokens === undefined
  )
    delete priorUsage.input_tokens;
  let lastChatOutput = previous?.lastChatOutput;
  if (chatSample) {
    const { nativeOutput } = chatSample;
    if (nativeOutput !== undefined && output !== undefined && nativeOutput !== output)
      throw new GatewayError(502, "usage_alias_conflict", "Provider Chat output counts disagree");
    const sample = nativeOutput ?? output;
    if (sample !== undefined) {
      if (lastChatOutput !== undefined && BigInt(sample) < BigInt(lastChatOutput))
        throw new GatewayError(
          502,
          "usage_alias_conflict",
          "Provider cumulative Chat output usage regressed",
        );
      lastChatOutput = sample;
    }
  }
  const lastOutput = previous?.lastOutput;
  if (output !== undefined && lastOutput !== undefined && BigInt(output) < BigInt(lastOutput))
    throw new GatewayError(
      502,
      "usage_alias_conflict",
      "Provider cumulative alias output usage regressed",
    );
  const aliasFinalOutput = frame.finalUsageFrame ? output : undefined;
  if (
    nativeFinalOutput !== undefined &&
    aliasFinalOutput !== undefined &&
    nativeFinalOutput !== aliasFinalOutput
  ) {
    throw new GatewayError(502, "usage_alias_conflict", "Provider final output counts disagree");
  }
  const count = nativeFinalOutput ?? aliasFinalOutput;
  const last = previous?.latestFinalOutput;
  let latestFinalOutput = boundary === undefined ? last : undefined;
  if (count !== undefined) {
    const source =
      nativeFinalOutput === undefined
        ? "alias"
        : aliasFinalOutput === undefined
          ? "native"
          : "both";
    if (
      last &&
      (source !== "native" || last.source !== "native") &&
      BigInt(count) < BigInt(last.count)
    ) {
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Provider cumulative final output regressed",
      );
    }
    latestFinalOutput = { source, count };
  }
  if (output !== undefined && priorUsage) delete priorUsage.output_tokens;
  const usage = mergeUsageSources(priorUsage, reported);
  if (boundary === "ignore" && usage) {
    delete usage.output_tokens;
    delete usage.reasoning_tokens;
  }
  return {
    usage,
    lastOutput: output ?? lastOutput,
    lastChatOutput,
    latestFinalOutput,
    finalOutputUsage: Boolean(
      (frame.finalUsageFrame && output !== undefined) ||
      (boundary === undefined && previous?.finalOutputUsage),
    ),
    inlineChatOutputUsage: Boolean(
      (frame.inlineChatUsageFrame && output !== undefined) ||
      (boundary === undefined && previous?.inlineChatOutputUsage),
    ),
    finalInputUsage: Boolean(
      previous?.finalInputUsage || (frame.finalUsageFrame && reported?.input_tokens !== undefined),
    ),
  };
}

export type PreparedUpstreamRequest = {
  url: URL;
  headers: Headers | Record<string, string>;
  headersValidated?: boolean;
  body: string | Uint8Array;
  estimatedInputTokens?: number;
  upstreamProtocol: Protocol | null;
  usageDialect: UsageDialect;
  streamFraming: ProviderStreamFraming;
  resolvedProvider: PinnedProvider;
  mergedOverrides: MergedProviderOverrides;
  droppedFields: string[];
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
