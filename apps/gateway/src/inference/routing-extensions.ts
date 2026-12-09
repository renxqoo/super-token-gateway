import { GatewayError } from "@gateway/contracts";
import { optionalObject, normalizedNumber, type Operation } from "@gateway/ai/values";
import { hashStringHex16, type Rational } from "@gateway/kernel";
import {
  copyExact,
  defaultReasoningFields,
  extractConversationPrefixSignal,
  numberLiteral,
  stringifyExact,
} from "@gateway/ai";
import type { BillingAccountRoutingPreferences, ConfigSnapshot } from "@gateway/ledger";
import type { ChannelHealthSnapshot, SmartRouter } from "@gateway/runtime";
import type { HydratedCandidate } from "../proxy-state.ts";

export type StickyAffinityContext = {
  key: string;
  explicit: boolean;
  hasExplicitCacheControl: boolean;
  extendedCacheTtl: boolean;
  estimatedInputTokens: number;
};

export type PercentilePreference = {
  p50?: number | undefined;
  p75?: number | undefined;
  p90?: number | undefined;
  p99?: number | undefined;
};

export type ProviderRoutingPreferences = {
  order?: string[];
  only?: string[];
  accountOnly?: string[];
  ignore?: string[];
  allowFallbacks?: boolean;
  sort?: "price" | "latency" | "throughput";
  zdr?: boolean;
  dataCollection?: "allow" | "deny";
  quantizations?: string[];
  maxPrice?: Partial<Record<"prompt" | "completion" | "request" | "image", Rational>>;
  preferredMinThroughput?: PercentilePreference;
  preferredMaxLatency?: PercentilePreference;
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
  "context_window_fallbacks",
  "content_policy_fallbacks",
] as const;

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

export function preferencesForModel(
  explicit: ProviderRoutingPreferences | undefined,
  model: ParsedModelRouting,
  body: Record<string, unknown> = {},
): ProviderRoutingPreferences | undefined {
  if (explicit?.sort) return explicit;
  const sort = model.suffixSort ?? providerSort(optionalObject(body.provider).default_sort);
  return sort ? { ...explicit, sort } : explicit;
}

export function bodyForModel(
  body: Record<string, unknown>,
  operation: Operation,
  model: ParsedModelRouting,
): Record<string, unknown> {
  const thinkingFields =
    model.enableThinking === true ? defaultReasoningFields(body, operation) : {};
  return copyExact(body, {
    ...body,
    ...(operation !== "files" && operation !== "batches" ? { model: model.modelName } : {}),
    ...thinkingFields,
  });
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

function providerSort(value: unknown): ProviderRoutingPreferences["sort"] {
  const raw =
    typeof value === "string"
      ? value
      : value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>).by
        : undefined;
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : undefined;
  return normalized === "price" || normalized === "latency" || normalized === "throughput"
    ? normalized
    : undefined;
}

function finiteNonNeg(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return undefined;
}

const PERCENTILE_KEYS = ["p50", "p75", "p90", "p99"] as const;

function parsePercentilePreference(value: unknown): PercentilePreference | undefined {
  const scalar = finiteNonNeg(value);
  if (scalar !== undefined) return { p50: scalar };
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  let out: PercentilePreference | undefined;
  for (const key of PERCENTILE_KEYS) {
    const parsed = finiteNonNeg(obj[key]);
    if (parsed !== undefined) (out ??= {})[key] = parsed;
  }
  return out;
}

function parseMaximumPrice(raw: Record<string, unknown>, field: string): Rational | undefined {
  const value = raw[field];
  if (value === undefined) return undefined;
  const source =
    typeof value === "number"
      ? (numberLiteral(raw, field) ?? String(value))
      : typeof value === "string"
        ? value.trim()
        : "";
  try {
    const { digits, exponent, negative } = normalizedNumber(source);
    if (!negative && Math.abs(exponent) <= 400) {
      return {
        numerator: exponent > 0 ? digits + "0".repeat(exponent) : digits,
        denominator: exponent < 0 ? "1" + "0".repeat(-exponent) : "1",
      };
    }
  } catch {
    void 0;
  }
  throw new GatewayError(400, "invalid_request", `Invalid provider.max_price.${field}`);
}

