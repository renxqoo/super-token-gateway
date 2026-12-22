import { auditBillingConservation, revokeWalletGrant } from "@gateway/billing";
import {
  adminRevokeWalletGrantInputSchema,
  GatewayError,
  invoiceStatusSchema,
  voidInvoiceInputSchema,
  type AuthUserView,
  type WalletGrantView,
} from "@gateway/contracts";
import type { OAuthProvider, OrganizationKind, OrgMemberRole, SessionAudience } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { enqueuePasswordResetInTx } from "./client-password-reset.ts";

const conservationQuerySchema = z
  .object({
    include_redis: z.enum(["true", "false"]).default("true"),
  })
  .strict();

const adminInvoicesCsvQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: invoiceStatusSchema.optional(),
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

type AdminUserMembershipRow = {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  organization_kind: OrganizationKind;
  settlement_currency: string;
  role: OrgMemberRole;
  suspended: boolean;
  joined_at: string;
};

type AdminUserOAuthRow = {
  id: string;
  provider: OAuthProvider;
  email: string;
  created_at: string;
};

type AdminUserSessionRow = {
  id: string;
  audience: SessionAudience;
  ip: string | null;
  user_agent: string | null;
  expires_at: string;
  created_at: string;
};

type RawInvoiceRow = {
  id: string;
  organization_id: string;
  payment_order_id: string;
  invoice_number: string;
  currency: string;
  amount_cents: number;
  status: "ISSUED" | "VOID";
  billing_profile: Record<string, unknown> | string;
  external_pdf_url: string | null;
  issued_at: string;
};

