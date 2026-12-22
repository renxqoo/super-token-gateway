import { compileProviderBinding, type ProviderBinding, type RequestPolicy } from "@gateway/ai";
import { operations as ALL_OPERATIONS, type Operation } from "@gateway/ai/values";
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
import { compileGatewayPricing, queryPricingTables } from "./pricing-loader.ts";
import { getPriceDigest, type ModelPricingMeta } from "./pricing.ts";

export type CatalogModel = {
  readonly id: string;
  readonly publicId: string;
  readonly displayName: string;
  readonly providerFamily: string;
  readonly capabilities: readonly string[];
  readonly allowedOperations: readonly Operation[];
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly enabled: boolean;
};

export type ChannelRuntimeOverride = {
  readonly forcedStatus: ChannelForcedStatus;
  readonly weightOverride: number | null;
  readonly priorityOverride: number | null;
  readonly expiresAtMs: number | null;
};

export type ParsedFallbackSubsidyPolicy = {
  readonly enabled: boolean;
  readonly maxSubsidyPerRequestAtoms: bigint;
  readonly maxSubsidyPerHourAtoms: bigint;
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
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pricingMetaByModelId: ReadonlyMap<string, ModelPricingMeta>;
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

function parseJsonField<T>(raw: T | string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw;
}

function parseBigIntSetting(raw: unknown, fallback: bigint, min = 0n): bigint {
  const val = typeof raw === "string" ? raw.trim() : raw;
  if (typeof val === "bigint") return val >= min ? val : fallback;
  if (typeof val === "number" && Number.isInteger(val)) {
    const out = BigInt(val);
    return out >= min ? out : fallback;
  }
  if (typeof val === "string" && /^-?\d+$/.test(val)) {
    const out = BigInt(val);
    return out >= min ? out : fallback;
  }
  return fallback;
}

function parseOptionalBigIntSetting(raw: unknown, min = 0n): bigint | null {
  if (raw === null || raw === undefined) return null;
  const val = typeof raw === "string" ? raw.trim() : raw;
  if (typeof val === "bigint") return val >= min ? val : null;
  if (typeof val === "number" && Number.isSafeInteger(val)) {
    const out = BigInt(val);
    return out >= min ? out : null;
  }
  if (typeof val === "string" && /^-?\d+$/.test(val)) {
    const out = BigInt(val);
    return out >= min ? out : null;
  }
  return null;
}

function parseOptionalBoundedIntSetting(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  let parsed: number | null = null;
  if (typeof raw === "number" && Number.isSafeInteger(raw)) {
    parsed = raw;
  } else if (typeof raw === "bigint") {
    const num = Number(raw);
    if (Number.isSafeInteger(num) && BigInt(num) === raw) parsed = num;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isSafeInteger(num)) parsed = num;
    }
  }
  if (parsed === null || parsed < min || parsed > max) return null;
  return parsed;
}

const VALID_OPERATIONS = new Set<string>(ALL_OPERATIONS);

function parseOperations(raw: string[] | null | undefined): Operation[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: Operation[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && VALID_OPERATIONS.has(entry)) {
      out.push(entry as Operation);
    }
  }
  return out;
}

