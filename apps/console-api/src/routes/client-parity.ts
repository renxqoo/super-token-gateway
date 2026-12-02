import { Hono } from "hono";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import {
  canReadEnterpriseFinance,
  isSafePublicWebhookUrl,
  recordAuditLog,
  requireBillingAccountAccess,
  requireOrgMember,
} from "../auth.ts";
import {
  alertDeliveries,
  alertRules,
  billingAccountPreferences,
  consoleAuditLogs,
  orgBillingProfiles,
  sessions,
  users,
} from "../db/schema.ts";
import {
  nonNegativeAtomsSchema,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const updateProfileSchema = z
  .object({
    display_name: z.string().trim().min(1).max(120),
  })
  .strict();

const preferencesSchema = z
  .object({
    default_provider_sort: z.enum(["default", "price", "latency", "throughput"]).optional(),
    allowed_providers: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
    ignored_providers: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
    fallback_models: z.array(z.string().trim().min(1).max(150)).max(10).optional(),
    zdr_only: z.boolean().optional(),
    playground_presets: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
  })
  .strict();

const billingProfileSchema = z
  .object({
    legal_name: z.string().trim().max(200).default(""),
    tax_id: z.string().trim().max(100).default(""),
    billing_email: z.string().trim().max(200).default(""),
    address_line1: z.string().trim().max(300).default(""),
    city: z.string().trim().max(120).default(""),
    country: z.string().trim().max(120).default(""),
  })
  .strict();

const clientPlaygroundSchema = z
  .object({
    protocol: z.enum(["chat", "responses", "messages", "gemini"]).default("chat"),
    model: z.string().trim().min(1).max(150),
    api_key: z.string().trim().min(1).max(256).optional(),
    body: z.record(z.string(), z.unknown()),
  })
  .strict();

const playgroundKeyCache = new Map<string, { key: string; expiresAt: number }>();

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function playgroundTarget(
  gatewayBaseUrl: string,
  protocol: "chat" | "responses" | "messages" | "gemini",
  model: string,
  stream: boolean,
): { url: string; headers: (apiKey: string) => Record<string, string> } {
  const base = gatewayBaseUrl.replace(/\/+$/, "");
  if (protocol === "responses") {
    return {
      url: `${base}/v1/responses`,
      headers: (apiKey) => ({
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      }),
    };
  }
  if (protocol === "messages") {
    return {
      url: `${base}/v1/messages`,
      headers: (apiKey) => ({
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      }),
    };
  }
  if (protocol === "gemini") {
    const action = stream ? "streamGenerateContent" : "generateContent";
    const qs = stream ? "?alt=sse" : "";
    return {
      url: `${base}/v1beta/models/${encodeURIComponent(model)}:${action}${qs}`,
      headers: (apiKey) => ({
        "x-goog-api-key": apiKey,
        "content-type": "application/json",
      }),
    };
  }
  return {
    url: `${base}/v1/chat/completions`,
    headers: (apiKey) => ({
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    }),
  };
}

export function createClientParityRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  const updateAlertSchema = z
    .object({
      threshold_atoms: nonNegativeAtomsSchema.optional(),
      webhook_url: z
        .url()
        .max(2048)
        .refine((v) => deps.config.allowPrivateAlertWebhooks || isSafePublicWebhookUrl(v), {
          message: "webhook_url must be a public HTTPS URL",
        })
        .nullable()
        .optional(),
      enabled: z.boolean().optional(),
    })
    .strict();

  app.get("/meta", (c) =>
    c.json({
      gateway_public_url: deps.config.gatewayPublicUrl,
      protocols: ["chat", "responses", "messages", "gemini"],
      registration_enabled: Boolean(deps.config.registrationSigningSecret),
      mail_enabled: Boolean(deps.config.mail),
    }),
  );

  app.patch("/auth/me", auth, async (c) => {
    const user = c.get("user");
    const body = await parseJsonBody(c, updateProfileSchema);
    const [updated] = await deps.orm
      .update(users)
      .set({ displayName: body.display_name, updatedAt: sql`now()` })
      .where(eq(users.id, user.id))
      .returning({
        id: users.id,
        email: users.email,
        display_name: users.displayName,
        is_platform_admin: users.isPlatformAdmin,
      });
    await recordAuditLog(deps.orm, {
      actor: user,
      action: "auth.profile_update",
      targetType: "user",
      targetId: user.id,
    });
    return c.json({ user: updated });
  });

  app.get("/auth/sessions", auth, async (c) => {
    const user = c.get("user");
    const items = await deps.orm
      .select({
        id: sessions.id,
        scope: sessions.scope,
        expires_at: sessions.expiresAt,
        refresh_expires_at: sessions.refreshExpiresAt,
        user_agent: sessions.userAgent,
        ip_address: sessions.ipAddress,
        created_at: sessions.createdAt,
      })
      .from(sessions)
      .where(
        and(eq(sessions.userId, user.id), eq(sessions.scope, "CLIENT"), isNull(sessions.revokedAt)),
      )
      .orderBy(desc(sessions.createdAt))
      .limit(50);
    return c.json({ items });
  });

  app.delete("/auth/sessions/:sessionId", auth, async (c) => {
    const user = c.get("user");
    const sessionId = parseUuid(c.req.param("sessionId"), "sessionId");
    const updated = await deps.orm
      .update(sessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(eq(sessions.id, sessionId), eq(sessions.userId, user.id), isNull(sessions.revokedAt)),
      )
      .returning({ id: sessions.id });
    if (updated.length === 0) throw new GatewayError(404, "not_found", "Session not found");
    return c.json({ id: sessionId, revoked: true });
  });

  app.get("/billing-accounts/:billingAccountId/request-logs", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (!billingAccount.gatewaySynced) {
      return c.json({ items: [], next_cursor: null });
    }
    const page = (await deps.gateway.listRequestLogs({
      limit: c.req.query("limit") ?? "50",
      request_id: c.req.query("request_id"),
      model: c.req.query("model"),
      outcome: c.req.query("outcome"),
      before_started_at: c.req.query("before_started_at"),
      before_request_id: c.req.query("before_request_id"),
    })) as { items?: Record<string, unknown>[]; next_cursor?: unknown };
    const full = canReadEnterpriseFinance(role);
    const items = (page.items ?? [])
      .filter((item) => {
        if (item.billing_account_id !== billingAccount.gatewayBillingAccountId) return false;
        if (enterpriseMemberId && !full && item.enterprise_member_id !== enterpriseMemberId) {
          return false;
        }
        return true;
      })
      .map((item) => ({
        request_id: item.request_id,
        billing_request_id: item.billing_request_id ?? null,
        billing_account_id: billingAccountId,
        api_key_id: item.api_key_id ?? null,
        model: item.model ?? null,
        operation: item.operation ?? null,
        started_at: item.started_at ?? null,
        duration_ms: item.duration_ms ?? null,
        status: item.status ?? null,
        error_code: item.error_code ?? null,
        error_message: item.error_message ?? null,
      }));
    return c.json({ items, next_cursor: page.next_cursor ?? null });
  });

  app.get("/orgs/:orgId/audit-logs", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const items = await deps.orm
      .select({
        id: consoleAuditLogs.id,
        actor_email: consoleAuditLogs.actorEmail,
        action: consoleAuditLogs.action,
        target_type: consoleAuditLogs.targetType,
        target_id: consoleAuditLogs.targetId,
        metadata: consoleAuditLogs.metadata,
        created_at: consoleAuditLogs.createdAt,
      })
      .from(consoleAuditLogs)
      .where(eq(consoleAuditLogs.orgId, orgId))
      .orderBy(desc(consoleAuditLogs.createdAt))
      .limit(limit)
      .offset(offset);
    return c.json({ items, limit, offset });
  });

  app.patch("/billing-accounts/:billingAccountId/alerts/:ruleId", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const ruleId = parseUuid(c.req.param("ruleId"), "ruleId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(c, updateAlertSchema);
    const [updated] = await deps.orm
      .update(alertRules)
      .set({
        ...(body.threshold_atoms !== undefined ? { thresholdAtoms: body.threshold_atoms } : {}),
        ...(body.webhook_url !== undefined ? { webhookUrl: body.webhook_url } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        updatedAt: sql`now()`,
      })
      .where(and(eq(alertRules.id, ruleId), eq(alertRules.billingAccountId, billingAccountId)))
      .returning({
        id: alertRules.id,
        billingAccountId: alertRules.billingAccountId,
        kind: alertRules.kind,
        thresholdAtoms: alertRules.thresholdAtoms,
        webhookConfigured: sql<boolean>`${alertRules.webhookUrl} IS NOT NULL`,
        enabled: alertRules.enabled,
        lastTriggeredAt: alertRules.lastTriggeredAt,
        createdAt: alertRules.createdAt,
        updatedAt: alertRules.updatedAt,
      });
    if (!updated) throw new GatewayError(404, "not_found", "Alert rule not found");
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "alert.update",
      targetType: "alert_rule",
      targetId: ruleId,
    });
    return c.json(updated);
  });

  app.post("/billing-accounts/:billingAccountId/alerts/:ruleId/test", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const ruleId = parseUuid(c.req.param("ruleId"), "ruleId");
    const { role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const [rule] = await deps.orm
      .select()
      .from(alertRules)
      .where(and(eq(alertRules.id, ruleId), eq(alertRules.billingAccountId, billingAccountId)))
      .limit(1);
    if (!rule) throw new GatewayError(404, "not_found", "Alert rule not found");
    const deliveryId = crypto.randomUUID();
    const payload = {
      event: "alert.test",
      rule_id: rule.id,
      kind: rule.kind,
      billing_account_id: billingAccountId,
      threshold_atoms: rule.thresholdAtoms,
      triggered_at: new Date().toISOString(),
    };
    const [delivery] = await deps.orm
      .insert(alertDeliveries)
      .values({
        id: deliveryId,
        ruleId: rule.id,
        billingAccountId,
        status: rule.webhookUrl ? "PENDING" : "RECORDED",
        webhookUrl: rule.webhookUrl,
        payload,
      })
      .returning({
        id: alertDeliveries.id,
        ruleId: alertDeliveries.ruleId,
        status: alertDeliveries.status,
        createdAt: alertDeliveries.createdAt,
      });
    return c.json({ ok: true, delivery }, 201);
  });

  app.get("/billing-accounts/:billingAccountId/preferences", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(deps.orm, user.id, billingAccountId);
    const [row] = await deps.orm
      .select()
      .from(billingAccountPreferences)
      .where(eq(billingAccountPreferences.billingAccountId, billingAccountId))
      .limit(1);
    return c.json({
      billing_account_id: billingAccountId,
      default_provider_sort: row?.defaultProviderSort ?? "default",
      allowed_providers: row?.allowedProviders ?? [],
      ignored_providers: row?.ignoredProviders ?? [],
      fallback_models: row?.fallbackModels ?? [],
      zdr_only: row?.zdrOnly ?? false,
      playground_presets: row?.playgroundPresets ?? [],
      updated_at: row?.updatedAt?.toISOString() ?? null,
    });
  });

  app.put("/billing-accounts/:billingAccountId/preferences", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "DEVELOPER"],
    );
    const body = await parseJsonBody(c, preferencesSchema);
    const [existing] = await deps.orm
      .select()
      .from(billingAccountPreferences)
      .where(eq(billingAccountPreferences.billingAccountId, billingAccountId))
      .limit(1);
    const values = {
      billingAccountId,
      defaultProviderSort: body.default_provider_sort ?? existing?.defaultProviderSort ?? "default",
      allowedProviders: body.allowed_providers ?? existing?.allowedProviders ?? [],
      ignoredProviders: body.ignored_providers ?? existing?.ignoredProviders ?? [],
      fallbackModels: body.fallback_models ?? existing?.fallbackModels ?? [],
      zdrOnly: body.zdr_only ?? existing?.zdrOnly ?? false,
      playgroundPresets: body.playground_presets ?? existing?.playgroundPresets ?? [],
      updatedAt: new Date(),
    };
    await deps.orm
      .insert(billingAccountPreferences)
      .values(values)
      .onConflictDoUpdate({
        target: billingAccountPreferences.billingAccountId,
        set: {
          defaultProviderSort: values.defaultProviderSort,
          allowedProviders: values.allowedProviders,
          ignoredProviders: values.ignoredProviders,
          fallbackModels: values.fallbackModels,
          zdrOnly: values.zdrOnly,
          playgroundPresets: values.playgroundPresets,
          updatedAt: values.updatedAt,
        },
      });
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "billing_account.preferences_update",
      targetType: "billing_account",
      targetId: billingAccountId,
    });
    return c.json({
      billing_account_id: billingAccountId,
      default_provider_sort: values.defaultProviderSort,
      allowed_providers: values.allowedProviders,
      ignored_providers: values.ignoredProviders,
      fallback_models: values.fallbackModels,
      zdr_only: values.zdrOnly,
      playground_presets: values.playgroundPresets,
      updated_at: values.updatedAt.toISOString(),
    });
  });

  app.get("/orgs/:orgId/billing-profile", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const [row] = await deps.orm
      .select()
      .from(orgBillingProfiles)
      .where(eq(orgBillingProfiles.orgId, orgId))
      .limit(1);
    return c.json({
      org_id: orgId,
      legal_name: row?.legalName ?? "",
      tax_id: row?.taxId ?? "",
      billing_email: row?.billingEmail ?? "",
      address_line1: row?.addressLine1 ?? "",
      city: row?.city ?? "",
      country: row?.country ?? "",
      updated_at: row?.updatedAt?.toISOString() ?? null,
    });
  });

  app.put("/orgs/:orgId/billing-profile", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const body = await parseJsonBody(c, billingProfileSchema);
    const updatedAt = new Date();
    await deps.orm
      .insert(orgBillingProfiles)
      .values({
        orgId,
        legalName: body.legal_name,
        taxId: body.tax_id,
        billingEmail: body.billing_email,
        addressLine1: body.address_line1,
        city: body.city,
        country: body.country,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: orgBillingProfiles.orgId,
        set: {
          legalName: body.legal_name,
          taxId: body.tax_id,
          billingEmail: body.billing_email,
          addressLine1: body.address_line1,
          city: body.city,
          country: body.country,
          updatedAt,
        },
      });
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId,
      action: "org.billing_profile_update",
      targetType: "organization",
      targetId: orgId,
    });
    return c.json({
      org_id: orgId,
      ...body,
      updated_at: updatedAt.toISOString(),
    });
  });

  app.get("/billing-accounts/:billingAccountId/export", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const kind = c.req.query("type") === "transactions" ? "transactions" : "charges";
    if (kind === "transactions") {
      if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
        throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
      }
      const raw = billingAccount.gatewaySynced
        ? ((await deps.gateway.listFundingOperations({
            side: "CUSTOMER",
            billing_account_id: billingAccount.gatewayBillingAccountId,
            limit: "200",
            offset: "0",
          })) as { items?: Record<string, unknown>[] })
        : { items: [] };
      const lines = ["id,kind,currency,amount_decimal,external_ref,reason,created_at"];
      for (const item of raw.items ?? []) {
        lines.push(
          [
            item.id,
            item.kind,
            item.currency,
            safeFormatAtoms(item.amount_atoms),
            item.external_ref,
            item.reason,
            item.created_at,
          ]
            .map(csvCell)
            .join(","),
        );
      }
      return new Response(lines.join("\n"), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="transactions-${billingAccountId}.csv"`,
        },
      });
    }
    const raw = billingAccount.gatewaySynced
      ? ((await deps.gateway.listCharges({
          billing_account_id: billingAccount.gatewayBillingAccountId,
          member_id: canReadEnterpriseFinance(role) ? undefined : (enterpriseMemberId ?? undefined),
          limit: "200",
          offset: "0",
        })) as { items?: Record<string, unknown>[] })
      : { items: [] };
    const lines = ["id,request_id,model,operation,outcome,currency,customer_decimal,created_at"];
    for (const item of raw.items ?? []) {
      lines.push(
        [
          item.id,
          item.requestId ?? item.request_id,
          item.model,
          item.operation,
          item.outcome,
          item.currency,
          safeFormatAtoms(item.customerAtoms ?? item.customer_atoms),
          item.createdAt ?? item.created_at,
        ]
          .map(csvCell)
          .join(","),
      );
    }
    return new Response(lines.join("\n"), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="charges-${billingAccountId}.csv"`,
      },
    });
  });

  app.post("/billing-accounts/:billingAccountId/playground/invoke", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const input = await parseJsonBody(c, clientPlaygroundSchema);
    let apiKey = input.api_key;
    if (!apiKey) {
      const cacheKey = `${billingAccountId}:${enterpriseMemberId ?? user.id}`;
      const cached = playgroundKeyCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() + 60_000) {
        apiKey = cached.key;
      } else {
        const synced = await deps.sync.admission.ensureBillingAccountSynced(billingAccountId);
        const keyId = crypto.randomUUID();
        const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
        const created = await deps.gateway.upsertApiKey({
          id: keyId,
          billing_account_id: synced.gatewayBillingAccountId,
          ...(enterpriseMemberId ? { enterprise_member_id: enterpriseMemberId } : {}),
          name: `playground:${user.email.slice(0, 48)}`,
          role: "INVOKER",
          allowed_cidrs: [],
          models: [],
          operations: ["chat", "responses", "messages", "gemini"],
          enabled: true,
          expires_at: expiresAt,
          spend_limit_atoms: null,
          spend_limit_window: "LIFETIME",
        });
        if (!created.key) {
          throw new GatewayError(
            502,
            "gateway_upstream_error",
            "Could not mint playground session key",
          );
        }
        apiKey = created.key;
        playgroundKeyCache.set(cacheKey, { key: apiKey, expiresAt: Date.now() + 30 * 60_000 });
      }
    }
    const stream = input.body.stream === true;
    const target = playgroundTarget(
      deps.config.gatewayPublicUrl,
      input.protocol,
      input.model,
      stream,
    );
    const started = performance.now();
    const payload =
      input.protocol === "gemini" ? input.body : { ...input.body, model: input.model };
    const resp = await fetch(target.url, {
      method: "POST",
      headers: target.headers(apiKey),
      body: JSON.stringify(payload),
    });
    const contentType = resp.headers.get("content-type") ?? "application/json";
    const headers = new Headers({
      "content-type": contentType,
      "x-playground-latency-ms": String(Math.round(performance.now() - started)),
    });
    const reqId = resp.headers.get("x-request-id");
    if (reqId) headers.set("x-request-id", reqId);
    const routedModel = resp.headers.get("x-gateway-routed-model");
    if (routedModel) headers.set("x-gateway-routed-model", routedModel);
    return new Response(resp.body, { status: resp.status, headers });
  });

  return app;
}
