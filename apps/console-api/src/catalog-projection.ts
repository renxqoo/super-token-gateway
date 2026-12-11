import { GatewayError } from "@gateway/contracts";
import type { SQL } from "bun";
import type { GatewayClient } from "./gateway-client.ts";

const sources = [
  { key: "accounts", table: "upstream_accounts", id: "id", columns: "name state" },
  {
    key: "channels",
    table: "channels",
    id: "id",
    columns:
      "account_id name adapter_version_id provider_binding_revision base_url rpm concurrency state connection_revision verified_connection_revision routing_policy adapter_config",
  },
  {
    key: "models",
    table: "model_catalog",
    id: "name",
    columns:
      "operations routing_strategy adaptive_routing max_output_tokens context_length enabled",
  },
  {
    key: "routes",
    table: "routes",
    id: "id",
    columns:
      "model_name channel_id upstream_model operation_allowlist priority weight billing_price_id cost_version_id request_policy adapter_overrides retry_policy enabled",
  },
] as const;

export function createCatalogProjection(db: SQL, gateway: GatewayClient) {
  let knownStamp: string | undefined;
  let counts: { channels: number; routes: number } | null = null;
  let running: Promise<void> | undefined;

  async function refresh() {
    if (knownStamp && (await gateway.readCatalogInventory(undefined, true)).stamp === knownStamp)
      return;
    const result = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421110)`;
      const snapshot = await gateway.readCatalogInventory(knownStamp);
      if (!snapshot.inventory) return { stamp: snapshot.stamp, counts };
      let hasUnprojectedChanges = false;
      for (const { key, table, id, columns } of sources) {
        const rows = snapshot.inventory[key];
        if (!rows.length) continue;
        const fields = columns.split(" ");
        const updated = [
          ...fields.filter((f) => key !== "accounts" || f !== "state"),
          "desired_revision",
          "synced_revision",
        ];
        const rejected =
          key === "models"
            ? await tx<
                { id: string; model_name: string }[]
              >`SELECT id,model_name FROM public.route_release_requests
          WHERE state <> 'COMMITTED'`
            : [];
        const reserved = new Map(rejected.map((row) => [row.id, row.model_name]));
        const values = rows
          .filter(
            (row) =>
              typeof row.onboarding_release_id !== "string" ||
              reserved.get(row.onboarding_release_id) !== row.name,
          )
          .map(({ source_revision, ...row }) => ({
            ...row,
            desired_revision: source_revision,
            synced_revision: source_revision,
            sync_status: "SYNCED",
            ...(key === "models" && { display_name: row.name, is_public: false }),
          }));
        const inserted = [
          id,
          ...fields,
          "desired_revision",
          "synced_revision",
          "sync_status",
          "created_at",
          ...(key === "models" ? ["display_name", "is_public"] : []),
        ].join(", ");
        const target = updated.map((f) => "local." + f).join(", ");
        const incoming = updated.map((f) => "EXCLUDED." + f).join(", ");
        const payload = JSON.stringify(values);
        await tx.unsafe(
          `INSERT INTO public.${table} AS local (${inserted})
           SELECT ${inserted} FROM jsonb_populate_recordset(NULL::public.${table}, $1::text::jsonb) AS source
           ${key === "routes" ? "WHERE EXISTS (SELECT 1 FROM public.model_catalog m WHERE m.name = source.model_name AND m.pending_release_id IS NULL)" : ""}
           ORDER BY ${id}
           ON CONFLICT (${id}) DO UPDATE SET (${updated.join(", ")}) = (${incoming}), updated_at = now()
           WHERE local.sync_status = 'SYNCED' AND local.synced_revision = local.desired_revision
             AND local.desired_revision <= EXCLUDED.desired_revision
             ${key === "channels" ? "AND NOT local.secret_sync_pending AND local.provider_binding_revision <= EXCLUDED.provider_binding_revision" : ""}
             ${key === "models" || key === "routes" ? "AND local.pending_release_id IS NULL" : ""}
             AND (${target}) IS DISTINCT FROM (${incoming})`,
          [payload],
        );
        if (key === "accounts") {
          const [drift] = await tx<{ pending: boolean }[]>`
            SELECT EXISTS (
              SELECT 1
              FROM jsonb_to_recordset(${payload}::text::jsonb) AS remote(id uuid, name text)
              JOIN public.upstream_accounts local USING (id)
              WHERE local.sync_status <> 'SYNCED'
                 OR local.synced_revision <> local.desired_revision
                 OR local.name IS DISTINCT FROM remote.name
            ) AS pending`;
          hasUnprojectedChanges ||= drift!.pending;
        }
        if (key === "channels") {
          const [drift] = await tx<{ pending: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM jsonb_populate_recordset(NULL::public.channels, ${payload}::text::jsonb) remote
              JOIN public.channels local USING (id)
              WHERE remote.connection_revision > local.connection_revision
                 OR (remote.connection_revision = local.connection_revision
                   AND remote.desired_revision >= local.synced_revision
                   AND local.verified_connection_revision IS DISTINCT FROM remote.verified_connection_revision)
            ) AS pending`;
          hasUnprojectedChanges ||= drift!.pending;
        }
      }
      return {
        stamp: hasUnprojectedChanges ? undefined : snapshot.stamp,
        counts: {
          channels: snapshot.inventory.channels.length,
          routes: snapshot.inventory.routes.length,
        },
      };
    });
    knownStamp = result.stamp;
    counts = result.counts;
  }

  return async function refreshInventory(allowStale = false) {
    running ??= refresh().finally(() => {
      running = undefined;
    });
    try {
      await running;
      return { stale: false, counts };
    } catch (error) {
      if (allowStale && error instanceof GatewayError && error.status >= 500)
        return { stale: true, counts };
      throw error;
    }
  };
}