function parseNonNegativeAtomsValue(raw: unknown): bigint | null {
  if (typeof raw === "bigint") return raw >= 0n ? raw : null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return BigInt(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  return null;
}

function parseFallbackSubsidyPolicy(
  raw: FallbackSubsidyPolicy | Record<string, unknown> | string | null | undefined,
): ParsedFallbackSubsidyPolicy | null {
  const parsed = parseJsonField<Record<string, unknown>>(
    raw as Record<string, unknown> | string | null | undefined,
    {},
  );
  if (!parsed || typeof parsed !== "object" || parsed.enabled !== true) return null;
  const maxPerReq = parseNonNegativeAtomsValue(parsed.max_subsidy_per_request_atoms);
  const maxPerHour = parseNonNegativeAtomsValue(parsed.max_subsidy_per_hour_atoms);
  if (maxPerReq === null || maxPerHour === null || maxPerReq <= 0n || maxPerHour <= 0n) {
    return null;
  }
  return {
    enabled: true,
    maxSubsidyPerRequestAtoms: maxPerReq,
    maxSubsidyPerHourAtoms: maxPerHour,
  };
}

function parseOptionalObject<T extends Record<string, unknown>>(
  raw: T | string | null | undefined,
): T | undefined {
  const parsed = parseJsonField<T | Record<string, unknown>>(raw, {});
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  return Object.keys(parsed).length > 0 ? (parsed as T) : undefined;
}

export async function loadGatewaySnapshot(
  db: SQL,
  keyring: EncryptionKeyring,
  configEpoch: number,
): Promise<GatewaySnapshot> {
  const [
    modelRows,
    channelRows,
    keyRows,
    routeRows,
    overrideRows,
    circuitResetRows,
    orgPrefRows,
    pricingTables,
    settingRows,
  ] = await Promise.all([
    db<ModelRow[]>`
      SELECT id, public_id, display_name, provider_family, capabilities, allowed_operations,
        context_window, max_output_tokens, enabled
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
    queryPricingTables(db),
    db<SettingRow[]>`
      SELECT key, value
      FROM public.platform_settings
      WHERE key IN (
        'default_settlement_currency',
        'global_min_balance_usd_atoms',
        'global_min_balance_cny_atoms',
        'global_min_balance_points_atoms',
        'reservation_output_cap_tokens'
      )
    `,
  ]);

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

  const { pricingPlan, currencyDecimals, pricingMetaByModelId } = compileGatewayPricing(
    pricingTables,
    modelsById,
  );

  return {
    loadedAtMs: Date.now(),
    configEpoch,
    settings,
    modelsByPublicId,
    modelsById,
    channelsById,
    routesByModelId,
    routingPrefsByOrgId,
    pricingPlan,
    currencyDecimals,
    pricingMetaByModelId,
  };
}

export type SnapshotStoreOptions = {
  readonly db: SQL;
  readonly keyring: EncryptionKeyring;
  readonly quotaGuard: QuotaGuard;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix: string;
  readonly refreshIntervalMs: number;
  readonly onReload?: ((snapshot: GatewaySnapshot) => void) | undefined;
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
    },
    modelsByPublicId: new Map(),
    modelsById: new Map(),
    channelsById: new Map(),
    routesByModelId: new Map(),
    routingPrefsByOrgId: new Map(),
    pricingPlan: compileRatingPlan({ rateCards: [] }),
    currencyDecimals: { ...DEFAULT_CURRENCY_DECIMALS },
    pricingMetaByModelId: new Map(),
  };
  let inflightReload: Promise<GatewaySnapshot> | null = null;
  let queuedReload = false;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let subscriber: RedisClient | null = null;
  let closed = false;

  async function performReload(): Promise<GatewaySnapshot> {
    const epoch = await quotaGuard.getConfigEpoch().catch(() => current.configEpoch);
    const next = await loadGatewaySnapshot(db, keyring, epoch);
    current = next;
    options.onReload?.(next);
    return next;
  }

  function reload(): Promise<GatewaySnapshot> {
    if (inflightReload) {
      queuedReload = true;
      return inflightReload;
    }
    inflightReload = performReload().finally(() => {
      inflightReload = null;
      if (queuedReload && !closed) {
        queuedReload = false;
        void reload().catch(() => undefined);
      }
    });
    return inflightReload;
  }

  function notifyEpoch(observedEpoch: number): void {
    if (!closed && observedEpoch > current.configEpoch) {
      void reload().catch(() => undefined);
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
        if (!closed) void reload().catch(() => undefined);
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
      await reload();
      await startSubscriber();
      refreshTimer = setInterval(() => {
        if (closed) return;
        void reload().catch(() => undefined);
      }, refreshIntervalMs);
      refreshTimer.unref();
    },
    async close() {
      closed = true;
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
