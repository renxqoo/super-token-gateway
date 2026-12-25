import {
  GatewayError,
  type AlertDeliveryView,
  type AlertRuleView,
  type OrgInvitationView,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonField,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { supersedePendingOrgInviteMailJobsInTx } from "./client-org-invitations.ts";

const redeemCodeClaimsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
    before_claimed_at: z.iso.datetime({ offset: true }).optional(),
    before_organization_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_claimed_at === undefined) === (q.before_organization_id === undefined), {
    message: "before_claimed_at and before_organization_id must be provided together",
  });

type ArchivedUsageMonthRow = {
  month_start: string;
  month_end: string;
  currency: string;
  charge_rows: string;
  total_customer_cost_atoms: string;
  total_sub_deducted_atoms: string;
  total_grant_deducted_atoms: string;
  total_cash_deducted_atoms: string;
  total_refunded_atoms: string;
  total_supplier_cost_usd_atoms: string;
  manifest_sha256: string;
  dropped_at: string;
};

type RedeemCodeClaimRow = {
  code_id: string;
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  wallet_grant_id: string;
  currency: string;
  grant_atoms: string;
  remaining_atoms: string;
  claimed_at: string;
  cursor_claimed_at?: string | undefined;
};

type AdminOrgInvitationRow = OrgInvitationView & {
  inviter_email: string | null;
  inviter_name: string | null;
};

type RawAlertDeliveryRow = Omit<AlertDeliveryView, "payload"> & {
  payload: Record<string, unknown> | string;
};

export function registerAdminEnterpriseOpsRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/archives/usage-charges", requireAdmin, async (c) => {
    const rows = await deps.db<ArchivedUsageMonthRow[]>`
      SELECT
        to_char(month_start, 'YYYY-MM-DD') AS month_start,
        to_char(month_end AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS month_end,
        currency,
        charge_rows::text,
        total_customer_cost_atoms::text,
        total_sub_deducted_atoms::text,
        total_grant_deducted_atoms::text,
        total_cash_deducted_atoms::text,
        total_refunded_atoms::text,
        total_supplier_cost_usd_atoms::text,
        manifest_sha256,
        to_char(dropped_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS dropped_at
      FROM public.usage_charges_archived_months
      ORDER BY month_start DESC, currency ASC
      LIMIT 200
    `;
    return c.json({ items: rows });
  });

  app.get("/admin/v1/redeem-codes/:codeId/claims", requireAdmin, async (c) => {
    const codeId = requireUuid(c.req.param("codeId"), "codeId");
    const query = parseQuery(c, redeemCodeClaimsQuerySchema);
    const [codeRow] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.redeem_codes WHERE id = ${codeId}::uuid
    `;
    if (!codeRow) {
      throw new GatewayError(404, "redeem_code_not_found", "Redeem code not found");
    }
    const rows = await deps.db<RedeemCodeClaimRow[]>`
      SELECT
        rc.code_id,
        rc.organization_id,
        o.name AS organization_name,
        o.slug AS organization_slug,
        rc.wallet_grant_id,
        wg.currency,
        wg.initial_atoms::text AS grant_atoms,
        wg.remaining_atoms::text,
        to_char(rc.claimed_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS claimed_at,
        to_char(rc.claimed_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_claimed_at
      FROM public.redeem_code_claims rc
      JOIN public.organizations o ON o.id = rc.organization_id
      JOIN public.wallet_grants wg ON wg.id = rc.wallet_grant_id
      WHERE rc.code_id = ${codeId}::uuid
        AND (
          ${query.before_claimed_at ?? null}::timestamptz IS NULL
          OR (rc.claimed_at, rc.organization_id) < (${query.before_claimed_at ?? null}::timestamptz, ${query.before_organization_id ?? null}::uuid)
        )
      ORDER BY rc.claimed_at DESC, rc.organization_id DESC
      LIMIT ${query.limit + 1}
    `;
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({
        before_claimed_at: last.cursor_claimed_at ?? last.claimed_at,
        before_organization_id: last.organization_id,
      }),
      ({ cursor_claimed_at: _cursor, ...item }) => item,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });

  app.get("/admin/v1/orgs/:orgId/invitations", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");
    const rows = await deps.db<AdminOrgInvitationRow[]>`
      SELECT
        i.id,
        i.organization_id,
        i.invited_by_user_id,
        u.email AS inviter_email,
        u.name AS inviter_name,
        i.email,
        i.role,
        to_char(i.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
        to_char(i.accepted_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS accepted_at,
        to_char(i.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.org_invitations i
      LEFT JOIN public.users u ON u.id = i.invited_by_user_id
      WHERE i.organization_id = ${orgId}::uuid
      ORDER BY i.created_at DESC
      LIMIT 100
    `;
    return c.json({ items: rows });
  });

  app.delete("/admin/v1/orgs/:orgId/invitations/:invitationId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const invitationId = requireUuid(c.req.param("invitationId"), "invitationId");
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [inv] = await tx<{ id: string; email: string; accepted_at: string | null }[]>`
        SELECT id, email, accepted_at::text
        FROM public.org_invitations
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
        FOR UPDATE
      `;
      if (!inv) {
        throw new GatewayError(404, "invitation_not_found", "Invitation not found");
      }
      if (inv.accepted_at !== null) {
        throw new GatewayError(
          409,
          "invitation_already_accepted",
          "Accepted invitations cannot be revoked",
        );
      }
      await tx`
        DELETE FROM public.org_invitations
        WHERE id = ${invitationId}::uuid AND organization_id = ${orgId}::uuid
      `;
      await supersedePendingOrgInviteMailJobsInTx(tx, invitationId);
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_invitation.admin_revoke",
        targetType: "org_invitation",
        targetId: invitationId,
        payload: { email: inv.email },
        ip,
      });
    });

    return c.json({ revoked: true, id: invitationId });
  });

  app.get("/admin/v1/orgs/:orgId/alerts", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const [rules, deliveries] = await Promise.all([
      deps.db<AlertRuleView[]>`
        SELECT
          id,
          organization_id,
          kind,
          threshold_atoms::text,
          webhook_url,
          notify_email,
          cooldown_seconds,
          enabled,
          to_char(last_triggered_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS last_triggered_at,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.alert_rules
        WHERE organization_id = ${orgId}::uuid
        ORDER BY created_at DESC, id DESC
      `,
      deps.db<RawAlertDeliveryRow[]>`
        SELECT
          id,
          rule_id,
          organization_id,
          channel,
          status,
          payload,
          attempts,
          to_char(next_attempt_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS next_attempt_at,
          last_http_status,
          last_error,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(delivered_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS delivered_at
        FROM public.alert_deliveries
        WHERE organization_id = ${orgId}::uuid
        ORDER BY created_at DESC, id DESC
        LIMIT 25
      `,
    ]);

    return c.json({
      rules,
      deliveries: deliveries.map((row) => ({
        ...row,
        payload: parseJsonField<Record<string, unknown>>(row.payload, {}),
      })),
    });
  });
}
