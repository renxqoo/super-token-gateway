import { optionalObject } from "@gateway/contracts";
import type { ConfigSnapshot, PriceVersionRecord } from "@gateway/ledger";
import type { SmartRouter } from "@gateway/runtime";
import type { HydratedCandidate } from "../proxy-state.ts";

export type ProviderRoutingPreferences = {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  zdr?: true;
  sort?: "price" | "latency" | "throughput";
};

export type ParsedModelRouting = {
  modelName: string;
  suffixSort?: ProviderRoutingPreferences["sort"];
};

const OPENROUTER_EXTENSION_KEYS = ["models", "route", "provider", "transforms"] as const;
export function parseOpenRouterModelSuffix(
  rawModel: string,
  snap: ConfigSnapshot,
): ParsedModelRouting {
  if (snap.models.has(rawModel)) return { modelName: rawModel };
  if (rawModel.endsWith(":floor")) {
    const base = rawModel.slice(0, -":floor".length);
    if (base && snap.models.has(base)) return { modelName: base, suffixSort: "price" };
  }
  if (rawModel.endsWith(":nitro")) {
    const base = rawModel.slice(0, -":nitro".length);
    if (base && snap.models.has(base)) return { modelName: base, suffixSort: "throughput" };
  }
  return { modelName: rawModel };
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

function providerSort(value: unknown): ProviderRoutingPreferences["sort"] {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  return normalized === "price" || normalized === "latency" || normalized === "throughput"
    ? normalized
    : undefined;
}

export function parseProviderPreferences(
  clientBody: Record<string, unknown>,
  suffixSort?: ProviderRoutingPreferences["sort"],
): ProviderRoutingPreferences | undefined {
  const raw =
    clientBody.provider !== null &&
    typeof clientBody.provider === "object" &&
    !Array.isArray(clientBody.provider)
      ? optionalObject(clientBody.provider)
      : undefined;
  const order = raw ? stringList(raw.order) : undefined;
  const only = raw ? stringList(raw.only) : undefined;
  const ignore = raw ? stringList(raw.ignore) : undefined;
  const allowFallbacks =
    raw && typeof raw.allow_fallbacks === "boolean" ? raw.allow_fallbacks : undefined;
  const zdr = raw?.zdr === true;
  const sort = providerSort(raw?.sort) ?? suffixSort ?? providerSort(raw?.default_sort);
  if (!order && !only && !ignore && allowFallbacks === undefined && !zdr && !sort) return undefined;
  return {
    ...(order ? { order } : {}),
    ...(only ? { only } : {}),
    ...(ignore ? { ignore } : {}),
    ...(allowFallbacks !== undefined ? { allowFallbacks } : {}),
    ...(zdr ? { zdr } : {}),
    ...(sort ? { sort } : {}),
  };
}

export function extractFallbackModels(
  clientBody: Record<string, unknown>,
  primaryModel: string,
): string[] {
  const raw = stringList(clientBody.models);
  if (!raw) return [];
  const seen = new Set<string>([primaryModel]);
  const out: string[] = [];
  for (const entry of raw) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
    if (out.length >= 5) break;
  }
  return out;
}

export function extractStickyAffinityKey(
  billingAccountId: string,
  modelName: string,
  clientBody: Record<string, unknown>,
  headers: Headers,
): string | undefined {
  const promptCacheKey =
    typeof clientBody.prompt_cache_key === "string" && clientBody.prompt_cache_key.trim()
      ? clientBody.prompt_cache_key.trim()
      : undefined;
  const headerKey =
    headers.get("x-session-id")?.trim() ||
    headers.get("x-affinity-key")?.trim() ||
    headers.get("x-prompt-cache-key")?.trim() ||
    undefined;
  const key = promptCacheKey ?? headerKey;
  if (!key) return undefined;
  return `${billingAccountId}:${modelName}:${key.slice(0, 128)}`;
}

export function stripRoutingExtensionFields(
  clientBody: Record<string, unknown>,
): Record<string, unknown> {
  let hasAny = false;
  for (const key of OPENROUTER_EXTENSION_KEYS) {
    if (key in clientBody) {
      hasAny = true;
      break;
    }
  }
  if (!hasAny) return clientBody;
  const copy: Record<string, unknown> = { ...clientBody };
  for (const key of OPENROUTER_EXTENSION_KEYS) delete copy[key];
  return copy;
}

function matchesProviderToken(candidate: HydratedCandidate, token: string): boolean {
  const normalized = token.toLowerCase();
  return (
    candidate.channel.name.toLowerCase() === normalized ||
    candidate.channel.kind.toLowerCase() === normalized ||
    candidate.channel.id.toLowerCase() === normalized
  );
}

function priceScore(price: PriceVersionRecord): number {
  const rateValue = (dim: "input_tokens" | "output_tokens" | "requests"): number => {
    const rate = price.rates[dim];
    if (!rate) return 0;
    const denom = Number(rate.denominator);
    return denom > 0 ? Number(rate.numerator) / denom : 0;
  };
  return rateValue("input_tokens") + rateValue("output_tokens") * 3 + rateValue("requests");
}

export function applyRoutingExtensions(
  candidates: readonly HydratedCandidate[],
  prefs: ProviderRoutingPreferences | undefined,
  stickyChannelId: string | undefined,
  router: SmartRouter,
  throughputScore?: (channelId: string) => number | undefined,
): HydratedCandidate[] {
  let list = [...candidates];
  if (prefs?.only?.length) {
    const only = prefs.only;
    list = list.filter((cand) => only.some((token) => matchesProviderToken(cand, token)));
  }
  if (prefs?.ignore?.length) {
    const ignore = prefs.ignore;
    list = list.filter((cand) => !ignore.some((token) => matchesProviderToken(cand, token)));
  }
  if (prefs?.zdr) {
    list = list.filter((cand) => cand.channel.routing_policy.zdr === true);
  }
  const order = prefs?.order;
  if (order?.length) {
    const rank = (cand: HydratedCandidate) =>
      order.findIndex((token) => matchesProviderToken(cand, token));
    if (prefs?.allowFallbacks === false) list = list.filter((cand) => rank(cand) !== -1);
    if (list.length <= 1) return list;
    const position = (cand: HydratedCandidate) => {
      const index = rank(cand);
      return index === -1 ? order.length : index;
    };
    list.sort((a, b) => position(a) - position(b));
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }
  if (list.length <= 1) return list;

  if (prefs?.sort === "price") {
    list.sort((a, b) => priceScore(a.billingPrice) - priceScore(b.billingPrice));
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "latency") {
    const latencyByChannel = new Map(
      router.snapshot().map((item) => [item.channel_id, item.ewma_latency_ms]),
    );
    list.sort(
      (a, b) =>
        (latencyByChannel.get(a.channel_id) ?? 500) - (latencyByChannel.get(b.channel_id) ?? 500),
    );
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "throughput" && throughputScore) {
    const scores = new Map(list.map((cand) => [cand.channel_id, throughputScore(cand.channel_id)]));
    if (list.some((cand) => scores.get(cand.channel_id) !== undefined)) {
      list.sort((a, b) => (scores.get(b.channel_id) ?? -1) - (scores.get(a.channel_id) ?? -1));
      return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
    }
  }

  if (stickyChannelId) {
    const idx = list.findIndex((cand) => cand.channel_id === stickyChannelId);
    if (idx >= 0) {
      const topPriority = Math.max(...list.map((c) => c.priority));
      return list.map((cand) =>
        cand.channel_id === stickyChannelId ? { ...cand, priority: topPriority + 1 } : cand,
      );
    }
  }

  return list;
}
