import {
  channelHealthEventKindSchema,
  channelTestInputSchema,
  GatewayError,
  geminiModelRoutePrefixes,
  publicInferencePaths,
  readBounded,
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
  type ChannelConnectionTestResult,
  type UpstreamBalanceSnapshot,
} from "@gateway/providers";
import { decryptWithKeyring, safeFetch } from "@gateway/runtime";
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
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { queryChannelHealthTimeseries } from "./admin-channel-health-metrics.ts";
import { queryChannelHealthSummary } from "./admin-channel-health-sla.ts";

const balanceRefreshBodySchema = z
  .object({
    channel_key_id: z.uuid().optional(),
  })
  .strict();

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

type RawHealthEventRow = Omit<ChannelHealthEventView, "detail"> & {
  detail: Record<string, unknown> | string;
  channel_name?: string | null | undefined;
  channel_key_label?: string | null | undefined;
  cursor_ts?: string | undefined;
};

const utf8Decoder = new TextDecoder();

function joinChatProbeUrl(baseUrl: string, relPath: string): URL {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new UpstreamPreDispatchError("unsafe_upstream", "Invalid upstream URL");
  }
  const normalizedBase = base.pathname.replace(/\/+$/, "");
  const normalizedRel = relPath.startsWith("/") ? relPath : `/${relPath}`;
  if (normalizedBase && normalizedRel.startsWith(`${normalizedBase}/`)) {
    return new URL(normalizedRel, base.origin);
  }
  return new URL(`${normalizedBase}${normalizedRel}`, base.origin);
}