export function parseProviderPreferences(
  clientBody: Record<string, unknown>,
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
  const sort = providerSort(raw?.sort);
  let maxPrice: ProviderRoutingPreferences["maxPrice"];
  if (raw?.max_price !== undefined) {
    if (!raw.max_price || typeof raw.max_price !== "object" || Array.isArray(raw.max_price)) {
      throw new GatewayError(400, "invalid_request", "provider.max_price must be an object");
    }
    const rawMaxPrice = optionalObject(raw.max_price);
    for (const field of ["prompt", "completion", "request", "image"] as const) {
      const limit = parseMaximumPrice(rawMaxPrice, field);
      if (limit) (maxPrice ??= {})[field] = limit;
    }
  }
  const preferredMinThroughput = raw
    ? parsePercentilePreference(raw.preferred_min_throughput)
    : undefined;
  const preferredMaxLatency = raw
    ? parsePercentilePreference(raw.preferred_max_latency)
    : undefined;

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
  const accountOnly = accountPrefs.allowed_providers?.length
    ? accountPrefs.allowed_providers
    : undefined;
  const mergedIgnore = [...(accountPrefs.ignored_providers ?? []), ...(requestPrefs?.ignore ?? [])];
  const ignore = mergedIgnore.length > 0 ? [...new Set(mergedIgnore)] : undefined;
  const zdr = accountPrefs.zdr_only || requestPrefs?.zdr;
  const sort = requestPrefs?.sort ?? accountSort;
  if (!requestPrefs && !accountOnly && !ignore && !zdr && !sort) return undefined;
  return {
    ...requestPrefs,
    ...(accountOnly ? { accountOnly } : {}),
    ...(ignore ? { ignore } : {}),
    ...(zdr !== undefined ? { zdr } : {}),
    ...(sort ? { sort } : {}),
  };
}

export function extractSemanticFallbackModels(
  field: "context_window_fallbacks" | "content_policy_fallbacks",
  clientBody: Record<string, unknown>,
  primaryModel: string,
  modelFallbacks?: readonly string[],
  accountMap?: Readonly<Record<string, readonly string[]>>,
): string[] {
  const fromRequest = stringList(clientBody[field]);
  const fromModel = modelFallbacks?.length ? modelFallbacks : undefined;
  const fromAccount = accountMap?.[primaryModel]?.length
    ? accountMap[primaryModel]
    : accountMap?.["*"]?.length
      ? accountMap["*"]
      : undefined;
  const raw = fromRequest ?? fromModel ?? fromAccount;
  if (!raw?.length) return [];
  const seen = new Set<string>([primaryModel]);
  const out: string[] = [];
  for (const entry of raw) {
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 10) break;
  }
  return out;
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

export function extractStickyAffinityContext(
  billingAccountId: string,
  modelName: string,
  operation: Operation,
  clientBody: Record<string, unknown>,
  headers: Headers,
  initialChars?: number,
): StickyAffinityContext | undefined {
  const signal = extractConversationPrefixSignal(operation, clientBody, initialChars);
  const metadata = optionalObject(clientBody.metadata);
  const explicitRaw =
    (typeof clientBody.session_id === "string" && clientBody.session_id.trim()) ||
    headers.get("x-session-id")?.trim() ||
    headers.get("x-session-affinity")?.trim() ||
    headers.get("x-affinity-key")?.trim() ||
    (typeof clientBody.prompt_cache_key === "string" && clientBody.prompt_cache_key.trim()) ||
    headers.get("x-prompt-cache-key")?.trim() ||
    headers.get("x-claude-code-session-id")?.trim() ||
    (typeof clientBody.user === "string" && clientBody.user.trim()) ||
    (typeof metadata.user_id === "string" && metadata.user_id.trim()) ||
    (signal.previousResponseId ? `resp:${signal.previousResponseId}` : undefined) ||
    undefined;

  const estimatedInputTokens =
    initialChars !== undefined && Number.isFinite(initialChars) && initialChars > 0
      ? Math.max(1, Math.ceil(initialChars / 4))
      : 0;

  if (explicitRaw) {
    return {
      key: `${billingAccountId}:${modelName}:${explicitRaw.slice(0, 128)}`,
      explicit: true,
      hasExplicitCacheControl: signal.hasExplicitCacheControl,
      extendedCacheTtl: signal.extendedCacheTtl,
      estimatedInputTokens,
    };
  }

  if (signal.fingerprintSource) {
    const fp = hashStringHex16(signal.fingerprintSource);
    return {
      key: `${billingAccountId}:${modelName}:fp:${fp}`,
      explicit: false,
      hasExplicitCacheControl: signal.hasExplicitCacheControl,
      extendedCacheTtl: signal.extendedCacheTtl,
      estimatedInputTokens,
    };
  }
  return undefined;
}