export function registerAdminOpsActionsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/billing/conservation", requireAdmin, async (c) => {
    const query = parseQuery(c, conservationQuerySchema);
    const includeRedis = query.include_redis === "true";
    const report = await auditBillingConservation(deps.db, includeRedis ? deps.quotaGuard : null);
    const i6Violations = report.violations.filter((item) => item.startsWith("I6 "));

    return c.json({
      ok: report.ok,
      checked_at: new Date().toISOString(),
      include_redis: includeRedis,
      invariants_checked: includeRedis ? 6 : 5,
      violation_count: report.violations.length,
      violations: report.violations,
      metrics: {
        i1_cash_drift_atoms: report.i1CashDriftAtoms.toString(),
        i2_grant_drift_atoms: report.i2GrantDriftAtoms.toString(),
        i3_subscription_drift_atoms: report.i3SubscriptionDriftAtoms.toString(),
        i4_charge_drift_atoms: report.i4ChargeDriftAtoms.toString(),
        i4_refund_drift_atoms: report.i4RefundDriftAtoms.toString(),
        i4_duplicate_request_ids: report.i4DuplicateRequestIds,
        i5_bounds_violations: report.i5BoundsViolations,
        i6_redis_drift_atoms: report.i6RedisDriftAtoms.toString(),
        i6_redis_reserved_atoms: report.i6RedisReservedAtoms.toString(),
        i6_redis_holds_count: report.i6RedisHoldsCount,
        i6_key_spend_drift_atoms: report.i6KeySpendDriftAtoms.toString(),
        i6_member_allocation_drift_atoms: report.i6MemberAllocationDriftAtoms.toString(),
      },
      invariants: [
        {
          id: "I1",
          name: "Wallet Cash Conservation",
          ok: report.i1CashDriftAtoms === 0n,
          value: report.i1CashDriftAtoms.toString(),
        },
        {
          id: "I2",
          name: "Wallet Grants Conservation",
          ok: report.i2GrantDriftAtoms === 0n,
          value: report.i2GrantDriftAtoms.toString(),
        },
        {
          id: "I3",
          name: "Subscriptions Conservation",
          ok: report.i3SubscriptionDriftAtoms === 0n,
          value: report.i3SubscriptionDriftAtoms.toString(),
        },
        {
          id: "I4",
          name: "Usage Charges & Refunds Conservation",
          ok:
            report.i4ChargeDriftAtoms === 0n &&
            report.i4RefundDriftAtoms === 0n &&
            report.i4DuplicateRequestIds === 0,
          value: (report.i4ChargeDriftAtoms + report.i4RefundDriftAtoms).toString(),
        },
        {
          id: "I5",
          name: "Ledger Bounds & Non-Negativity",
          ok: report.i5BoundsViolations === 0,
          value: String(report.i5BoundsViolations),
        },
        ...(includeRedis
          ? [
              {
                id: "I6",
                name: "Redis Quota Cache Parity",
                ok: i6Violations.length === 0,
                value: report.i6RedisDriftAtoms.toString(),
              },
            ]
          : []),
      ],
    });
  });

  app.get("/admin/v1/invoices/export.csv", requireAdmin, async (c) => {
    const query = parseQuery(c, adminInvoicesCsvQuerySchema);
    const csv = await deps.payments.exportInvoicesCsv({
      organizationId: query.organization_id,
      status: query.status,
      from: query.from,
      to: query.to,
    });
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="admin-invoices.csv"',
      },
    });
  });

  app.post("/admin/v1/invoices/:invoiceId/void", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const invoiceId = requireUuid(c.req.param("invoiceId"), "invoiceId");
    const input = await parseJsonBody(c, voidInvoiceInputSchema);
    const ip = getClientIp(c);

    const invoice = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<RawInvoiceRow[]>`
        SELECT
          id, organization_id, payment_order_id, invoice_number, currency,
          amount_cents, status, billing_profile, external_pdf_url,
          to_char(issued_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS issued_at
        FROM public.invoices
        WHERE id = ${invoiceId}::uuid
        FOR UPDATE
      `;
      if (!existing) {
        throw new GatewayError(404, "invoice_not_found", "Invoice not found");
      }
      if (existing.status === "VOID") {
        throw new GatewayError(409, "invoice_already_void", "Invoice is already void");
      }
      const [updated] = await tx<RawInvoiceRow[]>`
        UPDATE public.invoices
        SET status = 'VOID'
        WHERE id = ${invoiceId}::uuid
        RETURNING
          id, organization_id, payment_order_id, invoice_number, currency,
          amount_cents, status, billing_profile, external_pdf_url,
          to_char(issued_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS issued_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: existing.organization_id,
        action: "invoice.void",
        targetType: "invoice",
        targetId: invoiceId,
        payload: {
          invoice_number: existing.invoice_number,
          reason: input.reason,
        },
        ip,
      });
      return {
        ...updated!,
        billing_profile: parseJsonField<Record<string, unknown>>(updated!.billing_profile, {}),
      };
    });

    return c.json({ invoice });
  });

  app.get("/admin/v1/orgs/:orgId/wallet/grants", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");
    const items = await deps.db<WalletGrantView[]>`
      SELECT
        id,
        organization_id,
        currency,
        source,
        initial_atoms::text,
        remaining_atoms::text,
        to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(expired_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expired_at,
        reference_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.wallet_grants
      WHERE organization_id = ${orgId}::uuid
      ORDER BY (remaining_atoms > 0 AND expired_at IS NULL) DESC, created_at DESC, id DESC
      LIMIT 200
    `;
    return c.json({ items });
  });

  app.post("/admin/v1/orgs/:orgId/wallet/grants/:grantId/revoke", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const grantId = requireUuid(c.req.param("grantId"), "grantId");
    const input = await parseJsonBody(c, adminRevokeWalletGrantInputSchema);
    const result = await revokeWalletGrant(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      grantId,
      reason: input.reason,
      idempotencyKey: input.idempotency_key,
      actorUserId: auth.user.id,
      ip: getClientIp(c),
    });
    return c.json({
      applied: result.applied,
      grant_id: result.grantId,
      transaction_id: result.transactionId,
      audit_log_id: result.auditLogId,
      revoked_atoms: result.revokedAtoms.toString(),
      balance_version: result.snapshot.balanceVersion.toString(),
      available_atoms: result.snapshot.exactAvailAtoms.toString(),
    });
  });

  app.get("/admin/v1/users/:userId/detail", requireAdmin, async (c) => {
    const userId = requireUuid(c.req.param("userId"), "userId");
    const [userRow] = await deps.db<(AuthUserView & { has_password: boolean })[]>`
      SELECT
        id,
        email,
        email_verified,
        name,
        avatar_url,
        role,
        disabled,
        (password_hash IS NOT NULL) AS has_password,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.users
      WHERE id = ${userId}::uuid
    `;
    if (!userRow) throw new GatewayError(404, "user_not_found", "User not found");

    const [memberships, oauthAccounts, [sessionCountRow], activeSessions] = await Promise.all([
      deps.db<AdminUserMembershipRow[]>`
        SELECT
          m.organization_id,
          o.name AS organization_name,
          o.slug AS organization_slug,
          o.kind AS organization_kind,
          o.settlement_currency,
          m.role,
          m.suspended,
          to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS joined_at
        FROM public.org_members m
        JOIN public.organizations o ON o.id = m.organization_id
        WHERE m.user_id = ${userId}::uuid
        ORDER BY m.created_at ASC
      `,
      deps.db<AdminUserOAuthRow[]>`
        SELECT
          id,
          provider,
          email,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.oauth_accounts
        WHERE user_id = ${userId}::uuid
        ORDER BY created_at ASC
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.sessions
        WHERE user_id = ${userId}::uuid
          AND expires_at > now()
      `,
      deps.db<AdminUserSessionRow[]>`
        SELECT
          id,
          audience,
          ip,
          user_agent,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.sessions
        WHERE user_id = ${userId}::uuid
          AND expires_at > now()
        ORDER BY created_at DESC
        LIMIT 10
      `,
    ]);

    const { has_password: hasPassword, ...user } = userRow;
    return c.json({
      user,
      has_password: Boolean(hasPassword),
      memberships,
      oauth_accounts: oauthAccounts,
      active_sessions_count: Number(sessionCountRow?.total ?? "0"),
      active_sessions: activeSessions,
    });
  });

  app.post("/admin/v1/users/:userId/password-reset", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const userId = requireUuid(c.req.param("userId"), "userId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [user] = await tx<{ id: string; email: string; disabled: boolean }[]>`
        SELECT id, email, disabled
        FROM public.users
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;
      if (!user) {
        throw new GatewayError(404, "user_not_found", "User not found");
      }
      if (user.disabled) {
        throw new GatewayError(
          409,
          "user_disabled",
          "Cannot trigger password reset for a disabled user",
        );
      }
      const queued = await enqueuePasswordResetInTx(tx, deps, {
        userId: user.id,
        email: user.email,
        actorUserId: auth.user.id,
        action: "user.admin_password_reset",
        ip,
      });
      return { userId: user.id, email: user.email, ...queued };
    });

    return c.json(
      {
        mail_job_id: outcome.mailJobId,
        user_id: outcome.userId,
        email: outcome.email,
        expires_at: outcome.expiresAt,
      },
      202,
    );
  });
}
