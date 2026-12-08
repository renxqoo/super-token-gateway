import { Hono } from "hono";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  ilike,
  isNull,
  lte,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { z } from "zod";
import { channelRuntimeOverrideInputSchema, GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog } from "../auth.ts";
import { listPendingSyncItems } from "../pending-sync.ts";
import { readPointAttention } from "../point-reports.ts";
import {
  apiKeyRecords,
  billingAccounts,
  channels,
  organizations,
  orgMembers,
  usageDailyRollups,
  usageHourlyRollups,
  users,
  type SpendLimitWindow,
} from "../db/schema.ts";
import {
  nonNegativeAtomsSchema,
  operationEnum,
  parseIsoDatetimeParam,
  parseJsonBody,
  parseLimitOffset,
  parseOptionalJsonObject,
  parseUuid,
  safeFormatAtoms,
  usageCountFields,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

import {
  forwardPlaygroundRequest,
  playgroundInputSchema,
  playgroundKeySchema,
} from "../playground-proxy.ts";

const jsonObjectSchema = z.record(z.string(), z.unknown());

const adminUpdateApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    rpm: z.number().int().min(1).max(10_000_000).nullable().optional(),
    tpm: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    spend_limit_atoms: nonNegativeAtomsSchema.nullable().optional(),
    spend_limit_window: z.enum(["LIFETIME", "DAILY", "MONTHLY"]).optional(),
  })
  .strict();

const channelTestSchema = z
  .object({
    mode: z.enum(["live", "dry_run"]).default("live"),
    probe_mode: z.enum(["models", "chat_minimal"]).optional(),
    upstream_model: z.string().trim().min(1).max(200).optional(),
    operation: operationEnum.optional(),
    timeout_ms: z.number().int().min(500).max(20_000).optional(),
    recover_on_success: z.boolean().optional(),
  })
  .strict();

const circuitResetSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

const adminPlaygroundSchema = playgroundInputSchema.extend({ api_key: playgroundKeySchema });

