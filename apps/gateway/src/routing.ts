import { copyExact, defaultReasoningFields } from "@gateway/ai";
import { optionalObject, type Operation } from "@gateway/ai/values";
import type { CompiledRatingPlan, CurrencyDecimalsMap } from "@gateway/kernel";
import type { RoutingStrategy } from "./config.ts";
import { rankRouteSupplierCostUsdAtoms } from "./pricing.ts";
import {
  getRouteMetadata,
  type CatalogChannel,
  type CatalogChannelKey,
  type CatalogModel,
  type CatalogModelRoute,
  type ChannelRuntimeOverride,
  type GatewaySnapshot,
  type OrgRoutingPreference,
} from "./snapshot.ts";

export function getActiveRuntimeOverride(
  channel: CatalogChannel,
  nowMs: number,
): ChannelRuntimeOverride | null {
  const override = channel.runtimeOverride;
  if (!override) return null;
  if (override.expiresAtMs !== null && override.expiresAtMs <= nowMs) return null;
  return override;
}

export function effectiveChannelWeight(channel: CatalogChannel, nowMs: number): number {
  const override = getActiveRuntimeOverride(channel, nowMs);
  if (override && override.weightOverride !== null) return override.weightOverride;
  return channel.weight;
}

export function effectiveChannelPriority(channel: CatalogChannel, nowMs: number): number {
  const override = getActiveRuntimeOverride(channel, nowMs);
  if (override && override.priorityOverride !== null) return override.priorityOverride;
  return channel.priority;
}

export type ProviderRoutingPreferences = {
  readonly order?: readonly string[] | undefined;
  readonly only?: readonly string[] | undefined;
  readonly accountOnly?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
  readonly sort?: RoutingStrategy | undefined;
  readonly zdr?: boolean | undefined;
  readonly dataCollection?: "allow" | "deny" | undefined;
  readonly allowFallbacks?: boolean | undefined;
};

export type ParsedRoutingRequest = {
  readonly primaryModel: string;
  readonly fallbackModels: readonly string[];
  readonly strategy: RoutingStrategy;
  readonly enableThinking: boolean;
  readonly providerPrefs: ProviderRoutingPreferences | undefined;
  readonly hasRequestProviderPrefs?: boolean | undefined;
};

export type DispatchCandidate = {
  readonly model: CatalogModel;
  readonly route: CatalogModelRoute;
  readonly channelKey: CatalogChannelKey;
};

type KeyHealthState = {
  cooldownUntilMs: number;
  consecutiveFailures: number;
  backoffLevel: number;
  lastErrorCode: string | null;
  source: "local" | "snapshot";
};

type ChannelMetricState = {
  ewmaTtftMs: number;
  ewmaTps: number;
  window: boolean[];
  windowCursor: number;
  samples: number;
};

export type ChannelMetricsView = {
  readonly ewmaTtftMs: number;
  readonly ewmaTps: number;
  readonly successRate: number;
  readonly samples: number;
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

const METRIC_WINDOW_SIZE = 32;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 300_000;
const BASE_ERROR_COOLDOWN_MS = 15_000;
const MAX_ERROR_COOLDOWN_MS = 120_000;
const AUTH_ERROR_COOLDOWN_MS = 300_000;

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

function normalizeSort(raw: unknown): RoutingStrategy | undefined {
  const source =
    typeof raw === "string"
      ? raw
      : raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>).by
        : undefined;
  if (typeof source !== "string") return undefined;
  const normalized = source.trim().toLowerCase();
  if (normalized === "price" || normalized === "cost") return "cost";
  if (normalized === "latency") return "latency";
  if (normalized === "throughput") return "throughput";
  if (normalized === "priority") return "priority";
  return undefined;
}