export function extractStickyAffinityKey(
  billingAccountId: string,
  modelName: string,
  clientBody: Record<string, unknown>,
  headers: Headers,
  operation: Operation = "chat",
  initialChars?: number,
): string | undefined {
  return extractStickyAffinityContext(
    billingAccountId,
    modelName,
    operation,
    clientBody,
    headers,
    initialChars,
  )?.key;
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

function startsUserTurn(raw: unknown): boolean {
  const { role, content } = optionalObject(raw);
  return (
    role === "user" &&
    (!Array.isArray(content) ||
      !content.some((part) => optionalObject(part).type === "tool_result"))
  );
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
  const messages = clientBody.messages;
  if (stringifyExact(messages).length <= maxTotalChars) return clientBody;

  let firstUser = 0;
  while (firstUser < messages.length) {
    const role = optionalObject(messages[firstUser]).role;
    if (role !== "system" && role !== "developer") break;
    firstUser++;
  }
  if (!startsUserTurn(messages[firstUser])) return clientBody;
  const prefix = messages.slice(0, firstUser + 1);
  let used = stringifyExact(prefix).length;
  let suffixStart: number | undefined;
  for (let i = messages.length - 1; i > firstUser; i--) {
    used += stringifyExact(messages[i]).length + 1;
    if (used > maxTotalChars && suffixStart !== undefined) break;
    if (startsUserTurn(messages[i])) suffixStart = i;
  }
  if (suffixStart === undefined || suffixStart === prefix.length) return clientBody;
  return copyExact(clientBody, {
    ...clientBody,
    messages: [...prefix, ...messages.slice(suffixStart)],
  });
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
  return copyExact(clientBody, copy);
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

export function filterCandidatesByPreferences(
  candidates: readonly HydratedCandidate[],
  prefs: ProviderRoutingPreferences | undefined,
): HydratedCandidate[] {
  let list = [...candidates];
  if (!prefs) return list;
  for (const only of [
    prefs.accountOnly,
    prefs.only,
    prefs.allowFallbacks === false ? prefs.order : undefined,
  ]) {
    if (only?.length)
      list = list.filter((cand) => only.some((token) => matchesProviderToken(cand, token)));
  }
  if (prefs.ignore?.length) {
    const ignore = prefs.ignore;
    list = list.filter((cand) => !ignore.some((token) => matchesProviderToken(cand, token)));
  }
  if (prefs.zdr === true) {
    list = list.filter((cand) => cand.channel.routing_policy?.zdr === true);
  }
  if (prefs.dataCollection === "deny") {
    list = list.filter(
      (cand) =>
        cand.channel.routing_policy?.zdr === true ||
        cand.channel.routing_policy?.data_collection === "deny",
    );
  }
  if (prefs.quantizations?.length) {
    const allowedQ = new Set(prefs.quantizations.map((q) => q.toLowerCase()));
    list = list.filter((cand) => {
      const q = cand.channel.routing_policy?.quantization;
      return typeof q === "string" && allowedQ.has(q.toLowerCase());
    });
  }
  return list;
}

export function applyRoutingExtensions(
  candidates: readonly HydratedCandidate[],
  prefs: ProviderRoutingPreferences | undefined,
  stickyChannelId: string | undefined,
  router: SmartRouter,
  scores: {
    price?: (candidate: HydratedCandidate) => bigint | undefined;
    throughput?: (channelId: string) => number | undefined;
  } = {},
): HydratedCandidate[] {
  const list = filterCandidatesByPreferences(candidates, prefs);
  if (list.length <= 1) return list;

  const healthByChannel =
    prefs?.sort === "latency" ||
    prefs?.sort === "throughput" ||
    prefs?.preferredMinThroughput !== undefined ||
    prefs?.preferredMaxLatency !== undefined
      ? new Map(router.snapshot().map((item) => [item.channel_id, item]))
      : undefined;

  const measuredThroughput = new Map(
    scores.throughput
      ? list.map((candidate) => [candidate.channel_id, scores.throughput?.(candidate.channel_id)])
      : [],
  );
  const throughput = (candidate: HydratedCandidate) =>
    measuredThroughput.get(candidate.channel_id) ??
    healthByChannel?.get(candidate.channel_id)?.ewma_tokens_per_sec ??
    0;
  const latencyScore = (health: ChannelHealthSnapshot | undefined): number => {
    if (!health) return 100;
    if (
      health.latency_p50_ms !== null &&
      health.latency_p95_ms !== null &&
      health.latency_p95_ms > health.latency_p50_ms * 2
    ) {
      return Math.max(
        health.ewma_latency_ms,
        0.5 * health.latency_p50_ms + 0.5 * health.latency_p95_ms,
      );
    }
    return health.ewma_latency_ms;
  };
  const latencyAt = (
    health: ChannelHealthSnapshot | undefined,
    pct: (typeof PERCENTILE_KEYS)[number],
  ): number => {
    const fallback = health?.ewma_latency_ms ?? 100;
    if (!health) return fallback;
    switch (pct) {
      case "p50":
        return health.latency_p50_ms ?? fallback;
      case "p75":
        return health.latency_p75_ms ?? fallback;
      case "p90":
        return health.latency_p90_ms ?? fallback;
      case "p99":
        return health.latency_p99_ms ?? fallback;
    }
  };
  const throughputAt = (
    candidate: HydratedCandidate,
    health: ChannelHealthSnapshot | undefined,
    pct: (typeof PERCENTILE_KEYS)[number],
  ): number => {
    const fallback = throughput(candidate);
    if (!health) return fallback;
    switch (pct) {
      case "p50":
        return health.tps_p50 ?? fallback;
      case "p75":
        return health.tps_p75 ?? fallback;
      case "p90":
        return health.tps_p90 ?? fallback;
      case "p99":
        return health.tps_p99 ?? fallback;
    }
  };
  const penalty = (candidate: HydratedCandidate): number => {
    const health = healthByChannel?.get(candidate.channel_id);
    let score = 0;
    if (prefs?.preferredMaxLatency) {
      for (const pct of PERCENTILE_KEYS) {
        const limitSec = prefs.preferredMaxLatency[pct];
        if (limitSec !== undefined && latencyAt(health, pct) > limitSec * 1000) score++;
      }
    }
    if (prefs?.preferredMinThroughput) {
      for (const pct of PERCENTILE_KEYS) {
        const minTps = prefs.preferredMinThroughput[pct];
        if (minTps === undefined) continue;
        const observed = throughputAt(candidate, health, pct);
        if (observed > 0 && observed < minTps) score++;
      }
    }
    return score;
  };
  const thresholdOrder = (a: HydratedCandidate, b: HydratedCandidate) => penalty(a) - penalty(b);
  if (prefs?.order?.length) {
    const order = prefs.order;
    const rank = (cand: HydratedCandidate) => {
      const idx = order.findIndex((token) => matchesProviderToken(cand, token));
      return idx === -1 ? order.length : idx;
    };
    list.sort((a, b) => thresholdOrder(a, b) || rank(a) - rank(b));
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }
  if (prefs?.sort === "price") {
    const prices = new Map(list.map((candidate) => [candidate.id, scores.price?.(candidate)]));
    list.sort((a, b) => {
      const left = prices.get(a.id);
      const right = prices.get(b.id);
      if (left === undefined || right === undefined)
        return Number(left === undefined) - Number(right === undefined) || thresholdOrder(a, b);
      return thresholdOrder(a, b) || (left === right ? 0 : left < right ? -1 : 1);
    });
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "throughput" && healthByChannel) {
    list.sort((a, b) => {
      const ha = healthByChannel.get(a.channel_id);
      const hb = healthByChannel.get(b.channel_id);
      const tpsA = throughput(a);
      const tpsB = throughput(b);
      const order = thresholdOrder(a, b);
      if (order !== 0) return order;
      if (tpsA !== tpsB && (tpsA > 0 || tpsB > 0)) return tpsB - tpsA;
      return latencyScore(ha) - latencyScore(hb);
    });
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "latency" && healthByChannel) {
    list.sort(
      (a, b) =>
        thresholdOrder(a, b) ||
        latencyScore(healthByChannel.get(a.channel_id)) -
          latencyScore(healthByChannel.get(b.channel_id)),
    );
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  let ordered = list;
  if (stickyChannelId) {
    const idx = ordered.findIndex((cand) => cand.channel_id === stickyChannelId);
    if (idx >= 0) {
      const topPriority = Math.max(...ordered.map((c) => c.priority));
      ordered = ordered.map((cand) =>
        cand.channel_id === stickyChannelId ? { ...cand, priority: topPriority + 1 } : cand,
      );
    }
  }

  if (prefs?.preferredMaxLatency !== undefined || prefs?.preferredMinThroughput !== undefined) {
    const span =
      Math.max(...ordered.map((candidate) => candidate.priority)) -
      Math.min(...ordered.map((candidate) => candidate.priority)) +
      1;
    return ordered.map((candidate) => ({
      ...candidate,
      priority: candidate.priority - penalty(candidate) * span,
    }));
  }

  return ordered;
}
