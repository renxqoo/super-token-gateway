import { compileProviderBinding, type ProviderBinding, type RequestPolicy } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import type { QuotaGuard } from "@gateway/billing";
import type { ChannelRoutingPolicy, RouteRetryPolicyContract } from "@gateway/contracts";
import type {
  ChannelForcedStatus,
  ChannelSoftBudgetWindow,
  FallbackSubsidyPolicy,
  OrgProviderSort,
} from "@gateway/db";
import {
  compileRatingPlan,
  DEFAULT_CURRENCY_DECIMALS,
  type CompiledRatingPlan,
  type CurrencyDecimalsMap,
  type SettlementCurrency,
} from "@gateway/kernel";
import { resolveChannelProvider, type ResolvedChannelProvider } from "@gateway/providers";
import { decryptWithKeyring, type EncryptionKeyring } from "@gateway/runtime";
import { RedisClient, type SQL } from "bun";
import {
  compileGatewayPricing,
  computePricingTablesDigest,
  queryNextPricingTransitionDelayMs,
  queryPricingMetadata,
  queryPricingRules,
} from "./pricing-loader.ts";
import { getPriceDigest, type ModelPricingMeta } from "./pricing.ts";
import type { ModelRateLimitOverride } from "./rate-limit-headers.ts";
import {
  createBoundaryTimer,
  parseBigIntSetting,
  parseFallbackSubsidyPolicy,
  parseJsonField,
  parseOperations,
  parseOptionalBigIntSetting,
  parseOptionalBoundedIntSetting,
  parseOptionalObject,
  type ParsedFallbackSubsidyPolicy,
} from "./snapshot-parse.ts";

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

type ModelRow = {
  id: string;
  public_id: string;
  display_name: string;
  provider_family: string;
  capabilities: string[] | null;
  allowed_operations: string[] | null;
  context_window: number;
  max_output_tokens: number;
  default_rpm_limit: number | null;
  default_tpm_limit: string | null;
  default_max_concurrency: number | null;
  enabled: boolean;
};

type ChannelRow = {
  id: string;
  name: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
  cost_multiplier_bps: number;
  soft_budget_usd_atoms: string | null;
  soft_budget_window: ChannelSoftBudgetWindow | null;
  priority: number;
  weight: number;
  enabled: boolean;
  auto_disabled_reason: string | null;
};

type ChannelKeyRow = {
  id: string;
  channel_id: string;
  label: string;
  encrypted_secret: string;
  secret_hint: string;
  weight: number;
  enabled: boolean;
  cooldown_until: string | null;
  consecutive_failures: number;
  last_error_code: string | null;
};

type RouteRow = {
  id: string;
  model_id: string;
  channel_id: string;
  upstream_model_id: string;
  operations: string[] | null;
  request_policy: RequestPolicy | string | null;
  retry_policy: RouteRetryPolicyContract | string | null;
  fallback_subsidy_policy: FallbackSubsidyPolicy | Record<string, unknown> | string | null;
  priority: number;
  weight: number;
  enabled: boolean;
};

type ChannelRuntimeOverrideRow = {
  channel_id: string;
  forced_status: ChannelForcedStatus;
  weight_override: number | null;
  priority_override: number | null;
  expires_at: string | null;
};

type CircuitResetRow = {
  channel_id: string;
  last_reset_at: string;
};

type SettingRow = {
  key: string;
  value: unknown;
};

type OrgRoutingPrefRow = {
  organization_id: string;
  default_provider_sort: OrgProviderSort;
  allowed_providers: string[] | null;
  ignored_providers: string[] | null;
  fallback_models: string[] | null;
  zdr_only: boolean;
};

type RateLimitOverrideRow = {
  scope_type: "ORG" | "API_KEY";
  scope_id: string;
  model_id: string;
  rpm_limit: number | null;
  tpm_limit: string | null;
  max_concurrency: number | null;
};

