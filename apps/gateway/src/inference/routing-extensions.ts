import { optionalObject } from "@gateway/contracts";
import type { ConfigSnapshot, PriceVersionRecord } from "@gateway/ledger";
import type { SmartRouter } from "@gateway/runtime";
import { LruMap, type HydratedCandidate } from "../proxy-state.ts";

export type ProviderRoutingPreferences = {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  sort?: "price" | "latency" | "throughput";
};

export type ParsedModelRouting = {
  modelName: string;
  suffixSort?: "price" | "latency";
};

const OPENROUTER_EXTENSION_KEYS = ["models", "route", "provider", "transforms"] as const;
const STICKY_TTL_MS = 5 * 60_000;

export class StickyRouteCache {
  private readonly entries = new LruMap<string, { channelId: string; expiresAt: number }>(10_000);

  get(key: string, now = Date.now()): string | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= now) return undefined;
    return hit.channelId;
  }

  set(key: string, channelId: string, now = Date.now()): void {
    this.entries.set(key, { channelId, expiresAt: now + STICKY_TTL_MS });
  }
}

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
    if (base && snap.models.has(base)) return { modelName: base, suffixSort: "latency" };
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

export function parseProviderPreferences(
  clientBody: Record<string, unknown>,
  suffixSort?: "price" | "latency",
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
  const rawSort = raw && typeof raw.sort === "string" ? raw.sort.trim().toLowerCase() : undefined;
  const sort =
    rawSort === "price" || rawSort === "latency" || rawSort === "throughput" ? rawSort : suffixSort;
  if (!order && !only && !ignore && allowFallbacks === undefined && !sort) return undefined;
  return {
    ...(order ? { order } : {}),
    ...(only ? { only } : {}),
    ...(ignore ? { ignore } : {}),
    ...(allowFallbacks !== undefined ? { allowFallbacks } : {}),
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
  if (list.length <= 1) return list;

  const latencyByChannel =
    prefs?.sort === "latency" || prefs?.sort === "throughput"
      ? new Map(router.snapshot().map((item) => [item.channel_id, item.ewma_latency_ms]))
      : undefined;

  if (prefs?.order?.length) {
    const order = prefs.order;
    const rank = (cand: HydratedCandidate) => {
      const idx = order.findIndex((token) => matchesProviderToken(cand, token));
      return idx === -1 ? order.length : idx;
    };
    list.sort((a, b) => rank(a) - rank(b));
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "price") {
    list.sort((a, b) => priceScore(a.billingPrice) - priceScore(b.billingPrice));
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (latencyByChannel) {
    list.sort(
      (a, b) =>
        (latencyByChannel.get(a.channel_id) ?? 500) - (latencyByChannel.get(b.channel_id) ?? 500),
    );
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (stickyChannelId) {
    const idx = list.findIndex((cand) => cand.channel_id === stickyChannelId);
    if (idx > 0) {
      const topPriority = Math.max(...list.map((c) => c.priority));
      return list.map((cand) =>
        cand.channel_id === stickyChannelId ? { ...cand, priority: topPriority + 1 } : cand,
      );
    }
  }

  return list;
}
