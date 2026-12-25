import type { ProviderBinding, RequestPolicy } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import type { QuotaGuard } from "@gateway/billing";
import type { ChannelRoutingPolicy, RouteRetryPolicyContract } from "@gateway/contracts";
import type { ChannelForcedStatus, ChannelSoftBudgetWindow, OrgProviderSort } from "@gateway/db";
import type { CompiledRatingPlan, CurrencyDecimalsMap, SettlementCurrency } from "@gateway/kernel";
import type { ResolvedChannelProvider } from "@gateway/providers";
import type { EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { getPriceDigest, type ModelPricingMeta } from "./pricing.ts";
import type { ModelRateLimitOverride } from "./rate-limit-headers.ts";
import type { ParsedFallbackSubsidyPolicy } from "./snapshot-parse.ts";

export type { ParsedFallbackSubsidyPolicy } from "./snapshot-parse.ts";

export type CatalogModel = {
  readonly id: string;
  readonly publicId: string;
  readonly displayName: string;
  readonly providerFamily: string;
  readonly capabilities: readonly string[];
  readonly allowedOperations: readonly Operation[];
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly defaultRpmLimit?: number | null | undefined;
  readonly defaultTpmLimit?: bigint | null | undefined;
  readonly defaultMaxConcurrency?: number | null | undefined;
  readonly enabled: boolean;
};

export type ChannelRuntimeOverride = {
  readonly forcedStatus: ChannelForcedStatus;
  readonly weightOverride: number | null;
  readonly priorityOverride: number | null;
  readonly expiresAtMs: number | null;
};

export type CatalogChannelKey = {
  readonly id: string;
  readonly channelId: string;
  readonly label: string;
  readonly secret: string;
  readonly secretHint: string;
  readonly weight: number;
  readonly enabled: boolean;
  readonly cooldownUntilMs: number;
  readonly consecutiveFailures: number;
  readonly lastErrorCode: string | null;
};

export type CatalogChannel = {
  readonly id: string;
  readonly name: string;
  readonly providerPreset: string;
  readonly baseUrl: string;
  readonly routingPolicy: ChannelRoutingPolicy;
  readonly costMultiplierBps: number;
  readonly softBudgetUsdAtoms: bigint | null;
  readonly softBudgetWindow: ChannelSoftBudgetWindow | null;
  readonly priority: number;
  readonly weight: number;
  readonly enabled: boolean;
  readonly autoDisabledReason: string | null;
  readonly lastCircuitResetAtMs?: number | undefined;
  readonly runtimeOverride: ChannelRuntimeOverride | null;
  readonly keys: readonly CatalogChannelKey[];
  readonly resolvedProvider: ResolvedChannelProvider;
};

export type CatalogModelRoute = {
  readonly id: string;
  readonly modelId: string;
  readonly channelId: string;
  readonly upstreamModelId: string;
  readonly operations: readonly Operation[];
  readonly requestPolicy: RequestPolicy | undefined;
  readonly retryPolicy: RouteRetryPolicyContract | undefined;
  readonly fallbackSubsidyPolicy: ParsedFallbackSubsidyPolicy | null;
  readonly priority: number;
  readonly weight: number;
  readonly enabled: boolean;
  readonly channel: CatalogChannel;
  readonly binding: ProviderBinding;
};

export type PlatformSettings = {
  readonly defaultSettlementCurrency: SettlementCurrency;
  readonly globalMinBalanceUsdAtoms: bigint;
  readonly globalMinBalanceCnyAtoms: bigint | null;
  readonly globalMinBalancePointsAtoms: bigint;
  readonly reservationOutputCapTokens: number | null;
  readonly defaultOrgRpm?: number | null | undefined;
  readonly defaultOrgTpm?: bigint | null | undefined;
  readonly gatewayIpAuthFailLimit?: number | undefined;
  readonly gatewayIpAuthBlockSec?: number | undefined;
  readonly gatewayIpRpmLimit?: number | undefined;
};

export type OrgRoutingPreference = {
  readonly organizationId: string;
  readonly defaultProviderSort: OrgProviderSort;
  readonly allowedProviders: readonly string[];
  readonly ignoredProviders: readonly string[];
  readonly fallbackModels: readonly string[];
  readonly zdrOnly: boolean;
};

export type GatewaySnapshot = {
  readonly loadedAtMs: number;
  readonly configEpoch: number;
  readonly settings: PlatformSettings;
  readonly modelsByPublicId: ReadonlyMap<string, CatalogModel>;
  readonly modelsById: ReadonlyMap<string, CatalogModel>;
  readonly channelsById: ReadonlyMap<string, CatalogChannel>;
  readonly routesByModelId: ReadonlyMap<string, readonly CatalogModelRoute[]>;
  readonly routingPrefsByOrgId: ReadonlyMap<string, OrgRoutingPreference>;
  readonly orgModelRateLimitsByKey?: ReadonlyMap<string, ModelRateLimitOverride> | undefined;
  readonly keyModelRateLimitsByKey?: ReadonlyMap<string, ModelRateLimitOverride> | undefined;
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pricingMetaByModelId: ReadonlyMap<string, ModelPricingMeta>;
  readonly pricingDigest?: string | undefined;
  readonly nextPricingTransitionDelayMs?: number | null | undefined;
};

export type RouteProfile = {
  readonly routeId: string;
  readonly channelId: string;
  readonly zdr: boolean;
  readonly dataCollection: "allow" | "deny" | undefined;
  readonly quantization: string | undefined;
  readonly tags: readonly string[];
  readonly priceDigest: string | null;
};

export type SnapshotReloadReason = "start" | "timer" | "epoch" | "manual";

export type SnapshotReloadMeta = {
  readonly reason: SnapshotReloadReason;
  readonly epochChanged: boolean;
};

export type SnapshotStoreOptions = {
  readonly db: SQL;
  readonly keyring: EncryptionKeyring;
  readonly quotaGuard: QuotaGuard;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix: string;
  readonly refreshIntervalMs: number;
  readonly onReload?: ((snapshot: GatewaySnapshot, meta: SnapshotReloadMeta) => void) | undefined;
};

export type SnapshotStore = {
  get(): GatewaySnapshot;
  reload(): Promise<GatewaySnapshot>;
  notifyEpoch(observedEpoch: number): void;
  start(): Promise<void>;
  close(): Promise<void>;
};

type RouteBaseProfile = Omit<RouteProfile, "priceDigest">;
const routeProfileCache = new WeakMap<CatalogModelRoute, RouteBaseProfile>();

export function getRouteMetadata(route: CatalogModelRoute): RouteBaseProfile {
  let profile = routeProfileCache.get(route);
  if (!profile) {
    const policy = route.channel.routingPolicy;
    const rawTags = Array.isArray(policy.tags)
      ? policy.tags.filter((item): item is string => typeof item === "string")
      : [];
    profile = {
      routeId: route.id,
      channelId: route.channelId,
      zdr: policy.zdr === true,
      dataCollection:
        policy.data_collection === "allow" || policy.data_collection === "deny"
          ? policy.data_collection
          : undefined,
      quantization: typeof policy.quantization === "string" ? policy.quantization : undefined,
      tags: rawTags,
    };
    routeProfileCache.set(route, profile);
  }
  return profile;
}

export function getRouteProfile(
  route: CatalogModelRoute,
  pricingMeta: ModelPricingMeta | undefined,
): RouteProfile {
  const base = getRouteMetadata(route);
  return {
    ...base,
    priceDigest: pricingMeta ? getPriceDigest(pricingMeta) : null,
  };
}
