import {
  createModelInputSchema,
  createModelRouteInputSchema,
  GatewayError,
  updateModelInputSchema,
  updateModelRouteInputSchema,
  type ModelRouteView,
  type ModelView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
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

const MODEL_COLUMNS = `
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

type RawModelRow = Omit<ModelView, "default_tpm_limit"> & {
  default_tpm_limit: string | number | null;
};

function mapModel(row: RawModelRow): ModelView {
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

const ROUTE_COLUMNS = `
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

type RawRouteRow = Omit<
  ModelRouteView,
  "request_policy" | "retry_policy" | "fallback_subsidy_policy"
> & {
  request_policy: Record<string, unknown> | string;
  retry_policy: Record<string, unknown> | string;
  fallback_subsidy_policy: Record<string, unknown> | string;
};

function mapRoute(row: RawRouteRow): ModelRouteView {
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

export function registerAdminCatalogRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/models", requireAdmin, async (c) => {
    const rows = await deps.db.unsafe<RawModelRow[]>(
      `SELECT ${MODEL_COLUMNS} FROM public.models ORDER BY public_id ASC`,
    );
    return c.json({ items: rows.map(mapModel) });
  });

  app.post("/admin/v1/models", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createModelInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);
    const model = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<RawModelRow[]>(
        `INSERT INTO public.models (
           id, public_id, display_name, provider_family, capabilities, allowed_operations,
           context_window, max_output_tokens,
           default_rpm_limit, default_tpm_limit, default_max_concurrency, enabled
         )
         VALUES ($1::uuid, $2, $3, $4, $5::text[], $6::text[], $7, $8, $9, $10::bigint, $11, $12)
         RETURNING ${MODEL_COLUMNS}`,
        [
          id,
          input.public_id,
          input.display_name,
          input.provider_family,
          input.capabilities,
          input.allowed_operations,
          input.context_window,
          input.max_output_tokens,
          input.default_rpm_limit ?? null,
          input.default_tpm_limit !== undefined && input.default_tpm_limit !== null
            ? String(input.default_tpm_limit)
            : null,
          input.default_max_concurrency ?? null,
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
      return mapModel(row!);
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
    if (input.allowed_operations !== undefined) {
      push("allowed_operations", input.allowed_operations, "::text[]");
    }
    if (input.context_window !== undefined) push("context_window", input.context_window);
    if (input.max_output_tokens !== undefined) push("max_output_tokens", input.max_output_tokens);
    if (input.default_rpm_limit !== undefined) push("default_rpm_limit", input.default_rpm_limit);
    if (input.default_tpm_limit !== undefined) {
      push(
        "default_tpm_limit",
        input.default_tpm_limit !== null ? String(input.default_tpm_limit) : null,
        "::bigint",
      );
    }
    if (input.default_max_concurrency !== undefined) {
      push("default_max_concurrency", input.default_max_concurrency);
    }
    if (input.enabled !== undefined) push("enabled", input.enabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const ip = getClientIp(c);
    const model = await deps.db.begin("isolation level read committed", async (tx) => {
      params.push(modelId);
      const [row] = await tx.unsafe<RawModelRow[]>(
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
      return mapModel(row);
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
    const rows = await deps.db.unsafe<RawRouteRow[]>(
      `SELECT ${ROUTE_COLUMNS}
       FROM public.model_routes
       WHERE ($1::uuid IS NULL OR model_id = $1::uuid)
         AND ($2::uuid IS NULL OR channel_id = $2::uuid)
       ORDER BY priority DESC, weight DESC, id ASC`,
      [modelId, channelId],
    );
    return c.json({ items: rows.map(mapRoute) });
  });

  app.post("/admin/v1/routes", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createModelRouteInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);
    const route = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<RawRouteRow[]>(
        `INSERT INTO public.model_routes (
           id, model_id, channel_id, upstream_model_id, operations,
           request_policy, retry_policy, fallback_subsidy_policy,
           priority, weight, enabled
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4, $5::text[],
           $6::jsonb, $7::jsonb, $8::jsonb,
           $9, $10, $11
         )
         RETURNING ${ROUTE_COLUMNS}`,
        [
          id,
          input.model_id,
          input.channel_id,
          input.upstream_model_id,
          input.operations,
          input.request_policy ?? {},
          input.retry_policy ?? {},
          input.fallback_subsidy_policy ?? {},
          input.priority,
          input.weight,
          input.enabled,
        ],
      );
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
      return mapRoute(row!);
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
    const push = (col: string, val: unknown, cast = "") => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (input.upstream_model_id !== undefined) push("upstream_model_id", input.upstream_model_id);
    if (input.operations !== undefined) push("operations", input.operations, "::text[]");
    if (input.request_policy !== undefined) {
      push("request_policy", input.request_policy, "::jsonb");
    }
    if (input.retry_policy !== undefined) {
      push("retry_policy", input.retry_policy, "::jsonb");
    }
    if (input.fallback_subsidy_policy !== undefined) {
      push("fallback_subsidy_policy", input.fallback_subsidy_policy, "::jsonb");
    }
    if (input.priority !== undefined) push("priority", input.priority);
    if (input.weight !== undefined) push("weight", input.weight);
    if (input.enabled !== undefined) push("enabled", input.enabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const ip = getClientIp(c);
    const route = await deps.db.begin("isolation level read committed", async (tx) => {
      params.push(routeId);
      const [row] = await tx.unsafe<RawRouteRow[]>(
        `UPDATE public.model_routes
         SET ${sets.join(", ")}
         WHERE id = $${params.length}::uuid
         RETURNING ${ROUTE_COLUMNS}`,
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
      return mapRoute(row);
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
}
