import { compileProviderBinding, type RequestPolicy } from "@gateway/ai";
import type { ChannelRoutingPolicy, RouteRetryPolicyContract } from "@gateway/contracts";
import type {
  ChannelForcedStatus,
  ChannelSoftBudgetWindow,
  FallbackSubsidyPolicy,
  OrgProviderSort,
} from "@gateway/db";
import { resolveChannelProvider } from "@gateway/providers";
import { decryptWithKeyring, type EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import {
  compileGatewayPricing,
  computePricingTablesDigest,
  queryNextPricingTransitionDelayMs,
  queryPricingMetadata,
  queryPricingRules,
} from "./pricing-loader.ts";
import type { ModelRateLimitOverride } from "./rate-limit-headers.ts";
import {
  filterNonEmptyStrings,
  parseFallbackSubsidyPolicy,
  parseJsonField,
  parseOperations,
  parseOptionalObject,
  parsePlatformSettings,
} from "./snapshot-parse.ts";
import type {
  CatalogChannel,
  CatalogChannelKey,
  CatalogModel,
  CatalogModelRoute,
  ChannelRuntimeOverride,
  GatewaySnapshot,
  OrgRoutingPreference,
} from "./snapshot-types.ts";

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

type CircuitResetRow = { channel_id: string; last_reset_at: string };
type SettingRow = { key: string; value: unknown };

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

function hydrateChannelKeys(
  keyRows: readonly ChannelKeyRow[],
  keyring: EncryptionKeyring,
): Map<string, CatalogChannelKey[]> {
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
  return keysByChannel;
}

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
  const settings = parsePlatformSettings(settingRows);
  const keysByChannel = hydrateChannelKeys(keyRows, keyring);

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
    const route: CatalogModelRoute = {
      id: row.id,
      modelId: row.model_id,
      channelId: row.channel_id,
      upstreamModelId: row.upstream_model_id,
      operations: parseOperations(row.operations),
      requestPolicy,
      retryPolicy: parseOptionalObject<RouteRetryPolicyContract>(row.retry_policy),
      fallbackSubsidyPolicy: parseFallbackSubsidyPolicy(row.fallback_subsidy_policy),
      priority: row.priority,
      weight: row.weight,
      enabled: row.enabled,
      channel,
      binding: compileProviderBinding(channel.resolvedProvider.provider, {
        baseUrl: channel.baseUrl,
        upstreamModel: row.upstream_model_id,
        channelAdapterConfig: undefined,
        routeAdapterOverrides: undefined,
        requestPolicy,
      }),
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
      allowedProviders: filterNonEmptyStrings(row.allowed_providers),
      ignoredProviders: filterNonEmptyStrings(row.ignored_providers),
      fallbackModels: filterNonEmptyStrings(row.fallback_models),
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
