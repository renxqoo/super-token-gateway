import { Hono, type Context } from "hono";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { assertKnownQueryParameters, GatewayError } from "@gateway/contracts";
import { AMOUNT_DECIMALS } from "@gateway/kernel";
import { recordAuditLog } from "../auth.ts";
import { billingAccounts, channels, upstreamAccounts } from "../db/schema.ts";
import {
  currencySchema,
  nonNegativeAtomsSchema,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  positiveAtomsSchema,
  positiveDecimalSchema,
  resolveAtomsAmount,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const reconciliationBudgetSchema = z
  .object({
    limit_atoms: nonNegativeAtomsSchema.optional(),
    limit_decimal: positiveDecimalSchema.optional(),
  })
  .strict();

const reconciliationPolicySchema = z
  .object({
    billing_account_id: z.uuid().nullable().optional(),
    channel_id: z.uuid(),
    supplier_currency: currencySchema,
    enabled: z.boolean().default(false),
    include_historical: z.boolean().default(false),
    age_seconds: z.number().int().positive().max(2_147_483_647),
    max_customer_atoms: positiveAtomsSchema.optional(),
    max_customer_decimal: positiveDecimalSchema.optional(),
    limit_atoms: positiveAtomsSchema.optional(),
    limit_decimal: positiveDecimalSchema.optional(),
  })
  .strict();

export function registerAdminReconciliationRoutes({
  app,
  deps,
  mapBillingAccounts,
  gatewayBillingAccountFilter,
}: {
  app: Hono<ConsoleEnv>;
  deps: ConsoleDeps;
  mapBillingAccounts: (items: Record<string, unknown>[]) => Promise<Record<string, unknown>[]>;
  gatewayBillingAccountFilter: (
    c: Context,
    ...otherFilters: string[]
  ) => Promise<string | undefined>;
}) {
  app.get("/finance/reconciliation/budgets", async (c) => {
    assertKnownQueryParameters(c.req.query(), []);
    const raw = await deps.gateway.ext.listReconciliationBudgets();
    return c.json({
      scale: AMOUNT_DECIMALS,
      items: (raw.items ?? []).map((item) => ({
        ...item,
        limit_decimal: safeFormatAtoms(item.limit_atoms),
        used_decimal: safeFormatAtoms(item.used_atoms),
      })),
    });
  });

  app.get("/finance/reconciliation/policies", async (c) => {
    assertKnownQueryParameters(c.req.query(), []);
    const raw = await deps.gateway.ext.listReconciliationPolicies();
    const mapped = await mapBillingAccounts(raw.items ?? []);
    const channelIds = Array.from(
      new Set(
        mapped.map((item) => item.channel_id).filter((id): id is string => typeof id === "string"),
      ),
    );
    const channelRows =
      channelIds.length > 0
        ? await deps.orm
            .select({ id: channels.id, name: channels.name })
            .from(channels)
            .where(inArray(channels.id, channelIds))
        : [];
    const channelNames = new Map(channelRows.map((row) => [row.id, row.name]));
    return c.json({
      scale: AMOUNT_DECIMALS,
      items: mapped.map((item) => ({
        ...item,
        billing_account_name:
          typeof item.billing_account_name === "string" ? item.billing_account_name : null,
        channel_name:
          typeof item.channel_id === "string" ? (channelNames.get(item.channel_id) ?? null) : null,
        max_customer_decimal: safeFormatAtoms(item.max_customer_atoms),
        limit_decimal: safeFormatAtoms(item.limit_atoms),
        used_decimal: safeFormatAtoms(item.used_atoms),
      })),
    });
  });

  app.put("/finance/reconciliation/budgets/:currency", async (c) => {
    const actor = c.get("user");
    const parsedCurrency = currencySchema.safeParse(c.req.param("currency"));
    if (!parsedCurrency.success) {
      throw new GatewayError(400, "validation_error", "Invalid currency code");
    }
    const currency = parsedCurrency.data;
    const body = await parseJsonBody(c, reconciliationBudgetSchema);
    const limitAtoms = resolveAtomsAmount(body.limit_atoms, body.limit_decimal, {
      field: "limit",
      allowNegative: false,
      allowZero: true,
    });
    const res = await deps.gateway.putReconciliationBudget(currency, limitAtoms);
    await recordAuditLog(deps.orm, {
      actor,
      action: "admin.finance.put_reconciliation_budget",
      targetType: "reconciliation_budget",
      targetId: currency,
      metadata: { limit_atoms: limitAtoms },
    });
    return c.json({
      scale: AMOUNT_DECIMALS,
      ...res,
      limit_decimal: safeFormatAtoms(res.limit_atoms),
      used_decimal: safeFormatAtoms(res.used_atoms),
    });
  });

  app.put("/finance/reconciliation/policies", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, reconciliationPolicySchema);
    const maxCustomerAtoms = resolveAtomsAmount(
      body.max_customer_atoms,
      body.max_customer_decimal,
      {
        field: "max_customer",
        allowNegative: false,
        allowZero: false,
      },
    );
    const limitAtoms = resolveAtomsAmount(body.limit_atoms, body.limit_decimal, {
      field: "limit",
      allowNegative: false,
      allowZero: false,
    });
    let gatewayBillingAccountId: string | null = null;
    let auditOrgId: string | undefined;
    let auditBillingAccountId: string | null = null;
    if (body.billing_account_id) {
      const [existing] = await deps.orm
        .select({
          id: billingAccounts.id,
          orgId: billingAccounts.orgId,
          gatewayBillingAccountId: billingAccounts.gatewayBillingAccountId,
          gatewaySynced: billingAccounts.gatewaySynced,
        })
        .from(billingAccounts)
        .where(eq(billingAccounts.id, body.billing_account_id))
        .limit(1);
      if (existing) {
        const synced = existing.gatewaySynced
          ? existing
          : await deps.sync.admission.ensureBillingAccountSynced(existing.id);
        gatewayBillingAccountId = synced.gatewayBillingAccountId;
        auditOrgId = synced.orgId;
        auditBillingAccountId = synced.id;
      } else {
        gatewayBillingAccountId = body.billing_account_id;
        auditBillingAccountId = body.billing_account_id;
      }
    }
    const res = await deps.gateway.putReconciliationPolicy({
      billing_account_id: gatewayBillingAccountId,
      channel_id: body.channel_id,
      supplier_currency: body.supplier_currency,
      enabled: body.enabled,
      include_historical: body.include_historical,
      age_seconds: body.age_seconds,
      max_customer_atoms: maxCustomerAtoms,
      limit_atoms: limitAtoms,
    });
    const [mapped] = await mapBillingAccounts([res]);
    await recordAuditLog(deps.orm, {
      actor,
      ...(auditOrgId ? { orgId: auditOrgId } : {}),
      action: "admin.finance.put_reconciliation_policy",
      targetType: "reconciliation_policy",
      targetId: `${auditBillingAccountId ?? "*"}:${body.channel_id}:${body.supplier_currency}`,
      metadata: {
        billing_account_id: auditBillingAccountId,
        channel_id: body.channel_id,
        supplier_currency: body.supplier_currency,
        enabled: body.enabled,
        include_historical: body.include_historical,
        age_seconds: body.age_seconds,
        max_customer_atoms: maxCustomerAtoms,
        limit_atoms: limitAtoms,
      },
    });
    return c.json({
      scale: AMOUNT_DECIMALS,
      ...mapped,
      max_customer_decimal: safeFormatAtoms(res.max_customer_atoms),
      limit_decimal: safeFormatAtoms(res.limit_atoms),
      used_decimal: safeFormatAtoms(res.used_atoms),
    });
  });

  app.get("/finance/reconciliation/cases", async (c) => {
    const gatewayBillingAccountId = await gatewayBillingAccountFilter(
      c,
      "limit",
      "offset",
      "min_age_days",
      "filter",
      "account_id",
      "channel_id",
      "request_id",
    );
    const accountId = c.req.query("account_id");
    const channelId = c.req.query("channel_id");
    const requestId = c.req.query("request_id");
    const raw = await deps.gateway.listReconciliationCases({
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      min_age_days: c.req.query("min_age_days"),
      filter: c.req.query("filter"),
      billing_account_id: gatewayBillingAccountId,
      account_id: accountId ? parseUuid(accountId, "account_id") : undefined,
      channel_id: channelId ? parseUuid(channelId, "channel_id") : undefined,
      request_id: requestId ? parseUuid(requestId, "request_id") : undefined,
    });
    const items = await mapBillingAccounts(raw.data ?? []);
    const upstreamIds = new Set<string>();
    const channelIds = new Set<string>();
    for (const item of items) {
      if (!Array.isArray(item.supplier_holds)) continue;
      for (const hold of item.supplier_holds) {
        if (!hold || typeof hold !== "object") continue;
        const entry = hold as { account_id?: unknown; channel_id?: unknown };
        if (typeof entry.account_id === "string") upstreamIds.add(entry.account_id);
        if (typeof entry.channel_id === "string") channelIds.add(entry.channel_id);
      }
    }
    const [upstreamRows, channelRows] = await Promise.all([
      upstreamIds.size > 0
        ? deps.orm
            .select({ id: upstreamAccounts.id, name: upstreamAccounts.name })
            .from(upstreamAccounts)
            .where(inArray(upstreamAccounts.id, [...upstreamIds]))
        : Promise.resolve([]),
      channelIds.size > 0
        ? deps.orm
            .select({ id: channels.id, name: channels.name })
            .from(channels)
            .where(inArray(channels.id, [...channelIds]))
        : Promise.resolve([]),
    ]);
    const upstreamNames = new Map(upstreamRows.map((row) => [row.id, row.name]));
    const channelNames = new Map(channelRows.map((row) => [row.id, row.name]));
    return c.json({
      scale: AMOUNT_DECIMALS,
      data: items.map((item) => ({
        ...item,
        held_decimal: safeFormatAtoms(item.held_atoms),
        supplier_holds: Array.isArray(item.supplier_holds)
          ? item.supplier_holds.map((hold) => {
              if (!hold || typeof hold !== "object") return hold;
              const entry = hold as Record<string, unknown>;
              return {
                ...entry,
                account_name:
                  typeof entry.account_id === "string"
                    ? (upstreamNames.get(entry.account_id) ?? null)
                    : null,
                channel_name:
                  typeof entry.channel_id === "string"
                    ? (channelNames.get(entry.channel_id) ?? null)
                    : null,
              };
            })
          : item.supplier_holds,
      })),
      total: raw.total ?? items.length,
      limit: raw.limit ?? items.length,
      offset: raw.offset ?? 0,
      ...(raw.counts ? { counts: raw.counts } : {}),
    });
  });

  app.get("/finance/statements/suppliers", async (c) => {
    assertKnownQueryParameters(c.req.query(), ["account_id", "currency", "from", "to"]);
    const accountId = c.req.query("account_id");
    const raw = (await deps.gateway.ext.getSupplierPeriodStatement({
      account_id: accountId ? parseUuid(accountId, "account_id") : undefined,
      currency: c.req.query("currency"),
      from: c.req.query("from"),
      to: c.req.query("to"),
    })) as {
      from?: string | null;
      to?: string | null;
      account_id?: string | null;
      currency?: string | null;
      items?: Record<string, unknown>[];
      totals_by_currency?: Record<string, unknown>[];
    };
    const items = raw.items ?? [];
    const upstreamIds = Array.from(
      new Set(
        items.map((item) => item.account_id).filter((id): id is string => typeof id === "string"),
      ),
    );
    const upstreamRows =
      upstreamIds.length > 0
        ? await deps.orm
            .select({ id: upstreamAccounts.id, name: upstreamAccounts.name })
            .from(upstreamAccounts)
            .where(inArray(upstreamAccounts.id, upstreamIds))
        : [];
    const upstreamNames = new Map(upstreamRows.map((row) => [row.id, row.name]));
    const enrichRow = (row: Record<string, unknown>) => ({
      ...row,
      opening_balance_decimal: safeFormatAtoms(row.opening_balance_atoms),
      period_recharge_decimal: safeFormatAtoms(row.period_recharge_atoms),
      period_cost_decimal: safeFormatAtoms(row.period_cost_atoms),
      period_adjustment_net_decimal: safeFormatAtoms(row.period_adjustment_net_atoms),
      closing_balance_decimal: safeFormatAtoms(row.closing_balance_atoms),
      live_balance_decimal: safeFormatAtoms(row.live_balance_atoms),
      live_reserved_decimal: safeFormatAtoms(row.live_reserved_atoms),
      unknown_reserved_decimal: safeFormatAtoms(row.unknown_reserved_atoms),
      pending_overrun_excess_decimal: safeFormatAtoms(row.pending_overrun_excess_atoms),
    });
    return c.json({
      scale: AMOUNT_DECIMALS,
      from: raw.from ?? null,
      to: raw.to ?? null,
      account_id: raw.account_id ?? null,
      currency: raw.currency ?? null,
      items: items.map((item) => ({
        ...enrichRow(item),
        account_name:
          item.account_name ??
          (typeof item.account_id === "string"
            ? (upstreamNames.get(item.account_id) ?? null)
            : null),
      })),
      totals_by_currency: (raw.totals_by_currency ?? []).map(enrichRow),
    });
  });

  app.get("/finance/statements/customers", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const billingAccountId = await gatewayBillingAccountFilter(
      c,
      "currency",
      "from",
      "to",
      "limit",
      "offset",
    );
    const raw = (await deps.gateway.ext.getCustomerPeriodStatement({
      billing_account_id: billingAccountId,
      currency: c.req.query("currency"),
      from: c.req.query("from"),
      to: c.req.query("to"),
      limit: String(limit),
      offset: String(offset),
    })) as {
      from?: string | null;
      to?: string | null;
      billing_account_id?: string | null;
      currency?: string | null;
      items?: Record<string, unknown>[];
      total?: number;
      limit?: number;
      offset?: number;
      totals_by_currency?: Record<string, unknown>[];
    };
    const mapped = await mapBillingAccounts(raw.items ?? []);
    const enrichRow = (row: Record<string, unknown>) => ({
      ...row,
      opening_balance_decimal: safeFormatAtoms(row.opening_balance_atoms),
      opening_debt_decimal: safeFormatAtoms(row.opening_debt_atoms),
      opening_net_decimal: safeFormatAtoms(row.opening_net_atoms),
      period_credit_decimal: safeFormatAtoms(row.period_credit_atoms),
      period_cash_topup_decimal: safeFormatAtoms(row.period_cash_topup_atoms),
      period_grant_decimal: safeFormatAtoms(row.period_grant_atoms),
      period_consumed_decimal: safeFormatAtoms(row.period_consumed_atoms),
      period_refunded_decimal: safeFormatAtoms(row.period_refunded_atoms),
      period_expired_decimal: safeFormatAtoms(row.period_expired_atoms),
      period_transfer_net_decimal: safeFormatAtoms(row.period_transfer_net_atoms),
      period_adjustment_net_decimal: safeFormatAtoms(row.period_adjustment_net_atoms),
      closing_balance_decimal: safeFormatAtoms(row.closing_balance_atoms),
      closing_debt_decimal: safeFormatAtoms(row.closing_debt_atoms),
      closing_net_decimal: safeFormatAtoms(row.closing_net_atoms),
      live_available_decimal: safeFormatAtoms(row.live_available_atoms),
      live_reserved_decimal: safeFormatAtoms(row.live_reserved_atoms),
      live_debt_decimal: safeFormatAtoms(row.live_debt_atoms),
    });
    return c.json({
      scale: AMOUNT_DECIMALS,
      from: raw.from ?? null,
      to: raw.to ?? null,
      billing_account_id: raw.billing_account_id ?? null,
      currency: raw.currency ?? null,
      items: mapped.map(enrichRow),
      total: raw.total ?? mapped.length,
      limit: raw.limit ?? limit,
      offset: raw.offset ?? offset,
      totals_by_currency: (raw.totals_by_currency ?? []).map(enrichRow),
    });
  });
}