async function runMinimalChatProbe(input: {
  readonly providerPreset: string;
  readonly baseUrl: string;
  readonly routingPolicy: Record<string, unknown>;
  readonly secret: string;
  readonly upstreamModel: string;
  readonly allowPrivateUpstream: boolean;
  readonly privateUpstreamCidrs: readonly string[];
  readonly fetchImpl?: typeof fetch | undefined;
}): Promise<ChannelConnectionTestResult> {
  const testedAt = new Date().toISOString();
  const resolved = resolveChannelProvider(input.providerPreset, {
    base_url: input.baseUrl,
    routing_policy: input.routingPolicy,
  });
  if (!resolved) {
    return {
      ok: false,
      http_status: null,
      latency_ms: 0,
      error_code: "unsupported_probe_provider",
      error_message: `Unknown provider preset: ${input.providerPreset}`,
      models_count: null,
      tested_at: testedAt,
    };
  }
  const config = resolved.provider.config;
  const rawPath =
    config.base_dialect === "anthropic_messages"
      ? (config.endpoints.messages?.path ??
        config.endpoints.chat?.path ??
        config.endpoints.default?.path ??
        publicInferencePaths.messages)
      : config.base_dialect === "openai_responses"
        ? (config.endpoints.responses?.path ??
          config.endpoints.chat?.path ??
          config.endpoints.default?.path ??
          publicInferencePaths.responses)
        : config.base_dialect === "gemini"
          ? (config.endpoints.gemini?.path ??
            config.endpoints.default?.path ??
            `${geminiModelRoutePrefixes[0]}${encodeURIComponent(input.upstreamModel)}:generateContent`)
          : (config.endpoints.chat?.path ??
            config.endpoints.default?.path ??
            publicInferencePaths.chat);
  const encodedModel = encodeURIComponent(input.upstreamModel);
  const relPath = rawPath
    .replaceAll("${encoded_model}", encodedModel)
    .replaceAll("${model}", encodedModel);
  const url = joinChatProbeUrl(resolved.baseUrl, relPath);
  const headers: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    ...config.extra_headers,
  };
  const auth = config.auth;
  if (auth.scheme === "bearer") {
    if (input.secret) headers.authorization = `Bearer ${input.secret}`;
  } else if (auth.scheme === "header") {
    if (input.secret) headers[auth.header_name] = `${auth.prefix ?? ""}${input.secret}`;
  } else if (auth.scheme === "query") {
    if (input.secret) url.searchParams.set(auth.param_name, input.secret);
  } else if (auth.scheme === "azure_key" && input.secret && !input.secret.startsWith("{")) {
    headers["api-key"] = input.secret;
    if (auth.default_api_version) url.searchParams.set("api-version", auth.default_api_version);
  } else if (auth.scheme !== "none") {
    return {
      ok: false,
      http_status: null,
      latency_ms: 0,
      error_code: "unsupported_probe_auth",
      error_message: `Provider preset ${input.providerPreset} does not support chat_minimal probing`,
      models_count: null,
      tested_at: testedAt,
    };
  }
  const payload =
    config.base_dialect === "gemini"
      ? { contents: [{ role: "user", parts: [{ text: "ping" }] }] }
      : config.base_dialect === "openai_responses"
        ? { model: input.upstreamModel, max_output_tokens: 1, input: "ping" }
        : {
            model: input.upstreamModel,
            max_tokens: 1,
            messages: [{ role: "user", content: "ping" }],
          };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("probe_timeout")), 10_000);
  timer.unref?.();
  const startedAt = performance.now();
  const send = input.fetchImpl;
  try {
    const response = await safeFetch(
      url,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      },
      input.allowPrivateUpstream,
      input.privateUpstreamCidrs,
      send ? (targetUrl, init) => send(targetUrl, init) : fetch,
    );
    const bytes = await readBounded(response.body, 1024 * 1024, controller.signal).catch(
      () => new Uint8Array(0),
    );
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const text = bytes.byteLength > 0 ? utf8Decoder.decode(bytes) : "";
    let parsed: Record<string, unknown> | null = null;
    try {
      const raw = text.trim() ? (JSON.parse(text) as unknown) : null;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      parsed = null;
    }
    const errRec =
      parsed?.error && typeof parsed.error === "object" && !Array.isArray(parsed.error)
        ? (parsed.error as Record<string, unknown>)
        : null;
    if (response.status >= 200 && response.status < 300 && !errRec) {
      return {
        ok: true,
        http_status: response.status,
        latency_ms: latencyMs,
        error_code: null,
        error_message: null,
        models_count: null,
        tested_at: testedAt,
      };
    }
    const errMsg =
      (typeof errRec?.message === "string" && errRec.message.trim()) ||
      (typeof parsed?.message === "string" && parsed.message.trim()) ||
      text.trim().slice(0, 1000) ||
      `Upstream returned HTTP ${response.status}`;
    return {
      ok: false,
      http_status: response.status,
      latency_ms: latencyMs,
      error_code: `upstream_http_${response.status}`,
      error_message: errMsg.slice(0, 1000),
      models_count: null,
      tested_at: testedAt,
    };
  } catch (error) {
    if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
      throw error;
    }
    const latencyMs = Math.max(1, Math.ceil(performance.now() - startedAt));
    const code =
      error instanceof UpstreamPreDispatchError
        ? error.code
        : controller.signal.aborted
          ? "probe_timeout"
          : "probe_network_error";
    return {
      ok: false,
      http_status: null,
      latency_ms: latencyMs,
      error_code: code,
      error_message: (error instanceof Error ? error.message : String(error)).slice(0, 1000),
      models_count: null,
      tested_at: testedAt,
    };
  } finally {
    clearTimeout(timer);
  }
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
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items = sliced.map(mapHealthEvent);
    const lastRaw = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && lastRaw
          ? { before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at, before_id: lastRaw.id }
          : null,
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

    let upstreamModel = input.upstream_model;
    if (input.mode === "chat_minimal" && !upstreamModel) {
      const [routeRow] = await deps.db<{ upstream_model_id: string }[]>`
        SELECT upstream_model_id
        FROM public.model_routes
        WHERE channel_id = ${channelId}::uuid
        ORDER BY enabled DESC, priority DESC, weight DESC, created_at ASC
        LIMIT 1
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
      result =
        input.mode === "chat_minimal"
          ? await runMinimalChatProbe({
              providerPreset: channel.provider_preset,
              baseUrl: channel.base_url,
              routingPolicy,
              secret,
              upstreamModel: upstreamModel!,
              allowPrivateUpstream: deps.config.allowPrivateUpstream,
              privateUpstreamCidrs: deps.config.privateUpstreamCidrs,
              fetchImpl: deps.upstreamFetch,
            })
          : await testChannelConnection({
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
          mode: input.mode,
          ...(upstreamModel ? { upstream_model: upstreamModel } : {}),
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
