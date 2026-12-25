import type { ChannelView, ModelRouteView, ModelView } from "@gateway/contracts";
import { parseJsonField, TS_ISO_FMT } from "../http.ts";

export const DEFAULT_MODEL_CAPABILITIES = ["chat"] as const;

export const CHANNEL_COLUMNS = `
  id,
  name,
  provider_preset,
  base_url,
  routing_policy,
  cost_multiplier_bps,
  soft_budget_usd_atoms::text,
  soft_budget_currency,
  soft_budget_window,
  upstream_balance_snapshot,
  priority,
  weight,
  enabled,
  auto_disabled_reason,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export const CHANNEL_KEY_COLUMNS = `
  id,
  channel_id,
  label,
  secret_hint,
  weight,
  enabled,
  to_char(cooldown_until AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cooldown_until,
  consecutive_failures,
  last_error_code,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export const MODEL_COLUMNS = `
  id,
  public_id,
  display_name,
  provider_family,
  capabilities,
  allowed_operations,
  context_window,
  max_output_tokens,
  default_rpm_limit,
  default_tpm_limit::text AS default_tpm_limit,
  default_max_concurrency,
  enabled,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export const ROUTE_COLUMNS = `
  id,
  model_id,
  channel_id,
  upstream_model_id,
  operations,
  request_policy,
  retry_policy,
  fallback_subsidy_policy,
  priority,
  weight,
  enabled
`;

export type RawChannelRow = Omit<ChannelView, "routing_policy" | "upstream_balance_snapshot"> & {
  routing_policy: ChannelView["routing_policy"] | string;
  upstream_balance_snapshot: ChannelView["upstream_balance_snapshot"] | string | null;
};

export type RawModelRow = Omit<ModelView, "default_tpm_limit"> & {
  default_tpm_limit: string | number | null;
};

export type RawRouteRow = Omit<
  ModelRouteView,
  "request_policy" | "retry_policy" | "fallback_subsidy_policy"
> & {
  request_policy: Record<string, unknown> | string;
  retry_policy: Record<string, unknown> | string;
  fallback_subsidy_policy: Record<string, unknown> | string;
};

export function mapChannel(row: RawChannelRow): ChannelView {
  return {
    ...row,
    routing_policy: parseJsonField(row.routing_policy, {}),
    upstream_balance_snapshot:
      row.upstream_balance_snapshot === null || row.upstream_balance_snapshot === undefined
        ? null
        : parseJsonField(row.upstream_balance_snapshot, null),
  };
}

export function mapModel(row: RawModelRow): ModelView {
  return {
    ...row,
    default_rpm_limit: row.default_rpm_limit ?? null,
    default_tpm_limit:
      row.default_tpm_limit !== null && row.default_tpm_limit !== undefined
        ? Number(row.default_tpm_limit)
        : null,
    default_max_concurrency: row.default_max_concurrency ?? null,
  };
}

export function mapRoute(row: RawRouteRow): ModelRouteView {
  return {
    ...row,
    operations: Array.isArray(row.operations) ? row.operations : [],
    request_policy: parseJsonField<Record<string, unknown>>(row.request_policy, {}),
    retry_policy: parseJsonField<Record<string, unknown>>(row.retry_policy, {}),
    fallback_subsidy_policy: parseJsonField<Record<string, unknown>>(
      row.fallback_subsidy_policy,
      {},
    ),
  };
}
