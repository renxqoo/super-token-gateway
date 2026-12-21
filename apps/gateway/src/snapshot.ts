import { compileProviderBinding, type ProviderBinding } from "@gateway/ai";
import type { QuotaGuard } from "@gateway/billing";
import type { ChannelRoutingPolicy, ModelPricingRates } from "@gateway/contracts";
import type { ChannelSoftBudgetWindow } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { resolveChannelProvider, type ResolvedChannelProvider } from "@gateway/providers";
import { decryptWithKeyring, type EncryptionKeyring } from "@gateway/runtime";
import { RedisClient, type SQL } from "bun";
import { getPriceDigest, type CatalogPricingRecord } from "./pricing.ts";

export type CatalogModel = {
  readonly id: string;
  readonly publicId: string;
  readonly displayName: string;
  readonly providerFamily: string;
  readonly capabilities: readonly string[];
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly enabled: boolean;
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
  readonly keys: readonly CatalogChannelKey[];
  readonly resolvedProvider: ResolvedChannelProvider;
};

export type CatalogModelRoute = {
  readonly id: string;
  readonly modelId: string;
  readonly channelId: string;
  readonly upstreamModelId: string;
  readonly priority: number;
  readonly weight: number;
  readonly enabled: boolean;
  readonly channel: CatalogChannel;
  readonly binding: ProviderBinding;
};

export type PlatformSettings = {
  readonly defaultSettlementCurrency: SettlementCurrency;
  readonly pointsPerUsd: bigint;
  readonly globalMinBalanceUsdAtoms: bigint;
  readonly globalMinBalancePointsAtoms: bigint;
};

export type GatewaySnapshot = {
  readonly loadedAtMs: number;
  readonly configEpoch: number;
  readonly settings: PlatformSettings;
  readonly modelsByPublicId: ReadonlyMap<string, CatalogModel>;
  readonly modelsById: ReadonlyMap<string, CatalogModel>;
  readonly channelsById: ReadonlyMap<string, CatalogChannel>;
  readonly routesByModelId: ReadonlyMap<string, readonly CatalogModelRoute[]>;
  readonly pricingByModelId: ReadonlyMap<string, CatalogPricingRecord>;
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
  pricing: CatalogPricingRecord | undefined,
): RouteProfile {
  const base = getRouteMetadata(route);
  return {
    ...base,
    priceDigest: pricing ? getPriceDigest(pricing) : null,
  };
}

type ModelRow = {
  id: string;
  public_id: string;
  display_name: string;
  provider_family: string;
  capabilities: string[] | null;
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
  priority: number;
  weight: number;
  enabled: boolean;
};

type PricingRow = {
  id: string;
  model_id: string;
  version: number;
  effective_from: string;
  supplier_rates_usd: ModelPricingRates | string;
  customer_rates_usd: ModelPricingRates | string;
  customer_rates_points: ModelPricingRates | string | null;
  source: "MANUAL" | "SYNC";
};

type SettingRow = {
  key: string;
  value: unknown;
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

export async function loadGatewaySnapshot(
  db: SQL,
  keyring: EncryptionKeyring,
  configEpoch: number,
): Promise<GatewaySnapshot> {
  const [modelRows, channelRows, keyRows, routeRows, pricingRows, settingRows] = await Promise.all([
    db<ModelRow[]>`
      SELECT id, public_id, display_name, provider_family, capabilities, context_window, max_output_tokens, enabled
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
      SELECT id, model_id, channel_id, upstream_model_id, priority, weight, enabled
      FROM public.model_routes
      WHERE enabled = true
      ORDER BY priority DESC, weight DESC, id ASC
    `,
    db<PricingRow[]>`
      SELECT DISTINCT ON (model_id)
        id, model_id, version,
        to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
        supplier_rates_usd, customer_rates_usd, customer_rates_points, source
      FROM public.pricing_catalog
      WHERE effective_from <= now()
      ORDER BY model_id, effective_from DESC, version DESC
    `,
    db<SettingRow[]>`
      SELECT key, value
      FROM public.platform_settings
      WHERE key IN (
        'default_settlement_currency',
        'points_per_usd',
        'global_min_balance_usd_atoms',
        'global_min_balance_points_atoms'
      )
    `,
  ]);

  const settingsMap = new Map<string, unknown>(
    settingRows.map((row) => [row.key, parseJsonField(row.value, row.value)]),
  );
  const rawCurrency = settingsMap.get("default_settlement_currency");
  const settings: PlatformSettings = {
    defaultSettlementCurrency: rawCurrency === "POINTS" ? "POINTS" : "USD",
    pointsPerUsd: parseBigIntSetting(settingsMap.get("points_per_usd"), 1_000n, 1n),
    globalMinBalanceUsdAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_usd_atoms"),
      0n,
      0n,
    ),
    globalMinBalancePointsAtoms: parseBigIntSetting(
      settingsMap.get("global_min_balance_points_atoms"),
      0n,
      0n,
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
    const binding = compileProviderBinding(channel.resolvedProvider.provider, {
      baseUrl: channel.baseUrl,
      upstreamModel: row.upstream_model_id,
      channelAdapterConfig: undefined,
      routeAdapterOverrides: undefined,
      requestPolicy: undefined,
    });
    const route: CatalogModelRoute = {
      id: row.id,
      modelId: row.model_id,
      channelId: row.channel_id,
      upstreamModelId: row.upstream_model_id,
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

  const pricingByModelId = new Map<string, CatalogPricingRecord>();
  for (const row of pricingRows) {
    pricingByModelId.set(row.model_id, {
      id: row.id,
      modelId: row.model_id,
      version: row.version,
      effectiveFrom: row.effective_from,
      supplierRatesUsd: parseJsonField<ModelPricingRates>(row.supplier_rates_usd, {}),
      customerRatesUsd: parseJsonField<ModelPricingRates>(row.customer_rates_usd, {}),
      customerRatesPoints:
        row.customer_rates_points !== null
          ? parseJsonField<ModelPricingRates>(row.customer_rates_points, {})
          : null,
      source: row.source,
    });
  }

  return {
    loadedAtMs: Date.now(),
    configEpoch,
    settings,
    modelsByPublicId,
    modelsById,
    channelsById,
    routesByModelId,
    pricingByModelId,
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
      pointsPerUsd: 1_000n,
      globalMinBalanceUsdAtoms: 0n,
      globalMinBalancePointsAtoms: 0n,
    },
    modelsByPublicId: new Map(),
    modelsById: new Map(),
    channelsById: new Map(),
    routesByModelId: new Map(),
    pricingByModelId: new Map(),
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
