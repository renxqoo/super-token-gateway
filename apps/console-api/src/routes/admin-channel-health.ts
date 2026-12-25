import {
  channelHealthEventKindSchema,
  channelTestInputSchema,
  GatewayError,
  UpstreamPreDispatchError,
  upsertChannelRuntimeOverrideInputSchema,
  type ChannelHealthEventView,
  type ChannelRuntimeOverrideView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  fetchProviderBalance,
  type ChannelConnectionTestResult,
  type UpstreamBalanceSnapshot,
} from "@gateway/providers";
import type { SQL } from "bun";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseOptionalJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { executeChannelTestProbe, loadChannelAndSecret } from "../lib/channel-probe.ts";
import { createSessionMiddleware } from "../security.ts";
import { queryChannelHealthTimeseries } from "./admin-channel-health-metrics.ts";
import { queryChannelHealthSummary } from "./admin-channel-health-sla.ts";

export { loadChannelAndSecret };

const balanceRefreshBodySchema = z.object({ channel_key_id: z.uuid().optional() }).strict();

const healthSummaryQuerySchema = z
  .object({
    channel_id: z.uuid().optional(),
    model: z.string().min(1).max(150).optional(),
    window: z.enum(["15m", "1h", "6h", "24h", "7d"]).default("1h"),
  })
  .strict();

const healthTimeseriesQuerySchema = z
  .object({
    channel_id: z.uuid().optional(),
    model: z.string().min(1).max(150).optional(),
    window: z.enum(["15m", "1h", "6h", "24h", "7d"]).optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    bucket: z.enum(["minute", "hour", "day"]).optional(),
    granularity: z.enum(["minute", "hour", "day"]).optional(),
  })
  .strict();

