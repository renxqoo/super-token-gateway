import { copyExact, defaultReasoningFields } from "@gateway/ai";
import { optionalObject, type Operation } from "@gateway/ai/values";
import type { RoutingStrategy } from "./config.ts";
import { getSupplierRateBundle, type CatalogPricingRecord } from "./pricing.ts";
import {
  getRouteProfile,
  type CatalogChannel,
  type CatalogChannelKey,
  type CatalogModel,
  type CatalogModelRoute,
  type GatewaySnapshot,
} from "./snapshot.ts";

export type ProviderRoutingPreferences = {
  readonly order?: readonly string[] | undefined;
  readonly only?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
  readonly sort?: RoutingStrategy | undefined;
  readonly zdr?: boolean | undefined;
  readonly allowFallbacks?: boolean | undefined;
};

export type ParsedRoutingRequest = {
  readonly primaryModel: string;
  readonly fallbackModels: readonly string[];
  readonly strategy: RoutingStrategy;
  readonly enableThinking: boolean;
  readonly providerPrefs: ProviderRoutingPreferences | undefined;
};

export type DispatchCandidate = {
  readonly model: CatalogModel;
  readonly route: CatalogModelRoute;
  readonly channelKey: CatalogChannelKey;
  readonly pricing: CatalogPricingRecord | undefined;
};

