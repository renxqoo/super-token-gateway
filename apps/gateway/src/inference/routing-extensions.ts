import { optionalObject } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import type {
  BillingAccountRoutingPreferences,
  ConfigSnapshot,
  PriceVersionRecord,
} from "@gateway/ledger";
import type { SmartRouter } from "@gateway/runtime";
import { LruMap, type HydratedCandidate } from "../proxy-state.ts";

export type ProviderRoutingPreferences = {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  sort?: "price" | "latency" | "throughput";
  zdr?: boolean;
  dataCollection?: "allow" | "deny";
  quantizations?: string[];
  maxPrice?: { prompt?: number; completion?: number; request?: number };
  preferredMinThroughput?: number;
  preferredMaxLatency?: number;
};

export type ParsedModelRouting = {
  modelName: string;
  suffixSort?: "price" | "latency" | "throughput";
  enableThinking?: boolean;
};

const OPENROUTER_EXTENSION_KEYS = [
  "models",
  "route",
  "provider",
  "transforms",
  "usage",
  "session_id",
  "cache",
  "tags",
  "plugins",
] as const;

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
    if (base && snap.models.has(base)) return { modelName: base, suffixSort: "throughput" };
  }
  if (rawModel.endsWith(":thinking")) {
    const base = rawModel.slice(0, -":thinking".length);
    if (base && snap.models.has(base)) return { modelName: base, enableThinking: true };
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

function finiteNonNeg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

export function parseProviderPreferences(
  clientBody: Record<string, unknown>,
  suffixSort?: "price" | "latency" | "throughput",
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
  const quantizations = raw ? stringList(raw.quantizations) : undefined;
  const allowFallbacks =
    raw && typeof raw.allow_fallbacks === "boolean" ? raw.allow_fallbacks : undefined;
  const zdr = raw && typeof raw.zdr === "boolean" ? raw.zdr : undefined;
  const rawDataCollection =
    raw && typeof raw.data_collection === "string"
      ? raw.data_collection.trim().toLowerCase()
      : undefined;
  const dataCollection =
    rawDataCollection === "allow" || rawDataCollection === "deny" ? rawDataCollection : undefined;
  const rawSort = raw && typeof raw.sort === "string" ? raw.sort.trim().toLowerCase() : undefined;
  const sort =
    rawSort === "price" || rawSort === "latency" || rawSort === "throughput" ? rawSort : suffixSort;
  const rawMaxPrice =
    raw && raw.max_price && typeof raw.max_price === "object" && !Array.isArray(raw.max_price)
      ? optionalObject(raw.max_price)
      : undefined;
  const maxPrompt = rawMaxPrice ? finiteNonNeg(rawMaxPrice.prompt) : undefined;
  const maxCompletion = rawMaxPrice ? finiteNonNeg(rawMaxPrice.completion) : undefined;
  const maxRequest = rawMaxPrice ? finiteNonNeg(rawMaxPrice.request) : undefined;
  const maxPrice =
    maxPrompt !== undefined || maxCompletion !== undefined || maxRequest !== undefined
      ? {
          ...(maxPrompt !== undefined ? { prompt: maxPrompt } : {}),
          ...(maxCompletion !== undefined ? { completion: maxCompletion } : {}),
          ...(maxRequest !== undefined ? { request: maxRequest } : {}),
        }
      : undefined;
  const preferredMinThroughput = raw ? finiteNonNeg(raw.preferred_min_throughput) : undefined;
  const preferredMaxLatency = raw ? finiteNonNeg(raw.preferred_max_latency) : undefined;

  if (
    !order &&
    !only &&
    !ignore &&
    !quantizations &&
    allowFallbacks === undefined &&
    zdr === undefined &&
    !dataCollection &&
    !sort &&
    !maxPrice &&
    preferredMinThroughput === undefined &&
    preferredMaxLatency === undefined
  ) {
    return undefined;
  }
  return {
    ...(order ? { order } : {}),
    ...(only ? { only } : {}),
    ...(ignore ? { ignore } : {}),
    ...(quantizations ? { quantizations } : {}),
    ...(allowFallbacks !== undefined ? { allowFallbacks } : {}),
    ...(zdr !== undefined ? { zdr } : {}),
    ...(dataCollection ? { dataCollection } : {}),
    ...(sort ? { sort } : {}),
    ...(maxPrice ? { maxPrice } : {}),
    ...(preferredMinThroughput !== undefined ? { preferredMinThroughput } : {}),
    ...(preferredMaxLatency !== undefined ? { preferredMaxLatency } : {}),
  };
}

export function mergeAccountRoutingPreferences(
  requestPrefs: ProviderRoutingPreferences | undefined,
  accountPrefs: BillingAccountRoutingPreferences | undefined,
): ProviderRoutingPreferences | undefined {
  if (!accountPrefs) return requestPrefs;
  const accountSort =
    accountPrefs.default_provider_sort && accountPrefs.default_provider_sort !== "default"
      ? accountPrefs.default_provider_sort
      : undefined;
  const only =
    requestPrefs?.only ??
    (accountPrefs.allowed_providers?.length ? accountPrefs.allowed_providers : undefined);
  const mergedIgnore = [...(accountPrefs.ignored_providers ?? []), ...(requestPrefs?.ignore ?? [])];
  const ignore = mergedIgnore.length > 0 ? [...new Set(mergedIgnore)] : undefined;
  const zdr = requestPrefs?.zdr ?? (accountPrefs.zdr_only ? true : undefined);
  const sort = requestPrefs?.sort ?? accountSort;
  if (!requestPrefs && !only && !ignore && !zdr && !sort) return undefined;
  return {
    ...requestPrefs,
    ...(only ? { only } : {}),
    ...(ignore ? { ignore } : {}),
    ...(zdr !== undefined ? { zdr } : {}),
    ...(sort ? { sort } : {}),
  };
}

export function extractFallbackModels(
  clientBody: Record<string, unknown>,
  primaryModel: string,
  accountFallbacks?: readonly string[],
): string[] {
  const raw =
    stringList(clientBody.models) ?? (accountFallbacks?.length ? [...accountFallbacks] : undefined);
  if (!raw) return [];
  const seen = new Set<string>([primaryModel]);
  const out: string[] = [];
  for (const entry of raw) {
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
    if (out.length >= 10) break;
  }
  return out;
}

export function extractStickyAffinityKey(
  billingAccountId: string,
  modelName: string,
  clientBody: Record<string, unknown>,
  headers: Headers,
): string | undefined {
  const metadata = optionalObject(clientBody.metadata);
  const bodyKey =
    (typeof clientBody.prompt_cache_key === "string" && clientBody.prompt_cache_key.trim()) ||
    (typeof clientBody.session_id === "string" && clientBody.session_id.trim()) ||
    (typeof clientBody.user === "string" && clientBody.user.trim()) ||
    (typeof metadata.user_id === "string" && metadata.user_id.trim()) ||
    undefined;
  const headerKey =
    headers.get("x-session-id")?.trim() ||
    headers.get("x-affinity-key")?.trim() ||
    headers.get("x-prompt-cache-key")?.trim() ||
    undefined;
  const key = bodyKey || headerKey;
  if (!key) return undefined;
  return `${billingAccountId}:${modelName}:${key.slice(0, 128)}`;
}

export function extractRequestTags(
  clientBody: Record<string, unknown>,
  headers: Headers,
  keyTags?: readonly string[],
): string[] {
  const set = new Set<string>();
  for (const tag of keyTags ?? []) {
    if (tag.trim()) set.add(tag.trim().slice(0, 64));
  }
  for (const tag of stringList(clientBody.tags) ?? []) {
    set.add(tag.slice(0, 64));
  }
  const metadata = optionalObject(clientBody.metadata);
  for (const tag of stringList(metadata.tags) ?? []) {
    set.add(tag.slice(0, 64));
  }
  const headerRaw = headers.get("x-tags") ?? headers.get("x-litellm-tags") ?? "";
  for (const part of headerRaw.split(",")) {
    const trimmed = part.trim();
    if (trimmed) set.add(trimmed.slice(0, 64));
  }
  return [...set].slice(0, 20);
}

export function parseUsageIncludeFlag(clientBody: Record<string, unknown>): boolean {
  const usage = optionalObject(clientBody.usage);
  return usage.include === true;
}

export function parseCacheDirective(
  clientBody: Record<string, unknown>,
  headers: Headers,
): { enabled: boolean; noCache: boolean; ttlMs: number } {
  const cacheControl = (headers.get("cache-control") ?? "").toLowerCase();
  const rawCache = optionalObject(clientBody.cache);
  const noCache =
    cacheControl.includes("no-cache") ||
    cacheControl.includes("no-store") ||
    rawCache["no-cache"] === true ||
    rawCache.no_cache === true;
  const enabled = !noCache && rawCache.enabled === true;
  const ttlSec = finiteNonNeg(rawCache.ttl_seconds ?? rawCache.ttl);
  const ttlMs = ttlSec !== undefined ? Math.min(3_600_000, Math.max(5_000, ttlSec * 1000)) : 60_000;
  return { enabled, noCache, ttlMs };
}

export function applyMiddleOutTransform(
  operation: Operation,
  clientBody: Record<string, unknown>,
  maxTotalChars = 160_000,
): Record<string, unknown> {
  const transforms = stringList(clientBody.transforms);
  if (!transforms?.includes("middle-out")) return clientBody;
  if (operation !== "chat" && operation !== "messages") return clientBody;
  if (!Array.isArray(clientBody.messages) || clientBody.messages.length <= 4) return clientBody;
  const serialized = JSON.stringify(clientBody.messages);
  if (serialized.length <= maxTotalChars) return clientBody;
  const msgs = clientBody.messages;
  const prefix: unknown[] = [];
  let start = 0;
  while (start < msgs.length) {
    const role = optionalObject(msgs[start]).role;
    if (role === "system" || role === "developer") {
      prefix.push(msgs[start]);
      start++;
    } else {
      break;
    }
  }
  if (start < msgs.length) {
    prefix.push(msgs[start]);
    start++;
  }
  const suffix: unknown[] = [];
  let used = JSON.stringify(prefix).length;
  for (let i = msgs.length - 1; i >= start; i--) {
    const len = JSON.stringify(msgs[i]).length;
    if (used + len > maxTotalChars && suffix.length >= 2) break;
    suffix.unshift(msgs[i]);
    used += len;
  }
  if (prefix.length + suffix.length >= msgs.length) return clientBody;
  return { ...clientBody, messages: [...prefix, ...suffix] };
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
  const policyTags = Array.isArray(candidate.channel.routing_policy?.tags)
    ? (candidate.channel.routing_policy.tags as unknown[]).filter(
        (t): t is string => typeof t === "string",
      )
    : [];
  return (
    candidate.channel.name.toLowerCase() === normalized ||
    candidate.channel.kind.toLowerCase() === normalized ||
    candidate.channel.id.toLowerCase() === normalized ||
    policyTags.some((t) => t.toLowerCase() === normalized)
  );
}

function ratePerMillionDecimal(
  price: PriceVersionRecord,
  dim: "input_tokens" | "output_tokens" | "requests",
): number {
  const rate = price.rates[dim];
  if (!rate) return 0;
  const denom = Number(rate.denominator);
  if (!(denom > 0)) return 0;
  const atomsPerUnit = Number(rate.numerator) / denom;
  const decimals = atomsPerUnit / 1e18;
  return dim === "requests" ? decimals : decimals * 1_000_000;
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
  if (prefs?.zdr === true) {
    list = list.filter((cand) => cand.channel.routing_policy?.zdr === true);
  }
  if (prefs?.dataCollection === "deny") {
    list = list.filter(
      (cand) =>
        cand.channel.routing_policy?.zdr === true ||
        cand.channel.routing_policy?.data_collection === "deny",
    );
  }
  if (prefs?.quantizations?.length) {
    const allowedQ = new Set(prefs.quantizations.map((q) => q.toLowerCase()));
    list = list.filter((cand) => {
      const q = cand.channel.routing_policy?.quantization;
      return typeof q === "string" && allowedQ.has(q.toLowerCase());
    });
  }
  if (prefs?.maxPrice) {
    const mp = prefs.maxPrice;
    list = list.filter((cand) => {
      if (
        mp.prompt !== undefined &&
        ratePerMillionDecimal(cand.billingPrice, "input_tokens") > mp.prompt
      ) {
        return false;
      }
      if (
        mp.completion !== undefined &&
        ratePerMillionDecimal(cand.billingPrice, "output_tokens") > mp.completion
      ) {
        return false;
      }
      if (
        mp.request !== undefined &&
        ratePerMillionDecimal(cand.billingPrice, "requests") > mp.request
      ) {
        return false;
      }
      return true;
    });
  }
  if (list.length <= 1) return list;

  const healthByChannel =
    prefs?.sort === "latency" ||
    prefs?.sort === "throughput" ||
    prefs?.preferredMinThroughput !== undefined ||
    prefs?.preferredMaxLatency !== undefined
      ? new Map(router.snapshot().map((item) => [item.channel_id, item]))
      : undefined;

  if (prefs?.preferredMaxLatency !== undefined && healthByChannel) {
    const maxLatMs = prefs.preferredMaxLatency * 1000;
    const fast = list.filter(
      (c) => (healthByChannel.get(c.channel_id)?.ewma_latency_ms ?? 100) <= maxLatMs,
    );
    if (fast.length > 0) list = fast;
  }
  if (prefs?.preferredMinThroughput !== undefined && healthByChannel) {
    const minTps = prefs.preferredMinThroughput;
    const highTps = list.filter((c) => {
      const tps = healthByChannel.get(c.channel_id)?.ewma_tokens_per_sec ?? 0;
      return tps === 0 || tps >= minTps;
    });
    if (highTps.length > 0) list = highTps;
  }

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

  if (prefs?.sort === "throughput" && healthByChannel) {
    list.sort((a, b) => {
      const ha = healthByChannel.get(a.channel_id);
      const hb = healthByChannel.get(b.channel_id);
      const tpsA = ha?.ewma_tokens_per_sec ?? 0;
      const tpsB = hb?.ewma_tokens_per_sec ?? 0;
      if (tpsA !== tpsB && (tpsA > 0 || tpsB > 0)) return tpsB - tpsA;
      return (ha?.ewma_latency_ms ?? 100) - (hb?.ewma_latency_ms ?? 100);
    });
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "latency" && healthByChannel) {
    list.sort(
      (a, b) =>
        (healthByChannel.get(a.channel_id)?.ewma_latency_ms ?? 100) -
        (healthByChannel.get(b.channel_id)?.ewma_latency_ms ?? 100),
    );
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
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