export async function loadGatewaySnapshot(
  db: SQL,
  keyring: EncryptionKeyring,
  configEpoch: number,
  previous?: GatewaySnapshot | null,
): Promise<GatewaySnapshot> {
  const [modelRows, channelRows, keyRows, routeRows, settingRows] = await Promise.all([
    db<ModelRow[]>`
      SELECT id, public_id, display_name, provider_family, capabilities, allowed_operations,
        context_window, max_output_tokens,
        default_rpm_limit, default_tpm_limit::text, default_max_concurrency, enabled
      FROM public.models
      WHERE enabled = true
      ORDER BY public_id ASC
    `,
    db<ChannelRow[]>`
      SELECT id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps,
        soft_budget_usd_atoms::text, soft_budget_window, priority, weight, enabled, auto_disabled_reason
      FROM public.channels
      WHERE enabled = true
      ORDER BY priority DESC, id ASC
    `,
    db<ChannelKeyRow[]>`
      SELECT id, channel_id, label, encrypted_secret, secret_hint, weight, enabled,
        to_char(cooldown_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cooldown_until,
        consecutive_failures, last_error_code
      FROM public.channel_keys
      WHERE enabled = true
      ORDER BY weight DESC, id ASC
    `,
    db<RouteRow[]>`
      SELECT id, model_id, channel_id, upstream_model_id, operations,
        request_policy, retry_policy, fallback_subsidy_policy, priority, weight, enabled
      FROM public.model_routes
      WHERE enabled = true
      ORDER BY priority DESC, weight DESC, id ASC
    `,
    db<SettingRow[]>`
      SELECT key, value
      FROM public.platform_settings
      WHERE key IN (
        'default_settlement_currency',
        'global_min_balance_usd_atoms',
        'global_min_balance_cny_atoms',
        'global_min_balance_points_atoms',
        'reservation_output_cap_tokens',
        'default_org_rpm',
        'default_org_tpm',
        'gateway_ip_auth_fail_limit',
        'gateway_ip_auth_block_sec',
        'gateway_ip_rpm_limit'
      )
    `,
  ]);

  const [overrideRows, circuitResetRows, orgPrefRows, pricingMetadata] = await Promise.all([
    db<ChannelRuntimeOverrideRow[]>`
      SELECT channel_id, forced_status, weight_override, priority_override,
        to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at
      FROM public.channel_runtime_overrides
      WHERE expires_at IS NULL OR expires_at > now()
    `,
    db<CircuitResetRow[]>`
      SELECT channel_id,
        to_char(max(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_reset_at
      FROM public.channel_health_events
      WHERE event_type = 'CIRCUIT_RESET'
        AND created_at >= now() - interval '1 hour'
      GROUP BY channel_id
    `,
    db<OrgRoutingPrefRow[]>`
      SELECT organization_id, default_provider_sort, allowed_providers, ignored_providers,
        fallback_models, zdr_only
      FROM public.org_routing_preferences
    `,
    queryPricingMetadata(db),
  ]);

  const pricingRules = await queryPricingRules(db);
  const [nextPricingTransitionDelayMs, rateLimitOverrideRows] = await Promise.all([
    queryNextPricingTransitionDelayMs(db),
    db<RateLimitOverrideRow[]>`
      SELECT scope_type, scope_id, model_id, rpm_limit, tpm_limit::text, max_concurrency
      FROM public.rate_limit_overrides
    `,
  ]);
  const pricingTables = { ...pricingMetadata, ...pricingRules };

  const settingsMap = new Map<string, unknown>(
    settingRows.map((row) => [row.key, parseJsonField(row.value, row.value)]),
  );
  const rawCurrency = settingsMap.get("default_settlement_currency");
  const settings: PlatformSettings = {
    defaultSettlementCurrency:
      typeof rawCurrency === "string" && rawCurrency.length > 0 ? rawCurrency : "USD",
    globalMinBalanceUsdAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_usd_atoms"),
      0n,
      0n,
    ),
    globalMinBalanceCnyAtoms: parseOptionalBigIntSetting(
      settingsMap.get("global_min_balance_cny_atoms"),
      0n,
    ),
    globalMinBalancePointsAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_points_atoms"),
      0n,
      0n,
    ),
    reservationOutputCapTokens: parseOptionalBoundedIntSetting(
      settingsMap.get("reservation_output_cap_tokens"),
      64,
      1_000_000,
    ),
    defaultOrgRpm: parseOptionalBoundedIntSetting(
      settingsMap.get("default_org_rpm"),
      1,
      10_000_000,
    ),
    defaultOrgTpm: parseOptionalBigIntSetting(settingsMap.get("default_org_tpm"), 1n),
    gatewayIpAuthFailLimit:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_auth_fail_limit"), 0, 100_000) ??
      30,
    gatewayIpAuthBlockSec:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_auth_block_sec"), 10, 86_400) ??
      300,
    gatewayIpRpmLimit:
      parseOptionalBoundedIntSetting(settingsMap.get("gateway_ip_rpm_limit"), 0, 1_000_000) ?? 0,
  };

  const keysByChannel = new Map<string, CatalogChannelKey[]>();
  for (const row of keyRows) {
    let secret: string;
    try {
      secret = decryptWithKeyring(
        row.encrypted_secret,
        keyring,
        `channel_key:${row.channel_id}:${row.id}`,
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          service: "gateway",
          event: "channel_key_decrypt_failed",
          channel_id: row.channel_id,
          key_id: row.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      continue;
    }
    const cooldownMs = row.cooldown_until ? Date.parse(row.cooldown_until) : 0;
    const entry: CatalogChannelKey = {
      id: row.id,
      channelId: row.channel_id,
      label: row.label,
      secret,
      secretHint: row.secret_hint,
      weight: row.weight,
      enabled: row.enabled,
      cooldownUntilMs: Number.isFinite(cooldownMs) ? cooldownMs : 0,
      consecutiveFailures: row.consecutive_failures,
      lastErrorCode: row.last_error_code,
    };
    const list = keysByChannel.get(row.channel_id);
    if (list) list.push(entry);
    else keysByChannel.set(row.channel_id, [entry]);
  }

  const overridesByChannel = new Map<string, ChannelRuntimeOverride>();
  for (const row of overrideRows) {
    const expMs = row.expires_at ? Date.parse(row.expires_at) : null;
    overridesByChannel.set(row.channel_id, {
      forcedStatus: row.forced_status,
      weightOverride: row.weight_override,
      priorityOverride: row.priority_override,
      expiresAtMs: expMs !== null && Number.isFinite(expMs) ? expMs : null,
    });
  }

  const resetAtByChannel = new Map<string, number>();
  for (const row of circuitResetRows) {
    const parsed = Date.parse(row.last_reset_at);
    if (Number.isFinite(parsed)) resetAtByChannel.set(row.channel_id, parsed);
  }

  const channelsById = new Map<string, CatalogChannel>();
  for (const row of channelRows) {
    const routingPolicy = parseJsonField<ChannelRoutingPolicy>(row.routing_policy, {});
    const resolvedProvider = resolveChannelProvider(row.provider_preset, {
      base_url: row.base_url,
      routing_policy: routingPolicy,
    });
    if (!resolvedProvider) continue;
    channelsById.set(row.id, {
      id: row.id,
      name: row.name,
      providerPreset: row.provider_preset,
      baseUrl: resolvedProvider.baseUrl,
      routingPolicy,
      costMultiplierBps: row.cost_multiplier_bps,
      softBudgetUsdAtoms:
        row.soft_budget_usd_atoms !== null ? BigInt(row.soft_budget_usd_atoms) : null,
      softBudgetWindow: row.soft_budget_window,
      priority: row.priority,
      weight: row.weight,
      enabled: row.enabled,
      autoDisabledReason: row.auto_disabled_reason,
      lastCircuitResetAtMs: resetAtByChannel.get(row.id) ?? 0,
      runtimeOverride: overridesByChannel.get(row.id) ?? null,
      keys: keysByChannel.get(row.id) ?? [],
      resolvedProvider,
    });
  }

  const modelsByPublicId = new Map<string, CatalogModel>();
  const modelsById = new Map<string, CatalogModel>();
  for (const row of modelRows) {
    const model: CatalogModel = {
      id: row.id,
      publicId: row.public_id,
      displayName: row.display_name,
      providerFamily: row.provider_family,
      capabilities: Array.isArray(row.capabilities) ? row.capabilities : [],
      allowedOperations: parseOperations(row.allowed_operations),
      contextWindow: row.context_window,
      maxOutputTokens: row.max_output_tokens,
      defaultRpmLimit: row.default_rpm_limit ?? null,
      defaultTpmLimit:
        row.default_tpm_limit !== null && row.default_tpm_limit !== undefined
          ? BigInt(row.default_tpm_limit)
          : null,
      defaultMaxConcurrency: row.default_max_concurrency ?? null,
      enabled: row.enabled,
    };
    modelsByPublicId.set(model.publicId, model);
    modelsById.set(model.id, model);
  }

  const routesByModelId = new Map<string, CatalogModelRoute[]>();
  for (const row of routeRows) {
    const channel = channelsById.get(row.channel_id);
    if (!channel || !modelsById.has(row.model_id)) continue;
    const rawRequestPolicy = parseOptionalObject<RequestPolicy>(row.request_policy);
    const requestPolicy: RequestPolicy = {
      ...rawRequestPolicy,
      conversion_mode: rawRequestPolicy?.conversion_mode ?? "compat",
    };
    const retryPolicy = parseOptionalObject<RouteRetryPolicyContract>(row.retry_policy);
    const fallbackSubsidyPolicy = parseFallbackSubsidyPolicy(row.fallback_subsidy_policy);
    const binding = compileProviderBinding(channel.resolvedProvider.provider, {
      baseUrl: channel.baseUrl,
      upstreamModel: row.upstream_model_id,
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy,
    });
    const route: CatalogModelRoute = {
      id: row.id,
      modelId: row.model_id,
      channelId: row.channel_id,
      upstreamModelId: row.upstream_model_id,
      operations: parseOperations(row.operations),
      requestPolicy,
      retryPolicy,
      fallbackSubsidyPolicy,
      priority: row.priority,
      weight: row.weight,
      enabled: row.enabled,
      channel,
      binding,
    };
    const list = routesByModelId.get(row.model_id);
    if (list) list.push(route);
    else routesByModelId.set(row.model_id, [route]);
  }

  const routingPrefsByOrgId = new Map<string, OrgRoutingPreference>();
  for (const row of orgPrefRows) {
    routingPrefsByOrgId.set(row.organization_id, {
      organizationId: row.organization_id,
      defaultProviderSort: row.default_provider_sort,
      allowedProviders: Array.isArray(row.allowed_providers)
        ? row.allowed_providers.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [],
      ignoredProviders: Array.isArray(row.ignored_providers)
        ? row.ignored_providers.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [],
      fallbackModels: Array.isArray(row.fallback_models)
        ? row.fallback_models.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
        : [],
      zdrOnly: row.zdr_only === true,
    });
  }

  const orgModelRateLimitsByKey = new Map<string, ModelRateLimitOverride>();
  const keyModelRateLimitsByKey = new Map<string, ModelRateLimitOverride>();
  for (const row of rateLimitOverrideRows) {
    const entry: ModelRateLimitOverride = {
      rpmLimit: row.rpm_limit,
      tpmLimit: row.tpm_limit !== null ? BigInt(row.tpm_limit) : null,
      maxConcurrency: row.max_concurrency,
    };
    const key = `${row.scope_id}:${row.model_id}`;
    if (row.scope_type === "ORG") orgModelRateLimitsByKey.set(key, entry);
    else keyModelRateLimitsByKey.set(key, entry);
  }

  const pricingDigest = computePricingTablesDigest(pricingTables, modelsById);
  const { pricingPlan, currencyDecimals, pricingMetaByModelId } =
    previous && previous.pricingDigest === pricingDigest
      ? {
          pricingPlan: previous.pricingPlan,
          currencyDecimals: previous.currencyDecimals,
          pricingMetaByModelId: previous.pricingMetaByModelId,
        }
      : compileGatewayPricing(pricingTables, modelsById);

  return {
    loadedAtMs: Date.now(),
    configEpoch,
    settings,
    modelsByPublicId,
    modelsById,
    channelsById,
    routesByModelId,
    routingPrefsByOrgId,
    orgModelRateLimitsByKey,
    keyModelRateLimitsByKey,
    pricingPlan,
    currencyDecimals,
    pricingMetaByModelId,
    pricingDigest,
    nextPricingTransitionDelayMs,
  };
}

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