type KeyHealthState = {
  cooldownUntilMs: number;
  consecutiveFailures: number;
  backoffLevel: number;
  lastErrorCode: string | null;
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

export function parseRoutingExtensions(
  rawModel: string,
  clientBody: Record<string, unknown>,
  modelsByPublicId: ReadonlyMap<string, CatalogModel>,
  defaultStrategy: RoutingStrategy = "priority",
): ParsedRoutingRequest {
  const suffix = resolveModelSuffix(rawModel, modelsByPublicId);
  const rawProvider =
    clientBody.provider !== null &&
    typeof clientBody.provider === "object" &&
    !Array.isArray(clientBody.provider)
      ? optionalObject(clientBody.provider)
      : undefined;

  const order = rawProvider ? stringList(rawProvider.order) : undefined;
  const only = rawProvider ? stringList(rawProvider.only) : undefined;
  const ignore = rawProvider ? stringList(rawProvider.ignore) : undefined;
  const sort = rawProvider ? normalizeSort(rawProvider.sort) : undefined;
  const zdr = rawProvider && typeof rawProvider.zdr === "boolean" ? rawProvider.zdr : undefined;
  const allowFallbacks =
    rawProvider && typeof rawProvider.allow_fallbacks === "boolean"
      ? rawProvider.allow_fallbacks
      : undefined;

  const hasPrefs = Boolean(
    order || only || ignore || sort || zdr !== undefined || allowFallbacks !== undefined,
  );
  const providerPrefs: ProviderRoutingPreferences | undefined = hasPrefs
    ? {
        ...(order ? { order } : {}),
        ...(only ? { only } : {}),
        ...(ignore ? { ignore } : {}),
        ...(sort ? { sort } : {}),
        ...(zdr !== undefined ? { zdr } : {}),
        ...(allowFallbacks !== undefined ? { allowFallbacks } : {}),
      }
    : undefined;

  const rawModels = stringList(clientBody.models);
  const fallbackModels: string[] = [];
  if (rawModels && allowFallbacks !== false) {
    const seen = new Set<string>([rawModel, suffix.modelName]);
    for (const entry of rawModels) {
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
    strategy: sort ?? suffix.suffixStrategy ?? defaultStrategy,
    enableThinking: suffix.enableThinking === true,
    providerPrefs,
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

function matchesProviderToken(route: CatalogModelRoute, token: string): boolean {
  const normalized = token.toLowerCase();
  const profile = getRouteProfile(route, undefined);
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
  private readonly now: () => number;

  constructor(options?: { now?: (() => number) | undefined }) {
    this.now = options?.now ?? (() => Date.now());
  }

  syncSnapshotCooldowns(snapshot: GatewaySnapshot): void {
    const nowMs = this.now();
    for (const channel of snapshot.channelsById.values()) {
      for (const key of channel.keys) {
        if (key.cooldownUntilMs > nowMs) {
          const existing = this.keyHealth.get(key.id);
          if (!existing || existing.cooldownUntilMs < key.cooldownUntilMs) {
            this.keyHealth.set(key.id, {
              cooldownUntilMs: key.cooldownUntilMs,
              consecutiveFailures: Math.max(
                existing?.consecutiveFailures ?? 0,
                key.consecutiveFailures,
              ),
              backoffLevel: existing?.backoffLevel ?? 0,
              lastErrorCode: key.lastErrorCode,
            });
          }
        }
      }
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
    };
    state.consecutiveFailures += 1;
    state.lastErrorCode = errorCode;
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

  selectHealthyKeys(channel: CatalogChannel, nowMs = this.now()): CatalogChannelKey[] {
    const healthy = channel.keys.filter((key) => key.enabled && !this.isKeyInCooldown(key, nowMs));
    if (healthy.length <= 1) return healthy;
    const sorted = [...healthy].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
    const cursor = this.keyCursors.get(channel.id) ?? 0;
    const topWeight = sorted[0]!.weight;
    if (sorted.every((key) => key.weight === topWeight)) {
      this.keyCursors.set(channel.id, (cursor + 1) % sorted.length);
      const start = cursor % sorted.length;
      return [...sorted.slice(start), ...sorted.slice(0, start)];
    }
    return sorted;
  }

  selectCandidatesForModel(input: {
    model: CatalogModel;
    routes: readonly CatalogModelRoute[];
    pricing: CatalogPricingRecord | undefined;
    strategy: RoutingStrategy;
    providerPrefs: ProviderRoutingPreferences | undefined;
    nowMs?: number | undefined;
  }): DispatchCandidate[] {
    const nowMs = input.nowMs ?? this.now();
    const { model, pricing, strategy, providerPrefs } = input;

    let eligible = input.routes.filter((route) => {
      if (!route.enabled || !route.channel.enabled) return false;
      if (providerPrefs?.zdr === true && !getRouteProfile(route, pricing).zdr) return false;
      if (providerPrefs?.only?.length) {
        if (!providerPrefs.only.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.allowFallbacks === false && providerPrefs.order?.length) {
        if (!providerPrefs.order.some((token) => matchesProviderToken(route, token))) return false;
      }
      if (providerPrefs?.ignore?.length) {
        if (providerPrefs.ignore.some((token) => matchesProviderToken(route, token))) return false;
      }
      return this.selectHealthyKeys(route.channel, nowMs).length > 0;
    });

    if (eligible.length === 0) return [];

    const orderTokens = providerPrefs?.order;
    const rankOrder = (route: CatalogModelRoute): number => {
      if (!orderTokens?.length) return 0;
      const idx = orderTokens.findIndex((token) => matchesProviderToken(route, token));
      return idx === -1 ? orderTokens.length : idx;
    };

    const supplierCostRank = (route: CatalogModelRoute): bigint => {
      if (!pricing) return BigInt(route.channel.costMultiplierBps);
      return getSupplierRateBundle(pricing, route.channel.costMultiplierBps).unitCostRankAtoms;
    };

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
      const prioDiff = b.priority - a.priority || b.channel.priority - a.channel.priority;
      if (prioDiff !== 0) return prioDiff;
      const weightA = a.weight * a.channel.weight * this.getChannelMetrics(a.channelId).successRate;
      const weightB = b.weight * b.channel.weight * this.getChannelMetrics(b.channelId).successRate;
      if (weightA !== weightB) return weightB - weightA;
      return a.id.localeCompare(b.id);
    });

    const expanded: DispatchCandidate[] = [];
    for (const route of eligible) {
      const keys = this.selectHealthyKeys(route.channel, nowMs);
      for (const channelKey of keys) {
        expanded.push({ model, route, channelKey, pricing });
      }
    }
    return expanded;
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