export function resolveModelSuffix(
  rawModel: string,
  modelsByPublicId: ReadonlyMap<string, CatalogModel>,
): { modelName: string; suffixStrategy?: RoutingStrategy | undefined; enableThinking?: boolean } {
  if (modelsByPublicId.has(rawModel)) return { modelName: rawModel };
  if (rawModel.endsWith(":nitro")) {
    const base = rawModel.slice(0, -":nitro".length);
    if (base && modelsByPublicId.has(base)) {
      return { modelName: base, suffixStrategy: "throughput" };
    }
  }
  if (rawModel.endsWith(":floor")) {
    const base = rawModel.slice(0, -":floor".length);
    if (base && modelsByPublicId.has(base)) {
      return { modelName: base, suffixStrategy: "cost" };
    }
  }
  if (rawModel.endsWith(":thinking")) {
    const base = rawModel.slice(0, -":thinking".length);
    if (base && modelsByPublicId.has(base)) {
      return { modelName: base, enableThinking: true };
    }
  }
  return { modelName: rawModel };
}

function mapAccountSort(
  raw: OrgRoutingPreference["defaultProviderSort"],
): RoutingStrategy | undefined {
  if (raw === "price") return "cost";
  if (raw === "latency") return "latency";
  if (raw === "throughput") return "throughput";
  return undefined;
}

