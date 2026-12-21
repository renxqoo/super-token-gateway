import {
  createModelInputSchema,
  createModelRouteInputSchema,
  createPricingCatalogEntryInputSchema,
  GatewayError,
  pricingSyncApplyInputSchema,
  pricingSyncPreviewInputSchema,
  updateModelInputSchema,
  updateModelRouteInputSchema,
  type ModelPricingRates,
  type ModelRouteView,
  type ModelView,
  type PricingCatalogEntryView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  computePricingSyncDiff,
  fetchCommunityPricingCatalog,
  type CurrentPricingCatalogModel,
} from "@gateway/providers";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

type RawPricingRow = Omit<
  PricingCatalogEntryView,
  "supplier_rates_usd" | "customer_rates_usd" | "customer_rates_points"
> & {
  supplier_rates_usd: ModelPricingRates | string;
  customer_rates_usd: ModelPricingRates | string;
  customer_rates_points: ModelPricingRates | string | null;
};

const MODEL_COLUMNS = `
  id,
  public_id,
  display_name,
  provider_family,
  capabilities,
  context_window,
  max_output_tokens,
  enabled,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function mapPricing(row: RawPricingRow): PricingCatalogEntryView {
  return {
    ...row,
    supplier_rates_usd: parseJsonField(row.supplier_rates_usd, {}),
    customer_rates_usd: parseJsonField(row.customer_rates_usd, {}),
    customer_rates_points:
      row.customer_rates_points !== null ? parseJsonField(row.customer_rates_points, {}) : null,
  };
}

export function registerAdminCatalogRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/models", requireAdmin, async (c) => {
    const rows = await deps.db.unsafe<ModelView[]>(
      `SELECT ${MODEL_COLUMNS} FROM public.models ORDER BY public_id ASC`,
    );
    return c.json({ items: rows });
  });

  app.post("/admin/v1/models", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createModelInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);
    const model = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<ModelView[]>(
        `INSERT INTO public.models (
           id, public_id, display_name, provider_family, capabilities,
           context_window, max_output_tokens, enabled
         )
         VALUES ($1::uuid, $2, $3, $4, $5::text[], $6, $7, $8)
         RETURNING ${MODEL_COLUMNS}`,
        [
          id,
          input.public_id,
          input.display_name,
          input.provider_family,
          input.capabilities,
          input.context_window,
          input.max_output_tokens,
          input.enabled,
        ],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "model.create",
        targetType: "model",
        targetId: id,
        payload: { public_id: input.public_id },
        ip,
      });
      return row!;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ model }, 201);
  });

  app.patch("/admin/v1/models/:modelId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const modelId = requireUuid(c.req.param("modelId"), "modelId");
    const input = await parseJsonBody(c, updateModelInputSchema);

    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (col: string, val: unknown, cast = "") => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (input.display_name !== undefined) push("display_name", input.display_name);
    if (input.provider_family !== undefined) push("provider_family", input.provider_family);
    if (input.capabilities !== undefined) push("capabilities", input.capabilities, "::text[]");
    if (input.context_window !== undefined) push("context_window", input.context_window);
    if (input.max_output_tokens !== undefined) push("max_output_tokens", input.max_output_tokens);
    if (input.enabled !== undefined) push("enabled", input.enabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const ip = getClientIp(c);
    const model = await deps.db.begin("isolation level read committed", async (tx) => {
      params.push(modelId);
      const [row] = await tx.unsafe<ModelView[]>(
        `UPDATE public.models SET ${sets.join(", ")} WHERE id = $${params.length}::uuid RETURNING ${MODEL_COLUMNS}`,
        params,
      );
      if (!row) throw new GatewayError(404, "model_not_found", "Model not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "model.update",
        targetType: "model",
        targetId: modelId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return row;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ model });
  });

  app.delete("/admin/v1/models/:modelId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const modelId = requireUuid(c.req.param("modelId"), "modelId");
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string; public_id: string }[]>`
        DELETE FROM public.models WHERE id = ${modelId}::uuid RETURNING id, public_id
      `;
      if (!deleted) throw new GatewayError(404, "model_not_found", "Model not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "model.delete",
        targetType: "model",
        targetId: modelId,
        payload: { public_id: deleted.public_id },
        ip,
      });
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });

  app.get("/admin/v1/routes", requireAdmin, async (c) => {
    const modelId = c.req.query("model_id")
      ? requireUuid(c.req.query("model_id")!, "model_id")
      : null;
    const channelId = c.req.query("channel_id")
      ? requireUuid(c.req.query("channel_id")!, "channel_id")
      : null;
    const rows = await deps.db<ModelRouteView[]>`
      SELECT id, model_id, channel_id, upstream_model_id, priority, weight, enabled
      FROM public.model_routes
      WHERE (${modelId}::uuid IS NULL OR model_id = ${modelId}::uuid)
        AND (${channelId}::uuid IS NULL OR channel_id = ${channelId}::uuid)
      ORDER BY priority DESC, weight DESC, id ASC
    `;
    return c.json({ items: rows });
  });

  app.post("/admin/v1/routes", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createModelRouteInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);
    const route = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx<ModelRouteView[]>`
        INSERT INTO public.model_routes (
          id, model_id, channel_id, upstream_model_id, priority, weight, enabled
        )
        VALUES (
          ${id}::uuid,
          ${input.model_id}::uuid,
          ${input.channel_id}::uuid,
          ${input.upstream_model_id},
          ${input.priority},
          ${input.weight},
          ${input.enabled}
        )
        RETURNING id, model_id, channel_id, upstream_model_id, priority, weight, enabled
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "route.create",
        targetType: "model_route",
        targetId: id,
        payload: {
          model_id: input.model_id,
          channel_id: input.channel_id,
          upstream_model_id: input.upstream_model_id,
        },
        ip,
      });
      return row!;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ route }, 201);
  });

  app.patch("/admin/v1/routes/:routeId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const routeId = requireUuid(c.req.param("routeId"), "routeId");
    const input = await parseJsonBody(c, updateModelRouteInputSchema);
    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.upstream_model_id !== undefined) push("upstream_model_id", input.upstream_model_id);
    if (input.priority !== undefined) push("priority", input.priority);
    if (input.weight !== undefined) push("weight", input.weight);
    if (input.enabled !== undefined) push("enabled", input.enabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const ip = getClientIp(c);
    const route = await deps.db.begin("isolation level read committed", async (tx) => {
      params.push(routeId);
      const [row] = await tx.unsafe<ModelRouteView[]>(
        `UPDATE public.model_routes
         SET ${sets.join(", ")}
         WHERE id = $${params.length}::uuid
         RETURNING id, model_id, channel_id, upstream_model_id, priority, weight, enabled`,
        params,
      );
      if (!row) throw new GatewayError(404, "route_not_found", "Model route not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "route.update",
        targetType: "model_route",
        targetId: routeId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return row;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ route });
  });

  app.delete("/admin/v1/routes/:routeId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const routeId = requireUuid(c.req.param("routeId"), "routeId");
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string }[]>`
        DELETE FROM public.model_routes WHERE id = ${routeId}::uuid RETURNING id
      `;
      if (!deleted) throw new GatewayError(404, "route_not_found", "Model route not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "route.delete",
        targetType: "model_route",
        targetId: routeId,
        payload: {},
        ip,
      });
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });

  app.get("/admin/v1/pricing", requireAdmin, async (c) => {
    const modelId = c.req.query("model_id")
      ? requireUuid(c.req.query("model_id")!, "model_id")
      : null;
    const rows = await deps.db<RawPricingRow[]>`
      SELECT
        id,
        model_id,
        version,
        to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
        supplier_rates_usd,
        customer_rates_usd,
        customer_rates_points,
        source,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.pricing_catalog
      WHERE (${modelId}::uuid IS NULL OR model_id = ${modelId}::uuid)
      ORDER BY model_id ASC, version DESC
    `;
    return c.json({ items: rows.map(mapPricing) });
  });

  app.post("/admin/v1/pricing", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPricingCatalogEntryInputSchema);
    const ip = getClientIp(c);
    const entry = await deps.db.begin("isolation level read committed", async (tx) => {
      const [modelRow] = await tx<{ id: string }[]>`
        SELECT id FROM public.models WHERE id = ${input.model_id}::uuid FOR UPDATE
      `;
      if (!modelRow) throw new GatewayError(404, "model_not_found", "Model not found");
      const [ver] = await tx<{ next_version: number }[]>`
        SELECT coalesce(max(version), 0) + 1 AS next_version
        FROM public.pricing_catalog
        WHERE model_id = ${input.model_id}::uuid
      `;
      const id = fastUuidV7();
      const [row] = await tx<RawPricingRow[]>`
        INSERT INTO public.pricing_catalog (
          id, model_id, version, effective_from,
          supplier_rates_usd, customer_rates_usd, customer_rates_points, source
        )
        VALUES (
          ${id}::uuid,
          ${input.model_id}::uuid,
          ${ver!.next_version},
          coalesce(${input.effective_from ?? null}::timestamptz, now()),
          ${tx.json(input.supplier_rates_usd)},
          ${tx.json(input.customer_rates_usd)},
          ${input.customer_rates_points !== undefined && input.customer_rates_points !== null ? tx.json(input.customer_rates_points) : null},
          ${input.source}
        )
        RETURNING
          id,
          model_id,
          version,
          to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
          supplier_rates_usd,
          customer_rates_usd,
          customer_rates_points,
          source,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.create",
        targetType: "pricing_catalog",
        targetId: id,
        payload: { model_id: input.model_id, version: ver!.next_version, source: input.source },
        ip,
      });
      return mapPricing(row!);
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ pricing: entry }, 201);
  });

  app.post("/admin/v1/pricing/sync/preview", requireAdmin, async (c) => {
    const input = await parseJsonBody(c, pricingSyncPreviewInputSchema);
    const parsed = await fetchCommunityPricingCatalog(input.source, {
      catalogUrl: input.catalog_url,
      allowPrivate: deps.config.allowPrivateUpstream,
      privateCidrs: deps.config.privateUpstreamCidrs,
    });
    const currentRows = await deps.db<
      {
        model_id: string;
        public_id: string;
        supplier_rates_usd: ModelPricingRates | string | null;
      }[]
    >`
      SELECT
        m.id AS model_id,
        m.public_id,
        p.supplier_rates_usd
      FROM public.models m
      LEFT JOIN LATERAL (
        SELECT supplier_rates_usd
        FROM public.pricing_catalog
        WHERE model_id = m.id
        ORDER BY version DESC
        LIMIT 1
      ) p ON true
    `;
    const currentCatalog: CurrentPricingCatalogModel[] = currentRows.map((row) => ({
      model_id: row.model_id,
      public_id: row.public_id,
      supplier_rates_usd:
        row.supplier_rates_usd !== null ? parseJsonField(row.supplier_rates_usd, {}) : null,
    }));
    const preview = computePricingSyncDiff(parsed, currentCatalog, {
      markupBps: input.markup_bps,
      modelIds: input.model_ids,
    });
    return c.json(preview);
  });

  app.post("/admin/v1/pricing/sync/apply", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, pricingSyncApplyInputSchema);
    const ip = getClientIp(c);
    const entries = await deps.db.begin("isolation level read committed", async (tx) => {
      const modelIds = [...new Set(input.entries.map((entry) => entry.model_id))].sort();
      const lockedModels = await tx<{ id: string }[]>`
        SELECT id
        FROM public.models
        WHERE id = ANY(${tx.array(modelIds, "UUID")})
        ORDER BY id ASC
        FOR UPDATE
      `;
      const existingSet = new Set(lockedModels.map((m) => m.id));
      for (const id of modelIds) {
        if (!existingSet.has(id)) {
          throw new GatewayError(404, "model_not_found", `Model not found: ${id}`);
        }
      }
      const created: PricingCatalogEntryView[] = [];
      for (const item of input.entries) {
        const [ver] = await tx<{ next_version: number }[]>`
          SELECT coalesce(max(version), 0) + 1 AS next_version
          FROM public.pricing_catalog
          WHERE model_id = ${item.model_id}::uuid
        `;
        const id = fastUuidV7();
        const [row] = await tx<RawPricingRow[]>`
          INSERT INTO public.pricing_catalog (
            id, model_id, version, effective_from,
            supplier_rates_usd, customer_rates_usd, customer_rates_points, source
          )
          VALUES (
            ${id}::uuid,
            ${item.model_id}::uuid,
            ${ver!.next_version},
            coalesce(${input.effective_from ?? null}::timestamptz, now()),
            ${tx.json(item.supplier_rates_usd)},
            ${tx.json(item.customer_rates_usd)},
            ${item.customer_rates_points !== undefined && item.customer_rates_points !== null ? tx.json(item.customer_rates_points) : null},
            'SYNC'
          )
          RETURNING
            id,
            model_id,
            version,
            to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
            supplier_rates_usd,
            customer_rates_usd,
            customer_rates_points,
            source,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        `;
        created.push(mapPricing(row!));
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.sync_apply",
        targetType: "pricing_catalog",
        targetId: input.source,
        payload: {
          source: input.source,
          markup_bps: input.markup_bps,
          applied_count: created.length,
          model_ids: modelIds,
        },
        ip,
      });
      return created;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ applied_count: entries.length, entries });
  });
}
