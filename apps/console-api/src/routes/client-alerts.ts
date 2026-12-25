import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import {
  alertDeliveryStatusSchema,
  createAlertRuleInputSchema,
  GatewayError,
  updateAlertRuleInputSchema,
  UpstreamPreDispatchError,
  type AlertDeliveryView,
  type AlertRuleView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  inCidrs,
  isForbiddenPrivateHostname,
  isPublicAddress,
  normalizeHostnameForSsrf,
  safeFetch,
} from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  RateLimitExceededError,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const alertDeliveriesQuerySchema = z
  .object({
    rule_id: z.uuid().optional(),
    status: alertDeliveryStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const MAX_ALERT_RULES_PER_ORG = 50;
const ALERT_TEST_MAX_ATTEMPTS = 10;
const ALERT_TEST_WINDOW_SEC = 60;

type RawAlertDeliveryRow = Omit<AlertDeliveryView, "payload"> & {
  payload: Record<string, unknown> | string;
};

export function assertSafeAlertWebhookUrl(
  rawUrl: string,
  allowPrivate: boolean,
  privateCidrs: readonly string[] = [],
): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new GatewayError(400, "ssrf_blocked", "Invalid alert webhook URL");
  }
  if (url.username || url.password || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new GatewayError(
      400,
      "ssrf_blocked",
      "Alert webhook URL must use http or https without credentials",
    );
  }
  const host = normalizeHostnameForSsrf(url.hostname);
  if (!host) {
    throw new GatewayError(400, "ssrf_blocked", "Invalid alert webhook host");
  }
  const ipFamily = isIP(host);
  const permittedPrivate = allowPrivate || (ipFamily !== 0 && inCidrs(host, privateCidrs));
  if (!allowPrivate && url.protocol !== "https:") {
    throw new GatewayError(400, "ssrf_blocked", "Alert webhook URL requires HTTPS");
  }
  if (!permittedPrivate) {
    if (isForbiddenPrivateHostname(host)) {
      throw new GatewayError(
        400,
        "ssrf_blocked",
        "Private or internal webhook hostnames are forbidden",
      );
    }
    if (ipFamily !== 0 && !isPublicAddress(host)) {
      throw new GatewayError(
        400,
        "ssrf_blocked",
        "Private or non-public webhook addresses are forbidden",
      );
    }
  }
  return url;
}

function signTestPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

