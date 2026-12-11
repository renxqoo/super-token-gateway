import type {
  apiKeys,
  billingAccountPricingOverrides,
  billingAccounts,
  channels,
  routes,
  upstreamAccounts,
} from "./schema.ts";
import type {
  ApiKeyRecord,
  BillingAccountPricingOverrideRecord,
  BillingAccountRecord,
  ChannelRecord,
  RouteConfiguration,
  UpstreamAccountRecord,
} from "./types.ts";

export function billingAccountRecord(r: typeof billingAccounts.$inferSelect): BillingAccountRecord {
  const prefs = r.routingPreferences;
  const hasPrefs = prefs && typeof prefs === "object" && Object.keys(prefs).length > 0;
  return {
    id: r.id,
    external_ref: r.externalRef,
    ...(r.customerGroupId !== null ? { customer_group_id: r.customerGroupId } : {}),
    ...(hasPrefs ? { routing_preferences: prefs } : {}),
    name: r.name,
    currency: r.currency,
    rpm: r.rpm,
    tpm: r.tpm,
    concurrency: r.concurrency,
    enabled: r.enabled,
  };
}

export function apiKeyRecord(r: typeof apiKeys.$inferSelect): ApiKeyRecord {
  return {
    ...(r.enterpriseMemberId ? { enterprise_member_id: r.enterpriseMemberId } : {}),
    id: r.id,
    billing_account_id: r.billingAccountId,
    name: r.name,
    verifier: r.verifier,
    prefix: r.prefix,
    role: r.role,
    allowed_cidrs: r.allowedCidrs,
    models: r.models,
    operations: r.operations,
    ...(r.rpm !== null && r.rpm !== undefined ? { rpm: r.rpm } : {}),
    ...(r.tpm !== null && r.tpm !== undefined ? { tpm: r.tpm } : {}),
    ...(r.tags && r.tags.length > 0 ? { tags: r.tags } : {}),
    enabled: r.enabled,
    expires_at: r.expiresAt?.toISOString() ?? null,
    spend_limit_atoms: r.spendLimitAtoms,
    spend_limit_window: r.spendLimitWindow,
  };
}

export function channelRecord(r: typeof channels.$inferSelect): ChannelRecord {
  return {
    id: r.id,
    account_id: r.accountId,
    name: r.name,
    adapter_version_id: r.adapterVersionId,
    base_url: r.baseUrl,
    secret_ciphertext: r.secretCiphertext,
    rpm: r.rpm,
    concurrency: r.concurrency,
    state: r.state,
    connection_revision: r.connectionRevision,
    verified_connection_revision: r.verifiedConnectionRevision,
    routing_policy: r.routingPolicy,
    adapter_config: r.adapterConfig,
    config_revision: r.configRevision,
  };
}

export function routeConfiguration(r: typeof routes.$inferSelect): RouteConfiguration {
  return {
    id: r.id,
    model_name: r.modelName,
    channel_id: r.channelId,
    upstream_model: r.upstreamModel,
    operation_allowlist: r.operationAllowlist,
    priority: r.priority,
    weight: r.weight,
    billing_price_id: r.billingPriceId,
    cost_version_id: r.costVersionId,
    request_policy: r.requestPolicy,
    adapter_overrides: r.adapterOverrides,
    plugin_pipeline: r.pluginPipeline,
    retry_policy: r.retryPolicy,
    enabled: r.enabled,
  };
}

export function pricingOverrideRecord(
  r: typeof billingAccountPricingOverrides.$inferSelect,
): BillingAccountPricingOverrideRecord {
  return {
    id: r.id,
    billing_account_id: r.billingAccountId,
    model_name: r.modelName,
    operation: r.operation,
    override_kind: r.overrideKind,
    billing_price_id: r.billingPriceId,
    multiplier_numerator: r.multiplierNumerator,
    multiplier_denominator: r.multiplierDenominator,
    enabled: r.enabled,
  };
}

export function upstreamAccountRecord(
  r: typeof upstreamAccounts.$inferSelect,
): UpstreamAccountRecord {
  return { id: r.id, name: r.name, state: r.state, revision: r.revision };
}
