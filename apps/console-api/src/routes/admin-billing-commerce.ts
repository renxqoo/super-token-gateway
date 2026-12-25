import { cancelOrExpireSubscription } from "@gateway/billing";
import {
  cancelSubscriptionInputSchema,
  createPlanInputSchema,
  createRedeemCodeInputSchema,
  GatewayError,
  subscriptionStatusSchema,
  updatePlanInputSchema,
  updateRedeemCodeInputSchema,
  type PlanView,
  type RedeemCodeView,
  type ReferralRewardView,
  type SubscriptionView,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseOptionalJsonBody,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { cancelStripeSubscriptionBestEffort } from "./client-commerce.ts";

const adminReferralsQuerySchema = z
  .object({
    referrer_org_id: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const adminSubscriptionsQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: subscriptionStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

type AdminSubscriptionRow = SubscriptionView & {
  organization_name: string;
  organization_slug: string;
  plan_code: string;
  plan_name: string;
};

export function registerAdminBillingCommerceRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/plans", requireAdmin, async (c) => {
    const rows = await deps.db<PlanView[]>`
      SELECT
        id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency,
        allowance_atoms::text, reset_interval, stripe_price_id, enabled,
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
          ${input.code}, ${input.name}, ${input.currency}, ${input.billing_cycle},
          ${input.price_fiat_cents}, ${input.price_fiat_currency},
          ${input.allowance_atoms}::bigint, ${input.reset_interval},
          ${input.stripe_price_id ?? null}, ${input.enabled}
        )
        RETURNING
          id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency,
          allowance_atoms::text, reset_interval, stripe_price_id, enabled,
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
    const update = createSqlUpdateBuilder();
    if (input.name !== undefined) update.set("name", input.name);
    if (input.price_fiat_cents !== undefined) {
      update.set("price_fiat_cents", input.price_fiat_cents);
    }
    if (input.allowance_atoms !== undefined) {
      update.set("allowance_atoms", input.allowance_atoms, "::bigint");
    }
    if (input.reset_interval !== undefined) update.set("reset_interval", input.reset_interval);
    if (input.stripe_price_id !== undefined) update.set("stripe_price_id", input.stripe_price_id);
    if (input.enabled !== undefined) update.set("enabled", input.enabled);
    if (update.isEmpty()) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const planIdParam = update.addParam(planId);
    const ip = getClientIp(c);
    const plan = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<PlanView[]>(
        `UPDATE public.plans
         SET ${update.toSetClause()}
         WHERE id = ${planIdParam}::uuid
         RETURNING
           id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency,
           allowance_atoms::text, reset_interval, stripe_price_id, enabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        update.params,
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
        id, code_prefix, currency, grant_atoms::text,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        max_uses, used_count,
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
      organizationId: null,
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

  app.patch("/admin/v1/redeem-codes/:codeId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const codeId = requireUuid(c.req.param("codeId"), "codeId");
    const input = await parseJsonBody(c, updateRedeemCodeInputSchema);
    const ip = getClientIp(c);

    const redeemCode = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string; used_count: number; max_uses: number }[]>`
        SELECT id, used_count, max_uses FROM public.redeem_codes WHERE id = ${codeId}::uuid FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "redeem_code_not_found", "Redeem code not found");
      }
      if (input.max_uses !== undefined && input.max_uses < existing.used_count) {
        throw new GatewayError(
          400,
          "max_uses_below_used_count",
          "max_uses cannot be lower than current used_count",
        );
      }

      const update = createSqlUpdateBuilder();
      if (input.max_uses !== undefined) update.set("max_uses", input.max_uses);
      if (input.expires_at !== undefined) {
        update.set("expires_at", input.expires_at, "::timestamptz");
      }
      if (update.isEmpty()) {
        throw new GatewayError(400, "validation_error", "At least one field must be provided");
      }
      const codeIdParam = update.addParam(codeId);
      const [updated] = await tx.unsafe<RedeemCodeView[]>(
        `UPDATE public.redeem_codes
         SET ${update.toSetClause()}
         WHERE id = ${codeIdParam}::uuid
         RETURNING
           id, code_prefix, currency, grant_atoms::text,
           to_char(expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
           max_uses, used_count,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        update.params,
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "redeem_code.update",
        targetType: "redeem_code",
        targetId: codeId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return updated!;
    });

    return c.json({ redeem_code: redeemCode });
  });

  app.post("/admin/v1/redeem-codes/:codeId/expire", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const codeId = requireUuid(c.req.param("codeId"), "codeId");
    const ip = getClientIp(c);

    const redeemCode = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string; already_expired: boolean }[]>`
        SELECT id, (expires_at IS NOT NULL AND expires_at <= now()) AS already_expired
        FROM public.redeem_codes
        WHERE id = ${codeId}::uuid
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "redeem_code_not_found", "Redeem code not found");
      }
      if (existing.already_expired) {
        throw new GatewayError(
          409,
          "redeem_code_already_expired",
          "Redeem code is already expired",
        );
      }
      const [updated] = await tx<RedeemCodeView[]>`
        UPDATE public.redeem_codes
        SET expires_at = now()
        WHERE id = ${codeId}::uuid
        RETURNING
          id, code_prefix, currency, grant_atoms::text,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          max_uses, used_count,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "redeem_code.expire",
        targetType: "redeem_code",
        targetId: codeId,
        payload: { code_prefix: updated!.code_prefix },
        ip,
      });
      return updated!;
    });

    return c.json({ redeem_code: redeemCode });
  });

  app.get("/admin/v1/subscriptions", requireAdmin, async (c) => {
    const query = parseQuery(c, adminSubscriptionsQuerySchema);
    const items = await deps.db<AdminSubscriptionRow[]>`
      SELECT
        s.id, s.organization_id, o.name AS organization_name, o.slug AS organization_slug,
        s.plan_id, p.code AS plan_code, p.name AS plan_name,
        s.currency, s.status, s.allowance_atoms::text, s.remaining_atoms::text,
        to_char(s.period_start AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS period_start,
        to_char(s.period_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS period_end,
        to_char(s.next_allowance_reset_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_allowance_reset_at,
        s.external_subscription_id,
        to_char(s.updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.subscriptions s
      JOIN public.organizations o ON o.id = s.organization_id
      JOIN public.plans p ON p.id = s.plan_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR s.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR s.status = ${query.status ?? null}::text)
      ORDER BY (s.status = 'ACTIVE') DESC, s.updated_at DESC, s.id DESC
      LIMIT ${query.limit}
    `;
    return c.json({ items });
  });

  app.post("/admin/v1/subscriptions/:subscriptionId/cancel", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const subscriptionId = requireUuid(c.req.param("subscriptionId"), "subscriptionId");
    const input = await parseOptionalJsonBody(c, cancelSubscriptionInputSchema, {});
    const [existing] = await deps.db<
      {
        id: string;
        organization_id: string;
        status: string;
        external_subscription_id: string | null;
      }[]
    >`
      SELECT id, organization_id, status, external_subscription_id
      FROM public.subscriptions
      WHERE id = ${subscriptionId}::uuid
    `;
    if (!existing) {
      throw new GatewayError(404, "subscription_not_found", "Subscription not found");
    }
    if (existing.status === "CANCELLED" || existing.status === "EXPIRED") {
      throw new GatewayError(409, "subscription_not_active", "Subscription is already inactive");
    }
    const result = await cancelOrExpireSubscription(deps.db, deps.quotaGuard, {
      organizationId: existing.organization_id,
      subscriptionId: existing.id,
      status: "CANCELLED",
      idempotencyKey: `admin_sub_cancel:${existing.id}`,
    });
    if (!result.applied && !result.transactionId) {
      throw new GatewayError(409, "subscription_not_active", "Subscription is already inactive");
    }
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: existing.organization_id,
      action: "subscription.admin_cancel",
      targetType: "subscription",
      targetId: existing.id,
      payload: {
        expired_atoms: result.expiredAtoms.toString(),
        reason: input.reason ?? null,
        transaction_id: result.transactionId,
      },
      ip: getClientIp(c),
    });
    await cancelStripeSubscriptionBestEffort(deps, existing.external_subscription_id);
    return c.json({
      subscription_id: result.subscriptionId,
      organization_id: existing.organization_id,
      status: "CANCELLED",
      expired_atoms: result.expiredAtoms.toString(),
      transaction_id: result.transactionId,
      balance_version: result.snapshot.balanceVersion.toString(),
      available_atoms: result.snapshot.exactAvailAtoms.toString(),
    });
  });

  app.get("/admin/v1/referrals", requireAdmin, async (c) => {
    const query = parseQuery(c, adminReferralsQuerySchema);
    const items = await deps.db<ReferralRewardView[]>`
      SELECT
        id, referrer_org_id, referee_org_id, trigger_type, trigger_id, currency,
        reward_atoms::text, clawed_back_atoms::text, wallet_grant_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.referral_rewards
      WHERE (${query.referrer_org_id ?? null}::uuid IS NULL OR referrer_org_id = ${query.referrer_org_id ?? null}::uuid)
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit}
    `;
    return c.json({ items });
  });
}
