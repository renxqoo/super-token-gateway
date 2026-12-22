import { revokeActiveMemberAllocationInTx } from "@gateway/billing";
import {
  adminCreateOrganizationInputSchema,
  GatewayError,
  updateOrgMemberInputSchema,
  type OrgBillingProfileView,
  type OrganizationView,
  type OrgMemberView,
  type OrgRoutingPreferencesView,
} from "@gateway/contracts";
import type { OrganizationKind, OrgMemberRole } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import { createOrgWithWalletInTx, type ConsoleDeps, type ConsoleEnv } from "../deps.ts";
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
import { queryOrgBudgetSummary, queryOrgMemberUsage } from "./org-member-usage.ts";

const memberUsageQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

const adminInvoicesQuerySchema = z
  .object({
    organization_id: z.uuid().optional(),
    status: z.enum(["ISSUED", "VOID"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

const adminMailJobsQuerySchema = z
  .object({
    status: z.enum(["PENDING", "SENT", "FAILED"]).optional(),
    template: z.enum(["ORG_INVITE", "ALERT", "PASSWORD_RESET"]).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

type AdminOrgMemberRow = OrgMemberView & {
  api_key_count: string;
  allocation_id: string | null;
  allocated_atoms: string | null;
  spent_atoms: string | null;
  allocation_expires_at: string | null;
};

type RawOrgPrefRow = Omit<OrgRoutingPreferencesView, "playground_presets"> & {
  playground_presets: Record<string, unknown> | string;
};

type AdminInvoiceRow = {
  id: string;
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  payment_order_id: string;
  invoice_number: string;
  currency: string;
  amount_cents: number;
  status: "ISSUED" | "VOID";
  billing_profile: Record<string, unknown> | string;
  external_pdf_url: string | null;
  issued_at: string;
};

type PaymentRefundRow = {
  id: string;
  payment_order_id: string;
  provider: string;
  external_refund_id: string | null;
  kind: "REFUND" | "CHARGEBACK";
  fiat_cents: number;
  credit_atoms: string;
  bonus_clawback_atoms: string;
  status: "PENDING" | "SUCCEEDED" | "FAILED";
  created_at: string;
};

type RawMailJobRow = {
  id: string;
  recipient_email: string;
  template: "ORG_INVITE" | "ALERT" | "PASSWORD_RESET";
  subject: string;
  payload: Record<string, unknown> | string;
  status: "PENDING" | "SENT" | "FAILED";
  attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
};

function sanitizeMailPayload(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      k === "invite_token" ||
      k === "reset_token" ||
      k === "reset_url" ||
      k === "verify_token" ||
      k === "verify_url" ||
      k === "token_hash" ||
      k === "token"
    ) {
      out[k] = "[redacted]";
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function registerAdminEnterpriseRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.post("/admin/v1/orgs", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, adminCreateOrganizationInputSchema);
    const ip = getClientIp(c);

    const organization = await deps.db.begin("isolation level read committed", async (tx) => {
      const ownerRow = input.owner_user_id
        ? (
            await tx<{ id: string; email: string }[]>`
              SELECT id, email FROM public.users WHERE id = ${input.owner_user_id}::uuid
            `
          )[0]
        : (
            await tx<{ id: string; email: string }[]>`
              SELECT id, email FROM public.users WHERE email = ${input.owner_email!}
            `
          )[0];
      if (!ownerRow) {
        throw new GatewayError(404, "user_not_found", "Specified owner user was not found");
      }
      const created = await createOrgWithWalletInTx(tx, {
        ownerUserId: ownerRow.id,
        name: input.name,
        slug: input.slug,
        kind: "TEAM",
        settlementCurrency: input.settlement_currency,
        customerGroupId: input.customer_group_id ?? null,
        minBalanceAtoms: input.min_balance_atoms,
        maxConcurrency: input.max_concurrency,
      });
      const [row] = await tx<OrganizationView[]>`
        SELECT
          id,
          name,
          slug,
          kind,
          settlement_currency,
          customer_group_id,
          referral_code,
          referred_by_org_id,
          min_balance_atoms::text,
          max_concurrency,
          disabled,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.organizations
        WHERE id = ${created.id}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: created.id,
        action: "organization.admin_create",
        targetType: "organization",
        targetId: created.id,
        payload: {
          name: input.name,
          slug: created.slug,
          owner_user_id: ownerRow.id,
          owner_email: ownerRow.email,
          settlement_currency: input.settlement_currency,
          customer_group_id: input.customer_group_id ?? null,
        },
        ip,
      });
      return row!;
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ organization }, 201);
  });

  app.get("/admin/v1/orgs/:orgId/detail", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [orgRow] = await deps.db<OrganizationView[]>`
      SELECT
        o.id,
        o.name,
        o.slug,
        o.kind,
        o.settlement_currency,
        o.customer_group_id,
        o.referral_code,
        o.referred_by_org_id,
        ref.name AS referred_by_org_name,
        ref.slug AS referred_by_org_slug,
        o.min_balance_atoms::text,
        o.max_concurrency,
        o.disabled,
        to_char(o.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.organizations o
      LEFT JOIN public.organizations ref ON ref.id = o.referred_by_org_id
      WHERE o.id = ${orgId}::uuid
    `;
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const [budgetSummary, [billingProfile], [prefRow], [memberCountRow]] = await Promise.all([
      queryOrgBudgetSummary(deps.db, orgId),
      deps.db<OrgBillingProfileView[]>`
        SELECT
          organization_id,
          legal_name,
          tax_id,
          billing_email,
          address_line1,
          city,
          country,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.org_billing_profiles
        WHERE organization_id = ${orgId}::uuid
      `,
      deps.db<RawOrgPrefRow[]>`
        SELECT
          organization_id,
          default_provider_sort,
          allowed_providers,
          ignored_providers,
          fallback_models,
          zdr_only,
          playground_presets,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.org_routing_preferences
        WHERE organization_id = ${orgId}::uuid
      `,
      deps.db<{ total: string; suspended: string }[]>`
        SELECT
          count(*)::text AS total,
          count(*) FILTER (WHERE suspended = true)::text AS suspended
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
      `,
    ]);

    const routingPreferences: OrgRoutingPreferencesView | null = prefRow
      ? {
          organization_id: prefRow.organization_id,
          default_provider_sort: prefRow.default_provider_sort,
          allowed_providers: Array.isArray(prefRow.allowed_providers)
            ? prefRow.allowed_providers
            : [],
          ignored_providers: Array.isArray(prefRow.ignored_providers)
            ? prefRow.ignored_providers
            : [],
          fallback_models: Array.isArray(prefRow.fallback_models) ? prefRow.fallback_models : [],
          zdr_only: Boolean(prefRow.zdr_only),
          playground_presets: parseJsonField<Record<string, unknown>>(
            prefRow.playground_presets,
            {},
          ),
          updated_at: prefRow.updated_at,
        }
      : null;

    return c.json({
      organization: orgRow,
      budget_summary: budgetSummary,
      billing_profile: billingProfile ?? null,
      routing_preferences: routingPreferences,
      member_counts: {
        total: Number(memberCountRow?.total ?? "0"),
        suspended: Number(memberCountRow?.suspended ?? "0"),
      },
    });
  });

  app.get("/admin/v1/orgs/:orgId/members", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const rows = await deps.db<AdminOrgMemberRow[]>`
      WITH key_agg AS (
        SELECT member_user_id AS user_id, count(*) FILTER (WHERE enabled = true)::bigint AS key_count
        FROM public.api_keys
        WHERE organization_id = ${orgId}::uuid AND member_user_id IS NOT NULL
        GROUP BY member_user_id
      )
      SELECT
        m.organization_id,
        m.user_id,
        m.role,
        m.suspended,
        u.email,
        u.name,
        to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        coalesce(ka.key_count, 0)::text AS api_key_count,
        a.id AS allocation_id,
        a.allocated_atoms::text AS allocated_atoms,
        a.spent_atoms::text AS spent_atoms,
        to_char(a.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS allocation_expires_at
      FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      LEFT JOIN key_agg ka ON ka.user_id = m.user_id
      LEFT JOIN public.enterprise_member_allocations a
        ON a.organization_id = m.organization_id
        AND a.user_id = m.user_id
        AND a.revoked_at IS NULL
      WHERE m.organization_id = ${orgId}::uuid
      ORDER BY m.created_at ASC
    `;

    return c.json({
      items: rows.map((row) => {
        let remaining: string | null = null;
        if (row.allocated_atoms !== null && row.spent_atoms !== null) {
          const alloc = BigInt(row.allocated_atoms);
          const spent = BigInt(row.spent_atoms);
          remaining = (alloc > spent ? alloc - spent : 0n).toString();
        }
        return {
          organization_id: row.organization_id,
          user_id: row.user_id,
          role: row.role,
          suspended: Boolean(row.suspended),
          email: row.email,
          name: row.name,
          created_at: row.created_at,
          api_key_count: Number(row.api_key_count),
          allocation_id: row.allocation_id,
          allocated_atoms: row.allocated_atoms,
          spent_atoms: row.spent_atoms,
          remaining_atoms: remaining,
          allocation_expires_at: row.allocation_expires_at,
        };
      }),
    });
  });

  app.patch("/admin/v1/orgs/:orgId/members/:userId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const input = await parseJsonBody(c, updateOrgMemberInputSchema);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization membership cannot be modified",
        );
      }
      const members = await tx<{ user_id: string; role: OrgMemberRole; suspended: boolean }[]>`
        SELECT user_id, role, suspended
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const target = members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");

      const nextRole = input.role ?? target.role;
      const nextSuspended = input.suspended ?? target.suspended;
      const remainingActiveOwners = members.filter(
        (m) => m.role === "OWNER" && !m.suspended && m.user_id !== targetUserId,
      ).length;
      if (
        target.role === "OWNER" &&
        !target.suspended &&
        !(nextRole === "OWNER" && !nextSuspended) &&
        remainingActiveOwners < 1
      ) {
        throw new GatewayError(
          409,
          "cannot_demote_sole_owner",
          "Organization must keep at least one active owner",
        );
      }

      const [updated] = await tx<OrgMemberView[]>`
        UPDATE public.org_members
        SET role = ${nextRole}, suspended = ${nextSuspended}
        WHERE organization_id = ${orgId}::uuid AND user_id = ${targetUserId}::uuid
        RETURNING
          organization_id,
          user_id,
          role,
          suspended,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action:
          input.suspended !== undefined && input.role === undefined
            ? input.suspended
              ? "org_member.admin_suspend"
              : "org_member.admin_unsuspend"
            : "org_member.admin_update",
        targetType: "org_member",
        targetId: targetUserId,
        payload: { role: nextRole, suspended: nextSuspended },
        ip,
      });
      return { member: updated!, suspendedChanged: nextSuspended !== target.suspended };
    });

    if (outcome.suspendedChanged) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ member: outcome.member });
  });

  app.delete("/admin/v1/orgs/:orgId/members/:userId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const targetUserId = requireUuid(c.req.param("userId"), "userId");
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [orgRow] = await tx<{ kind: OrganizationKind }[]>`
        SELECT kind FROM public.organizations WHERE id = ${orgId}::uuid FOR SHARE
      `;
      if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (orgRow.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization owner cannot be removed",
        );
      }
      const members = await tx<{ user_id: string; role: OrgMemberRole; suspended: boolean }[]>`
        SELECT user_id, role, suspended
        FROM public.org_members
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      const target = members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");
      if (target.role === "OWNER") {
        const remainingActiveOwners = members.filter(
          (m) => m.role === "OWNER" && !m.suspended && m.user_id !== targetUserId,
        ).length;
        if (remainingActiveOwners < 1) {
          throw new GatewayError(
            409,
            "cannot_remove_sole_owner",
            "Cannot remove sole active organization owner",
          );
        }
      }
      const memberKeys = await tx<{ key_hash: string }[]>`
        UPDATE public.api_keys
        SET enabled = false, revoked_at = COALESCE(revoked_at, now())
        WHERE organization_id = ${orgId}::uuid AND member_user_id = ${targetUserId}::uuid
        RETURNING key_hash
      `;
      const revokedAlloc = await revokeActiveMemberAllocationInTx(tx, {
        organizationId: orgId,
        userId: targetUserId,
        actorUserId: auth.user.id,
        reason: "admin_member_removed",
      });
      await tx`
        DELETE FROM public.org_members
        WHERE organization_id = ${orgId}::uuid AND user_id = ${targetUserId}::uuid
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_member.admin_remove",
        targetType: "org_member",
        targetId: targetUserId,
        payload: {
          removed_user_id: targetUserId,
          allocation_revoked: revokedAlloc.revoked,
          revoked_keys_count: memberKeys.length,
        },
        ip,
      });
      return {
        revokedHashes: memberKeys.map((row) => row.key_hash),
        allocationSnapshot: revokedAlloc.snapshot,
      };
    });

    if (outcome.allocationSnapshot) {
      await deps.quotaGuard.syncMemberAllocation(outcome.allocationSnapshot);
    }
    if (outcome.revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(outcome.revokedHashes);
    } else {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ removed: true });
  });

  app.get("/admin/v1/orgs/:orgId/usage/by-member", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");
    const query = parseQuery(c, memberUsageQuerySchema);
    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const fromIso = query.from ?? new Date(Date.parse(toIso) - 30 * 86_400_000).toISOString();
    const report = await queryOrgMemberUsage(deps.db, {
      organizationId: orgId,
      fromIso,
      toIso,
    });
    return c.json(report);
  });

  app.get("/admin/v1/invoices", requireAdmin, async (c) => {
    const query = parseQuery(c, adminInvoicesQuerySchema);
    const rows = await deps.db<AdminInvoiceRow[]>`
      SELECT
        i.id,
        i.organization_id,
        o.name AS organization_name,
        o.slug AS organization_slug,
        i.payment_order_id,
        i.invoice_number,
        i.currency,
        i.amount_cents,
        i.status,
        i.billing_profile,
        i.external_pdf_url,
        to_char(i.issued_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS issued_at
      FROM public.invoices i
      JOIN public.organizations o ON o.id = i.organization_id
      WHERE (${query.organization_id ?? null}::uuid IS NULL OR i.organization_id = ${query.organization_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR i.status = ${query.status ?? null}::text)
      ORDER BY i.issued_at DESC, i.id DESC
      LIMIT ${query.limit}
    `;
    return c.json({
      items: rows.map((row) => ({
        ...row,
        billing_profile: parseJsonField<Record<string, unknown>>(row.billing_profile, {}),
      })),
    });
  });

  app.get("/admin/v1/orders/:orderId/refunds", requireAdmin, async (c) => {
    const orderId = requireUuid(c.req.param("orderId"), "orderId");
    const [order] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.payment_orders WHERE id = ${orderId}::uuid
    `;
    if (!order) throw new GatewayError(404, "order_not_found", "Payment order not found");
    const rows = await deps.db<PaymentRefundRow[]>`
      SELECT
        id,
        payment_order_id,
        provider,
        external_refund_id,
        kind,
        fiat_cents,
        credit_atoms::text,
        bonus_clawback_atoms::text,
        status,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.payment_refunds
      WHERE payment_order_id = ${orderId}::uuid
      ORDER BY created_at DESC, id DESC
    `;
    return c.json({ items: rows });
  });

  app.get("/admin/v1/mail-jobs", requireAdmin, async (c) => {
    const query = parseQuery(c, adminMailJobsQuerySchema);
    const rows = await deps.db<RawMailJobRow[]>`
      SELECT
        id,
        recipient_email,
        template,
        subject,
        payload,
        status,
        attempts,
        to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
        last_error,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(sent_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS sent_at
      FROM public.mail_jobs
      WHERE (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (${query.template ?? null}::text IS NULL OR template = ${query.template ?? null}::text)
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit}
    `;
    return c.json({
      items: rows.map((row) => ({
        ...row,
        payload: sanitizeMailPayload(parseJsonField<Record<string, unknown>>(row.payload, {})),
      })),
    });
  });

  app.post("/admin/v1/mail-jobs/:jobId/retry", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const jobId = requireUuid(c.req.param("jobId"), "jobId");
    const ip = getClientIp(c);
    const updated = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<{ id: string; status: string }[]>`
        SELECT id, status FROM public.mail_jobs WHERE id = ${jobId}::uuid FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "mail_job_not_found", "Mail job not found");
      if (existing.status === "SENT") {
        throw new GatewayError(409, "mail_already_sent", "Mail job has already been sent");
      }
      const [row] = await tx<RawMailJobRow[]>`
        UPDATE public.mail_jobs
        SET status = 'PENDING', attempts = 0, next_attempt_at = now(), last_error = NULL
        WHERE id = ${jobId}::uuid
        RETURNING
          id,
          recipient_email,
          template,
          subject,
          payload,
          status,
          attempts,
          to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
          last_error,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(sent_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS sent_at
      `;
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "mail_job.retry",
        targetType: "mail_job",
        targetId: jobId,
        payload: { previous_status: existing.status },
        ip,
      });
      return row!;
    });
    return c.json({
      mail_job: {
        ...updated,
        payload: sanitizeMailPayload(parseJsonField<Record<string, unknown>>(updated.payload, {})),
      },
    });
  });
}
