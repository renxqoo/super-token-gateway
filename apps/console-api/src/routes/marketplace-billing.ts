import { configuredModelOperations, configuredRouteCount } from "../model-availability.ts";
import { capabilitiesForOperations, modelCapabilities } from "@gateway/ai/values";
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
  ilike,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type SQL as DrizzleSQL,
} from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import { canReadEnterpriseFinance, requireBillingAccountAccess } from "../auth.ts";
import { resolveEnterpriseMemberDirectory } from "../enterprise-member-lookup.ts";
import {
  apiKeyRecords,
  modelCatalog,
  priceVersionSnapshots,
  usageDailyRollups,
  usageHourlyRollups,
} from "../db/schema.ts";
import { registerClientAlertRoutes } from "./client-alerts.ts";
import {
  buildSdkSnippets,
  resolveMarketplacePricing,
  readPointQuotes,
  readMarketplaceAccountPricing,
} from "../marketplace.ts";
import {
  readAccountCreditPolicy,
  readPlatformDefaultCreditPolicy,
  resolveEffectiveAccountCreditPolicy,
} from "../credit-policy.ts";
import {
  enrichEnterpriseBalanceFields,
  enrichWalletDecimals,
  parseIsoDateParam,
  parseIsoDatetimeParam,
  parseBillingAccountFilter,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  safeFormatAtoms,
  usageCountFields,
  toBillingAccountScope,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

export function createMarketplaceAndBillingRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.get("/models", async (c) => {
    const capabilityParam = c.req.query("capability")?.trim();
    const capability = modelCapabilities.find((value) => value === capabilityParam);
    if (capabilityParam !== undefined && !capability) {
      throw new GatewayError(400, "validation_error", "Unknown model capability");
    }
    const operation = c.req.query("operation")?.trim();
    const search = c.req.query("search")?.trim().toLowerCase();
    const includeAllOperations = c.req.query("include_all_operations") === "true";
    const billingAccountIdParam = parseBillingAccountFilter(
      c,
      "capability",
      "operation",
      "search",
      "include_all_operations",
    );

    const { overrides, exactPrices, accountCurrency, pointsAccountId } =
      await readMarketplaceAccountPricing(
        deps.orm,
        deps.gateway,
        c.req.header("authorization"),
        billingAccountIdParam ? parseUuid(billingAccountIdParam, "billing_account_id") : undefined,
      );

    const rows = await deps.orm
      .select({
        model: modelCatalog,
        operations: configuredModelOperations,
        marketPrice: {
          rates: priceVersionSnapshots.rates,
          currency: priceVersionSnapshots.currency,
        },
      })
      .from(modelCatalog)
      .leftJoin(
        priceVersionSnapshots,
        eq(priceVersionSnapshots.id, modelCatalog.marketPriceVersionId),
      )
      .where(
        and(
          eq(modelCatalog.enabled, true),
          eq(modelCatalog.isPublic, true),
          gt(modelCatalog.syncedRevision, 0),
          gt(configuredRouteCount(operation || undefined), 0),
          isNull(modelCatalog.pendingReleaseId),
        ),
      )
      .orderBy(asc(modelCatalog.providerBrand), asc(modelCatalog.name));

    const filtered = rows
      .map(({ model, marketPrice, operations }) => ({
        ...model,
        marketPrice,
        operations,
        capabilities: capabilitiesForOperations(operations),
      }))
      .filter((m) => {
        if (capability && !m.capabilities.includes(capability)) return false;
        if (operation && !m.operations.some((value) => value === operation)) return false;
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

    const pointQuotes = await readPointQuotes(
      deps.gateway,
      filtered.map((m) => m.name),
      accountCurrency,
      pointsAccountId,
    );
    const items = filtered.map((m) => {
      const primaryOp = operation ?? m.operations[0] ?? "chat";
      const pricing = resolveMarketplacePricing({
        modelName: m.name,
        operation: primaryOp,
        currency: m.marketPrice?.currency ?? "USD",
        accountCurrency,
        listRates: m.marketPrice?.rates ?? {},
        overrides,
        exactPricesById: exactPrices,
        pointQuote: pointQuotes.get(`${m.name}\0${primaryOp}`),
      });
      const pricingByOp: Record<string, ReturnType<typeof resolveMarketplacePricing>> | undefined =
        includeAllOperations ? {} : undefined;
      if (pricingByOp) {
        for (const op of m.operations) {
          pricingByOp[op] = resolveMarketplacePricing({
            modelName: m.name,
            operation: op,
            currency: m.marketPrice?.currency ?? "USD",
            accountCurrency,
            listRates: m.marketPrice?.rates ?? {},
            overrides,
            exactPricesById: exactPrices,
            pointQuote: pointQuotes.get(`${m.name}\0${op}`),
          });
        }
      }
      return {
        name: m.name,
        display_name: m.displayName,
        provider_brand: m.providerBrand,
        description: m.description,
        capabilities: m.capabilities,
        context_length: m.contextLength,
        max_output_tokens: m.maxOutputTokens,
        operations: m.operations,
        tags: m.tags,
        catalog_metadata: m.catalogMetadata ?? {},
        pricing,
        ...(pricingByOp ? { pricing_by_operation: pricingByOp } : {}),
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
    const [row] = await deps.orm
      .select({
        model: modelCatalog,
        operations: configuredModelOperations,
        marketPrice: {
          rates: priceVersionSnapshots.rates,
          currency: priceVersionSnapshots.currency,
        },
      })
      .from(modelCatalog)
      .leftJoin(
        priceVersionSnapshots,
        eq(priceVersionSnapshots.id, modelCatalog.marketPriceVersionId),
      )
      .where(
        and(
          or(
            eq(modelCatalog.name, modelName),
            sql`${modelCatalog.catalogMetadata}->>'cms_model_id' = ${modelName}`,
            sql`EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(
                CASE WHEN jsonb_typeof(${modelCatalog.catalogMetadata}->'aliases') = 'array'
                  THEN ${modelCatalog.catalogMetadata}->'aliases'
                  ELSE '[]'::jsonb
                END
              ) AS alias_item(val)
              WHERE alias_item.val = ${modelName}
            )`,
          ),
          eq(modelCatalog.enabled, true),
          gt(modelCatalog.syncedRevision, 0),
          gt(configuredRouteCount(), 0),
          isNull(modelCatalog.pendingReleaseId),
        ),
      )
      .orderBy(sql`CASE WHEN ${modelCatalog.name} = ${modelName} THEN 0 ELSE 1 END`)
      .limit(1);
    if (!row?.model.isPublic) throw new GatewayError(404, "not_found", "Model not found");
    const { model: m, marketPrice, operations } = row;

    const { overrides, exactPrices, accountCurrency, pointsAccountId } =
      await readMarketplaceAccountPricing(
        deps.orm,
        deps.gateway,
        c.req.header("authorization"),
        billingAccountIdParam ? parseUuid(billingAccountIdParam, "billing_account_id") : undefined,
      );
    const pointQuotes = await readPointQuotes(
      deps.gateway,
      [m.name],
      accountCurrency,
      pointsAccountId,
    );
    const pricingByOperation: Record<string, ReturnType<typeof resolveMarketplacePricing>> = {};
    for (const op of operations) {
      pricingByOperation[op] = resolveMarketplacePricing({
        modelName: m.name,
        operation: op,
        currency: marketPrice?.currency ?? "USD",
        accountCurrency,
        listRates: marketPrice?.rates ?? {},
        overrides,
        exactPricesById: exactPrices,
        pointQuote: pointQuotes.get(`${m.name}\0${op}`),
      });
    }

    return c.json({
      name: m.name,
      display_name: m.displayName,
      provider_brand: m.providerBrand,
      description: m.description,
      capabilities: capabilitiesForOperations(operations),
      context_length: m.contextLength,
      max_output_tokens: m.maxOutputTokens,
      operations,
      tags: m.tags,
      catalog_metadata: m.catalogMetadata ?? {},
      pricing: pricingByOperation[operations[0] ?? "chat"] ?? null,
      pricing_by_operation: pricingByOperation,
      sdk_snippets: buildSdkSnippets(deps.config.gatewayPublicUrl, m.name, operations),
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
      const [balance, poolWallet] = await Promise.all([
        deps.gateway.enterprise.getEnterpriseBalance(
          billingAccount.gatewayBillingAccountId,
          full ? undefined : enterpriseMemberId,
          full ? enterpriseMemberId : undefined,
        ),
        full
          ? deps.gateway
              .getWallet(
                billingAccount.gatewayBillingAccountId,
                billingAccount.currency,
                true,
                "pool",
              )
              .catch(() => null)
          : Promise.resolve(null),
      ]);
      if (balance.currency !== billingAccount.currency) {
        throw new GatewayError(
          503,
          "currency_mismatch",
          "Gateway and Console billing account currencies do not match",
        );
      }
      return c.json({
        ...enrichWalletDecimals({
          ...balance,
          billing_account_id: billingAccountId,
          enterprise_managed: true,
          synced: true,
          available_atoms: full ? balance.assignable_atoms : balance.member_available_atoms,
          reserved_atoms: balance.member_reserved_atoms,
          spent_atoms: balance.member_spent_atoms,
          ...(full && Array.isArray(poolWallet?.lots) ? { lots: poolWallet.lots } : {}),
        }),
        ...enrichEnterpriseBalanceFields(balance, {
          expectedCurrency: billingAccount.currency,
          includeEnterpriseTotal: full,
        }),
      });
    }
    if (!billingAccount.gatewaySynced) {
      const [accountPolicy, platformDefault] = await Promise.all([
        readAccountCreditPolicy(deps.orm, billingAccount.id),
        readPlatformDefaultCreditPolicy(deps.orm, billingAccount.currency),
      ]);
      const effective = resolveEffectiveAccountCreditPolicy({
        enterpriseManaged: billingAccount.enterpriseManaged,
        accountPolicy,
        platformDefault,
      });
      return c.json(
        enrichWalletDecimals({
          billing_account_id: billingAccount.id,
          currency: billingAccount.currency,
          synced: false,
          policy: effective.walletPolicy,
          available_atoms: "0",
          reserved_atoms: "0",
          spent_atoms: "0",
          expired_atoms: "0",
          debt_atoms: "0",
          credit_limit_atoms: effective.creditLimitAtoms,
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
    const requestedMemberId = c.req.query("member_id")?.trim();
    const scopedMemberId = canReadEnterpriseFinance(role)
      ? requestedMemberId
        ? parseUuid(requestedMemberId, "member_id")
        : undefined
      : (enterpriseMemberId ?? undefined);
    const raw = (await deps.gateway.listCharges({
      billing_account_id: billingAccount.gatewayBillingAccountId,
      member_id: scopedMemberId,
      api_key_id: c.req.query("api_key_id"),
      request_id: c.req.query("request_id"),
      outcome: c.req.query("outcome"),
      from: c.req.query("from"),
      to: c.req.query("to"),
      limit: String(limit),
      offset: String(offset),
    })) as { items?: Record<string, unknown>[]; total?: number; limit?: number; offset?: number };
    const modelFilter = c.req.query("model")?.trim();
    const rawItems = modelFilter
      ? (raw.items ?? []).filter((item) => item.model === modelFilter)
      : (raw.items ?? []);
    const sanitized = rawItems.map((item) => sanitizeCustomerCharge(item, billingAccountId));
    const memberById = billingAccount.enterpriseManaged
      ? await resolveEnterpriseMemberDirectory(
          deps.db,
          sanitized.map((item) => ("member_id" in item ? item.member_id : null)),
        )
      : new Map();
    return c.json({
      items: sanitized.map((item) => {
        const summary =
          "member_id" in item && item.member_id ? memberById.get(item.member_id) : undefined;
        return summary
          ? { ...item, member_name: summary.display_name, member_email: summary.email }
          : item;
      }),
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
    const model = c.req.query("model")?.trim();
    const apiKeyId = c.req.query("api_key_id")?.trim();
    return and(
      eq(usageDailyRollups.billingAccountId, billingAccountId),
      eq(usageDailyRollups.currency, currency),
      memberUsageScope(usageDailyRollups.apiKeyId, memberId),
      from ? gte(usageDailyRollups.bucketDay, from) : undefined,
      to ? lte(usageDailyRollups.bucketDay, to) : undefined,
      model ? eq(usageDailyRollups.model, model) : undefined,
      apiKeyId ? eq(usageDailyRollups.apiKeyId, apiKeyId) : undefined,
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
        input_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.inputTokens}), 0)::text`,
        output_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.outputTokens}), 0)::text`,
        cached_input_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.cachedInputTokens}), 0)::text`,
        cache_write_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.cacheWriteTokens}), 0)::text`,
        reasoning_tokens: sql<string>`COALESCE(sum(${usageDailyRollups.reasoningTokens}), 0)::text`,
      })
      .from(usageDailyRollups)
      .where(where);

    const customerAtoms = row?.customer_atoms ?? "0";
    return c.json({
      currency: billingAccount.currency,
      request_count: Number(row?.request_count ?? 0),
      customer_atoms: customerAtoms,
      customer_decimal: safeFormatAtoms(customerAtoms),
      ...usageCountFields(row),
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
      const model = c.req.query("model")?.trim();
      const apiKeyId = c.req.query("api_key_id")?.trim();
      const conds: DrizzleSQL[] = [
        eq(usageHourlyRollups.billingAccountId, billingAccountId),
        eq(usageHourlyRollups.currency, billingAccount.currency),
      ];
      const memberScope = memberUsageScope(usageHourlyRollups.apiKeyId, memberId);
      if (memberScope) conds.push(memberScope);
      if (from) conds.push(gte(usageHourlyRollups.bucketHour, from));
      if (to) conds.push(lte(usageHourlyRollups.bucketHour, to));
      if (model) conds.push(eq(usageHourlyRollups.model, model));
      if (apiKeyId) conds.push(eq(usageHourlyRollups.apiKeyId, apiKeyId));
      const rows = await deps.orm
        .select({
          bucket: usageHourlyRollups.bucketHour,
          request_count: sql<string>`sum(${usageHourlyRollups.requestCount})::bigint::text`,
          customer_atoms: sql<string>`sum(${usageHourlyRollups.customerAtoms})::text`,
          input_tokens: sql<string>`sum(${usageHourlyRollups.inputTokens})::text`,
          output_tokens: sql<string>`sum(${usageHourlyRollups.outputTokens})::text`,
          cached_input_tokens: sql<string>`sum(${usageHourlyRollups.cachedInputTokens})::text`,
          cache_write_tokens: sql<string>`sum(${usageHourlyRollups.cacheWriteTokens})::text`,
          reasoning_tokens: sql<string>`sum(${usageHourlyRollups.reasoningTokens})::text`,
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
          ...usageCountFields(r),
        })),
      });
    }

    const where = dailyUsageWhere(c, billingAccountId, billingAccount.currency, memberId);
    const rows = await deps.orm
      .select({
        bucket: usageDailyRollups.bucketDay,
        request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
        customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::text`,
        cache_write_tokens: sql<string>`sum(${usageDailyRollups.cacheWriteTokens})::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::text`,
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
        ...usageCountFields(r),
      })),
    });
  });

  app.get("/billing-accounts/:billingAccountId/usage/by-key", auth, async (c) => {
    const { billingAccount, billingAccountId, where } = await dailyUsageScope(c);
    const { limit, offset } = parseLimitOffset(c, 100, 500);
    const search = c.req.query("search")?.trim();
    let effectiveWhere = where;
    if (search) {
      const matchedKeys = await deps.orm
        .select({ id: apiKeyRecords.id })
        .from(apiKeyRecords)
        .where(
          and(
            eq(apiKeyRecords.billingAccountId, billingAccountId),
            or(
              ilike(apiKeyRecords.name, `%${search}%`),
              ilike(apiKeyRecords.keyPrefix, `%${search}%`),
            )!,
          ),
        );
      const matchedIds = matchedKeys.map((k) => k.id);
      if (matchedIds.length === 0) {
        return c.json({ currency: billingAccount.currency, items: [], total: 0, limit, offset });
      }
      effectiveWhere = and(where, inArray(usageDailyRollups.apiKeyId, matchedIds));
    }

    const [rows, countRows] = await Promise.all([
      deps.orm
        .select({
          api_key_id: usageDailyRollups.apiKeyId,
          request_count: sql<string>`sum(${usageDailyRollups.requestCount})::bigint::text`,
          customer_atoms: sql<string>`sum(${usageDailyRollups.customerAtoms})::text`,
          input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::text`,
          output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::text`,
          cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::text`,
          cache_write_tokens: sql<string>`sum(${usageDailyRollups.cacheWriteTokens})::text`,
          reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::text`,
        })
        .from(usageDailyRollups)
        .where(effectiveWhere)
        .groupBy(usageDailyRollups.apiKeyId)
        .orderBy(
          desc(sql`sum(${usageDailyRollups.customerAtoms})`),
          asc(usageDailyRollups.apiKeyId),
        )
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(DISTINCT ${usageDailyRollups.apiKeyId})::int` })
        .from(usageDailyRollups)
        .where(effectiveWhere),
    ]);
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
        ...usageCountFields(r),
        key_name: r.api_key_id ? (keyMap.get(r.api_key_id)?.name ?? null) : null,
        key_prefix: r.api_key_id ? (keyMap.get(r.api_key_id)?.keyPrefix ?? null) : null,
      })),
      total: Number(countRows[0]?.total ?? 0),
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
        input_tokens: sql<string>`sum(${usageDailyRollups.inputTokens})::text`,
        output_tokens: sql<string>`sum(${usageDailyRollups.outputTokens})::text`,
        cached_input_tokens: sql<string>`sum(${usageDailyRollups.cachedInputTokens})::text`,
        cache_write_tokens: sql<string>`sum(${usageDailyRollups.cacheWriteTokens})::text`,
        reasoning_tokens: sql<string>`sum(${usageDailyRollups.reasoningTokens})::text`,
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
        ...usageCountFields(r),
      })),
      limit,
      offset,
    });
  });

  registerClientAlertRoutes(app, deps);

  return app;
}
