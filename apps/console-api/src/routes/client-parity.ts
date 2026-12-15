import { Hono } from "hono";
import { and, desc, eq, gt, ilike, isNull, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { protocols } from "@gateway/ai/values";
import { createBillingExportRoutes } from "./billing-export.ts";
import { listPointAnchors } from "../point-anchors.ts";
import { selectActiveAnchor } from "../point-billing-policy.ts";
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
  billingAccounts,
  consoleAuditLogs,
  modelCatalog,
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

  app.get("/meta", async (c) => {
    const [
      authPolicy,
      turnstile,
      oauthProviders,
      paymentCaps,
      supportPolicy,
      runtimeMail,
      anchors,
    ] = await Promise.all([
      deps.settings.get("auth/policy").catch(() => deps.settings.getDefault("auth/policy")),
      deps.settings.get("auth/turnstile").catch(() => deps.settings.getDefault("auth/turnstile")),
      deps.oauth.listEnabledProviders().catch(() => []),
      deps.payments
        .getCapabilities()
        .catch(() => ({ recharge_enabled: false, providers: [], methods: [] })),
      deps.settings.get("support/policy").catch(() => deps.settings.getDefault("support/policy")),
      deps.settings.resolveRuntimeMail().catch(() => null),
      listPointAnchors(deps, true).catch(() => []),
    ]);
    const now = Date.now();
    const activePointAnchors: Record<
      string,
      { fx_rate_id: string; points_numerator: string; points_denominator: string }
    > = {};
    for (const currency of new Set(anchors.map((a) => a.base_currency))) {
      const active = selectActiveAnchor(anchors, currency, now);
      if (active) {
        activePointAnchors[currency] = {
          fx_rate_id: active.id,
          points_numerator: active.rate_numerator,
          points_denominator: active.rate_denominator,
        };
      }
    }
    const mode = authPolicy.config.public_registration_mode;
    const publicRegOpen = mode === "open" || mode === "email_verified";
    return c.json({
      gateway_public_url: deps.config.gatewayPublicUrl,
      protocols: [...protocols],
      registration_enabled: Boolean(deps.config.registrationSigningSecret) || publicRegOpen,
      mail_enabled: Boolean(runtimeMail),
      self_service_billing_unit: deps.config.selfServiceBillingUnit,
      auth: {
        password_login_enabled: authPolicy.config.password_login_enabled,
        public_registration_mode: mode,
        email_verification_required: mode === "email_verified",
        password_reset_enabled: authPolicy.config.password_reset_enabled && Boolean(runtimeMail),
        turnstile: {
          enabled:
            turnstile.enabled && Boolean(turnstile.config.site_key && turnstile.secrets.secret_key),
          site_key: turnstile.enabled ? turnstile.config.site_key : "",
          protect_login: turnstile.config.protect_login,
          protect_register: turnstile.config.protect_register,
          protect_password_reset: turnstile.config.protect_password_reset,
        },
        oauth_providers: oauthProviders,
      },
      billing: {
        self_service_billing_unit: deps.config.selfServiceBillingUnit,
        recharge_enabled: paymentCaps.recharge_enabled,
        active_point_anchors: activePointAnchors,
      },
      support: {
        enabled: supportPolicy.enabled,
      },
    });
  });

  app.get("/models/:name/endpoints", async (c) => {
    let modelName: string;
    try {
      modelName = decodeURIComponent(c.req.param("name"));
    } catch {
      throw new GatewayError(400, "validation_error", "Malformed model name encoding");
    }
    const [m] = await deps.orm
      .select()
      .from(modelCatalog)
      .where(
        and(
          eq(modelCatalog.name, modelName),
          eq(modelCatalog.enabled, true),
          eq(modelCatalog.isPublic, true),
          gt(modelCatalog.syncedRevision, 0),
          isNull(modelCatalog.pendingReleaseId),
        ),
      )
      .limit(1);
    if (!m) throw new GatewayError(404, "not_found", "Model not found");
    const { endpoints } = await deps.gateway.getCatalogModelEndpoints(modelName);

    return c.json({
      model: m.name,
      display_name: m.displayName,
      context_length: m.contextLength,
      max_output_tokens: m.maxOutputTokens,
      endpoints,
    });
  });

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
        username: users.username,
        display_name: users.displayName,
        has_password: users.passwordSet,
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
    const full = canReadEnterpriseFinance(role);
    const page = (await deps.gateway.listRequestLogs({
      limit: c.req.query("limit") ?? "50",
      billing_account_id: billingAccount.gatewayBillingAccountId,
      enterprise_member_id: enterpriseMemberId && !full ? enterpriseMemberId : undefined,
      request_id: c.req.query("request_id"),
      model: c.req.query("model"),
      outcome: c.req.query("outcome"),
      tag: c.req.query("tag"),
      before_started_at: c.req.query("before_started_at"),
      before_request_id: c.req.query("before_request_id"),
    })) as { items?: Record<string, unknown>[]; next_cursor?: unknown };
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
        ...(item.status === 402 && (full || !billingAccount.enterpriseManaged)
          ? budgetForCustomer.parse(item.diagnostics ?? {})
          : {}),
        ...(item.billing_explanation &&
        (full || enterpriseMemberId || !billingAccount.enterpriseManaged)
          ? { billing_explanation: customerBilling.parse(item.billing_explanation) }
          : {}),
        response_id: item.response_id ?? null,
        billing_account_id: billingAccountId,
        api_key_id: item.api_key_id ?? null,
        model: item.model ?? null,
        operation: item.operation ?? null,
        channel: item.channel ?? null,
        started_at: item.started_at ?? null,
        duration_ms: typeof item.status !== "number" ? null : (item.duration_ms ?? null),
        status: item.status ?? null,
        error_code: item.error_code ?? null,
        error_message: item.error_message ?? null,
        app_referer: item.app_referer ?? null,
        app_title: item.app_title ?? null,
        tags: Array.isArray(item.tags) ? item.tags : [],
      }));
    return c.json({ items, next_cursor: page.next_cursor ?? null });
  });

  app.get("/billing-accounts/:billingAccountId/request-logs/:requestId", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const requestId = c.req.param("requestId").trim();
    if (!requestId || requestId.length > 128) {
      throw new GatewayError(400, "validation_error", "Invalid requestId");
    }
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (!billingAccount.gatewaySynced) {
      throw new GatewayError(404, "not_found", "Request log not found");
    }
    const full = canReadEnterpriseFinance(role);
    const [logsRes, chargesRes] = await Promise.all([
      deps.gateway.listRequestLogs({
        limit: "1",
        billing_account_id: billingAccount.gatewayBillingAccountId,
        enterprise_member_id: enterpriseMemberId && !full ? enterpriseMemberId : undefined,
        request_id: requestId,
      }) as Promise<{ items?: Record<string, unknown>[] }>,
      deps.gateway
        .listCharges({
          billing_account_id: billingAccount.gatewayBillingAccountId,
          member_id: enterpriseMemberId && !full ? enterpriseMemberId : undefined,
          request_id: requestId,
          limit: "1",
        })
        .catch(() => ({ items: [] })) as Promise<{ items?: Record<string, unknown>[] }>,
    ]);
    const logItem = logsRes.items?.[0];
    const chargeItem = chargesRes.items?.[0];
    if (!logItem && !chargeItem) {
      throw new GatewayError(404, "not_found", "Request log not found");
    }
    return c.json({
      request_id: requestId,
      log: logItem
        ? {
            request_id: logItem.request_id,
            billing_request_id: logItem.billing_request_id ?? null,
            model: logItem.model ?? null,
            operation: logItem.operation ?? null,
            channel: logItem.channel ?? null,
            started_at: logItem.started_at ?? null,
            duration_ms: typeof logItem.status !== "number" ? null : (logItem.duration_ms ?? null),
            status: logItem.status ?? null,
            error_code: logItem.error_code ?? null,
            error_message: logItem.error_message ?? null,
            ...(logItem.status === 402 && (full || !billingAccount.enterpriseManaged)
              ? budgetForCustomer.parse(logItem.diagnostics ?? {})
              : {}),
            ...(logItem.billing_explanation &&
            (full || enterpriseMemberId || !billingAccount.enterpriseManaged)
              ? { billing_explanation: customerBilling.parse(logItem.billing_explanation) }
              : {}),
          }
        : null,
      charge: chargeItem ?? null,
    });
  });

  app.get("/orgs/:orgId/audit-logs", auth, async (c) => {
    const user = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.orm, user.id, orgId, ["OWNER", "ADMIN", "FINANCE"]);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const action = c.req.query("action")?.trim();
    const conds: DrizzleSQL[] = [eq(consoleAuditLogs.orgId, orgId)];
    if (action) conds.push(ilike(consoleAuditLogs.action, `%${action}%`));
    const where = and(...conds);
    const [items, countRows] = await Promise.all([
      deps.orm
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
        .where(where)
        .orderBy(desc(consoleAuditLogs.createdAt), desc(consoleAuditLogs.id))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(consoleAuditLogs)
        .where(where),
    ]);
    return c.json({ items, total: Number(countRows[0]?.total ?? 0), limit, offset });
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
    const { billingAccount } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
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
      gateway_synced: billingAccount.gatewaySynced && billingAccount.syncStatus === "SYNCED",
      updated_at: row?.updatedAt?.toISOString() ?? null,
    });
  });

  app.put("/billing-accounts/:billingAccountId/preferences", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const body = await parseJsonBody(c, preferencesSchema);
    const { billingAccount } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      Object.keys(body).some((key) => key !== "playground_presets")
        ? ["OWNER", "ADMIN"]
        : ["OWNER", "ADMIN", "DEVELOPER"],
    );
    const updates = {
      ...(body.default_provider_sort !== undefined
        ? { defaultProviderSort: body.default_provider_sort }
        : {}),
      ...(body.allowed_providers !== undefined ? { allowedProviders: body.allowed_providers } : {}),
      ...(body.ignored_providers !== undefined ? { ignoredProviders: body.ignored_providers } : {}),
      ...(body.fallback_models !== undefined ? { fallbackModels: body.fallback_models } : {}),
      ...(body.zdr_only !== undefined ? { zdrOnly: body.zdr_only } : {}),
      ...(body.playground_presets !== undefined
        ? { playgroundPresets: body.playground_presets }
        : {}),
      updatedAt: new Date(),
    };
    const touchesRouting =
      body.default_provider_sort !== undefined ||
      body.allowed_providers !== undefined ||
      body.ignored_providers !== undefined ||
      body.fallback_models !== undefined ||
      body.zdr_only !== undefined;

    const values = await deps.orm.transaction(async (tx) => {
      const [saved] = await tx
        .insert(billingAccountPreferences)
        .values({ billingAccountId, ...updates })
        .onConflictDoUpdate({ target: billingAccountPreferences.billingAccountId, set: updates })
        .returning();
      if (touchesRouting) {
        await tx
          .update(billingAccounts)
          .set({
            desiredRevision: sql`${billingAccounts.desiredRevision} + 1`,
            syncStatus: "PENDING",
            updatedAt: sql`now()`,
          })
          .where(eq(billingAccounts.id, billingAccountId));
      }
      return saved!;
    });

    const finalAccount =
      touchesRouting && billingAccount.gatewaySynced
        ? await deps.sync.admission.ensureBillingAccountSynced(billingAccountId)
        : billingAccount;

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
      gateway_synced: finalAccount.gatewaySynced && finalAccount.syncStatus === "SYNCED",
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

  app.route("/", createBillingExportRoutes(deps));

  return app;
}

const budgetForCustomer = z.object({
  budget_rejection: z
    .object({
      currency: z.string(),
      available_atoms: nonNegativeAtomsSchema,
      requested_atoms: nonNegativeAtomsSchema,
      minimum_atoms: nonNegativeAtomsSchema,
      minimum_output_tokens: z.int().nonnegative(),
      requested_output_tokens: z.int().nonnegative(),
      affordable_output_tokens: z.int().nonnegative(),
    })
    .optional(),
});

const customerBilling = z.object({
  hold_state: z.string(),
  currency: z.string(),
  reserved_atoms: nonNegativeAtomsSchema,
  charged_atoms: nonNegativeAtomsSchema.nullable(),
  refunded_atoms: nonNegativeAtomsSchema,
  net_atoms: nonNegativeAtomsSchema.nullable(),
  released_atoms: nonNegativeAtomsSchema,
  customer_deadline_at: z.string().nullable(),
  delivery: z.enum(["pending", "completed", "review", "failed", "unconfirmed"]).nullable(),
  review_decision: z.enum(["CONFIRM_CHARGE", "REFUND_REMAINDER", "SETTLE", "RELEASE"]).nullable(),
  reason: z.enum(["usage_missing", "usage_incomplete", "pending_review"]).nullable(),
});