export function registerClientAlertRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/alerts/deliveries", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, alertDeliveriesQuerySchema);
    const rows = await deps.db<RawAlertDeliveryRow[]>`
      SELECT
        id,
        rule_id,
        organization_id,
        channel,
        status,
        payload,
        attempts,
        to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
        last_http_status,
        last_error,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(delivered_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS delivered_at
      FROM public.alert_deliveries
      WHERE organization_id = ${orgId}::uuid
        AND (${query.rule_id ?? null}::uuid IS NULL OR rule_id = ${query.rule_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit}
    `;
    return c.json({
      items: rows.map((row) => ({
        ...row,
        payload: parseJsonField<Record<string, unknown>>(row.payload, {}),
      })),
    });
  });

  app.get("/api/v1/orgs/:orgId/alerts", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rows = await deps.db<AlertRuleView[]>`
      SELECT
        id,
        organization_id,
        kind,
        threshold_atoms::text,
        webhook_url,
        notify_email,
        cooldown_seconds,
        enabled,
        to_char(last_triggered_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS last_triggered_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.alert_rules
      WHERE organization_id = ${orgId}::uuid
      ORDER BY created_at DESC, id DESC
    `;
    return c.json({ items: rows });
  });

  app.post("/api/v1/orgs/:orgId/alerts", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, createAlertRuleInputSchema);
    if (input.webhook_url) {
      assertSafeAlertWebhookUrl(input.webhook_url, deps.config.allowPrivateAlertWebhooks, []);
    }
    const ip = getClientIp(c);
    const alertRule = await deps.db.begin("isolation level read committed", async (tx) => {
      await tx`
        SELECT id FROM public.organizations WHERE id = ${orgId}::uuid FOR UPDATE
      `;
      const [countRow] = await tx<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.alert_rules
        WHERE organization_id = ${orgId}::uuid
      `;
      if (Number(countRow?.total ?? "0") >= MAX_ALERT_RULES_PER_ORG) {
        throw new GatewayError(
          400,
          "validation_error",
          `Organization cannot exceed ${MAX_ALERT_RULES_PER_ORG} alert rules`,
        );
      }
      const id = fastUuidV7();
      const [row] = await tx<AlertRuleView[]>`
        INSERT INTO public.alert_rules (
          id, organization_id, kind, threshold_atoms, webhook_url, notify_email,
          cooldown_seconds, enabled
        )
        VALUES (
          ${id}::uuid,
          ${orgId}::uuid,
          ${input.kind},
          ${input.threshold_atoms}::bigint,
          ${input.webhook_url ?? null},
          ${input.notify_email ?? null},
          ${input.cooldown_seconds},
          ${input.enabled}
        )
        RETURNING
          id,
          organization_id,
          kind,
          threshold_atoms::text,
          webhook_url,
          notify_email,
          cooldown_seconds,
          enabled,
          to_char(last_triggered_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS last_triggered_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "alert_rule.create",
        targetType: "alert_rule",
        targetId: row!.id,
        payload: {
          kind: row!.kind,
          threshold_atoms: row!.threshold_atoms,
          cooldown_seconds: row!.cooldown_seconds,
          enabled: row!.enabled,
        },
        ip,
      });
      return row!;
    });
    return c.json({ alert_rule: alertRule }, 201);
  });

  app.patch("/api/v1/orgs/:orgId/alerts/:ruleId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const ruleId = requireUuid(c.req.param("ruleId"), "ruleId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, updateAlertRuleInputSchema);
    if (input.webhook_url) {
      assertSafeAlertWebhookUrl(input.webhook_url, deps.config.allowPrivateAlertWebhooks, []);
    }
    const ip = getClientIp(c);
    const alertRule = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          kind: AlertRuleView["kind"];
          threshold_atoms: string;
          webhook_url: string | null;
          notify_email: string | null;
        }[]
      >`
        SELECT id, kind, threshold_atoms::text, webhook_url, notify_email
        FROM public.alert_rules
        WHERE id = ${ruleId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "alert_rule_not_found", "Alert rule not found");

      const nextWebhook =
        input.webhook_url !== undefined ? input.webhook_url : existing.webhook_url;
      const nextEmail =
        input.notify_email !== undefined ? input.notify_email : existing.notify_email;
      if (!nextWebhook && !nextEmail) {
        throw new GatewayError(
          400,
          "validation_error",
          "Alert rule requires webhook_url or notify_email",
        );
      }
      const nextThreshold = input.threshold_atoms ?? existing.threshold_atoms;
      if (existing.kind === "ERROR_RATE" && BigInt(nextThreshold) > 10_000n) {
        throw new GatewayError(
          400,
          "validation_error",
          "ERROR_RATE threshold_atoms cannot exceed 10000",
        );
      }

      const update = createSqlUpdateBuilder();
      if (input.threshold_atoms !== undefined) {
        update.set("threshold_atoms", input.threshold_atoms, "::bigint");
      }
      if (input.webhook_url !== undefined) update.set("webhook_url", input.webhook_url);
      if (input.notify_email !== undefined) update.set("notify_email", input.notify_email);
      if (input.cooldown_seconds !== undefined) {
        update.set("cooldown_seconds", input.cooldown_seconds);
      }
      if (input.enabled !== undefined) update.set("enabled", input.enabled);
      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }
      update.setRaw("updated_at = now()");
      const ruleIdParam = update.addParam(ruleId);
      const orgIdParam = update.addParam(orgId);
      const [row] = await tx.unsafe<AlertRuleView[]>(
        `UPDATE public.alert_rules
         SET ${update.toSetClause()}
         WHERE id = ${ruleIdParam}::uuid AND organization_id = ${orgIdParam}::uuid
         RETURNING
           id,
           organization_id,
           kind,
           threshold_atoms::text,
           webhook_url,
           notify_email,
           cooldown_seconds,
           enabled,
           to_char(last_triggered_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_triggered_at,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
           to_char(updated_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS updated_at`,
        update.params,
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "alert_rule.update",
        targetType: "alert_rule",
        targetId: ruleId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return row!;
    });
    return c.json({ alert_rule: alertRule });
  });

  app.delete("/api/v1/orgs/:orgId/alerts/:ruleId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const ruleId = requireUuid(c.req.param("ruleId"), "ruleId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      const deleted = await tx<{ id: string }[]>`
        DELETE FROM public.alert_rules
        WHERE id = ${ruleId}::uuid AND organization_id = ${orgId}::uuid
        RETURNING id
      `;
      if (deleted.length === 0) {
        throw new GatewayError(404, "alert_rule_not_found", "Alert rule not found");
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "alert_rule.delete",
        targetType: "alert_rule",
        targetId: ruleId,
        payload: { deleted: true },
        ip,
      });
    });
    return c.json({ deleted: true });
  });

  app.post("/api/v1/orgs/:orgId/alerts/:ruleId/test", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const ruleId = requireUuid(c.req.param("ruleId"), "ruleId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);

    const decision = await deps.authRateLimiter.checkAndConsumeIpAttempt({
      scope: "client",
      ip: getClientIp(c) ?? "unknown",
      bucket: `alert_test:${orgId}`,
      maxAttempts: ALERT_TEST_MAX_ATTEMPTS,
      windowSec: ALERT_TEST_WINDOW_SEC,
    });
    if (!decision.allowed) {
      throw new RateLimitExceededError(
        "Too many alert test requests; please try again later",
        decision.retryAfterSec,
      );
    }

    const [rule] = await deps.db<
      { id: string; kind: AlertRuleView["kind"]; webhook_url: string | null }[]
    >`
      SELECT id, kind, webhook_url
      FROM public.alert_rules
      WHERE id = ${ruleId}::uuid AND organization_id = ${orgId}::uuid
    `;
    if (!rule) throw new GatewayError(404, "alert_rule_not_found", "Alert rule not found");
    if (!rule.webhook_url) {
      throw new GatewayError(400, "webhook_url_missing", "Alert rule does not have a webhook_url");
    }

    const parsedUrl = assertSafeAlertWebhookUrl(
      rule.webhook_url,
      deps.config.allowPrivateAlertWebhooks,
      [],
    );
    const nowIso = new Date().toISOString();
    const payload = {
      event: "alert.test",
      rule_id: rule.id,
      organization_id: orgId,
      kind: rule.kind,
      triggered_at: nowIso,
    };
    const rawBody = JSON.stringify(payload);
    const signature = signTestPayload(rawBody, deps.config.alertSigningSecret);
    const startedAt = performance.now();
    let ok = false;
    let httpStatus: number | null = null;
    let errorMessage: string | null = null;

    try {
      const send = deps.upstreamFetch;
      const res = await safeFetch(
        parsedUrl,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-stg-alert-signature": signature,
          },
          body: rawBody,
          signal: AbortSignal.timeout(5_000),
        },
        deps.config.allowPrivateAlertWebhooks,
        [],
        send ? (u, init) => send(u, init) : fetch,
      );
      httpStatus = res.status;
      await res.body?.cancel().catch(() => undefined);
      ok = res.status >= 200 && res.status < 300;
      if (!ok) errorMessage = `http_${res.status}`;
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError && error.code === "unsafe_upstream") {
        throw new GatewayError(400, "ssrf_blocked", error.message);
      }
      errorMessage =
        error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
    }

    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const deliveryId = fastUuidV7();
    await deps.db`
      INSERT INTO public.alert_deliveries (
        id, rule_id, organization_id, channel, status, payload,
        attempts, next_attempt_at, last_http_status, last_error, delivered_at
      )
      VALUES (
        ${deliveryId}::uuid,
        ${rule.id}::uuid,
        ${orgId}::uuid,
        'WEBHOOK',
        ${ok ? "DELIVERED" : "FAILED"},
        ${deps.db.json(payload)},
        1,
        now(),
        ${httpStatus},
        ${errorMessage},
        ${ok ? nowIso : null}::timestamptz
      )
    `;

    return c.json({
      ok,
      http_status: httpStatus,
      latency_ms: latencyMs,
      error: errorMessage,
      delivery_id: deliveryId,
    });
  });
}
