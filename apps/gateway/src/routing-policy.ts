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

export function matchesProviderToken(route: CatalogModelRoute, token: string): boolean {
  const normalized = token.toLowerCase();
  const profile = getRouteMetadata(route);
  return (
    route.channel.name.toLowerCase() === normalized ||
    route.channel.id.toLowerCase() === normalized ||
    route.channel.providerPreset.toLowerCase() === normalized ||
    profile.tags.some((tag) => tag.toLowerCase() === normalized)
  );
}

export function isRouteEligible(
  route: CatalogModelRoute,
  operation: Operation,
  providerPrefs: ProviderRoutingPreferences | undefined,
  nowMs: number,
): boolean {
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
  return true;
}

export function rankRouteOrder(
  route: CatalogModelRoute,
  orderTokens: readonly string[] | undefined,
): number {
  if (!orderTokens?.length) return 0;
  const idx = orderTokens.findIndex((token) => matchesProviderToken(route, token));
  return idx === -1 ? orderTokens.length : idx;
}

export function rankSupplierCost(
  route: CatalogModelRoute,
  model: CatalogModel,
  operation: Operation,
  pricingPlan: CompiledRatingPlan | undefined,
  currencyDecimals: CurrencyDecimalsMap | undefined,
  nowMs: number,
): bigint {
  if (!pricingPlan) return BigInt(route.channel.costMultiplierBps);
  const rawRegion = route.channel.routingPolicy.region;
  const region = typeof rawRegion === "string" && rawRegion.length > 0 ? rawRegion : undefined;
  const ranked = rankRouteSupplierCostUsdAtoms({
    plan: pricingPlan,
    modelPublicId: model.publicId,
    operation,
    channelId: route.channelId,
    costMultiplierBps: route.channel.costMultiplierBps,
    ratedAtMs: nowMs,
    currencyDecimals,
    executionMode: operation === "batches" ? "BATCH" : "SYNC",
    ...(region ? { region } : {}),
  });
  return ranked ?? BigInt(route.channel.costMultiplierBps);
}
