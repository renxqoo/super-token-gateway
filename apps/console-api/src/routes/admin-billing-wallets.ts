import { adminAdjustWallet, grantCredit, refundUsageCharge } from "@gateway/billing";
import {
  GatewayError,
  nonZeroSignedAtomsSchema,
  paymentOrderStatusSchema,
  paymentProviderSchema,
  paymentRefundKindSchema,
  positiveAtomsSchema,
  type PaymentOrderView,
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
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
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
    idempotency_key: z.string().trim().min(8).max(128),
  })
  .strict();

const adminWalletAdjustBodySchema = z
  .object({
    organization_id: z.uuid().optional(),
    cash_delta_atoms: nonZeroSignedAtomsSchema,
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(8).max(128),
  })
  .strict();

const adminWalletGrantBodySchema = z
  .object({
    organization_id: z.uuid().optional(),
    amount_atoms: positiveAtomsSchema,
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    idempotency_key: z.string().trim().min(8).max(128),
  })
  .strict();

export function registerAdminBillingWalletRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/orders", requireAdmin, async (c) => {
    const query = parseQuery(c, adminOrdersQuerySchema);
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

  app.post("/admin/v1/orders/:orderId/refund", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orderId = requireUuid(c.req.param("orderId"), "orderId");
    const input = await parseJsonBody(c, adminOrderRefundBodySchema);
    const [orderRow] = await deps.db<{ provider: PaymentProvider; organization_id: string }[]>`
      SELECT provider, organization_id
      FROM public.payment_orders
      WHERE id = ${orderId}::uuid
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
      organizationId: orderRow.organization_id,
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
      organizationId: orgId,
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
}
