import { parseAsyncTaskUuid } from "@gateway/billing";
import {
  asyncTaskOperationSchema,
  asyncTaskStatusSchema,
  customerAsyncTaskResult,
  GatewayError,
} from "@gateway/contracts";
import type { ChannelRoutingPolicy } from "@gateway/db";
import { buildAsyncTaskCancelUrl, resolveChannelProvider } from "@gateway/providers";
import { decryptWithKeyring, safeFetch } from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const clientAsyncTasksQuerySchema = z
  .object({
    status: asyncTaskStatusSchema.optional(),
    operation: asyncTaskOperationSchema.optional(),
    model_public_id: z.string().trim().min(1).max(150).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type RawClientAsyncTaskRow = {
  id: string;
  request_id: string;
  charge_id: string | null;
  organization_id: string;
  api_key_id: string | null;
  model_public_id: string;
  operation: "videos" | "batches";
  status: "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  user_cancelled: boolean;
  failure_category: string | null;
  refund_eligibility: string;
  refund_tx_id: string | null;
  result_json: Record<string, unknown> | string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  cursor_ts?: string | undefined;
};

function mapClientAsyncTask(row: RawClientAsyncTaskRow) {
  return {
    id: `task_${row.id}`,
    request_id: row.request_id,
    charge_id: row.charge_id,
    organization_id: row.organization_id,
    api_key_id: row.api_key_id,
    model_public_id: row.model_public_id,
    operation: row.operation,
    status: row.status,
    user_cancelled: row.user_cancelled,
    failure_category: row.failure_category,
    refund_eligibility: row.refund_eligibility,
    refund_tx_id: row.refund_tx_id,
    result_json: customerAsyncTaskResult(
      row.status,
      row.result_json === null || row.result_json === undefined
        ? null
        : parseJsonField<Record<string, unknown> | null>(row.result_json, null),
    ),
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  };
}

async function sendBestEffortConsoleUpstreamCancel(
  deps: ConsoleDeps,
  target: { channelId: string; channelKeyId: string; upstreamTaskId: string },
): Promise<void> {
  const [chan] = await deps.db<
    {
      provider_preset: string;
      base_url: string;
      routing_policy: ChannelRoutingPolicy | string | null;
      encrypted_secret: string;
    }[]
  >`
    SELECT c.provider_preset, c.base_url, c.routing_policy, k.encrypted_secret
    FROM public.channels c
    JOIN public.channel_keys k ON k.channel_id = c.id
    WHERE c.id = ${target.channelId}::uuid
      AND k.id = ${target.channelKeyId}::uuid
    LIMIT 1
  `;
  if (!chan) return;
  const resolved = resolveChannelProvider(chan.provider_preset, {
    base_url: chan.base_url,
    routing_policy: parseJsonField<ChannelRoutingPolicy>(chan.routing_policy, {}),
  });
  if (!resolved) return;
  let secret: string;
  try {
    secret = decryptWithKeyring(
      chan.encrypted_secret,
      deps.config.encryptionKeyring,
      `channel_key:${target.channelId}:${target.channelKeyId}`,
    );
  } catch {
    return;
  }
  const url = buildAsyncTaskCancelUrl(
    resolved.baseUrl,
    resolved.provider.config,
    target.upstreamTaskId,
  );
  if (url.origin !== new URL(resolved.baseUrl).origin) return;
  const headers: Record<string, string> = {
    accept: "application/json",
    ...resolved.provider.config.extra_headers,
  };
  const auth = resolved.provider.config.auth;
  if (auth.scheme === "bearer" && secret) {
    headers.authorization = `Bearer ${secret}`;
  } else if (auth.scheme === "header" && secret) {
    headers[auth.header_name] = `${auth.prefix ?? ""}${secret}`;
  } else if (auth.scheme === "query" && secret) {
    url.searchParams.set(auth.param_name, secret);
  } else if (auth.scheme === "azure_key" && secret && !secret.startsWith("{")) {
    headers["api-key"] = secret;
    if (auth.default_api_version) url.searchParams.set("api-version", auth.default_api_version);
  } else if (auth.scheme !== "none") {
    return;
  }
  try {
    const res = await safeFetch(
      url,
      { method: "POST", headers, signal: AbortSignal.timeout(5_000) },
      deps.config.allowPrivateUpstream,
      deps.config.privateUpstreamCidrs,
      deps.upstreamFetch ?? fetch,
    );
    await res.body?.cancel().catch(() => undefined);
  } catch {
    void 0;
  }
}

export function registerClientAsyncTaskRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/async-tasks", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;
    const query = parseQuery(c, clientAsyncTasksQuerySchema);

    const rows = await deps.db<RawClientAsyncTaskRow[]>`
      SELECT
        id,
        request_id,
        charge_id,
        organization_id,
        api_key_id,
        model_public_id,
        operation,
        status,
        user_cancelled,
        failure_category,
        refund_eligibility,
        refund_tx_id,
        result_json,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
        to_char(completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
      FROM public.async_tasks
      WHERE organization_id = ${orgId}::uuid
        AND (
          ${memberFilter}::uuid IS NULL
          OR api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${orgId}::uuid
              AND member_user_id = ${memberFilter}::uuid
          )
        )
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (${query.operation ?? null}::text IS NULL OR operation = ${query.operation ?? null}::text)
        AND (${query.model_public_id ?? null}::text IS NULL OR model_public_id = ${query.model_public_id ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items = sliced.map(mapClientAsyncTask);
    const lastRaw = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && lastRaw
          ? { before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at, before_id: lastRaw.id }
          : null,
    });
  });

  app.post("/api/v1/orgs/:orgId/async-tasks/:taskId/cancel", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const taskUuid = parseAsyncTaskUuid(c.req.param("taskId"));
    if (!taskUuid) {
      throw new GatewayError(404, "async_task_not_found", "Async task not found");
    }
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          status: RawClientAsyncTaskRow["status"];
          api_key_id: string | null;
          channel_id: string | null;
          channel_key_id: string | null;
          upstream_task_id: string | null;
        }[]
      >`
        SELECT id, status, api_key_id, channel_id, channel_key_id, upstream_task_id
        FROM public.async_tasks
        WHERE id = ${taskUuid}::uuid
          AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "async_task_not_found", "Async task not found");
      }
      if (actor.role === "MEMBER") {
        if (!existing.api_key_id) {
          throw new GatewayError(403, "forbidden", "Cannot cancel another member's async task");
        }
        const [ownedKey] = await tx<{ id: string }[]>`
          SELECT id
          FROM public.api_keys
          WHERE id = ${existing.api_key_id}::uuid
            AND organization_id = ${orgId}::uuid
            AND member_user_id = ${auth.user.id}::uuid
        `;
        if (!ownedKey) {
          throw new GatewayError(403, "forbidden", "Cannot cancel another member's async task");
        }
      }
      if (existing.status !== "QUEUED" && existing.status !== "PROCESSING") {
        throw new GatewayError(
          409,
          "async_task_not_cancellable",
          "Only queued or processing async tasks can be cancelled",
        );
      }

      const [updated] = await tx<RawClientAsyncTaskRow[]>`
        UPDATE public.async_tasks
        SET
          user_cancelled = true,
          status = 'CANCELLED',
          failure_category = 'USER_CANCELLED',
          refund_eligibility = 'DENIED_USER_CANCELLED',
          completed_at = COALESCE(completed_at, now()),
          updated_at = now()
        WHERE id = ${existing.id}::uuid
          AND organization_id = ${orgId}::uuid
          AND status IN ('QUEUED', 'PROCESSING')
        RETURNING
          id, request_id, charge_id, organization_id, api_key_id,
          model_public_id, operation, status, user_cancelled,
          failure_category, refund_eligibility, refund_tx_id, result_json,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
          to_char(completed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS completed_at
      `;
      if (!updated) {
        throw new GatewayError(
          409,
          "async_task_not_cancellable",
          "Async task transitioned before cancellation completed",
        );
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "async_task.cancel",
        targetType: "async_task",
        targetId: existing.id,
        payload: { previous_status: existing.status },
        ip,
      });
      return {
        task: mapClientAsyncTask(updated),
        upstream:
          existing.channel_id && existing.channel_key_id && existing.upstream_task_id
            ? {
                channelId: existing.channel_id,
                channelKeyId: existing.channel_key_id,
                upstreamTaskId: existing.upstream_task_id,
              }
            : null,
      };
    });

    if (outcome.upstream) {
      await sendBestEffortConsoleUpstreamCancel(deps, outcome.upstream);
    }
    return c.json({ task: outcome.task });
  });
}