function mergeUniqueIgnore(
  reqIgnore: readonly string[] | undefined,
  orgIgnore: readonly string[] | undefined,
): string[] | undefined {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [reqIgnore, orgIgnore]) {
    if (!list) continue;
    for (const item of list) {
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out.length > 0 ? out : undefined;
}

export function parseRoutingExtensions(
  rawModel: string,
  clientBody: Record<string, unknown>,
  modelsByPublicId: ReadonlyMap<string, CatalogModel>,
  defaultStrategy: RoutingStrategy = "priority",
  orgPrefs?: OrgRoutingPreference | undefined,
): ParsedRoutingRequest {
  const suffix = resolveModelSuffix(rawModel, modelsByPublicId);
  const rawProvider =
    clientBody.provider !== null &&
    typeof clientBody.provider === "object" &&
    !Array.isArray(clientBody.provider)
      ? optionalObject(clientBody.provider)
      : undefined;

  const order = rawProvider ? stringList(rawProvider.order) : undefined;
  const reqOnly = rawProvider ? stringList(rawProvider.only) : undefined;
  const reqIgnore = rawProvider ? stringList(rawProvider.ignore) : undefined;
  const reqSort = rawProvider ? normalizeSort(rawProvider.sort) : undefined;
  const reqZdr = rawProvider && typeof rawProvider.zdr === "boolean" ? rawProvider.zdr : undefined;
  const rawDataCollection =
    rawProvider && typeof rawProvider.data_collection === "string"
      ? rawProvider.data_collection.trim().toLowerCase()
      : undefined;
  const dataCollection =
    rawDataCollection === "allow" || rawDataCollection === "deny" ? rawDataCollection : undefined;
  const allowFallbacks =
    rawProvider && typeof rawProvider.allow_fallbacks === "boolean"
      ? rawProvider.allow_fallbacks
      : undefined;

  const hasRequestProviderPrefs = Boolean(
    order ||
    reqOnly ||
    reqIgnore ||
    reqSort ||
    reqZdr !== undefined ||
    dataCollection !== undefined ||
    allowFallbacks !== undefined,
  );

  const accountSort = orgPrefs ? mapAccountSort(orgPrefs.defaultProviderSort) : undefined;
  const mergedIgnore = mergeUniqueIgnore(reqIgnore, orgPrefs?.ignoredProviders);
  const orgAllowed =
    orgPrefs && orgPrefs.allowedProviders.length > 0 ? orgPrefs.allowedProviders : undefined;
  const effectiveOnly = reqOnly ?? orgAllowed;
  const accountOnly = reqOnly && orgAllowed ? orgAllowed : undefined;
  const effectiveZdr = orgPrefs?.zdrOnly === true ? true : reqZdr;

  const hasPrefs = Boolean(
    order ||
    effectiveOnly ||
    accountOnly ||
    mergedIgnore ||
    reqSort ||
    effectiveZdr !== undefined ||
    dataCollection !== undefined ||
    allowFallbacks !== undefined,
  );
  const providerPrefs: ProviderRoutingPreferences | undefined = hasPrefs
    ? {
        ...(order ? { order } : {}),
        ...(effectiveOnly ? { only: effectiveOnly } : {}),
        ...(accountOnly ? { accountOnly } : {}),
        ...(mergedIgnore ? { ignore: mergedIgnore } : {}),
        ...(reqSort ? { sort: reqSort } : {}),
        ...(effectiveZdr !== undefined ? { zdr: effectiveZdr } : {}),
        ...(dataCollection !== undefined ? { dataCollection } : {}),
        ...(allowFallbacks !== undefined ? { allowFallbacks } : {}),
      }
    : undefined;

  const rawModels = stringList(clientBody.models);
  const fallbackSource =
    rawModels ?? (orgPrefs?.fallbackModels.length ? orgPrefs.fallbackModels : undefined);
  const fallbackModels: string[] = [];
  if (fallbackSource && allowFallbacks !== false) {
    const seen = new Set<string>([rawModel, suffix.modelName]);
    for (const entry of fallbackSource) {
      const resolved = resolveModelSuffix(entry, modelsByPublicId).modelName;
      if (seen.has(entry) || seen.has(resolved)) continue;
      seen.add(entry);
      seen.add(resolved);
      fallbackModels.push(entry);
      if (fallbackModels.length >= 10) break;
    }
  }

  return {
    primaryModel: suffix.modelName,
    fallbackModels,
    strategy: reqSort ?? suffix.suffixStrategy ?? accountSort ?? defaultStrategy,
    enableThinking: suffix.enableThinking === true,
    providerPrefs,
    hasRequestProviderPrefs,
  };
}

export function stripRoutingExtensions(
  clientBody: Record<string, unknown>,
  operation: Operation,
  targetModel: string,
  enableThinking: boolean,
): Record<string, unknown> {
  let needsCopy = enableThinking;
  if (!needsCopy) {
    for (const key of OPENROUTER_EXTENSION_KEYS) {
      if (key in clientBody) {
        needsCopy = true;
        break;
      }
    }
  }
  const thinkingFields = enableThinking ? defaultReasoningFields(clientBody, operation) : {};
  if (!needsCopy && clientBody.model === targetModel) return clientBody;
  const copy: Record<string, unknown> = { ...clientBody, ...thinkingFields };
  for (const key of OPENROUTER_EXTENSION_KEYS) delete copy[key];
  if (operation !== "files" && operation !== "batches") {
    copy.model = targetModel;
  }
  return copyExact(clientBody, copy);
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function matchesProviderToken(route: CatalogModelRoute, token: string): boolean {
  const normalized = token.toLowerCase();
  const profile = getRouteMetadata(route);
  return (
    route.channel.name.toLowerCase() === normalized ||
    route.channel.id.toLowerCase() === normalized ||
    route.channel.providerPreset.toLowerCase() === normalized ||
    profile.tags.some((tag) => tag.toLowerCase() === normalized)
  );
}

export class GatewayRouter {
  private readonly keyHealth = new Map<string, KeyHealthState>();
  private readonly channelMetrics = new Map<string, ChannelMetricState>();
  private readonly keyCursors = new Map<string, number>();
  private readonly appliedResetMs = new Map<string, number>();
  private readonly now: () => number;

  constructor(options?: { now?: (() => number) | undefined }) {
    this.now = options?.now ?? (() => Date.now());
  }

  syncSnapshotCooldowns(snapshot: GatewaySnapshot): void {
    const nowMs = this.now();
    const activeKeyIds = new Set<string>();
    const activeChannelIds = new Set<string>();
    for (const channel of snapshot.channelsById.values()) {
      activeChannelIds.add(channel.id);
      const resetMs = channel.lastCircuitResetAtMs ?? 0;
      const prevResetMs = this.appliedResetMs.get(channel.id) ?? 0;
      const forceResetChannel = resetMs > 0 && resetMs > prevResetMs;
      if (forceResetChannel) {
        this.appliedResetMs.set(channel.id, resetMs);
      }
      for (const key of channel.keys) {
        activeKeyIds.add(key.id);
        const existing = this.keyHealth.get(key.id);
        if (key.cooldownUntilMs > nowMs) {
          if (!existing || existing.cooldownUntilMs < key.cooldownUntilMs) {
            this.keyHealth.set(key.id, {
              cooldownUntilMs: key.cooldownUntilMs,
              consecutiveFailures: Math.max(
                existing?.consecutiveFailures ?? 0,
                key.consecutiveFailures,
              ),
              backoffLevel: existing?.backoffLevel ?? 0,
              lastErrorCode: key.lastErrorCode,
              source: "snapshot",
            });
          }
        } else if (forceResetChannel || existing?.source === "snapshot") {
          this.keyHealth.delete(key.id);
        }
      }
    }
    for (const keyId of this.keyHealth.keys()) {
      if (!activeKeyIds.has(keyId)) this.keyHealth.delete(keyId);
    }
    for (const channelId of this.channelMetrics.keys()) {
      if (!activeChannelIds.has(channelId)) this.channelMetrics.delete(channelId);
    }
    for (const channelId of this.keyCursors.keys()) {
      if (!activeChannelIds.has(channelId)) this.keyCursors.delete(channelId);
    }
    for (const channelId of this.appliedResetMs.keys()) {
      if (!activeChannelIds.has(channelId)) this.appliedResetMs.delete(channelId);
    }
  }

  isKeyInCooldown(key: CatalogChannelKey, nowMs = this.now()): boolean {
    const state = this.keyHealth.get(key.id);
    const localUntil = state?.cooldownUntilMs ?? 0;
    const effectiveUntil = Math.max(localUntil, key.cooldownUntilMs);
    return effectiveUntil > nowMs;
  }

  getKeyCooldownUntilMs(keyId: string): number {
    return this.keyHealth.get(keyId)?.cooldownUntilMs ?? 0;
  }

  recordKeyRateLimit(keyId: string, retryAfterMs?: number): number {
    const nowMs = this.now();
    const state = this.keyHealth.get(keyId) ?? {
      cooldownUntilMs: 0,
      consecutiveFailures: 0,
      backoffLevel: 0,
      lastErrorCode: null,
      source: "local" as const,
    };
    const defaultDuration = Math.min(
      MAX_RATE_LIMIT_COOLDOWN_MS,
      DEFAULT_RATE_LIMIT_COOLDOWN_MS * 2 ** state.backoffLevel,
    );
    const durationMs =
      retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, Math.max(1_000, Math.trunc(retryAfterMs)))
        : defaultDuration;
    state.consecutiveFailures += 1;
    state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    state.cooldownUntilMs = nowMs + durationMs;
    state.lastErrorCode = "rate_limit_429";
    state.source = "local";
    this.keyHealth.set(keyId, state);
    return state.cooldownUntilMs;
  }

  recordKeyFailure(keyId: string, kind: "5xx" | "auth" | "network", errorCode: string): number {
    const nowMs = this.now();
    const state = this.keyHealth.get(keyId) ?? {
      cooldownUntilMs: 0,
      consecutiveFailures: 0,
      backoffLevel: 0,
      lastErrorCode: null,
      source: "local" as const,
    };
    state.consecutiveFailures += 1;
    state.lastErrorCode = errorCode;
    state.source = "local";
    if (kind === "auth") {
      state.cooldownUntilMs = nowMs + AUTH_ERROR_COOLDOWN_MS;
      state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    } else if (state.consecutiveFailures >= 2) {
      const durationMs = Math.min(
        MAX_ERROR_COOLDOWN_MS,
        BASE_ERROR_COOLDOWN_MS * 2 ** state.backoffLevel,
      );
      state.cooldownUntilMs = nowMs + durationMs;
      state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    }
    this.keyHealth.set(keyId, state);
    return state.cooldownUntilMs;
  }

  recordKeySuccess(keyId: string): void {
    this.keyHealth.delete(keyId);
  }

  recordChannelSuccess(channelId: string, ttftMs: number, outputTokens = 0, durationMs = 0): void {
    const state = this.getOrCreateMetrics(channelId);
    const safeTtft = Number.isFinite(ttftMs) && ttftMs > 0 ? ttftMs : 1;
    state.ewmaTtftMs = state.samples === 0 ? safeTtft : state.ewmaTtftMs * 0.75 + safeTtft * 0.25;
    if (outputTokens > 0 && durationMs > 0) {
      const tps = outputTokens / (durationMs / 1000);
      if (Number.isFinite(tps) && tps > 0) {
        state.ewmaTps = state.ewmaTps <= 0 ? tps : state.ewmaTps * 0.7 + tps * 0.3;
      }
    }
    this.pushChannelOutcome(state, true);
  }

  recordChannelFailure(channelId: string): void {
    const state = this.getOrCreateMetrics(channelId);
    this.pushChannelOutcome(state, false);
  }

  getChannelMetrics(channelId: string): ChannelMetricsView {
    const state = this.channelMetrics.get(channelId);
    if (!state || state.window.length === 0) {
      return { ewmaTtftMs: 250, ewmaTps: 0, successRate: 1, samples: 0 };
    }
    let ok = 0;
    for (let i = 0; i < state.window.length; i++) {
      if (state.window[i]) ok += 1;
    }
    return {
      ewmaTtftMs: state.ewmaTtftMs,
      ewmaTps: state.ewmaTps,
      successRate: ok / state.window.length,
      samples: state.samples,
    };
  }

  hasHealthyKey(channel: CatalogChannel, nowMs = this.now()): boolean {
    return channel.keys.some(
      (key) => key.enabled && key.weight > 0 && !this.isKeyInCooldown(key, nowMs),
    );
  }

  selectHealthyKeys(channel: CatalogChannel, nowMs = this.now()): CatalogChannelKey[] {
    const healthy = channel.keys.filter(
      (key) => key.enabled && key.weight > 0 && !this.isKeyInCooldown(key, nowMs),
    );
    if (healthy.length <= 1) return healthy;
    const sorted = [...healthy].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
    let totalWeight = 0;
    let step = 0;
    for (const key of sorted) {
      totalWeight += key.weight;
      step = step === 0 ? key.weight : gcd(step, key.weight);
    }
    const cursor = (this.keyCursors.get(channel.id) ?? 0) % totalWeight;
    this.keyCursors.set(channel.id, (cursor + step) % totalWeight);
    let acc = 0;
    let start = 0;
    for (let i = 0; i < sorted.length; i++) {
      acc += sorted[i]!.weight;
      if (cursor < acc) {
        start = i;
        break;
      }
    }
    return [...sorted.slice(start), ...sorted.slice(0, start)];
  }

  selectCandidatesForModel(input: {
    model: CatalogModel;
    routes: readonly CatalogModelRoute[];
    pricingPlan?: CompiledRatingPlan | undefined;
    currencyDecimals?: CurrencyDecimalsMap | undefined;
    operation?: Operation | undefined;
    strategy: RoutingStrategy;
    providerPrefs: ProviderRoutingPreferences | undefined;
    nowMs?: number | undefined;
  }): DispatchCandidate[] {
    const nowMs = input.nowMs ?? this.now();
    const { model, pricingPlan, currencyDecimals, strategy, providerPrefs } = input;
    const operation = input.operation ?? "chat";

    if (model.allowedOperations.length > 0 && !model.allowedOperations.includes(operation)) {
      return [];
    }

    let eligible = input.routes.filter((route) => {
      if (!route.enabled || !route.channel.enabled || route.weight <= 0) {
        return false;
      }
      if (route.operations.length > 0 && !route.operations.includes(operation)) {
        return false;
      }
      const runtimeOverride = getActiveRuntimeOverride(route.channel, nowMs);
      if (
        runtimeOverride &&
        (runtimeOverride.forcedStatus === "DISABLED" || runtimeOverride.forcedStatus === "DRAINING")
      ) {
        return false;
      }
      if (effectiveChannelWeight(route.channel, nowMs) <= 0) {
        return false;
      }
      const meta = getRouteMetadata(route);
      if (providerPrefs?.zdr === true && !meta.zdr) return false;
      if (
        providerPrefs?.dataCollection === "deny" &&
        !(meta.dataCollection === "deny" || (meta.zdr && meta.dataCollection !== "allow"))
      ) {
        return false;
      }
      if (providerPrefs?.only?.length) {
        if (!providerPrefs.only.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.accountOnly?.length) {
        if (!providerPrefs.accountOnly.some((token) => matchesProviderToken(route, token))) {
          return false;
        }
      }
      if (providerPrefs?.allowFallbacks === false && providerPrefs.order?.length) {
        if (!providerPrefs.order.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.ignore?.length) {
        if (providerPrefs.ignore.some((token) => matchesProviderToken(route, token))) return false;
      }
      return this.hasHealthyKey(route.channel, nowMs);
    });

    if (eligible.length === 0) return [];

    const orderTokens = providerPrefs?.order;
    const rankOrder = (route: CatalogModelRoute): number => {
      if (!orderTokens?.length) return 0;
      const idx = orderTokens.findIndex((token) => matchesProviderToken(route, token));
      return idx === -1 ? orderTokens.length : idx;
    };

    const supplierCostRank = (route: CatalogModelRoute): bigint => {
      if (!pricingPlan) return BigInt(route.channel.costMultiplierBps);
      const ranked = rankRouteSupplierCostUsdAtoms({
        plan: pricingPlan,
        modelPublicId: model.publicId,
        operation,
        channelId: route.channelId,
        costMultiplierBps: route.channel.costMultiplierBps,
        ratedAtMs: nowMs,
        currencyDecimals,
      });
      return ranked ?? BigInt(route.channel.costMultiplierBps);
    };

    if (eligible.length > 1) {
      eligible = [...eligible].sort((a, b) => {
        if (orderTokens?.length) {
          const orderDiff = rankOrder(a) - rankOrder(b);
          if (orderDiff !== 0) return orderDiff;
        }
        if (strategy === "cost") {
          const costA = supplierCostRank(a);
          const costB = supplierCostRank(b);
          if (costA !== costB) return costA < costB ? -1 : 1;
        } else if (strategy === "latency") {
          const latA = this.getChannelMetrics(a.channelId).ewmaTtftMs;
          const latB = this.getChannelMetrics(b.channelId).ewmaTtftMs;
          if (latA !== latB) return latA - latB;
        } else if (strategy === "throughput") {
          const tpsA = this.getChannelMetrics(a.channelId).ewmaTps;
          const tpsB = this.getChannelMetrics(b.channelId).ewmaTps;
          if (tpsA !== tpsB) return tpsB - tpsA;
        }
        const prioA = getActiveRuntimeOverride(a.channel, nowMs)?.priorityOverride ?? a.priority;
        const prioB = getActiveRuntimeOverride(b.channel, nowMs)?.priorityOverride ?? b.priority;
        const prioDiff =
          prioB - prioA ||
          effectiveChannelPriority(b.channel, nowMs) - effectiveChannelPriority(a.channel, nowMs);
        if (prioDiff !== 0) return prioDiff;
        const weightA =
          a.weight *
          effectiveChannelWeight(a.channel, nowMs) *
          this.getChannelMetrics(a.channelId).successRate;
        const weightB =
          b.weight *
          effectiveChannelWeight(b.channel, nowMs) *
          this.getChannelMetrics(b.channelId).successRate;
        if (weightA !== weightB) return weightB - weightA;
        return a.id.localeCompare(b.id);
      });
    }

    const expanded: DispatchCandidate[] = [];
    for (const route of eligible) {
      const keys = this.selectHealthyKeys(route.channel, nowMs);
      for (const channelKey of keys) {
        expanded.push({ model, route, channelKey });
      }
    }
    return expanded;
  }

  selectNominalPrimaryCandidate(input: {
    model: CatalogModel;
    routes: readonly CatalogModelRoute[];
    pricingPlan?: CompiledRatingPlan | undefined;
    currencyDecimals?: CurrencyDecimalsMap | undefined;
    operation?: Operation | undefined;
    strategy: RoutingStrategy;
    providerPrefs: ProviderRoutingPreferences | undefined;
    nowMs?: number | undefined;
  }): DispatchCandidate | null {
    const nowMs = input.nowMs ?? this.now();
    const { model, pricingPlan, currencyDecimals, strategy, providerPrefs } = input;
    const operation = input.operation ?? "chat";

    if (model.allowedOperations.length > 0 && !model.allowedOperations.includes(operation)) {
      return null;
    }

    const eligible = input.routes.filter((route) => {
      if (!route.enabled || !route.channel.enabled || route.weight <= 0) {
        return false;
      }
      if (route.operations.length > 0 && !route.operations.includes(operation)) {
        return false;
      }
      const runtimeOverride = getActiveRuntimeOverride(route.channel, nowMs);
      if (
        runtimeOverride &&
        (runtimeOverride.forcedStatus === "DISABLED" || runtimeOverride.forcedStatus === "DRAINING")
      ) {
        return false;
      }
      if (effectiveChannelWeight(route.channel, nowMs) <= 0) {
        return false;
      }
      const meta = getRouteMetadata(route);
      if (providerPrefs?.zdr === true && !meta.zdr) return false;
      if (
        providerPrefs?.dataCollection === "deny" &&
        !(meta.dataCollection === "deny" || (meta.zdr && meta.dataCollection !== "allow"))
      ) {
        return false;
      }
      if (providerPrefs?.only?.length) {
        if (!providerPrefs.only.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.accountOnly?.length) {
        if (!providerPrefs.accountOnly.some((token) => matchesProviderToken(route, token))) {
          return false;
        }
      }
      if (providerPrefs?.allowFallbacks === false && providerPrefs.order?.length) {
        if (!providerPrefs.order.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.ignore?.length) {
        if (providerPrefs.ignore.some((token) => matchesProviderToken(route, token))) return false;
      }
      return route.channel.keys.some((key) => key.enabled && key.weight > 0);
    });

    if (eligible.length === 0) return null;

    const orderTokens = providerPrefs?.order;
    const rankOrder = (route: CatalogModelRoute): number => {
      if (!orderTokens?.length) return 0;
      const idx = orderTokens.findIndex((token) => matchesProviderToken(route, token));
      return idx === -1 ? orderTokens.length : idx;
    };

    const supplierCostRank = (route: CatalogModelRoute): bigint => {
      if (!pricingPlan) return BigInt(route.channel.costMultiplierBps);
      const ranked = rankRouteSupplierCostUsdAtoms({
        plan: pricingPlan,
        modelPublicId: model.publicId,
        operation,
        channelId: route.channelId,
        costMultiplierBps: route.channel.costMultiplierBps,
        ratedAtMs: nowMs,
        currencyDecimals,
      });
      return ranked ?? BigInt(route.channel.costMultiplierBps);
    };

    const sorted = [...eligible].sort((a, b) => {
      if (orderTokens?.length) {
        const orderDiff = rankOrder(a) - rankOrder(b);
        if (orderDiff !== 0) return orderDiff;
      }
      if (strategy === "cost") {
        const costA = supplierCostRank(a);
        const costB = supplierCostRank(b);
        if (costA !== costB) return costA < costB ? -1 : 1;
      }
      const prioA = getActiveRuntimeOverride(a.channel, nowMs)?.priorityOverride ?? a.priority;
      const prioB = getActiveRuntimeOverride(b.channel, nowMs)?.priorityOverride ?? b.priority;
      const prioDiff =
        prioB - prioA ||
        effectiveChannelPriority(b.channel, nowMs) - effectiveChannelPriority(a.channel, nowMs);
      if (prioDiff !== 0) return prioDiff;
      const weightA = a.weight * effectiveChannelWeight(a.channel, nowMs);
      const weightB = b.weight * effectiveChannelWeight(b.channel, nowMs);
      if (weightA !== weightB) return weightB - weightA;
      return a.id.localeCompare(b.id);
    });

    const topRoute = sorted[0]!;
    const topKey = topRoute.channel.keys.find((key) => key.enabled && key.weight > 0);
    if (!topKey) return null;
    return { model, route: topRoute, channelKey: topKey };
  }

  private getOrCreateMetrics(channelId: string): ChannelMetricState {
    let state = this.channelMetrics.get(channelId);
    if (!state) {
      state = {
        ewmaTtftMs: 250,
        ewmaTps: 0,
        window: [],
        windowCursor: 0,
        samples: 0,
      };
      this.channelMetrics.set(channelId, state);
    }
    return state;
  }

  private pushChannelOutcome(state: ChannelMetricState, success: boolean): void {
    state.samples += 1;
    if (state.window.length < METRIC_WINDOW_SIZE) {
      state.window.push(success);
    } else {
      state.window[state.windowCursor] = success;
      state.windowCursor = (state.windowCursor + 1) % METRIC_WINDOW_SIZE;
    }
  }
}
