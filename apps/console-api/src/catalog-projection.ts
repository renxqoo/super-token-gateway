import { GatewayError } from "@gateway/contracts";
import type { SQL } from "bun";
import type { GatewayClient } from "./gateway-client.ts";

const sources = [
  { key: "accounts", table: "upstream_accounts", id: "id", columns: "name gateway_name state" },
  {
    key: "channels",
    table: "channels",
    id: "id",
    columns:
      "account_id name kind provider_plugin_id provider_binding_revision base_url rpm concurrency enabled routing_policy adapter_config",
  },
  {
    key: "models",
    table: "model_catalog",
    id: "name",
    columns: "operations routing_strategy adaptive_routing max_output_tokens enabled",
  },
  {
    key: "routes",
    table: "routes",
    id: "id",
    columns:
      "model_name channel_id upstream_model operations priority weight billing_price_id cost_version_id request_policy adapter_overrides retry_policy enabled",
  },
] as const;

async function assignAccountNames(tx: SQL, rows: Record<string, unknown>[]) {
  await tx`LOCK TABLE public.upstream_accounts IN SHARE ROW EXCLUSIVE MODE`;
  const local = await tx<
    { id: string; name: string }[]
  >`SELECT id,name FROM public.upstream_accounts`;
  const names = new Map(local.map((row) => [row.name, row.id]));
  const originals = new Set(rows.map((row) => row.name));
  for (const row of rows) {
    const id = String(row.id);
    const name = String(row.name);
    if (names.has(name) && names.get(name) !== id) {
      let alias: string;
      let serial = 0;
      do {
        const suffix = serial === 0 ? " [" + id + "]" : " [" + id + "-" + serial + "]";
        alias = name.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix;
        serial++;
      } while ((names.has(alias) && names.get(alias) !== id) || originals.has(alias));
      row.gateway_name = name;
      row.name = alias;
    }
    names.set(String(row.name), id);
  }
}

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
      for (const { key, table, id, columns } of sources) {
        const rows = snapshot.inventory[key];
        if (!rows.length) continue;
        if (key === "accounts") await assignAccountNames(tx, rows);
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
          [JSON.stringify(values)],
        );
      }
      return {
        stamp: snapshot.stamp,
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