const healthEventsQuerySchema = z
  .object({
    channel_id: z.uuid().optional(),
    event_type: channelHealthEventKindSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type RawHealthEventRow = Omit<ChannelHealthEventView, "detail"> & {
  detail: Record<string, unknown> | string;
  channel_name?: string | null | undefined;
  channel_key_label?: string | null | undefined;
  cursor_ts?: string | undefined;
};

function mapHealthEvent(row: RawHealthEventRow) {
  return {
    id: row.id,
    channel_id: row.channel_id,
    channel_key_id: row.channel_key_id,
    ...(row.channel_name !== undefined ? { channel_name: row.channel_name } : {}),
    ...(row.channel_key_label !== undefined ? { channel_key_label: row.channel_key_label } : {}),
    event_type: row.event_type,
    http_status: row.http_status,
    latency_ms: row.latency_ms,
    error_code: row.error_code,
    detail: parseJsonField<Record<string, unknown>>(row.detail, {}),
    created_at: row.created_at,
  };
}

async function insertHealthEvent(
  sql: SQL,
  entry: {
    readonly channelId: string;
    readonly channelKeyId?: string | null | undefined;
    readonly eventType: string;
    readonly httpStatus?: number | null | undefined;
    readonly latencyMs?: number | null | undefined;
    readonly errorCode?: string | null | undefined;
    readonly detail: Record<string, unknown>;
  },
): Promise<string> {
  const id = fastUuidV7();
  await sql`
    INSERT INTO public.channel_health_events (
      id, channel_id, channel_key_id, event_type, http_status, latency_ms, error_code, detail
    )
    VALUES (
      ${id}::uuid, ${entry.channelId}::uuid, ${entry.channelKeyId ?? null}::uuid,
      ${entry.eventType}, ${entry.httpStatus ?? null}, ${entry.latencyMs ?? null},
      ${entry.errorCode ?? null}, ${sql.json(entry.detail)}
    )
  `;
  return id;
}

export function registerAdminChannelHealthRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/channels/health/summary", requireAdmin, async (c) => {
    const query = parseQuery(c, healthSummaryQuerySchema);
    return c.json(await queryChannelHealthSummary(deps.db, query));
  });

  app.get("/admin/v1/channels/health/timeseries", requireAdmin, async (c) => {
    const query = parseQuery(c, healthTimeseriesQuerySchema);
    return c.json(await queryChannelHealthTimeseries(deps.db, query));
  });

  app.get("/admin/v1/channels/health/events", requireAdmin, async (c) => {
    const query = parseQuery(c, healthEventsQuerySchema);
    const rows = await deps.db<RawHealthEventRow[]>`
      SELECT
        e.id, e.channel_id, e.channel_key_id,
        c.name AS channel_name, k.label AS channel_key_label,
        e.event_type, e.http_status, e.latency_ms, e.error_code, e.detail,
        to_char(e.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(e.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts
      FROM public.channel_health_events e
      LEFT JOIN public.channels c ON c.id = e.channel_id
      LEFT JOIN public.channel_keys k ON k.id = e.channel_key_id
      WHERE (${query.channel_id ?? null}::uuid IS NULL OR e.channel_id = ${query.channel_id ?? null}::uuid)
        AND (${query.event_type ?? null}::text IS NULL OR e.event_type = ${query.event_type ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (e.created_at, e.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT ${query.limit + 1}
    `;
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({ before_created_at: last.cursor_ts ?? last.created_at, before_id: last.id }),
      mapHealthEvent,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.post("/admin/v1/channels/:channelId/test", requireAdmin, async (c) => {
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseOptionalJsonBody(c, channelTestInputSchema, {});
    const { channel, routingPolicy, secret, keyId } = await loadChannelAndSecret(
      deps.db,
      deps,
      channelId,
      { channelKeyId: input.channel_key_id, explicitSecret: input.secret },
    );

    let upstreamModel = input.upstream_model;
    if (input.mode === "chat_minimal" && !upstreamModel) {
      const [routeRow] = await deps.db<{ upstream_model_id: string }[]>`
        SELECT upstream_model_id FROM public.model_routes
        WHERE channel_id = ${channelId}::uuid
        ORDER BY enabled DESC, priority DESC, weight DESC, created_at ASC LIMIT 1
      `;
      upstreamModel = routeRow?.upstream_model_id;
      if (!upstreamModel) {
        throw new GatewayError(
          400,
          "upstream_model_required",
          "Provide upstream_model or configure a model route on this channel for chat_minimal testing",
        );
      }
    }

    let result: ChannelConnectionTestResult;
    try {
      result = await executeChannelTestProbe({
        mode: input.mode,
        channel,
        routingPolicy,
        secret,
        upstreamModel,
        deps,
      });
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
        throw new GatewayError(400, "ssrf_blocked", error.message);
      }
      throw error;
    }

    await insertHealthEvent(deps.db, {
      channelId,
      channelKeyId: keyId,
      eventType: result.ok ? "PROBE_OK" : "PROBE_FAIL",
      httpStatus: result.http_status,
      latencyMs: result.latency_ms,
      errorCode: result.error_code,
      detail: {
        manual_test: true,
        mode: input.mode,
        ...(upstreamModel ? { upstream_model: upstreamModel } : {}),
        models_count: result.models_count,
        error_message: result.error_message,
      },
    });
    return c.json(result);
  });

  app.post("/admin/v1/channels/:channelId/balance/refresh", requireAdmin, async (c) => {
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseOptionalJsonBody(c, balanceRefreshBodySchema, {});
    const { channel, routingPolicy, secret } = await loadChannelAndSecret(
      deps.db,
      deps,
      channelId,
      { channelKeyId: input.channel_key_id, allowMissingKey: true },
    );

    let snapshot: UpstreamBalanceSnapshot;
    try {
      snapshot = await fetchProviderBalance({
        providerPreset: channel.provider_preset,
        baseUrl: channel.base_url,
        routingPolicy,
        secret,
        allowPrivateUpstream: deps.config.allowPrivateUpstream,
        privateUpstreamCidrs: deps.config.privateUpstreamCidrs,
        fetchImpl: deps.upstreamFetch,
      });
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
        throw new GatewayError(400, "ssrf_blocked", error.message);
      }
      throw error;
    }

    await deps.db`
      UPDATE public.channels SET upstream_balance_snapshot = ${deps.db.json(snapshot)}
      WHERE id = ${channelId}::uuid
    `;
    return c.json({ channel_id: channelId, upstream_balance_snapshot: snapshot });
  });

  app.post("/admin/v1/channels/:channelId/circuit/reset", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [channel] = await tx<
        { id: string; name: string; auto_disabled_reason: string | null }[]
      >`
        SELECT id, name, auto_disabled_reason FROM public.channels
        WHERE id = ${channelId}::uuid FOR UPDATE
      `;
      if (!channel) throw new GatewayError(404, "channel_not_found", "Channel not found");

      const resetKeys = await tx<{ id: string }[]>`
        UPDATE public.channel_keys
        SET cooldown_until = NULL, consecutive_failures = 0, last_error_code = NULL
        WHERE channel_id = ${channelId}::uuid RETURNING id
      `;
      await tx`
        UPDATE public.channels
        SET enabled = CASE WHEN auto_disabled_reason IS NOT NULL THEN true ELSE enabled END,
            auto_disabled_reason = NULL
        WHERE id = ${channelId}::uuid
      `;

      const eventId = await insertHealthEvent(tx, {
        channelId,
        eventType: "CIRCUIT_RESET",
        detail: {
          actor_user_id: auth.user.id,
          reset_keys: resetKeys.length,
          cleared_auto_disabled_reason: channel.auto_disabled_reason,
        },
      });
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.circuit_reset",
        targetType: "channel",
        targetId: channelId,
        payload: {
          channel_name: channel.name,
          reset_keys: resetKeys.length,
          cleared_auto_disabled_reason: channel.auto_disabled_reason,
          event_id: eventId,
        },
        ip,
      });
      return { eventId, resetKeys: resetKeys.length };
    });

    const configEpoch = await deps.invalidator.bumpConfigEpoch();
    return c.json({
      channel_id: channelId,
      reset_keys: outcome.resetKeys,
      event_id: outcome.eventId,
      config_epoch: configEpoch,
    });
  });

  app.put("/admin/v1/channels/:channelId/runtime-override", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseJsonBody(c, upsertChannelRuntimeOverrideInputSchema);
    const ip = getClientIp(c);

    const override = await deps.db.begin("isolation level read committed", async (tx) => {
      const [ch] = await tx<{ id: string; name: string }[]>`
        SELECT id, name FROM public.channels WHERE id = ${channelId}::uuid
      `;
      if (!ch) throw new GatewayError(404, "channel_not_found", "Channel not found");

      const [row] = await tx<ChannelRuntimeOverrideView[]>`
        INSERT INTO public.channel_runtime_overrides (
          channel_id, forced_status, weight_override, priority_override,
          reason, expires_at, updated_by_user_id, updated_at
        )
        VALUES (
          ${channelId}::uuid, ${input.forced_status}, ${input.weight_override ?? null},
          ${input.priority_override ?? null}, ${input.reason ?? null},
          ${input.expires_at ?? null}::timestamptz, ${auth.user.id}::uuid, now()
        )
        ON CONFLICT (channel_id) DO UPDATE SET
          forced_status = EXCLUDED.forced_status, weight_override = EXCLUDED.weight_override,
          priority_override = EXCLUDED.priority_override, reason = EXCLUDED.reason,
          expires_at = EXCLUDED.expires_at, updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
        RETURNING channel_id, forced_status, weight_override, priority_override, reason,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          updated_by_user_id, to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;
      const detail = {
        forced_status: input.forced_status,
        weight_override: input.weight_override ?? null,
        priority_override: input.priority_override ?? null,
        reason: input.reason ?? null,
        expires_at: input.expires_at ?? null,
      };
      await insertHealthEvent(tx, {
        channelId,
        eventType: "RUNTIME_OVERRIDE",
        detail: { action: "upsert", ...detail },
      });
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.runtime_override.upsert",
        targetType: "channel",
        targetId: channelId,
        payload: { channel_name: ch.name, ...detail },
        ip,
      });
      return row!;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ override });
  });

  app.delete("/admin/v1/channels/:channelId/runtime-override", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const ip = getClientIp(c);

    const deleted = await deps.db.begin("isolation level read committed", async (tx) => {
      const [ch] = await tx<{ id: string; name: string }[]>`
        SELECT id, name FROM public.channels WHERE id = ${channelId}::uuid
      `;
      if (!ch) throw new GatewayError(404, "channel_not_found", "Channel not found");

      const removed = await tx<{ channel_id: string; forced_status: string }[]>`
        DELETE FROM public.channel_runtime_overrides WHERE channel_id = ${channelId}::uuid
        RETURNING channel_id, forced_status
      `;
      await insertHealthEvent(tx, {
        channelId,
        eventType: "RUNTIME_OVERRIDE",
        detail: {
          action: "delete",
          deleted: removed.length > 0,
          previous_forced_status: removed[0]?.forced_status ?? null,
        },
      });
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.runtime_override.delete",
        targetType: "channel",
        targetId: channelId,
        payload: { channel_name: ch.name, deleted: removed.length > 0 },
        ip,
      });
      return removed.length > 0;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel_id: channelId, deleted });
  });
}
