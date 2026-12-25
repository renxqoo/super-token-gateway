import { cancelOrExpireSubscription } from "@gateway/billing";
import {
  cancelSubscriptionInputSchema,
  claimRedeemCodeInputSchema,
  createSubscriptionCheckoutInputSchema,
  createTopupOrderInputSchema,
  GatewayError,
  invoiceStatusSchema,
  paymentOrderStatusSchema,
  paymentProviderSchema,
  readBounded,
  type PaymentOrderView,
  type PlanView,
  type SubscriptionView,
} from "@gateway/contracts";
import type { PaymentProvider } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { PAYMENT_PROVIDER_CATALOG } from "@gateway/payments";
import { safeFetch } from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseOptionalJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  toStatusCode,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

const ordersListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    status: paymentOrderStatusSchema.optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const invoicesQuerySchema = z
  .object({
    status: invoiceStatusSchema.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_issued_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_issued_at === undefined) === (q.before_id === undefined), {
    message: "before_issued_at and before_id must be provided together",
  });

const invoicesExportQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

const referralsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const MAX_PAYMENT_WEBHOOK_BODY_BYTES = 1024 * 1024;

export async function cancelStripeSubscriptionBestEffort(
  deps: ConsoleDeps,
  externalSubscriptionId: string | null | undefined,
): Promise<void> {
  const stripeConfig = deps.config.payments.stripe;
  const subId = externalSubscriptionId?.trim();
  if (!stripeConfig?.secretKey || !subId) return;
  const apiBase = (stripeConfig.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
  const url = new URL(`${apiBase}/v1/subscriptions/${encodeURIComponent(subId)}`);
  try {
    const res = await safeFetch(
      url,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${stripeConfig.secretKey}` },
        signal: AbortSignal.timeout(5_000),
      },
      deps.config.allowPrivateUpstream,
      deps.config.privateUpstreamCidrs,
      deps.upstreamFetch ?? fetch,
    );
    await res.body?.cancel().catch(() => undefined);
  } catch {
    void 0;
  }
}

export function registerClientCommerceRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/payments/providers", (c) => {
    const enabledSet = new Set<PaymentProvider>(deps.payments.listProviders());
    const providers = PAYMENT_PROVIDER_CATALOG.map((item) => ({
      id: item.id,
      name: item.name,
      enabled: enabledSet.has(item.id),
      supported_fiat_currencies: [...item.supported_fiat_currencies],
    }));
    return c.json({
      providers,
      enabled_providers: providers.filter((item) => item.enabled).map((item) => item.id),
    });
  });

  app.get("/api/v1/plans", async (c) => {
    const rawCurrency = c.req.query("currency")?.trim().toUpperCase();
    const currency = rawCurrency && rawCurrency.length > 0 ? rawCurrency : null;
    const rows = await deps.db<PlanView[]>`
      SELECT
        id,
        code,
        name,
        currency,
        billing_cycle,
        price_fiat_cents,
        price_fiat_currency,
        allowance_atoms::text,
        reset_interval,
        stripe_price_id,
        enabled,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.plans
      WHERE enabled = true
        AND (${currency}::text IS NULL OR currency = ${currency}::text)
      ORDER BY price_fiat_cents ASC, code ASC
    `;
    return c.json({ items: rows });
  });

  app.get("/api/v1/orgs/:orgId/subscription", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const [row] = await deps.db<(SubscriptionView & { plan_code: string; plan_name: string })[]>`
      SELECT
        s.id,
        s.organization_id,
        s.plan_id,
        s.currency,
        s.status,
        s.allowance_atoms::text,
        s.remaining_atoms::text,
        to_char(s.period_start AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS period_start,
        to_char(s.period_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS period_end,
        to_char(s.next_allowance_reset_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_allowance_reset_at,
        s.external_subscription_id,
        to_char(s.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at,
        p.code AS plan_code,
        p.name AS plan_name
      FROM public.subscriptions s
      JOIN public.plans p ON p.id = s.plan_id
      WHERE s.organization_id = ${orgId}::uuid
      ORDER BY (s.status = 'ACTIVE') DESC, s.updated_at DESC
      LIMIT 1
    `;
    return c.json({ subscription: row ?? null });
  });

  app.post("/api/v1/orgs/:orgId/subscription/cancel", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseOptionalJsonBody(c, cancelSubscriptionInputSchema, {});
    const [active] = await deps.db<{ id: string; external_subscription_id: string | null }[]>`
      SELECT id, external_subscription_id
      FROM public.subscriptions
      WHERE organization_id = ${orgId}::uuid
        AND status IN ('ACTIVE', 'PAST_DUE')
      ORDER BY updated_at DESC
      LIMIT 1
    `;
    if (!active) {
      throw new GatewayError(
        409,
        "subscription_not_active",
        "No active subscription found to cancel",
      );
    }
    const result = await cancelOrExpireSubscription(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      subscriptionId: active.id,
      status: "CANCELLED",
      idempotencyKey: `sub_cancel:${active.id}`,
    });
    if (!result.applied && !result.transactionId) {
      throw new GatewayError(409, "subscription_not_active", "Subscription is already inactive");
    }
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "subscription.cancel",
      targetType: "subscription",
      targetId: active.id,
      payload: {
        expired_atoms: result.expiredAtoms.toString(),
        reason: input.reason ?? null,
        transaction_id: result.transactionId,
      },
      ip: getClientIp(c),
    });
    await cancelStripeSubscriptionBestEffort(deps, active.external_subscription_id);
    return c.json({
      subscription_id: result.subscriptionId,
      status: "CANCELLED",
      expired_atoms: result.expiredAtoms.toString(),
      transaction_id: result.transactionId,
      balance_version: result.snapshot.balanceVersion.toString(),
      available_atoms: result.snapshot.exactAvailAtoms.toString(),
    });
  });

  app.post("/api/v1/orgs/:orgId/orders/topup", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, createTopupOrderInputSchema);
    const created = await deps.payments.createTopupOrder(input.provider, {
      organizationId: orgId,
      fiatCurrency: input.fiat_currency,
      fiatAmountCents: input.fiat_amount_cents,
      returnUrl: input.return_url,
      cancelUrl: input.cancel_url,
    });
    return c.json({ order: created.order, checkout_url: created.checkoutUrl }, 201);
  });

  app.post("/api/v1/orgs/:orgId/orders/subscription", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, createSubscriptionCheckoutInputSchema);
    const created = await deps.payments.createSubscriptionOrder(input.provider, {
      organizationId: orgId,
      planId: input.plan_id,
      returnUrl: input.return_url,
      cancelUrl: input.cancel_url,
    });
    return c.json({ order: created.order, checkout_url: created.checkoutUrl }, 201);
  });

  app.get("/api/v1/orgs/:orgId/orders", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, ordersListQuerySchema);
    const rows = await deps.db<(PaymentOrderView & { cursor_ts?: string | undefined })[]>`
      SELECT
        id,
        organization_id,
        kind,
        plan_id,
        provider,
        external_id,
        fiat_currency,
        fiat_amount_cents,
        credit_currency,
        credit_atoms::text,
        bonus_atoms::text,
        refunded_fiat_cents,
        refunded_credit_atoms::text,
        status,
        checkout_url,
        to_char(paid_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS paid_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts
      FROM public.payment_orders
      WHERE organization_id = ${orgId}::uuid
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;
    const page = sliceCursorPage(
      rows,
      query.limit,
      (lastRaw) => ({
        before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at,
        before_id: lastRaw.id,
      }),
      (row): PaymentOrderView => {
        const rest = { ...row };
        delete rest.cursor_ts;
        return rest;
      },
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.get("/api/v1/orgs/:orgId/invoices", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, invoicesQuerySchema);
    if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }
    const items = await deps.payments.listInvoices({
      organizationId: orgId,
      status: query.status,
      from: query.from,
      to: query.to,
      limit: query.limit,
      beforeIssuedAt: query.before_issued_at,
      beforeId: query.before_id,
    });
    return c.json({ items });
  });

  app.get("/api/v1/orgs/:orgId/invoices/export.csv", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, invoicesExportQuerySchema);
    if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }
    const csv = await deps.payments.exportInvoicesCsv({
      organizationId: orgId,
      from: query.from,
      to: query.to,
    });
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="invoices-${orgId}.csv"`,
      },
    });
  });

  app.post("/api/v1/orgs/:orgId/redeem", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, claimRedeemCodeInputSchema);
    const claimed = await deps.payments.claimRedeemCode({
      organizationId: orgId,
      code: input.code,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "redeem_code.claim",
      targetType: "redeem_code",
      targetId: claimed.codeId,
      payload: {
        wallet_grant_id: claimed.walletGrantId,
        currency: claimed.currency,
        grant_atoms: claimed.grantAtoms.toString(),
      },
      ip: getClientIp(c),
    });
    return c.json({
      code_id: claimed.codeId,
      organization_id: claimed.organizationId,
      wallet_grant_id: claimed.walletGrantId,
      currency: claimed.currency,
      grant_atoms: claimed.grantAtoms.toString(),
      claimed_at: claimed.claimedAt,
    });
  });

  app.get("/api/v1/orgs/:orgId/referrals", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, referralsQuerySchema);

    const [orgRow] = await deps.db<
      { referral_code: string; settlement_currency: SettlementCurrency }[]
    >`
      SELECT referral_code, settlement_currency
      FROM public.organizations
      WHERE id = ${orgId}::uuid
    `;
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const [[agg], [refereeCount], rewards] = await Promise.all([
      deps.db<{ total_reward_atoms: string; total_clawed_back_atoms: string }[]>`
        SELECT
          coalesce(sum(reward_atoms), 0)::text AS total_reward_atoms,
          coalesce(sum(clawed_back_atoms), 0)::text AS total_clawed_back_atoms
        FROM public.referral_rewards
        WHERE referrer_org_id = ${orgId}::uuid
      `,
      deps.db<{ total_referrals: string }[]>`
        SELECT count(*)::text AS total_referrals
        FROM public.organizations
        WHERE referred_by_org_id = ${orgId}::uuid
      `,
      deps.payments.listReferralRewards(orgId, query.limit),
    ]);

    const clawedBack = agg?.total_clawed_back_atoms ?? "0";
    return c.json({
      referral_code: orgRow.referral_code,
      currency: orgRow.settlement_currency,
      total_referrals: Number(refereeCount?.total_referrals ?? "0"),
      total_reward_atoms: agg?.total_reward_atoms ?? "0",
      clawed_back_atoms: clawedBack,
      total_clawed_back_atoms: clawedBack,
      rewards,
    });
  });

  app.get("/api/v1/webhooks/payments/epay", async (c) => {
    deps.metrics.webhookRequests += 1;
    const rawQuery = new URL(c.req.url).search.slice(1);
    const rawBody = new TextEncoder().encode(rawQuery);
    const result = await deps.payments.handleWebhook("epay", rawBody, c.req.raw.headers);
    return new Response(result.ack.body, {
      status: toStatusCode(result.ack.status),
      headers: { "content-type": result.ack.contentType },
    });
  });

  app.post("/api/v1/webhooks/payments/:provider", async (c) => {
    deps.metrics.webhookRequests += 1;
    const provider = paymentProviderSchema.parse(c.req.param("provider"));
    const rawBody = await readBounded(c.req.raw.body, MAX_PAYMENT_WEBHOOK_BODY_BYTES);
    const result = await deps.payments.handleWebhook(provider, rawBody, c.req.raw.headers);
    return new Response(result.ack.body, {
      status: toStatusCode(result.ack.status),
      headers: { "content-type": result.ack.contentType },
    });
  });
}
