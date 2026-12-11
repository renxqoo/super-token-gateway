import type { SQL } from "bun";

export function readCatalogInventory(db: SQL, knownStamp?: string) {
  return db.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (tx) => {
    const [row] = await tx`SELECT lineage_token::text || ':' || version AS stamp
      FROM public.config_epoch WHERE id = 1`;
    const stamp = String(row!.stamp);
    if (stamp === knownStamp) return { stamp };
    const accounts = await tx`SELECT id, name, state, created_at, source_revision
      FROM public.upstream_accounts ORDER BY id`;
    const channels = await tx`SELECT id, account_id, name, adapter_version_id,
      config_revision AS provider_binding_revision, base_url, rpm, concurrency, state, connection_revision, verified_connection_revision,
      routing_policy, adapter_config, created_at, source_revision FROM public.channels ORDER BY id`;
    const models = await tx`SELECT name, operations, routing_strategy, adaptive_routing,
      max_output_tokens, context_length, enabled, created_at, source_revision,
      (SELECT id FROM public.config_releases WHERE kind = 'MODEL' AND model_name = m.name
        ORDER BY config_epoch DESC LIMIT 1) AS onboarding_release_id
      FROM public.models m ORDER BY name`;
    const routes = await tx`SELECT id, model_name, channel_id, upstream_model, operation_allowlist,
      priority, weight, billing_price_id, cost_version_id, request_policy, adapter_overrides,
      retry_policy, enabled, created_at, source_revision FROM public.routes ORDER BY id`;
    return { stamp, inventory: { accounts, channels, models, routes } };
  });
}
