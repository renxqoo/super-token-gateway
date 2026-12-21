import { adminAdjustWallet, grantCredit, refundUsageCharge } from "@gateway/billing";
import {
  createPlanInputSchema,
  createRedeemCodeInputSchema,
  GatewayError,
  nonZeroSignedAtomsSchema,
  paymentOrderStatusSchema,
  paymentProviderSchema,
  paymentRefundKindSchema,
  positiveAtomsSchema,
  updatePlanInputSchema,
  type PaymentOrderView,
  type PlanView,
  type RedeemCodeView,
  type ReferralRewardView,
} from "@gateway/contracts";
import type { PaymentProvider } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const adminOrdersQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: paymentOrderStatusSchema.optional(),
    provider: paymentProviderSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

const adminOrderRefundBodySchema = z
  .object({
    fiat_cents: z.number().int().min(1).max(1_000_000_000),
    kind: paymentRefundKindSchema.default("REFUND"),
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(8).max(128),
    external_refund_id: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

const adminChargeRefundBodySchema = z
  .object({
    charge_id: z.uuid().optional(),
    amount_atoms: positiveAtomsSchema,
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

const adminWalletAdjustBodySchema = z
  .object({
    organization_id: z.uuid().optional(),
    cash_delta_atoms: nonZeroSignedAtomsSchema,
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

const adminWalletGrantBodySchema = z
  .object({
    organization_id: z.uuid().optional(),
    amount_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(1).max(128),
  })
  .strict();

const adminReferralsQuerySchema = z
  .object({
    referrer_org_id: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export function registerAdminBillingRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/orders", requireAdmin, async (c) => {
    const query = parseQuery(c, adminOrdersQuerySchema);
    const rows = await deps.db<PaymentOrderView[]>`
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
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.payment_orders
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (${query.provider ?? null}::text IS NULL OR provider = ${query.provider ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;
    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.post("/admin/v1/orders/:orderId/refund", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orderId = requireUuid(c.req.param("orderId"), "orderId");
    const input = await parseJsonBody(c, adminOrderRefundBodySchema);
    const [orderRow] = await deps.db<{ provider: PaymentProvider }[]>`
      SELECT provider FROM public.payment_orders WHERE id = ${orderId}::uuid
    `;
    if (!orderRow) throw new GatewayError(404, "order_not_found", "Payment order not found");
    const refunded = await deps.payments.initiateOrderRefund({
      paymentOrderId: orderId,
      provider: orderRow.provider,
      fiatCents: input.fiat_cents,
      kind: input.kind,
      reason: input.reason,
      idempotencyKey: input.idempotency_key,
      externalRefundId: input.external_refund_id,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      action: "order.refund",
      targetType: "payment_order",
      targetId: orderId,
      payload: {
        kind: input.kind,
        fiat_cents: input.fiat_cents,
        credit_atoms: refunded.creditAtoms.toString(),
        bonus_clawback_atoms: refunded.bonusClawbackAtoms.toString(),
        referral_clawback_atoms: refunded.referralClawbackAtoms.toString(),
        idempotency_key: input.idempotency_key,
        external_refund_id: refunded.externalRefundId,
        order_status: refunded.orderStatus,
        refund_status: refunded.refundStatus,
        reason: input.reason,
      },
      ip: getClientIp(c),
    });
    return c.json({
      applied: refunded.applied,
      refund_id: refunded.refundId,
      external_refund_id: refunded.externalRefundId,
      order_status: refunded.orderStatus,
      refund_status: refunded.refundStatus,
      credit_atoms: refunded.creditAtoms.toString(),
      bonus_clawback_atoms: refunded.bonusClawbackAtoms.toString(),
      referral_clawback_atoms: refunded.referralClawbackAtoms.toString(),
      invoice_voided: refunded.invoiceVoided,
    });
  });

  app.post("/admin/v1/charges/:chargeId/refund", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const chargeId = requireUuid(c.req.param("chargeId"), "chargeId");
    const input = await parseJsonBody(c, adminChargeRefundBodySchema);
    if (input.charge_id && input.charge_id !== chargeId) {
      throw new GatewayError(400, "validation_error", "Body charge_id does not match URL chargeId");
    }
    const result = await refundUsageCharge(deps.db, deps.quotaGuard, {
      chargeId,
      amountAtoms: BigInt(input.amount_atoms),
      reason: input.reason,
      idempotencyKey: input.idempotency_key,
      actorUserId: auth.user.id,
      ip: getClientIp(c),
    });
    return c.json({
      applied: result.applied,
      transaction_id: result.transactionId,
      cash_refund_atoms: result.cashRefundAtoms.toString(),
      grant_refund_atoms: result.grantRefundAtoms.toString(),
      refund_grant_id: result.refundGrantId,
      balance_version: result.snapshot.balanceVersion.toString(),
    });
  });

  app.post("/admin/v1/orgs/:orgId/wallet/adjust", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const input = await parseJsonBody(c, adminWalletAdjustBodySchema);
    if (input.organization_id && input.organization_id !== orgId) {
      throw new GatewayError(
        400,
        "validation_error",
        "Body organization_id does not match URL orgId",
      );
    }
    const result = await adminAdjustWallet(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      cashDeltaAtoms: BigInt(input.cash_delta_atoms),
      reason: input.reason,
      idempotencyKey: input.idempotency_key,
      actorUserId: auth.user.id,
      ip: getClientIp(c),
    });
    return c.json({
      applied: result.applied,
      transaction_id: result.transactionId,
      audit_log_id: result.auditLogId,
      balance_version: result.snapshot.balanceVersion.toString(),
      cash_atoms: result.snapshot.cashAtoms.toString(),
      available_atoms: result.snapshot.exactAvailAtoms.toString(),
      frozen_debt: result.snapshot.frozenDebt,
    });
  });

  app.post("/admin/v1/orgs/:orgId/wallet/grant", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const input = await parseJsonBody(c, adminWalletGrantBodySchema);
    if (input.organization_id && input.organization_id !== orgId) {
      throw new GatewayError(
        400,
        "validation_error",
        "Body organization_id does not match URL orgId",
      );
    }
    const result = await grantCredit(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: BigInt(input.amount_atoms),
      expiresAt: input.expires_at ?? null,
      idempotencyKey: input.idempotency_key,
      referenceType: "admin_grant",
      referenceId: input.reason,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      action: "wallet.admin_grant",
      targetType: "organization",
      targetId: orgId,
      payload: {
        amount_atoms: input.amount_atoms,
        expires_at: input.expires_at ?? null,
        reason: input.reason,
        grant_id: result.grantId,
        transaction_id: result.transactionId,
        idempotency_key: input.idempotency_key,
      },
      ip: getClientIp(c),
    });
    return c.json({
      applied: result.applied,
      transaction_id: result.transactionId,
      grant_id: result.grantId,
      balance_version: result.snapshot.balanceVersion.toString(),
      available_atoms: result.snapshot.exactAvailAtoms.toString(),
    });
  });

  app.get("/admin/v1/plans", requireAdmin, async (c) => {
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
      ORDER BY created_at DESC
    `;
    return c.json({ items: rows });
  });

  app.post("/admin/v1/plans", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPlanInputSchema);
    const ip = getClientIp(c);
    const plan = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx<PlanView[]>`
        INSERT INTO public.plans (
          code, name, currency, billing_cycle, price_fiat_cents,
          price_fiat_currency, allowance_atoms, reset_interval, stripe_price_id, enabled
        )
        VALUES (
          ${input.code},
          ${input.name},
          ${input.currency},
          ${input.billing_cycle},
          ${input.price_fiat_cents},
          ${input.price_fiat_currency},
          ${input.allowance_atoms}::bigint,
          ${input.reset_interval},
          ${input.stripe_price_id ?? null},
          ${input.enabled}
        )
        RETURNING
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
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "plan.create",
        targetType: "plan",
        targetId: row!.id,
        payload: { code: input.code, currency: input.currency },
        ip,
      });
      return row!;
    });
    return c.json({ plan }, 201);
  });

  app.patch("/admin/v1/plans/:planId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const planId = requireUuid(c.req.param("planId"), "planId");
    const input = await parseJsonBody(c, updatePlanInputSchema);
    const sets: string[] = [];
    const params: unknown[] = [];
    const push = (col: string, val: unknown, cast = "") => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (input.name !== undefined) push("name", input.name);
    if (input.price_fiat_cents !== undefined) push("price_fiat_cents", input.price_fiat_cents);
    if (input.allowance_atoms !== undefined)
      push("allowance_atoms", input.allowance_atoms, "::bigint");
    if (input.reset_interval !== undefined) push("reset_interval", input.reset_interval);
    if (input.stripe_price_id !== undefined) push("stripe_price_id", input.stripe_price_id);
    if (input.enabled !== undefined) push("enabled", input.enabled);
    if (sets.length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const ip = getClientIp(c);
    const plan = await deps.db.begin("isolation level read committed", async (tx) => {
      params.push(planId);
      const [row] = await tx.unsafe<PlanView[]>(
        `UPDATE public.plans
         SET ${sets.join(", ")}
         WHERE id = $${params.length}::uuid
         RETURNING
           id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency,
           allowance_atoms::text, reset_interval, stripe_price_id, enabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        params,
      );
      if (!row) throw new GatewayError(404, "plan_not_found", "Plan not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "plan.update",
        targetType: "plan",
        targetId: planId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return row;
    });
    return c.json({ plan });
  });

  app.get("/admin/v1/redeem-codes", requireAdmin, async (c) => {
    const rows = await deps.db<RedeemCodeView[]>`
      SELECT
        id,
        code_prefix,
        currency,
        grant_atoms::text,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        max_uses,
        used_count,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.redeem_codes
      ORDER BY created_at DESC
      LIMIT 200
    `;
    return c.json({ items: rows });
  });

  app.post("/admin/v1/redeem-codes", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createRedeemCodeInputSchema);
    const created = await deps.payments.createRedeemCode({
      code: input.code,
      currency: input.currency,
      grantAtoms: BigInt(input.grant_atoms),
      expiresAt: input.expires_at ?? null,
      maxUses: input.max_uses,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      action: "redeem_code.create",
      targetType: "redeem_code",
      targetId: created.record.id,
      payload: {
        code_prefix: created.record.code_prefix,
        currency: created.record.currency,
        grant_atoms: created.record.grant_atoms,
        max_uses: created.record.max_uses,
      },
      ip: getClientIp(c),
    });
    return c.json({ code: created.code, redeem_code: created.record }, 201);
  });

  app.get("/admin/v1/referrals", requireAdmin, async (c) => {
    const query = parseQuery(c, adminReferralsQuerySchema);
    const items = await deps.db<ReferralRewardView[]>`
      SELECT
        id,
        referrer_org_id,
        referee_org_id,
        trigger_type,
        trigger_id,
        currency,
        reward_atoms::text,
        clawed_back_atoms::text,
        wallet_grant_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.referral_rewards
      WHERE (${query.referrer_org_id ?? null}::uuid IS NULL OR referrer_org_id = ${query.referrer_org_id ?? null}::uuid)
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit}
    `;
    return c.json({ items });
  });
}
