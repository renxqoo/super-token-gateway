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
  resolveChannelProvider,
  testChannelConnection,
  type UpstreamBalanceSnapshot,
} from "@gateway/providers";
import { decryptWithKeyring } from "@gateway/runtime";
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
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const balanceRefreshBodySchema = z
  .object({
    channel_key_id: z.uuid().optional(),
  })
  .strict();

const healthSummaryQuerySchema = z
  .object({
    channel_id: z.uuid().optional(),
    window: z.enum(["15m", "1h", "6h", "24h", "7d"]).default("24h"),
  })
  .strict();

const healthTimeseriesQuerySchema = z
  .object({
    channel_id: z.uuid().optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    bucket: z.enum(["hour", "day"]).optional(),
    granularity: z.enum(["hour", "day"]).optional(),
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

type ChannelMetaRow = {
  id: string;
  name: string;
  provider_preset: string;
  base_url: string;
  routing_policy: Record<string, unknown> | string;
  enabled: boolean;
  auto_disabled_reason: string | null;
};

type ChannelKeySecretRow = {
  id: string;
  encrypted_secret: string;
  enabled: boolean;
};

type SummaryChannelRow = {
  id: string;
  name: string;
  provider_preset: string;
  enabled: boolean;
  auto_disabled_reason: string | null;
  soft_budget_usd_atoms: string | null;
  soft_budget_currency: string;
  soft_budget_window: "DAILY" | "MONTHLY" | null;
  upstream_balance_snapshot: UpstreamBalanceSnapshot | string | null;
  priority: number;
  weight: number;
};

type SummaryKeyAggRow = {
  channel_id: string;
  total_keys: string;
  enabled_keys: string;
  healthy_keys: string;
  cooled_keys: string;
};

type SummaryMetricRow = {
  channel_id: string;
  request_count: string;
  error_count: string;
  avg_latency_ms: string | null;
  avg_ttft_ms: string | null;
  supplier_cost_usd_atoms: string;
};

type RawHealthEventRow = Omit<ChannelHealthEventView, "detail"> & {
  detail: Record<string, unknown> | string;
  channel_name?: string | null | undefined;
  channel_key_label?: string | null | undefined;
};

type TimeseriesRow = {
  bucket: string;
  request_count: string;
  error_count: string;
  avg_latency_ms: string | null;
  p95_latency_ms: string | null;
  avg_ttft_ms: string | null;
  p95_ttft_ms: string | null;
};

const WINDOW_HOURS: Readonly<Record<"15m" | "1h" | "6h" | "24h" | "7d", number>> = {
  "15m": 0.25,
  "1h": 1,
  "6h": 6,
  "24h": 24,
  "7d": 168,
};

function roundNullable(raw: string | null): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export async function loadChannelAndSecret(
  db: SQL,
  deps: ConsoleDeps,
  channelId: string,
  options: {
    readonly channelKeyId?: string | undefined;
    readonly explicitSecret?: string | undefined;
    readonly allowMissingKey?: boolean | undefined;
  } = {},
): Promise<{
  readonly channel: ChannelMetaRow;
  readonly routingPolicy: Record<string, unknown>;
  readonly secret: string;
  readonly keyId: string | null;
}> {
  const [channel] = await db<ChannelMetaRow[]>`
    SELECT id, name, provider_preset, base_url, routing_policy, enabled, auto_disabled_reason
    FROM public.channels
    WHERE id = ${channelId}::uuid
  `;
  if (!channel) {
    throw new GatewayError(404, "channel_not_found", "Channel not found");
  }
  const routingPolicy = parseJsonField<Record<string, unknown>>(channel.routing_policy, {});

  if (options.explicitSecret !== undefined) {
    return { channel, routingPolicy, secret: options.explicitSecret, keyId: null };
  }

  let keyRow: ChannelKeySecretRow | undefined;
  if (options.channelKeyId) {
    const [found] = await db<ChannelKeySecretRow[]>`
      SELECT id, encrypted_secret, enabled
      FROM public.channel_keys
      WHERE id = ${options.channelKeyId}::uuid AND channel_id = ${channelId}::uuid
    `;
    if (!found) {
      throw new GatewayError(404, "channel_key_not_found", "Channel key not found");
    }
    keyRow = found;
  } else {
    const [found] = await db<ChannelKeySecretRow[]>`
      SELECT id, encrypted_secret, enabled
      FROM public.channel_keys
      WHERE channel_id = ${channelId}::uuid
      ORDER BY enabled DESC, weight DESC, created_at ASC
      LIMIT 1
    `;
    keyRow = found;
  }

  if (!keyRow) {
    const resolved = resolveChannelProvider(channel.provider_preset, {
      base_url: channel.base_url,
      routing_policy: routingPolicy,
    });
    const authScheme = resolved?.provider.config.auth.scheme;
    if (options.allowMissingKey || authScheme === "none") {
      return { channel, routingPolicy, secret: "", keyId: null };
    }
    throw new GatewayError(400, "no_channel_key", "Channel has no configured API key");
  }

  const secret = decryptWithKeyring(
    keyRow.encrypted_secret,
    deps.config.encryptionKeyring,
    `channel_key:${channelId}:${keyRow.id}`,
  );
  return { channel, routingPolicy, secret, keyId: keyRow.id };
}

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

export function registerAdminChannelHealthRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/channels/health/summary", requireAdmin, async (c) => {
    const query = parseQuery(c, healthSummaryQuerySchema);
    const windowHours = WINDOW_HOURS[query.window];
    const windowStartIso = new Date(Date.now() - windowHours * 3_600_000).toISOString();

    const [channels, keyAggs, overrides, metrics, latestEvents] = await Promise.all([
      deps.db<SummaryChannelRow[]>`
        SELECT
          id,
          name,
          provider_preset,
          enabled,
          auto_disabled_reason,
          soft_budget_usd_atoms::text,
          soft_budget_currency,
          soft_budget_window,
          upstream_balance_snapshot,
          priority,
          weight
        FROM public.channels
        WHERE (${query.channel_id ?? null}::uuid IS NULL OR id = ${query.channel_id ?? null}::uuid)
        ORDER BY priority DESC, created_at ASC
      `,
      deps.db<SummaryKeyAggRow[]>`
        SELECT
          channel_id,
          count(*)::text AS total_keys,
          count(*) FILTER (WHERE enabled)::text AS enabled_keys,
          count(*) FILTER (WHERE enabled AND (cooldown_until IS NULL OR cooldown_until <= now()))::text AS healthy_keys,
          count(*) FILTER (WHERE enabled AND cooldown_until IS NOT NULL AND cooldown_until > now())::text AS cooled_keys
        FROM public.channel_keys
        WHERE (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
        GROUP BY channel_id
      `,
      deps.db<ChannelRuntimeOverrideView[]>`
        SELECT
          channel_id,
          forced_status,
          weight_override,
          priority_override,
          reason,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          updated_by_user_id,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.channel_runtime_overrides
        WHERE (expires_at IS NULL OR expires_at > now())
          AND (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
      `,
      deps.db<SummaryMetricRow[]>`
        SELECT
          channel_id,
          count(*)::text AS request_count,
          count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
          avg(latency_ms)::text AS avg_latency_ms,
          avg(ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS avg_ttft_ms,
          coalesce(sum(supplier_cost_usd_atoms), 0)::text AS supplier_cost_usd_atoms
        FROM public.usage_charges
        WHERE channel_id IS NOT NULL
          AND created_at >= ${windowStartIso}::timestamptz
          AND (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
        GROUP BY channel_id
      `,
      deps.db<RawHealthEventRow[]>`
        SELECT DISTINCT ON (channel_id)
          id,
          channel_id,
          channel_key_id,
          event_type,
          http_status,
          latency_ms,
          error_code,
          detail,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.channel_health_events
        WHERE (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
        ORDER BY channel_id, created_at DESC, id DESC
      `,
    ]);

    const keyMap = new Map(keyAggs.map((row) => [row.channel_id, row]));
    const overrideMap = new Map(overrides.map((row) => [row.channel_id, row]));
    const metricMap = new Map(metrics.map((row) => [row.channel_id, row]));
    const eventMap = new Map(latestEvents.map((row) => [row.channel_id, mapHealthEvent(row)]));

    const items = channels.map((ch) => {
      const k = keyMap.get(ch.id);
      const totalKeys = Number(k?.total_keys ?? "0");
      const enabledKeys = Number(k?.enabled_keys ?? "0");
      const healthyKeys = Number(k?.healthy_keys ?? "0");
      const cooledKeys = Number(k?.cooled_keys ?? "0");
      const override = overrideMap.get(ch.id) ?? null;
      const m = metricMap.get(ch.id);
      const reqCount = Number(m?.request_count ?? "0");
      const errCount = Number(m?.error_count ?? "0");
      const errorRate = reqCount > 0 ? Math.round((errCount / reqCount) * 10_000) / 10_000 : 0;

      let status: "healthy" | "degraded" | "open" | "draining" | "disabled" | "auto_disabled" =
        "healthy";
      if (!ch.enabled) {
        status = ch.auto_disabled_reason ? "auto_disabled" : "disabled";
      } else if (override?.forced_status === "DISABLED") {
        status = "disabled";
      } else if (override?.forced_status === "DRAINING") {
        status = "draining";
      } else if (enabledKeys > 0 && healthyKeys === 0) {
        status = "open";
      } else if (cooledKeys > 0) {
        status = "degraded";
      }

      const recentMetrics = {
        request_count: reqCount,
        error_count: errCount,
        error_rate: errorRate,
        avg_latency_ms: roundNullable(m?.avg_latency_ms ?? null),
        avg_ttft_ms: roundNullable(m?.avg_ttft_ms ?? null),
        supplier_cost_usd_atoms: m?.supplier_cost_usd_atoms ?? "0",
      };

      return {
        channel_id: ch.id,
        channel_name: ch.name,
        provider_preset: ch.provider_preset,
        enabled: ch.enabled,
        status,
        priority: ch.priority,
        weight: ch.weight,
        auto_disabled_reason: ch.auto_disabled_reason,
        soft_budget_usd_atoms: ch.soft_budget_usd_atoms,
        soft_budget_currency: ch.soft_budget_currency,
        soft_budget_window: ch.soft_budget_window,
        upstream_balance_snapshot:
          ch.upstream_balance_snapshot === null || ch.upstream_balance_snapshot === undefined
            ? null
            : parseJsonField(ch.upstream_balance_snapshot, null),
        keys: {
          total: totalKeys,
          enabled: enabledKeys,
          healthy: healthyKeys,
          cooled: cooledKeys,
        },
        runtime_override: override,
        metrics: recentMetrics,
        metrics_24h: recentMetrics,
        last_event: eventMap.get(ch.id) ?? null,
      };
    });

    return c.json({ window: query.window, items });
  });

  app.get("/admin/v1/channels/health/timeseries", requireAdmin, async (c) => {
    const query = parseQuery(c, healthTimeseriesQuerySchema);
    const bucket = query.bucket ?? query.granularity ?? "hour";
    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const defaultSpanMs = bucket === "day" ? 30 * 86_400_000 : 24 * 3_600_000;
    const fromIso = query.from ?? new Date(Date.parse(toIso) - defaultSpanMs).toISOString();
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    if (fromMs > toMs) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }
    if (toMs - fromMs > 93 * 86_400_000) {
      throw new GatewayError(400, "invalid_date_range", "Date range cannot exceed 93 days");
    }

    const truncUnit = bucket === "day" ? "day" : "hour";
    const rows = await deps.db<TimeseriesRow[]>`
      SELECT
        to_char(date_trunc(${truncUnit}, created_at AT TIME ZONE 'UTC'), ${TS_ISO_FMT}) AS bucket,
        count(*)::text AS request_count,
        count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
        avg(latency_ms)::text AS avg_latency_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms)::text AS p95_latency_ms,
        avg(ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS avg_ttft_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY ttft_ms) FILTER (WHERE ttft_ms IS NOT NULL)::text AS p95_ttft_ms
      FROM public.usage_charges
      WHERE channel_id IS NOT NULL
        AND created_at >= ${fromIso}::timestamptz
        AND created_at <= ${toIso}::timestamptz
        AND (${query.channel_id ?? null}::uuid IS NULL OR channel_id = ${query.channel_id ?? null}::uuid)
      GROUP BY 1
      ORDER BY 1 ASC
    `;

    const items = rows.map((row) => {
      const requestCount = Number(row.request_count);
      const errorCount = Number(row.error_count);
      return {
        bucket: row.bucket,
        request_count: requestCount,
        error_count: errorCount,
        error_rate:
          requestCount > 0 ? Math.round((errorCount / requestCount) * 10_000) / 10_000 : 0,
        avg_latency_ms: roundNullable(row.avg_latency_ms),
        p95_latency_ms: roundNullable(row.p95_latency_ms),
        avg_ttft_ms: roundNullable(row.avg_ttft_ms),
        p95_ttft_ms: roundNullable(row.p95_ttft_ms),
      };
    });

    return c.json({
      channel_id: query.channel_id ?? null,
      from: fromIso,
      to: toIso,
      bucket,
      items,
    });
  });

  app.get("/admin/v1/channels/health/events", requireAdmin, async (c) => {
    const query = parseQuery(c, healthEventsQuerySchema);
    const rows = await deps.db<RawHealthEventRow[]>`
      SELECT
        e.id,
        e.channel_id,
        e.channel_key_id,
        c.name AS channel_name,
        k.label AS channel_key_label,
        e.event_type,
        e.http_status,
        e.latency_ms,
        e.error_code,
        e.detail,
        to_char(e.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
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
    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit).map(mapHealthEvent);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.post("/admin/v1/channels/:channelId/test", requireAdmin, async (c) => {
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseOptionalJsonBody(c, channelTestInputSchema, {});
    const { channel, routingPolicy, secret, keyId } = await loadChannelAndSecret(
      deps.db,
      deps,
      channelId,
      {
        channelKeyId: input.channel_key_id,
        explicitSecret: input.secret,
      },
    );

    let result;
    try {
      result = await testChannelConnection({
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

    const eventId = fastUuidV7();
    await deps.db`
      INSERT INTO public.channel_health_events (
        id, channel_id, channel_key_id, event_type, http_status, latency_ms, error_code, detail
      )
      VALUES (
        ${eventId}::uuid,
        ${channelId}::uuid,
        ${keyId}::uuid,
        ${result.ok ? "PROBE_OK" : "PROBE_FAIL"},
        ${result.http_status},
        ${result.latency_ms},
        ${result.error_code},
        ${deps.db.json({
          manual_test: true,
          models_count: result.models_count,
          error_message: result.error_message,
        })}
      )
    `;

    return c.json(result);
  });

  app.post("/admin/v1/channels/:channelId/balance/refresh", requireAdmin, async (c) => {
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseOptionalJsonBody(c, balanceRefreshBodySchema, {});
    const { channel, routingPolicy, secret } = await loadChannelAndSecret(
      deps.db,
      deps,
      channelId,
      {
        channelKeyId: input.channel_key_id,
        allowMissingKey: true,
      },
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
      UPDATE public.channels
      SET upstream_balance_snapshot = ${deps.db.json(snapshot)}
      WHERE id = ${channelId}::uuid
    `;

    return c.json({
      channel_id: channelId,
      upstream_balance_snapshot: snapshot,
    });
  });

  app.post("/admin/v1/channels/:channelId/circuit/reset", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [channel] = await tx<
        { id: string; name: string; auto_disabled_reason: string | null }[]
      >`
        SELECT id, name, auto_disabled_reason
        FROM public.channels
        WHERE id = ${channelId}::uuid
        FOR UPDATE
      `;
      if (!channel) {
        throw new GatewayError(404, "channel_not_found", "Channel not found");
      }

      const resetKeys = await tx<{ id: string }[]>`
        UPDATE public.channel_keys
        SET cooldown_until = NULL, consecutive_failures = 0, last_error_code = NULL
        WHERE channel_id = ${channelId}::uuid
        RETURNING id
      `;

      await tx`
        UPDATE public.channels
        SET
          enabled = CASE WHEN auto_disabled_reason IS NOT NULL THEN true ELSE enabled END,
          auto_disabled_reason = NULL
        WHERE id = ${channelId}::uuid
      `;

      const eventId = fastUuidV7();
      await tx`
        INSERT INTO public.channel_health_events (
          id, channel_id, channel_key_id, event_type, detail
        )
        VALUES (
          ${eventId}::uuid,
          ${channelId}::uuid,
          NULL,
          'CIRCUIT_RESET',
          ${tx.json({
            actor_user_id: auth.user.id,
            reset_keys: resetKeys.length,
            cleared_auto_disabled_reason: channel.auto_disabled_reason,
          })}
        )
      `;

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
          ${channelId}::uuid,
          ${input.forced_status},
          ${input.weight_override ?? null},
          ${input.priority_override ?? null},
          ${input.reason ?? null},
          ${input.expires_at ?? null}::timestamptz,
          ${auth.user.id}::uuid,
          now()
        )
        ON CONFLICT (channel_id) DO UPDATE SET
          forced_status = EXCLUDED.forced_status,
          weight_override = EXCLUDED.weight_override,
          priority_override = EXCLUDED.priority_override,
          reason = EXCLUDED.reason,
          expires_at = EXCLUDED.expires_at,
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = now()
        RETURNING
          channel_id,
          forced_status,
          weight_override,
          priority_override,
          reason,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          updated_by_user_id,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;

      const eventId = fastUuidV7();
      await tx`
        INSERT INTO public.channel_health_events (id, channel_id, event_type, detail)
        VALUES (
          ${eventId}::uuid,
          ${channelId}::uuid,
          'RUNTIME_OVERRIDE',
          ${tx.json({
            action: "upsert",
            forced_status: input.forced_status,
            weight_override: input.weight_override ?? null,
            priority_override: input.priority_override ?? null,
            reason: input.reason ?? null,
            expires_at: input.expires_at ?? null,
          })}
        )
      `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.runtime_override.upsert",
        targetType: "channel",
        targetId: channelId,
        payload: {
          channel_name: ch.name,
          forced_status: input.forced_status,
          weight_override: input.weight_override ?? null,
          priority_override: input.priority_override ?? null,
          reason: input.reason ?? null,
          expires_at: input.expires_at ?? null,
        },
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
        DELETE FROM public.channel_runtime_overrides
        WHERE channel_id = ${channelId}::uuid
        RETURNING channel_id, forced_status
      `;

      const eventId = fastUuidV7();
      await tx`
        INSERT INTO public.channel_health_events (id, channel_id, event_type, detail)
        VALUES (
          ${eventId}::uuid,
          ${channelId}::uuid,
          'RUNTIME_OVERRIDE',
          ${tx.json({
            action: "delete",
            deleted: removed.length > 0,
            previous_forced_status: removed[0]?.forced_status ?? null,
          })}
        )
      `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.runtime_override.delete",
        targetType: "channel",
        targetId: channelId,
        payload: {
          channel_name: ch.name,
          deleted: removed.length > 0,
        },
        ip,
      });

      return removed.length > 0;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel_id: channelId, deleted });
  });
}
