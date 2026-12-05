import { GatewayError, optionalObject } from "@gateway/contracts";
import { normalizedNumber, type Rational, type Operation } from "@gateway/kernel";
import { copyExact, numberLiteral, stringifyExact } from "@gateway/protocol";
import type { BillingAccountRoutingPreferences, ConfigSnapshot } from "@gateway/ledger";
import type { SmartRouter } from "@gateway/runtime";
import type { HydratedCandidate } from "../proxy-state.ts";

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function thinkingFieldsForOperation(
  body: Record<string, unknown>,
  operation: Operation,
): Record<string, unknown> {
  if (operation === "chat") {
    return body.reasoning_effort === undefined && body.thinking === undefined
      ? { reasoning_effort: "medium" }
      : {};
  }
  if (operation === "responses") {
    if (body.reasoning === undefined) return { reasoning: { effort: "medium" } };
    if (isPlainObject(body.reasoning) && body.reasoning.effort === undefined) {
      return { reasoning: copyExact(body.reasoning, { ...body.reasoning, effort: "medium" }) };
    }
    return {};
  }
  if (operation === "messages") {
    if (body.thinking !== undefined) return {};
    if (body.output_config === undefined) return { output_config: { effort: "medium" } };
    if (isPlainObject(body.output_config) && body.output_config.effort === undefined) {
      return {
        output_config: copyExact(body.output_config, { ...body.output_config, effort: "medium" }),
      };
    }
    return {};
  }
  if (operation === "gemini") {
    const hasCamel = body.generationConfig !== undefined;
    const hasSnake = body.generation_config !== undefined;
    if (hasCamel && hasSnake) return {};
    if (hasSnake) {
      if (!isPlainObject(body.generation_config)) return {};
      const gen = body.generation_config;
      if (gen.thinkingConfig !== undefined || gen.thinking_config !== undefined) return {};
      return {
        generation_config: copyExact(gen, {
          ...gen,
          thinking_config: { thinking_level: "MEDIUM" },
        }),
      };
    }
    if (hasCamel && !isPlainObject(body.generationConfig)) return {};
    const gen = isPlainObject(body.generationConfig) ? body.generationConfig : {};
    if (gen.thinkingConfig !== undefined || gen.thinking_config !== undefined) return {};
    const nextGen = { ...gen, thinkingConfig: { thinkingLevel: "MEDIUM" } };
    return {
      generationConfig: isPlainObject(body.generationConfig)
        ? copyExact(body.generationConfig, nextGen)
        : nextGen,
    };
  }
  return {};
}

export function bodyForModel(
  body: Record<string, unknown>,
  operation: Operation,
  model: ParsedModelRouting,
): Record<string, unknown> {
  const thinkingFields =
    model.enableThinking === true ? thinkingFieldsForOperation(body, operation) : {};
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
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : undefined;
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
  let list = [...candidates];
  for (const only of [
    prefs?.accountOnly,
    prefs?.only,
    prefs?.allowFallbacks === false ? prefs.order : undefined,
  ]) {
    if (only?.length)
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
  const penalty = (candidate: HydratedCandidate): number => {
    const health = healthByChannel?.get(candidate.channel_id);
    const latency = health?.ewma_latency_ms ?? 100;
    const tokensPerSecond = throughput(candidate);
    return (
      Number(
        prefs?.preferredMaxLatency !== undefined && latency > prefs.preferredMaxLatency * 1000,
      ) +
      Number(
        prefs?.preferredMinThroughput !== undefined &&
          tokensPerSecond > 0 &&
          tokensPerSecond < prefs.preferredMinThroughput,
      )
    );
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
      return (ha?.ewma_latency_ms ?? 100) - (hb?.ewma_latency_ms ?? 100);
    });
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.sort === "latency" && healthByChannel) {
    list.sort(
      (a, b) =>
        thresholdOrder(a, b) ||
        (healthByChannel.get(a.channel_id)?.ewma_latency_ms ?? 100) -
          (healthByChannel.get(b.channel_id)?.ewma_latency_ms ?? 100),
    );
    return list.map((cand, idx) => ({ ...cand, priority: 1_000_000 - idx }));
  }

  if (prefs?.preferredMaxLatency !== undefined || prefs?.preferredMinThroughput !== undefined) {
    const span =
      Math.max(...list.map((candidate) => candidate.priority)) -
      Math.min(...list.map((candidate) => candidate.priority)) +
      1;
    return list.map((candidate) => ({
      ...candidate,
      priority: candidate.priority - penalty(candidate) * span,
    }));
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
