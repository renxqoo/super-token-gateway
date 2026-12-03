import {
  sanitizeCustomerCharge,
  sanitizeCustomerTransaction,
  sanitizeCustomerAsyncTask,
} from "./billing-response.ts";
import { Hono, type Context } from "hono";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import {
  authenticateSession,
  canReadEnterpriseFinance,
  isSafePublicWebhookUrl,
  recordAuditLog,
  requireBillingAccountAccess,
} from "../auth.ts";
import {
  alertDeliveries,
  alertRules,
  apiKeyRecords,
  modelCatalog,
  priceVersionSnapshots,
  usageDailyRollups,
  usageHourlyRollups,
} from "../db/schema.ts";
import {
  buildSdkSnippets,
  resolveMarketplacePricing,
  type MarketplaceOverrideRow,
  type MarketplacePriceSnapshot,
} from "../marketplace.ts";
import {
  enrichWalletDecimals,
  nonNegativeAtomsSchema,
  parseIsoDateParam,
  parseIsoDatetimeParam,
  parseBillingAccountFilter,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  safeFormatAtoms,
  toBillingAccountScope,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const visibleAlertRule = {
  id: alertRules.id,
  billingAccountId: alertRules.billingAccountId,
  kind: alertRules.kind,
  thresholdAtoms: alertRules.thresholdAtoms,
  enabled: alertRules.enabled,
  lastTriggeredAt: alertRules.lastTriggeredAt,
  createdAt: alertRules.createdAt,
  updatedAt: alertRules.updatedAt,
  webhookConfigured: sql<boolean>`${alertRules.webhookUrl} IS NOT NULL`,
};

const visibleAlertDelivery = {
  id: alertDeliveries.id,
  ruleId: alertDeliveries.ruleId,
  billingAccountId: alertDeliveries.billingAccountId,
  status: alertDeliveries.status,
  attempts: alertDeliveries.attempts,
  nextAttemptAt: alertDeliveries.nextAttemptAt,
  lastHttpStatus: alertDeliveries.lastHttpStatus,
  deliveredAt: alertDeliveries.deliveredAt,
  payload: alertDeliveries.payload,
  createdAt: alertDeliveries.createdAt,
  webhookConfigured: sql<boolean>`${alertDeliveries.webhookUrl} IS NOT NULL`,
};

export function createMarketplaceAndBillingRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  const createAlertSchema = z
    .object({
      kind: z.enum(["LOW_BALANCE", "DAILY_SPEND"]),
      threshold_atoms: nonNegativeAtomsSchema,
      webhook_url: z
        .url()
        .max(1000)
        .refine((v) => deps.config.allowPrivateAlertWebhooks || isSafePublicWebhookUrl(v), {
          message: "webhook_url must be a public HTTPS URL",
        })
        .nullable()
        .optional(),
      enabled: z.boolean().default(true),
    })
    .strict();

  async function loadBillingAccountOverridesIfAuthorized(
    authHeader: string | undefined,
    rawBillingAccountId: string | undefined,
  ): Promise<{
    overrides: MarketplaceOverrideRow[];
    exactPrices: Map<string, MarketplacePriceSnapshot>;
  }> {
    if (!rawBillingAccountId) return { overrides: [], exactPrices: new Map() };
    const billingAccountId = parseUuid(rawBillingAccountId, "billing_account_id");
    const user = await authenticateSession(deps.orm, authHeader, "CLIENT");
    const { billingAccount } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (!billingAccount.gatewaySynced) return { overrides: [], exactPrices: new Map() };
    const { items } = await deps.gateway.listPricingOverrides(
      billingAccount.gatewayBillingAccountId,
    );
    const overrides = items
      .filter((row) => row.enabled)
      .map((row) => ({
        id: row.id,
        modelName: row.model_name,
        operation: row.operation,
        overrideKind: row.override_kind,
        billingPriceId: row.billing_price_id,
        multiplierNumerator: row.multiplier_numerator,
        multiplierDenominator: row.multiplier_denominator,
        enabled: row.enabled,
      }));
    const exactPriceIds = [
      ...new Set(
        overrides.flatMap((row) =>
          row.overrideKind === "EXACT_PRICE" && row.billingPriceId ? [row.billingPriceId] : [],
        ),
      ),
    ];
    const exactPrices = new Map<string, MarketplacePriceSnapshot>();
    if (exactPriceIds.length > 0) {
      const snaps = await deps.orm
        .select({
          id: priceVersionSnapshots.id,
          side: priceVersionSnapshots.side,
          currency: priceVersionSnapshots.currency,
          rates: priceVersionSnapshots.rates,
        })
        .from(priceVersionSnapshots)
        .where(inArray(priceVersionSnapshots.id, exactPriceIds));
      for (const s of snaps) {
        exactPrices.set(s.id, { side: s.side, currency: s.currency, rates: s.rates });
      }
      for (const id of exactPriceIds) {
        if (!exactPrices.has(id)) exactPrices.set(id, await deps.gateway.getPriceVersion(id));
      }
    }
    return { overrides, exactPrices };
  }

  app.get("/models", async (c) => {
    const category = c.req.query("category")?.trim();
    const operation = c.req.query("operation")?.trim();
    const search = c.req.query("search")?.trim().toLowerCase();
    const billingAccountIdParam = parseBillingAccountFilter(c, "category", "operation", "search");

    const { overrides, exactPrices } = await loadBillingAccountOverridesIfAuthorized(
      c.req.header("authorization"),
      billingAccountIdParam,
    );

    const rows = await deps.orm
      .select()
      .from(modelCatalog)
      .where(
        and(
          eq(modelCatalog.enabled, true),
          eq(modelCatalog.isPublic, true),
          gt(modelCatalog.syncedRevision, 0),
          isNull(modelCatalog.pendingReleaseId),
        ),
      )
      .orderBy(asc(modelCatalog.providerBrand), asc(modelCatalog.name));

    const filtered = rows.filter((m) => {
      if (category && m.category !== category) return false;
      if (operation && !m.operations.includes(operation)) return false;
      if (
        search &&
        !m.name.toLowerCase().includes(search) &&
        !m.displayName.toLowerCase().includes(search) &&
        !m.providerBrand.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    });

    const items = filtered.map((m) => {
      const primaryOp = operation ?? m.operations[0] ?? "chat";
      const pricing = resolveMarketplacePricing({
        modelName: m.name,
        operation: primaryOp,
        currency: m.currency,
        listRates: m.listRates,
        overrides,
        exactPricesById: exactPrices,
      });
      return {
        name: m.name,
        display_name: m.displayName,
        provider_brand: m.providerBrand,
        description: m.description,
        category: m.category,
        context_length: m.contextLength,
        max_output_tokens: m.maxOutputTokens,
        operations: m.operations,
        tags: m.tags,
        pricing,
      };
    });

    return c.json({ items, total: items.length });
  });

  app.get("/models/:name", async (c) => {
    let modelName: string;
    try {
      modelName = decodeURIComponent(c.req.param("name"));
    } catch {
      throw new GatewayError(400, "validation_error", "Malformed model name encoding");
    }
    const billingAccountIdParam = parseBillingAccountFilter(c);
    const [m] = await deps.orm
      .select()
      .from(modelCatalog)
      .where(
        and(
          eq(modelCatalog.name, modelName),
          eq(modelCatalog.enabled, true),
          gt(modelCatalog.syncedRevision, 0),
          isNull(modelCatalog.pendingReleaseId),
        ),
      )
      .limit(1);
    if (!m || !m.isPublic) throw new GatewayError(404, "not_found", "Model not found");

    const { overrides, exactPrices } = await loadBillingAccountOverridesIfAuthorized(
      c.req.header("authorization"),
      billingAccountIdParam,
    );
    const pricingByOperation: Record<string, ReturnType<typeof resolveMarketplacePricing>> = {};
    for (const op of m.operations) {
      pricingByOperation[op] = resolveMarketplacePricing({
        modelName: m.name,
        operation: op,
        currency: m.currency,
        listRates: m.listRates,
        overrides,
        exactPricesById: exactPrices,
      });
    }

    return c.json({
      name: m.name,
      display_name: m.displayName,
      provider_brand: m.providerBrand,
      description: m.description,
      category: m.category,
      context_length: m.contextLength,
      max_output_tokens: m.maxOutputTokens,
      operations: m.operations,
      tags: m.tags,
      pricing: pricingByOperation[m.operations[0] ?? "chat"] ?? null,
      pricing_by_operation: pricingByOperation,
      sdk_snippets: buildSdkSnippets(deps.config.gatewayPublicUrl, m.name, m.operations),
    });
  });

  app.get("/billing-accounts/:billingAccountId/wallet", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (enterpriseMemberId) {
      const full = canReadEnterpriseFinance(role);
      const balance = await deps.gateway.enterprise.getEnterpriseBalance(
        billingAccount.gatewayBillingAccountId,
        full ? undefined : enterpriseMemberId,
      );
      return c.json({
        ...enrichWalletDecimals({
          ...balance,
          billing_account_id: billingAccountId,
          enterprise_managed: true,
          synced: true,
          available_atoms: full ? balance.assignable_atoms : balance.member_available_atoms,
          reserved_atoms: balance.member_reserved_atoms,
          spent_atoms: balance.member_spent_atoms,
        }),
        assignable_decimal: safeFormatAtoms(balance.assignable_atoms),
        member_available_decimal: safeFormatAtoms(balance.member_available_atoms),
        member_reserved_decimal: safeFormatAtoms(balance.member_reserved_atoms),
        member_spent_decimal: safeFormatAtoms(balance.member_spent_atoms),
      });
    }
    if (!billingAccount.gatewaySynced) {
      return c.json(
        enrichWalletDecimals({
          billing_account_id: billingAccount.id,
          currency: billingAccount.currency,
          synced: false,
          policy: "GIFT_FIRST",
          available_atoms: "0",
          reserved_atoms: "0",
          spent_atoms: "0",
          expired_atoms: "0",
          debt_atoms: "0",
          credit_limit_atoms: "0",
          credit_reserved_atoms: "0",
          manual_frozen: false,
          freeze_reason: null,
          lots: [],
        }),
      );
    }
    const wallet = await deps.gateway.getWallet(
      billingAccount.gatewayBillingAccountId,
      billingAccount.currency,
      true,
    );
    return c.json(
      enrichWalletDecimals({ ...toBillingAccountScope(wallet, billingAccountId), synced: true }),
    );
  });

  app.get("/billing-accounts/:billingAccountId/transactions", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    if (!billingAccount.gatewaySynced) {
      return c.json({ scale: AMOUNT_DECIMALS, items: [], total: 0, limit, offset });
    }
    const rawKind = c.req.query("kind");
    if (rawKind && !["CREDIT", "REFUND", "ADJUST"].includes(rawKind)) {
      throw new GatewayError(400, "validation_error", "kind must be CREDIT, REFUND, or ADJUST");
    }
    const raw = (await deps.gateway.listFundingOperations({
      side: "CUSTOMER",
      billing_account_id: billingAccount.gatewayBillingAccountId,
      kind: rawKind,
      from: c.req.query("from"),
      to: c.req.query("to"),
      limit: String(limit),
      offset: String(offset),
    })) as { items?: Record<string, unknown>[]; total?: number; limit?: number; offset?: number };
    return c.json({
      scale: AMOUNT_DECIMALS,
      items: (raw.items ?? []).map((item) => sanitizeCustomerTransaction(item, billingAccountId)),
      total: raw.total ?? 0,
      limit: raw.limit ?? limit,
      offset: raw.offset ?? offset,
    });
  });

  app.get("/billing-accounts/:billingAccountId/charges", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    if (!billingAccount.gatewaySynced) {
      return c.json({ items: [], total: 0, limit, offset });
    }
    const raw = (await deps.gateway.listCharges({
      billing_account_id: billingAccount.gatewayBillingAccountId,
      member_id: canReadEnterpriseFinance(role) ? undefined : (enterpriseMemberId ?? undefined),
      api_key_id: c.req.query("api_key_id"),
      request_id: c.req.query("request_id"),
      outcome: c.req.query("outcome"),
      from: c.req.query("from"),
      to: c.req.query("to"),
      limit: String(limit),
      offset: String(offset),
    })) as { items?: Record<string, unknown>[]; total?: number; limit?: number; offset?: number };
    return c.json({
      items: (raw.items ?? []).map((item) => sanitizeCustomerCharge(item, billingAccountId)),
      total: raw.total ?? 0,
      limit: raw.limit ?? limit,
      offset: raw.offset ?? offset,
    });
  });

  app.get("/billing-accounts/:billingAccountId/tasks", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    if (!billingAccount.gatewaySynced) {
      return c.json({ items: [], total: 0, limit, offset });
    }
    const raw = (await deps.gateway.listAsyncTasks({
      billing_account_id: billingAccount.gatewayBillingAccountId,
      member_id: canReadEnterpriseFinance(role) ? undefined : (enterpriseMemberId ?? undefined),
      status: c.req.query("status"),
      refund_eligibility: c.req.query("refund_eligibility"),
      limit: String(limit),
      offset: String(offset),
    })) as { items?: Record<string, unknown>[]; total?: number; limit?: number; offset?: number };
    return c.json({
      items: (raw.items ?? []).map((item) => sanitizeCustomerAsyncTask(item, billingAccountId)),
      total: raw.total ?? 0,
      limit: raw.limit ?? limit,
      offset: raw.offset ?? offset,
    });
  });

  function memberUsageScope(
    apiKeyId: typeof usageDailyRollups.apiKeyId | typeof usageHourlyRollups.apiKeyId,
    memberId: string | null,
  ) {
    return memberId
      ? sql`EXISTS (
      SELECT 1 FROM public.api_key_records k WHERE k.id::text = ${apiKeyId} AND k.enterprise_member_id = ${memberId}
    )`
      : undefined;
  }

  function dailyUsageWhere(
    c: Context<ConsoleEnv>,
    billingAccountId: string,
    currency: string,
    memberId: string | null,
  ) {
    const from = parseIsoDateParam(c.req.query("from"), "from");
    const to = parseIsoDateParam(c.req.query("to"), "to");
    return and(
      eq(usageDailyRollups.billingAccountId, billingAccountId),
      eq(usageDailyRollups.currency, currency),
      memberUsageScope(usageDailyRollups.apiKeyId, memberId),
      from ? gte(usageDailyRollups.bucketDay, from) : undefined,
      to ? lte(usageDailyRollups.bucketDay, to) : undefined,
    );
  }

  async function dailyUsageScope(c: Context<ConsoleEnv>) {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    return {
      billingAccount,
      billingAccountId,
      where: dailyUsageWhere(
        c,
        billingAccountId,
        billingAccount.currency,
        canReadEnterpriseFinance(role) ? null : enterpriseMemberId,
      ),
    };
  }

  app.get("/billing-accounts/:billingAccountId/usage/summary", auth, async (c) => {
    const { billingAccount, where } = await dailyUsageScope(c);

    const [row] = await deps.orm
      .select({
        request_count: sql<string>`COALESCE(sum(${usageDailyRollups.requestCount}), 0)::bigint::text`,
        customer_atoms: sql<string>`COALESCE(sum(${usageDailyRollups.customerAtoms}), 0)::text`,
        input_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.inputTokens}), 0)::bigint::text`,
        output_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.outputTokens}), 0)::bigint::text`,
        cached_input_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.cachedInputTokens}), 0)::bigint::text`,
        reasoning_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.reasoningTokens}), 0)::bigint::text`,
      })
      .from(usageDailyRollups)
      .where(where);

    const customerAtoms = row?.customer_atoms ?? "0";
    return c.json({
      currency: billingAccount.currency,
      request_count: Number(row?.request_count ?? 0),
      customer_atoms: customerAtoms,
      customer_decimal: safeFormatAtoms(customerAtoms),
      input_tokens: Number(row?.input_tokens ?? 0),
      output_tokens: Number(row?.output_tokens ?? 0),
      cached_input_tokens: Number(row?.cached_input_tokens ?? 0),
      reasoning_tokens: Number(row?.reasoning_tokens ?? 0),
    });
  });

  app.get("/billing-accounts/:billingAccountId/usage/timeseries", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, enterpriseMemberId, role } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    const memberId = canReadEnterpriseFinance(role) ? null : enterpriseMemberId;
    const granularity = c.req.query("granularity") === "hour" ? "hour" : "day";

    if (granularity === "hour") {
      const from = parseIsoDatetimeParam(c.req.query("from"), "from");
      const to = parseIsoDatetimeParam(c.req.query("to"), "to");
      const conds: DrizzleSQL[] = [
        eq(usageHourlyRollups.billingAccountId, billingAccountId),
        eq(usageHourlyRollups.currency, billingAccount.currency),
      ];
      const memberScope = memberUsageScope(usageHourlyRollups.apiKeyId, memberId);
      if (memberScope) conds.push(memberScope);
      if (from) conds.push(gte(usageHourlyRollups.bucketHour, from));
      if (to) conds.push(lte(usageHourlyRollups.bucketHour, to));
      const rows = await deps.orm
        .select({
          bucket: usageHourlyRollups.bucketHour,
          request_count: sql<string>`sum(${usageHourlyRollups.requestCount})::bigint::text`,
          customer_atoms: sql<string>`sum(${usageHourlyRollups.customerAtoms})::text`,
          input_tokens: sql<string>`sum(${usageHourlyRollups.inputTokens})::bigint::text`,
          output_tokens: sql<string>`sum(${usageHourlyRollups.outputTokens})::bigint::text`,
          cached_input_tokens: sql<string>`sum(${usageHourlyRollups.cachedInputTokens})::bigint::text`,
          reasoning_tokens: sql<string>`sum(${usageHourlyRollups.reasoningTokens})::bigint::text`,
        })
        .from(usageHourlyRollups)
        .where(and(...conds))
        .groupBy(usageHourlyRollups.bucketHour)
        .orderBy(desc(usageHourlyRollups.bucketHour))
        .limit(744);
      rows.reverse();
      return c.json({
        granularity,
        currency: billingAccount.currency,
        items: rows.map((r) => ({
          bucket: r.bucket.toISOString(),
          request_count: Number(r.request_count),
          customer_atoms: r.customer_atoms,
          customer_decimal: safeFormatAtoms(r.customer_atoms),
          input_tokens: Number(r.input_tokens),
          output_tokens: Number(r.output_tokens),
          cached_input_tokens: Number(r.cached_input_tokens),
          reasoning_tokens: Number(r.reasoning_tokens),
        })),
      });
    }

    const where = dailyUsageWhere(c, billingAccountId, billingAccount.currency, memberId);
    const rows = await deps.orm
      .select({
        bucket: usageDailyRollups.bucketDay,
        request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
        customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::bigint::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::bigint::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::bigint::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::bigint::text`,
      })
      .from(usageDailyRollups)
      .where(where)
      .groupBy(usageDailyRollups.bucketDay)
      .orderBy(asc(usageDailyRollups.bucketDay))
      .limit(366);
    return c.json({
      granularity,
      currency: billingAccount.currency,
      items: rows.map((r) => ({
        bucket: r.bucket,
        request_count: Number(r.request_count),
        customer_atoms: r.customer_atoms,
        customer_decimal: safeFormatAtoms(r.customer_atoms),
        input_tokens: Number(r.input_tokens),
        output_tokens: Number(r.output_tokens),
        cached_input_tokens: Number(r.cached_input_tokens),
        reasoning_tokens: Number(r.reasoning_tokens),
      })),
    });
  });

  app.get("/billing-accounts/:billingAccountId/usage/by-key", auth, async (c) => {
    const { billingAccount, billingAccountId, where } = await dailyUsageScope(c);
    const { limit, offset } = parseLimitOffset(c, 100, 500);

    const rows = await deps.orm
      .select({
        api_key_id: usageDailyRollups.apiKeyId,
        request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
        customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::bigint::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::bigint::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::bigint::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::bigint::text`,
      })
      .from(usageDailyRollups)
      .where(where)
      .groupBy(usageDailyRollups.apiKeyId)
      .orderBy(desc(sql`sum(${usageDailyRollups.customerAtoms})`), asc(usageDailyRollups.apiKeyId))
      .limit(limit)
      .offset(offset);
    const keyIds = rows.map((r) => r.api_key_id).filter(Boolean);
    const keys =
      keyIds.length > 0
        ? await deps.orm
            .select({
              id: apiKeyRecords.id,
              name: apiKeyRecords.name,
              keyPrefix: apiKeyRecords.keyPrefix,
            })
            .from(apiKeyRecords)
            .where(
              and(
                eq(apiKeyRecords.billingAccountId, billingAccountId),
                inArray(apiKeyRecords.id, keyIds),
              ),
            )
        : [];
    const keyMap = new Map(keys.map((k) => [k.id, k]));
    return c.json({
      currency: billingAccount.currency,
      items: rows.map((r) => ({
        api_key_id: r.api_key_id || null,
        request_count: Number(r.request_count),
        customer_atoms: r.customer_atoms,
        customer_decimal: safeFormatAtoms(r.customer_atoms),
        input_tokens: Number(r.input_tokens),
        output_tokens: Number(r.output_tokens),
        cached_input_tokens: Number(r.cached_input_tokens),
        reasoning_tokens: Number(r.reasoning_tokens),
        key_name: r.api_key_id ? (keyMap.get(r.api_key_id)?.name ?? null) : null,
        key_prefix: r.api_key_id ? (keyMap.get(r.api_key_id)?.keyPrefix ?? null) : null,
      })),
      limit,
      offset,
    });
  });

  app.get("/billing-accounts/:billingAccountId/usage/by-model", auth, async (c) => {
    const { billingAccount, where } = await dailyUsageScope(c);
    const { limit, offset } = parseLimitOffset(c, 100, 500);

    const rows = await deps.orm
      .select({
        model: usageDailyRollups.model,
        operation: usageDailyRollups.operation,
        request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
        customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::bigint::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::bigint::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::bigint::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::bigint::text`,
      })
      .from(usageDailyRollups)
      .where(where)
      .groupBy(usageDailyRollups.model, usageDailyRollups.operation)
      .orderBy(
        desc(sql`sum(${usageDailyRollups.customerAtoms})`),
        asc(usageDailyRollups.model),
        asc(usageDailyRollups.operation),
      )
      .limit(limit)
      .offset(offset);
    return c.json({
      currency: billingAccount.currency,
      items: rows.map((r) => ({
        model: r.model,
        operation: r.operation,
        request_count: Number(r.request_count),
        customer_atoms: r.customer_atoms,
        customer_decimal: safeFormatAtoms(r.customer_atoms),
        input_tokens: Number(r.input_tokens),
        output_tokens: Number(r.output_tokens),
        cached_input_tokens: Number(r.cached_input_tokens),
        reasoning_tokens: Number(r.reasoning_tokens),
      })),
      limit,
      offset,
    });
  });

  app.get("/billing-accounts/:billingAccountId/alerts", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const [rules, deliveries] = await Promise.all([
      deps.orm
        .select(visibleAlertRule)
        .from(alertRules)
        .where(eq(alertRules.billingAccountId, billingAccountId))
        .orderBy(desc(alertRules.createdAt)),
      deps.orm
        .select(visibleAlertDelivery)
        .from(alertDeliveries)
        .where(eq(alertDeliveries.billingAccountId, billingAccountId))
        .orderBy(desc(alertDeliveries.createdAt))
        .limit(50),
    ]);
    return c.json({
      rules,
      recent_deliveries: deliveries.map((delivery) => ({
        ...delivery,
        payload: toBillingAccountScope(delivery.payload, billingAccountId),
      })),
    });
  });

  app.post("/billing-accounts/:billingAccountId/alerts", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      ["OWNER", "ADMIN", "FINANCE"],
    );
    if (enterpriseMemberId && !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(c, createAlertSchema);
    const ruleId = crypto.randomUUID();
    const [created] = await deps.orm
      .insert(alertRules)
      .values({
        id: ruleId,
        billingAccountId,
        kind: body.kind,
        thresholdAtoms: body.threshold_atoms,
        webhookUrl: body.webhook_url ?? null,
        enabled: body.enabled,
      })
      .returning(visibleAlertRule);
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "alert.create",
      targetType: "alert_rule",
      targetId: ruleId,
    });
    return c.json(created, 201);
  });

  app.delete("/billing-accounts/:billingAccountId/alerts/:ruleId", auth, async (c) => {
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
    const deleted = await deps.orm
      .delete(alertRules)
      .where(and(eq(alertRules.id, ruleId), eq(alertRules.billingAccountId, billingAccountId)))
      .returning({ id: alertRules.id });
    if (deleted.length === 0) throw new GatewayError(404, "not_found", "Alert rule not found");
    await recordAuditLog(deps.orm, {
      actor: user,
      orgId: billingAccount.orgId,
      action: "alert.delete",
      targetType: "alert_rule",
      targetId: ruleId,
    });
    return c.json({ ok: true, id: ruleId });
  });

  return app;
}