export function createSnapshotStore(options: SnapshotStoreOptions): SnapshotStore {
  const { db, keyring, quotaGuard, redisUrl, redisKeyPrefix, refreshIntervalMs } = options;
  let current: GatewaySnapshot = {
    loadedAtMs: 0,
    configEpoch: 0,
    settings: {
      defaultSettlementCurrency: "USD",
      globalMinBalanceUsdAtoms: 0n,
      globalMinBalanceCnyAtoms: null,
      globalMinBalancePointsAtoms: 0n,
      reservationOutputCapTokens: null,
      defaultOrgRpm: null,
      defaultOrgTpm: null,
      gatewayIpAuthFailLimit: 30,
      gatewayIpAuthBlockSec: 300,
      gatewayIpRpmLimit: 0,
    },
    modelsByPublicId: new Map(),
    modelsById: new Map(),
    channelsById: new Map(),
    routesByModelId: new Map(),
    routingPrefsByOrgId: new Map(),
    orgModelRateLimitsByKey: new Map(),
    keyModelRateLimitsByKey: new Map(),
    pricingPlan: compileRatingPlan({ rateCards: [] }),
    currencyDecimals: { ...DEFAULT_CURRENCY_DECIMALS },
    pricingMetaByModelId: new Map(),
  };
  let inflightReload: Promise<GatewaySnapshot> | null = null;
  let queuedReason: SnapshotReloadReason | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  const pricingTransitionTimer = createBoundaryTimer();
  let subscriber: RedisClient | null = null;
  let closed = false;

  function mergeReason(
    prev: SnapshotReloadReason | null,
    next: SnapshotReloadReason,
  ): SnapshotReloadReason {
    if (prev === "manual" || next === "manual") return "manual";
    if (prev === "epoch" || next === "epoch") return "epoch";
    if (prev === "start" || next === "start") return "start";
    return "timer";
  }

  async function performReload(reason: SnapshotReloadReason): Promise<GatewaySnapshot> {
    const prevEpoch = current.configEpoch;
    const epoch = await quotaGuard.getConfigEpoch().catch(() => current.configEpoch);
    const next = await loadGatewaySnapshot(db, keyring, epoch, current);
    current = next;
    if (!closed) {
      pricingTransitionTimer.schedule(next.nextPricingTransitionDelayMs, () => {
        if (!closed) void reloadWithReason("timer").catch(() => undefined);
      });
    }
    options.onReload?.(next, { reason, epochChanged: next.configEpoch !== prevEpoch });
    return next;
  }

  function reloadWithReason(reason: SnapshotReloadReason): Promise<GatewaySnapshot> {
    if (inflightReload) {
      queuedReason = mergeReason(queuedReason, reason);
      return inflightReload;
    }
    inflightReload = performReload(reason).finally(() => {
      inflightReload = null;
      if (queuedReason !== null && !closed) {
        const nextReason = queuedReason;
        queuedReason = null;
        void reloadWithReason(nextReason).catch(() => undefined);
      }
    });
    return inflightReload;
  }

  function reload(): Promise<GatewaySnapshot> {
    return reloadWithReason("manual");
  }

  function notifyEpoch(observedEpoch: number): void {
    if (!closed && observedEpoch > current.configEpoch) {
      void reloadWithReason("epoch").catch(() => undefined);
    }
  }

  async function startSubscriber(): Promise<void> {
    if (!redisUrl) return;
    const channel = `${redisKeyPrefix}:config:invalidate`;
    const client = new RedisClient(redisUrl, {
      connectionTimeout: 2000,
      autoReconnect: true,
      maxRetries: 5,
    });
    subscriber = client;
    try {
      await client.connect();
      await client.subscribe(channel, () => {
        if (!closed) void reloadWithReason("epoch").catch(() => undefined);
      });
    } catch {
      client.close();
      if (subscriber === client) subscriber = null;
    }
  }

  return {
    get: () => current,
    reload,
    notifyEpoch,
    async start() {
      closed = false;
      await reloadWithReason("start");
      await startSubscriber();
      refreshTimer = setInterval(() => {
        if (closed) return;
        void reloadWithReason("timer").catch(() => undefined);
      }, refreshIntervalMs);
      refreshTimer.unref();
    },
    async close() {
      closed = true;
      pricingTransitionTimer.clear();
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }
      if (subscriber) {
        const sub = subscriber;
        subscriber = null;
        sub.close();
      }
      await inflightReload?.catch(() => undefined);
    },
  };
}