export function createAdminParityRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/overview/action-items", async (c) => {
    const [pendingAppsRows, pointAttention, reconciliationCases, pendingSync, usageLatestRows] =
      await Promise.all([
        deps.db<{ count: number }[]>`
          SELECT count(*)::int AS count FROM public.enterprise_applications WHERE status = 'PENDING'
        `,
        readPointAttention(deps.db, true),
        deps.gateway.listReconciliationCases({ limit: "500", min_age_days: "0" }).catch(() => null),
        listPendingSyncItems(deps.orm),
        deps.db<{ latest: string | null }[]>`
          SELECT to_char(max(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS latest
          FROM public.usage_events
        `,
      ]);
    const cases = reconciliationCases?.data ?? [];
    const supplierOverrunsPending = cases.filter((item) => {
      const holds = item.supplier_holds;
      return (
        Array.isArray(holds) &&
        holds.some((hold) => {
          const overrun =
            hold && typeof hold === "object"
              ? (hold as { overrun?: { state?: string } }).overrun
              : undefined;
          return overrun?.state === "PENDING";
        })
      );
    }).length;
    const pointOrdersAttention =
      pointAttention.awaiting_credit +
      pointAttention.payment_review +
      pointAttention.bonus_failures +
      pointAttention.payment_exceptions +
      pointAttention.refunds_in_progress;
    return c.json({
      pending_enterprise_apps: Number(pendingAppsRows[0]?.count ?? 0),
      point_orders_attention: pointOrdersAttention,
      point_attention: pointAttention,
      reconciliation_pending: reconciliationCases ? cases.length : null,
      supplier_overruns_pending: reconciliationCases ? supplierOverrunsPending : null,
      sync_failures: pendingSync.failed_count,
      sync_pending: pendingSync.pending_count,
      usage_projection_latest_at: usageLatestRows[0]?.latest ?? null,
    });
  });

  app.get("/gateway/health", async (c) => {
    const [health, channelHealth] = await Promise.all([
      deps.gateway.getHealth(),
      deps.gateway.getChannelHealth().catch(() => ({ channels: [] })),
    ]);
    return c.json({ ...health, channels: channelHealth.channels });
  });

  app.get("/pricing-modifiers", async (c) => {
    return c.json(
      await deps.gateway.ext.listPricingModifiers({
        layer: c.req.query("layer"),
        enabled: c.req.query("enabled"),
      }),
    );
  });

  app.put("/pricing-modifiers", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const res = await deps.gateway.ext.upsertPricingModifier(body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.pricing_modifier.upsert",
      targetType: "pricing_modifier",
      targetId: String(res.id ?? body.id ?? "modifier"),
    });
    return c.json(res);
  });

  app.get("/fx-rates", async (c) => {
    return c.json(
      await deps.gateway.ext.listFxRates({
        fiat_only: "true",
        include_cancelled: "true",
        base_currency: c.req.query("base_currency"),
        quote_currency: c.req.query("quote_currency"),
      }),
    );
  });

  app.post("/fx-rates/:id/cancel", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const result = await deps.gateway.ext.cancelFxRate(id, "fiat", c.get("user").id);
    await recordAuditLog(deps.orm, {
      actor: c.get("user"),
      action: result.replayed ? "admin.fx_rate.cancel.confirmed" : "admin.fx_rate.cancel",
      metadata: { cancelled_by: result.cancelled_by, cancelled_at: result.cancelled_at },
      targetType: "fx_rate",
      targetId: id,
    });
    return c.json(result);
  });
  app.post("/fx-rates", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, jsonObjectSchema);
    if (body.base_currency === SERVICE_POINTS || body.quote_currency === SERVICE_POINTS) {
      throw new GatewayError(
        400,
        "validation_error",
        "Points anchor rates use the dedicated finance endpoint",
      );
    }
    const res = await deps.gateway.ext.upsertFxRate(body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.fx_rate.upsert",
      targetType: "fx_rate",
      targetId: `${String(body.base_currency ?? "")}:${String(body.quote_currency ?? "")}`,
    });
    return c.json(res);
  });

  app.post("/pricing/simulate", async (c) => {
    const body = await parseJsonBody(c, jsonObjectSchema);
    if (typeof body.billing_account_id === "string") {
      const [acct] = await deps.orm
        .select({ gatewayBillingAccountId: billingAccounts.gatewayBillingAccountId })
        .from(billingAccounts)
        .where(eq(billingAccounts.id, body.billing_account_id))
        .limit(1);
      if (acct) body.billing_account_id = acct.gatewayBillingAccountId;
    }
    return c.json(await deps.gateway.ext.simulatePricing(body));
  });

  app.post("/finance/reconciliation/receipts", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const payload = Array.isArray(body.receipts) ? body : { receipts: [body] };
    const res = await deps.gateway.ext.submitReconciliationReceipt(payload);
    const first = Array.isArray(payload.receipts)
      ? (payload.receipts[0] as Record<string, unknown> | undefined)
      : undefined;
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.finance.reconciliation_receipt.submit",
      targetType: "reconciliation_receipt",
      targetId: String(first?.attempt_id ?? body.attempt_id ?? "batch"),
    });
    return c.json(res);
  });

  app.post("/finance/reconciliation/receipts/:attemptId/review", async (c) => {
    const actor = c.get("user");
    const attemptId = parseUuid(c.req.param("attemptId"), "attemptId");
    const body = await parseJsonBody(c, jsonObjectSchema);
    const res = await deps.gateway.ext.reviewReconciliationReceipt(attemptId, body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.finance.reconciliation_receipt.review",
      targetType: "reconciliation_receipt",
      targetId: attemptId,
    });
    return c.json(res);
  });

  app.get("/plugin-releases/:releaseId", async (c) => {
    const releaseId = parseUuid(c.req.param("releaseId"), "releaseId");
    return c.json(await deps.gateway.ext.getPluginRelease(releaseId));
  });

  app.post("/plugins/:pluginId/test", async (c) => {
    const pluginId = parseUuid(c.req.param("pluginId"), "pluginId");
    const body = await parseJsonBody(c, jsonObjectSchema);
    return c.json(await deps.gateway.ext.testPlugin(pluginId, body));
  });

  app.get("/orgs", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const search = c.req.query("search")?.trim();
    const kind = c.req.query("kind");
    const status = c.req.query("status");
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(ilike(organizations.name, `%${search}%`), ilike(organizations.slug, `%${search}%`))!,
      );
    }
    if (kind === "PERSONAL" || kind === "ENTERPRISE") {
      conds.push(eq(organizations.kind, kind));
    }
    if (status === "ACTIVE" || status === "SUSPENDED") {
      conds.push(eq(organizations.status, status));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [rows, countRows] = await Promise.all([
      deps.orm
        .select({
          id: organizations.id,
          slug: organizations.slug,
          name: organizations.name,
          kind: organizations.kind,
          status: organizations.status,
          owner_user_id: organizations.ownerUserId,
          inference_sync_pending: sql<boolean>`${organizations.inferenceSyncedRevision} < ${organizations.inferenceRevision}`,
          member_count: sql<number>`(SELECT count(*)::int FROM public.org_members om WHERE om.org_id = "organizations"."id")`,
          billing_account_count: sql<number>`(SELECT count(*)::int FROM public.billing_accounts ba WHERE ba.org_id = "organizations"."id")`,
          enterprise_managed: sql<boolean>`EXISTS (SELECT 1 FROM public.billing_accounts ba WHERE ba.org_id = "organizations"."id" AND ba.enterprise_managed)`,
          created_at: organizations.createdAt,
          updated_at: organizations.updatedAt,
        })
        .from(organizations)
        .where(where)
        .orderBy(desc(organizations.createdAt))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(organizations)
        .where(where),
    ]);
    return c.json({ items: rows, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.get("/orgs/:orgId", async (c) => {
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.orm
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org) throw new GatewayError(404, "not_found", "Organization not found");
    const [members, accounts] = await Promise.all([
      deps.orm
        .select({
          user_id: users.id,
          member_id: orgMembers.scopeId,
          email: users.email,
          display_name: users.displayName,
          role: orgMembers.role,
          joined_at: orgMembers.createdAt,
        })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(eq(orgMembers.orgId, orgId)),
      deps.orm
        .select()
        .from(billingAccounts)
        .where(eq(billingAccounts.orgId, orgId))
        .orderBy(desc(billingAccounts.createdAt)),
    ]);
    return c.json({
      id: org.id,
      slug: org.slug,
      name: org.name,
      kind: org.kind,
      status: org.status,
      owner_user_id: org.ownerUserId,
      inference_sync_pending: org.inferenceSyncedRevision < org.inferenceRevision,
      created_at: org.createdAt,
      updated_at: org.updatedAt,
      members,
      billing_accounts: accounts,
    });
  });

  app.get("/enterprise-openings", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const items = await deps.db`
      SELECT p.id, p.name, p.currency, p.purpose, i.email, i.display_name,
             CASE
               WHEN p.completed_at IS NOT NULL THEN 'COMPLETED'
               WHEN i.revoked_at IS NOT NULL THEN 'REVOKED'
               WHEN i.expires_at <= clock_timestamp() THEN 'EXPIRED'
               ELSE 'PENDING'
             END AS status,
             p.created_at, p.completed_at,
             i.expires_at, i.revoked_at, i.used_at
      FROM public.pending_enterprise_openings p
      LEFT JOIN public.console_user_invitations i ON i.id = p.id
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items, limit, offset });
  });

  app.get("/api-keys", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const billingAccountId = c.req.query("billing_account_id")?.trim();
    const search = c.req.query("search")?.trim();
    const includeRevoked = c.req.query("include_revoked") === "true";
    const conds: DrizzleSQL[] = [];
    if (!includeRevoked) {
      conds.push(isNull(apiKeyRecords.revokedAt));
    }
    if (billingAccountId) {
      conds.push(
        eq(apiKeyRecords.billingAccountId, parseUuid(billingAccountId, "billing_account_id")),
      );
    }
    if (search) {
      conds.push(
        or(
          ilike(apiKeyRecords.name, `%${search}%`),
          ilike(apiKeyRecords.keyPrefix, `%${search}%`),
        )!,
      );
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [rows, countRows] = await Promise.all([
      deps.orm
        .select({
          id: apiKeyRecords.id,
          billing_account_id: apiKeyRecords.billingAccountId,
          billing_account_name: billingAccounts.name,
          currency: billingAccounts.currency,
          org_id: billingAccounts.orgId,
          org_name: organizations.name,
          name: apiKeyRecords.name,
          key_prefix: apiKeyRecords.keyPrefix,
          role: apiKeyRecords.role,
          models: apiKeyRecords.models,
          operations: apiKeyRecords.operations,
          rpm: apiKeyRecords.rpm,
          tpm: apiKeyRecords.tpm,
          tags: apiKeyRecords.tags,
          enabled: apiKeyRecords.enabled,
          expires_at: apiKeyRecords.expiresAt,
          revoked_at: apiKeyRecords.revokedAt,
          spend_limit_atoms: apiKeyRecords.spendLimitAtoms,
          spend_limit_window: apiKeyRecords.spendLimitWindow,
          sync_status: apiKeyRecords.syncStatus,
          created_at: apiKeyRecords.createdAt,
        })
        .from(apiKeyRecords)
        .innerJoin(billingAccounts, eq(billingAccounts.id, apiKeyRecords.billingAccountId))
        .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
        .where(where)
        .orderBy(desc(apiKeyRecords.createdAt))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(apiKeyRecords)
        .innerJoin(billingAccounts, eq(billingAccounts.id, apiKeyRecords.billingAccountId))
        .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
        .where(where),
    ]);
    return c.json({ items: rows, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.patch("/api-keys/:keyId", async (c) => {
    const actor = c.get("user");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const body = await parseJsonBody(c, adminUpdateApiKeySchema);
    const [existing] = await deps.orm
      .select()
      .from(apiKeyRecords)
      .where(and(eq(apiKeyRecords.id, keyId), isNull(apiKeyRecords.revokedAt)))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "API key not found");
    const [updated] = await deps.orm
      .update(apiKeyRecords)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.rpm !== undefined ? { rpm: body.rpm } : {}),
        ...(body.tpm !== undefined ? { tpm: body.tpm } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.spend_limit_atoms !== undefined
          ? { spendLimitAtoms: body.spend_limit_atoms }
          : {}),
        ...(body.spend_limit_window !== undefined
          ? { spendLimitWindow: body.spend_limit_window as SpendLimitWindow }
          : {}),
        desiredRevision: sql`${apiKeyRecords.desiredRevision} + 1`,
        syncStatus: "PENDING",
        updatedAt: sql`now()`,
      })
      .where(eq(apiKeyRecords.id, keyId))
      .returning();
    if (!updated) throw new GatewayError(404, "not_found", "API key not found");
    const { record: synced } = await deps.sync.admission.syncApiKey(updated.id);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.api_key.update",
      targetType: "api_key",
      targetId: keyId,
      metadata: body,
    });
    return c.json({
      id: synced.id,
      name: synced.name,
      enabled: synced.enabled,
      rpm: synced.rpm,
      tpm: synced.tpm,
      tags: synced.tags,
      spend_limit_atoms: synced.spendLimitAtoms,
      spend_limit_window: synced.spendLimitWindow,
      sync_status: synced.syncStatus,
    });
  });

  app.delete("/api-keys/:keyId", async (c) => {
    const actor = c.get("user");
    const keyId = parseUuid(c.req.param("keyId"), "keyId");
    const [existing] = await deps.orm
      .select()
      .from(apiKeyRecords)
      .where(and(eq(apiKeyRecords.id, keyId), isNull(apiKeyRecords.revokedAt)))
      .limit(1);
    if (!existing) throw new GatewayError(404, "not_found", "API key not found");
    await deps.orm
      .update(apiKeyRecords)
      .set({
        enabled: false,
        revokedAt: sql`now()`,
        desiredRevision: sql`${apiKeyRecords.desiredRevision} + 1`,
        syncStatus: "PENDING",
        updatedAt: sql`now()`,
      })
      .where(eq(apiKeyRecords.id, keyId));
    await deps.sync.admission.syncApiKey(keyId);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.api_key.revoke",
      targetType: "api_key",
      targetId: keyId,
    });
    return c.json({ id: keyId, revoked: true });
  });

  app.get("/analytics/timeseries", async (c) => {
    const granularity = c.req.query("granularity") === "hour" ? "hour" : "day";
    const currency = c.req.query("currency")?.trim().toUpperCase();
    const billingAccountId = c.req.query("billing_account_id")?.trim();
    if (granularity === "hour") {
      const from = parseIsoDatetimeParam(c.req.query("from"), "from");
      const to = parseIsoDatetimeParam(c.req.query("to"), "to");
      const conds: DrizzleSQL[] = [];
      if (currency) conds.push(eq(usageHourlyRollups.currency, currency));
      if (billingAccountId) {
        conds.push(
          eq(
            usageHourlyRollups.billingAccountId,
            parseUuid(billingAccountId, "billing_account_id"),
          ),
        );
      }
      if (from) conds.push(gte(usageHourlyRollups.bucketHour, from));
      if (to) conds.push(lte(usageHourlyRollups.bucketHour, to));
      const rows = (
        await deps.orm
          .select({
            bucket: usageHourlyRollups.bucketHour,
            currency: usageHourlyRollups.currency,
            request_count: sql<string>`sum(${usageHourlyRollups.requestCount})::bigint::text`,
            customer_atoms: sql<string>`sum(${usageHourlyRollups.customerAtoms})::text`,
            input_tokens: sql<string>`sum(${usageHourlyRollups.inputTokens})::text`,
            output_tokens: sql<string>`sum(${usageHourlyRollups.outputTokens})::text`,
            cached_input_tokens: sql<string>`sum(${usageHourlyRollups.cachedInputTokens})::text`,
            cache_write_tokens: sql<string>`sum(${usageHourlyRollups.cacheWriteTokens})::text`,
            reasoning_tokens: sql<string>`sum(${usageHourlyRollups.reasoningTokens})::text`,
          })
          .from(usageHourlyRollups)
          .where(conds.length > 0 ? and(...conds) : undefined)
          .groupBy(usageHourlyRollups.bucketHour, usageHourlyRollups.currency)
          .orderBy(desc(usageHourlyRollups.bucketHour))
          .limit(744)
      ).reverse();
      return c.json({
        granularity,
        items: rows.map((r) => ({
          bucket: r.bucket.toISOString(),
          currency: r.currency,
          request_count: Number(r.request_count),
          customer_atoms: r.customer_atoms,
          customer_decimal: safeFormatAtoms(r.customer_atoms),
          ...usageCountFields(r),
        })),
      });
    }
    const from = c.req.query("from")?.trim();
    const to = c.req.query("to")?.trim();
    const conds: DrizzleSQL[] = [];
    if (currency) conds.push(eq(usageDailyRollups.currency, currency));
    if (billingAccountId) {
      conds.push(
        eq(usageDailyRollups.billingAccountId, parseUuid(billingAccountId, "billing_account_id")),
      );
    }
    if (from) conds.push(gte(usageDailyRollups.bucketDay, from));
    if (to) conds.push(lte(usageDailyRollups.bucketDay, to));
    const rows = await deps.orm
      .select({
        bucket: usageDailyRollups.bucketDay,
        currency: usageDailyRollups.currency,
        request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
        customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::text`,
        cache_write_tokens: sql<string>`sum(${usageDailyRollups.cacheWriteTokens})::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::text`,
      })
      .from(usageDailyRollups)
      .where(conds.length > 0 ? and(...conds) : undefined)
      .groupBy(usageDailyRollups.bucketDay, usageDailyRollups.currency)
      .orderBy(asc(usageDailyRollups.bucketDay))
      .limit(366);
    return c.json({
      granularity,
      items: rows.map((r) => ({
        bucket: r.bucket,
        currency: r.currency,
        request_count: Number(r.request_count),
        customer_atoms: r.customer_atoms,
        customer_decimal: safeFormatAtoms(r.customer_atoms),
        ...usageCountFields(r),
      })),
    });
  });

  app.post("/channels/:id/test", async (c) => {
    const channelId = parseUuid(c.req.param("id"), "id");
    const rawBody = await parseOptionalJsonObject(c);
    const parsed = channelTestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new GatewayError(
        400,
        "validation_error",
        first ? `${first.path.join(".") || "body"}: ${first.message}` : "Validation failed",
      );
    }
    const opts = parsed.data;
    const [ch] = await deps.orm.select().from(channels).where(eq(channels.id, channelId)).limit(1);
    if (!ch) throw new GatewayError(404, "not_found", "Channel not found");
    const adapterCfg =
      ch.adapterConfig &&
      typeof ch.adapterConfig === "object" &&
      !Array.isArray(ch.adapterConfig) &&
      Object.keys(ch.adapterConfig).length > 0
        ? ch.adapterConfig
        : undefined;
    const probeModel = opts.upstream_model ?? "health-check-probe";
    const [preview, probe] = await Promise.all([
      deps.gateway
        .previewProvider({
          provider: ch.kind,
          ...(ch.providerPluginId ? { provider_plugin_id: ch.providerPluginId } : {}),
          base_url: ch.baseUrl,
          operation: opts.operation ?? "chat",
          upstream_model: probeModel,
          probe_sample: true,
          ...(adapterCfg ? { channel_adapter_config: adapterCfg } : {}),
        })
        .catch((err) => ({
          error: err instanceof Error ? err.message : String(err),
        })),
      opts.mode === "dry_run"
        ? Promise.resolve(null)
        : deps.gateway.ext
            .probeChannel(ch.id, {
              ...(opts.probe_mode ? { mode: opts.probe_mode } : {}),
              ...(opts.upstream_model ? { upstream_model: opts.upstream_model } : {}),
              ...(opts.operation ? { operation: opts.operation } : {}),
              ...(opts.timeout_ms ? { timeout_ms: opts.timeout_ms } : {}),
              ...(opts.recover_on_success !== undefined
                ? { recover_on_success: opts.recover_on_success }
                : {}),
            })
            .catch((err) => ({
              ok: false,
              reachable: false,
              error: err instanceof Error ? err.message : String(err),
            })),
    ]);
    const health = await deps.gateway.getChannelHealth().catch(() => ({ channels: [] }));
    const healthItem =
      (health.channels as Array<Record<string, unknown>>).find(
        (item) => item.channel_id === ch.id,
      ) ?? null;
    const previewOk = !("error" in preview);
    const probeOk = probe === null ? true : Boolean(probe.ok);
    return c.json({
      channel_id: ch.id,
      channel_name: ch.name,
      enabled: ch.enabled,
      sync_status: ch.syncStatus,
      mode: opts.mode,
      ok: previewOk && probeOk && (!healthItem || healthItem.state !== "OPEN"),
      health: healthItem,
      probe,
      preview,
    });
  });

  app.get("/channels/health/summary", async (c) => {
    return c.json(
      await deps.gateway.ext.getChannelHealthSummary({
        window: c.req.query("window"),
        channel_id: c.req.query("channel_id"),
        model: c.req.query("model"),
        node_id: c.req.query("node_id"),
      }),
    );
  });

  app.get("/channels/health/timeseries", async (c) => {
    return c.json(
      await deps.gateway.ext.getChannelHealthTimeseries({
        from: c.req.query("from"),
        to: c.req.query("to"),
        window: c.req.query("window"),
        granularity: c.req.query("granularity"),
        channel_id: c.req.query("channel_id"),
        model: c.req.query("model"),
        node_id: c.req.query("node_id"),
      }),
    );
  });

  app.get("/channels/health/events", async (c) => {
    return c.json(
      await deps.gateway.ext.getChannelHealthEvents({
        channel_id: c.req.query("channel_id"),
        event_type: c.req.query("event_type"),
        severity: c.req.query("severity"),
        limit: c.req.query("limit"),
        before_occurred_at: c.req.query("before_occurred_at"),
        before_id: c.req.query("before_id"),
      }),
    );
  });

  app.put("/channels/:id/runtime-override", async (c) => {
    const actor = c.get("user");
    const channelId = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, channelRuntimeOverrideInputSchema);
    const [ch] = await deps.orm
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.id, channelId))
      .limit(1);
    if (!ch) throw new GatewayError(404, "not_found", "Channel not found");
    const res = await deps.gateway.ext.setChannelRuntimeOverride(channelId, body);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.channel.runtime_override",
      targetType: "channel",
      targetId: channelId,
      metadata: body,
    });
    return c.json(res);
  });

  app.post("/channels/:id/circuit/reset", async (c) => {
    const actor = c.get("user");
    const channelId = parseUuid(c.req.param("id"), "id");
    const rawBody = await parseOptionalJsonObject(c);
    const parsed = circuitResetSchema.safeParse(rawBody);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new GatewayError(
        400,
        "validation_error",
        first ? `${first.path.join(".") || "body"}: ${first.message}` : "Validation failed",
      );
    }
    const [ch] = await deps.orm
      .select({ id: channels.id })
      .from(channels)
      .where(eq(channels.id, channelId))
      .limit(1);
    if (!ch) throw new GatewayError(404, "not_found", "Channel not found");
    const res = await deps.gateway.ext.resetChannelCircuit(channelId, parsed.data);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.channel.circuit_reset",
      targetType: "channel",
      targetId: channelId,
      metadata: parsed.data,
    });
    return c.json(res);
  });

  app.post("/playground/completions", async (c) => {
    const input = await parseJsonBody(c, adminPlaygroundSchema);
    return forwardPlaygroundRequest({
      gatewayPublicUrl: deps.config.gatewayPublicUrl,
      protocol: input.protocol,
      model: input.model,
      apiKey: input.api_key,
      body: input.body,
      stream: input.stream,
      signal: c.req.raw.signal,
    });
  });

  return app;
}
