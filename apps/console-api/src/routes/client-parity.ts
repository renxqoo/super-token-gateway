import { Hono } from "hono";
import { and, asc, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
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
  billingAccounts,
  channels,
  consoleAuditLogs,
  modelCatalog,
  orgBillingProfiles,
  priceVersionSnapshots,
  routes,
  sessions,
  users,
} from "../db/schema.ts";
import { forwardPlaygroundRequest, PLAYGROUND_PROTOCOLS } from "../playground-proxy.ts";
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
    protocol: z.enum(PLAYGROUND_PROTOCOLS).default("chat"),
    model: z.string().trim().min(1).max(150),
    api_key: z.string().trim().min(1).max(256).optional(),
    stream: z.boolean().optional(),
    body: z.record(z.string(), z.unknown()),
  })
  .strict();

const PLAYGROUND_KEY_CACHE_MAX = 256;
const playgroundKeyCache = new Map<string, { key: string; expiresAt: number }>();

function cachePlaygroundKey(cacheKey: string, key: string, expiresAt: number): void {
  const now = Date.now();
  for (const [k, entry] of playgroundKeyCache) {
    if (entry.expiresAt <= now) playgroundKeyCache.delete(k);
  }
  if (playgroundKeyCache.size >= PLAYGROUND_KEY_CACHE_MAX) {
    const oldest = playgroundKeyCache.keys().next().value;
    if (oldest !== undefined) playgroundKeyCache.delete(oldest);
  }
  playgroundKeyCache.set(cacheKey, { key, expiresAt });
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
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
    const routeRows = await deps.orm
      .select({
        routeId: routes.id,
        channelId: channels.id,
        channelName: channels.name,
        provider: channels.kind,
        upstreamModel: routes.upstreamModel,
        operations: routes.operations,
        priority: routes.priority,
        weight: routes.weight,
        billingPriceId: routes.billingPriceId,
        routingPolicy: channels.routingPolicy,
      })
      .from(routes)
      .innerJoin(channels, eq(channels.id, routes.channelId))
      .where(
        and(
          eq(routes.modelName, modelName),
          eq(routes.enabled, true),
          eq(channels.enabled, true),
          isNull(routes.pendingReleaseId),
        ),
      )
      .orderBy(asc(routes.priority), desc(routes.weight));

    const priceIds = [...new Set(routeRows.map((r) => r.billingPriceId))];
    const [snaps, healthResp] = await Promise.all([
      priceIds.length > 0
        ? deps.orm
            .select({
              id: priceVersionSnapshots.id,
              currency: priceVersionSnapshots.currency,
              rates: priceVersionSnapshots.rates,
            })
            .from(priceVersionSnapshots)
            .where(inArray(priceVersionSnapshots.id, priceIds))
        : Promise.resolve([]),
      deps.gateway.getChannelHealth().catch(() => ({ channels: [] })),
    ]);
    const priceMap = new Map(snaps.map((s) => [s.id, s]));
    const healthMap = new Map(
      (healthResp.channels as Array<Record<string, unknown>>).map((h) => [
        String(h.channel_id ?? ""),
        h,
      ]),
    );

    const endpoints = routeRows.map((row) => {
      const policy = (row.routingPolicy ?? {}) as Record<string, unknown>;
      const health = healthMap.get(row.channelId);
      const price = priceMap.get(row.billingPriceId);
      return {
        id: row.routeId,
        channel_id: row.channelId,
        channel_name: row.channelName,
        provider: row.provider,
        upstream_model: row.upstreamModel,
        operations: row.operations,
        priority: row.priority,
        weight: row.weight,
        zdr: policy.zdr === true,
        data_collection:
          typeof policy.data_collection === "string" ? policy.data_collection : "allow",
        quantization: typeof policy.quantization === "string" ? policy.quantization : null,
        tags: Array.isArray(policy.tags) ? policy.tags : [],
        status: typeof health?.state === "string" ? health.state : "CLOSED",
        ewma_latency_ms:
          typeof health?.ewma_latency_ms === "number" ? health.ewma_latency_ms : null,
        ewma_tokens_per_sec:
          typeof health?.ewma_tokens_per_sec === "number" ? health.ewma_tokens_per_sec : null,
        pricing: {
          currency: price?.currency ?? m.currency,
          rates: price?.rates ?? m.listRates,
        },
      };
    });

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
        response_id: item.response_id ?? null,
        billing_account_id: billingAccountId,
        api_key_id: item.api_key_id ?? null,
        model: item.model ?? null,
        operation: item.operation ?? null,
        channel: item.channel ?? null,
        started_at: item.started_at ?? null,
        duration_ms: item.duration_ms ?? null,
        status: item.status ?? null,
        error_code: item.error_code ?? null,
        error_message: item.error_message ?? null,
        app_referer: item.app_referer ?? null,
        app_title: item.app_title ?? null,
        tags: Array.isArray(item.tags) ? item.tags : [],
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
    const touchesRouting =
      body.default_provider_sort !== undefined ||
      body.allowed_providers !== undefined ||
      body.ignored_providers !== undefined ||
      body.fallback_models !== undefined ||
      body.zdr_only !== undefined;

    await deps.orm.transaction(async (tx) => {
      await tx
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

  app.get("/billing-accounts/:billingAccountId/export", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const { limit, offset } = parseLimitOffset(c, 200, 1000);
    const exportType = c.req.query("type") === "transactions" ? "transactions" : "charges";
    if (exportType === "transactions") {
      if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
        throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
      }
      const rawKind = c.req.query("kind");
      if (rawKind && !["CREDIT", "REFUND", "ADJUST"].includes(rawKind)) {
        throw new GatewayError(400, "validation_error", "kind must be CREDIT, REFUND, or ADJUST");
      }
      const raw = billingAccount.gatewaySynced
        ? ((await deps.gateway.listFundingOperations({
            side: "CUSTOMER",
            billing_account_id: billingAccount.gatewayBillingAccountId,
            kind: rawKind,
            from: c.req.query("from"),
            to: c.req.query("to"),
            limit: String(limit),
            offset: String(offset),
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
          outcome: c.req.query("outcome"),
          from: c.req.query("from"),
          to: c.req.query("to"),
          limit: String(limit),
          offset: String(offset),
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
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "DEVELOPER"],
    );
    const input = await parseJsonBody(c, clientPlaygroundSchema);
    let apiKey = input.api_key;
    if (!apiKey) {
      const spendCap =
        role === "DEVELOPER" ? (billingAccount.developerKeySpendLimitAtoms ?? null) : null;
      const cacheKey = `${billingAccountId}:${enterpriseMemberId ?? user.id}:${spendCap ?? "none"}`;
      const cached = playgroundKeyCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now() + 60_000) {
        apiKey = cached.key;
      } else {
        const synced = await deps.sync.admission.ensureBillingAccountSynced(billingAccountId);
        const keyId = crypto.randomUUID();
        const expiresAtMs = Date.now() + 30 * 60_000;
        const expiresAt = new Date(expiresAtMs).toISOString();
        const created = await deps.gateway.upsertApiKey({
          id: keyId,
          billing_account_id: synced.gatewayBillingAccountId,
          ...(enterpriseMemberId ? { enterprise_member_id: enterpriseMemberId } : {}),
          name: `playground:${user.email.slice(0, 48)}`,
          role: "INVOKER",
          allowed_cidrs: [],
          models: [],
          operations: [...PLAYGROUND_PROTOCOLS],
          tags: ["playground"],
          enabled: true,
          expires_at: expiresAt,
          spend_limit_atoms: spendCap,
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
        cachePlaygroundKey(cacheKey, apiKey, expiresAtMs);
        await recordAuditLog(deps.orm, {
          actor: user,
          orgId: billingAccount.orgId,
          action: "playground.session_key_mint",
          targetType: "api_key",
          targetId: keyId,
          metadata: {
            billing_account_id: billingAccountId,
            spend_limit_atoms: spendCap,
            expires_at: expiresAt,
          },
        });
      }
    }
    return forwardPlaygroundRequest({
      gatewayPublicUrl: deps.config.gatewayPublicUrl,
      protocol: input.protocol,
      model: input.model,
      apiKey,
      body: input.body,
      stream: input.stream,
    });
  });

  return app;
}
