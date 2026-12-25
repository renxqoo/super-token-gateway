import {
  GatewayError,
  updateOrgMemberInputSchema,
  type OrgBillingProfileView,
  type OrgMemberView,
  type OrgRoutingPreferencesView,
} from "@gateway/contracts";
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
} from "../http.ts";
import {
  countOtherActiveOwners,
  executeOrgMemberRemovalInTx,
  lockOrgKindAndMembersInTx,
  persistOrgMemberUpdateInTx,
} from "../lib/org-members.ts";
import {
  loadDefaultOrgRateLimits,
  mapOrgRow,
  orgSelectColumns,
  type RawOrgRow,
} from "../lib/org-queries.ts";
import { createSessionMiddleware } from "../security.ts";
import { queryOrgBudgetSummary, queryOrgMemberUsage } from "./org-member-usage.ts";

const memberUsageQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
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

const ORG_COLUMNS = orgSelectColumns("o");

export function registerAdminOrgDetailRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/orgs/:orgId/detail", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [[orgRow], defaults] = await Promise.all([
      deps.db.unsafe<RawOrgRow[]>(
        `SELECT
           ${ORG_COLUMNS},
           ref.name AS referred_by_org_name,
           ref.slug AS referred_by_org_slug,
           ow.user_id AS owner_user_id,
           ow.email AS owner_email,
           ow.name AS owner_name
         FROM public.organizations o
         LEFT JOIN public.organizations ref ON ref.id = o.referred_by_org_id
         LEFT JOIN LATERAL (
           SELECT m.user_id, u.email, u.name
           FROM public.org_members m
           JOIN public.users u ON u.id = m.user_id
           WHERE m.organization_id = o.id AND m.role = 'OWNER'
           ORDER BY m.created_at ASC
           LIMIT 1
         ) ow ON true
         WHERE o.id = $1::uuid`,
        [orgId],
      ),
      loadDefaultOrgRateLimits(deps.db),
    ]);
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
    const organization = mapOrgRow(orgRow, { defaults, includeOwner: true });

    const nowMs = Date.now();
    const usageToIso = new Date(nowMs).toISOString();
    const usageFromIso = new Date(nowMs - 30 * 86_400_000).toISOString();

    const [
      budgetSummary,
      [billingProfile],
      [prefRow],
      [memberCountRow],
      [apiKeyCountRow],
      [usage30dRow],
    ] = await Promise.all([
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
      deps.db<{ active_count: string; org_level_count: string }[]>`
        SELECT
          count(*)::text AS active_count,
          count(*) FILTER (WHERE member_user_id IS NULL)::text AS org_level_count
        FROM public.api_keys
        WHERE organization_id = ${orgId}::uuid
          AND enabled = true
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
      `,
      deps.db<
        {
          request_count: string;
          error_count: string;
          input_tokens: string;
          output_tokens: string;
          customer_cost_atoms: string;
          refunded_atoms: string;
        }[]
      >`
        SELECT
          count(*)::text AS request_count,
          count(*) FILTER (WHERE status = 'ERROR')::text AS error_count,
          coalesce(sum(input_tokens), 0)::text AS input_tokens,
          coalesce(sum(output_tokens), 0)::text AS output_tokens,
          coalesce(sum(customer_cost_atoms), 0)::text AS customer_cost_atoms,
          coalesce(sum(refunded_atoms), 0)::text AS refunded_atoms
        FROM public.usage_charges
        WHERE organization_id = ${orgId}::uuid
          AND created_at >= ${usageFromIso}::timestamptz
          AND created_at <= ${usageToIso}::timestamptz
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

    const customerCostAtoms = BigInt(usage30dRow?.customer_cost_atoms ?? "0");
    const refundedAtoms = BigInt(usage30dRow?.refunded_atoms ?? "0");

    return c.json({
      organization,
      budget_summary: budgetSummary,
      billing_profile: billingProfile ?? null,
      routing_preferences: routingPreferences,
      member_counts: {
        total: Number(memberCountRow?.total ?? "0"),
        suspended: Number(memberCountRow?.suspended ?? "0"),
      },
      active_api_key_count: Number(apiKeyCountRow?.active_count ?? "0"),
      org_level_api_key_count: Number(apiKeyCountRow?.org_level_count ?? "0"),
      usage_30d: {
        from: usageFromIso,
        to: usageToIso,
        request_count: usage30dRow?.request_count ?? "0",
        error_count: usage30dRow?.error_count ?? "0",
        input_tokens: usage30dRow?.input_tokens ?? "0",
        output_tokens: usage30dRow?.output_tokens ?? "0",
        customer_cost_atoms: customerCostAtoms.toString(),
        refunded_atoms: refundedAtoms.toString(),
        net_cost_atoms: (customerCostAtoms - refundedAtoms).toString(),
      },
    });
  });

  app.get("/admin/v1/orgs/:orgId/members", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");

    const [rows, [orgLevelKeyRow]] = await Promise.all([
      deps.db<AdminOrgMemberRow[]>`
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
          AND (a.expires_at IS NULL OR a.expires_at > now())
        WHERE m.organization_id = ${orgId}::uuid
        ORDER BY m.created_at ASC
      `,
      deps.db<{ org_level_count: string }[]>`
        SELECT count(*)::text AS org_level_count
        FROM public.api_keys
        WHERE organization_id = ${orgId}::uuid
          AND member_user_id IS NULL
          AND enabled = true
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())
      `,
    ]);

    return c.json({
      org_level_api_key_count: Number(orgLevelKeyRow?.org_level_count ?? "0"),
      items: rows.map((row) => {
        let remaining: string | null = null;
        let overspent: string | null = null;
        if (row.allocated_atoms !== null && row.spent_atoms !== null) {
          const alloc = BigInt(row.allocated_atoms);
          const spent = BigInt(row.spent_atoms);
          remaining = (alloc > spent ? alloc - spent : 0n).toString();
          overspent = (spent > alloc ? spent - alloc : 0n).toString();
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
          overspent_atoms: overspent,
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
      const locked = await lockOrgKindAndMembersInTx(tx, orgId);
      if (!locked) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (locked.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization membership cannot be modified",
        );
      }
      const target = locked.members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");

      const nextRole = input.role ?? target.role;
      const nextSuspended = input.suspended ?? target.suspended;
      if (
        target.role === "OWNER" &&
        !target.suspended &&
        !(nextRole === "OWNER" && !nextSuspended) &&
        countOtherActiveOwners(locked.members, targetUserId) < 1
      ) {
        throw new GatewayError(
          409,
          "cannot_demote_sole_owner",
          "Organization must keep at least one active owner",
        );
      }

      const action =
        input.suspended !== undefined && input.role === undefined
          ? input.suspended
            ? "org_member.admin_suspend"
            : "org_member.admin_unsuspend"
          : "org_member.admin_update";
      const member = await persistOrgMemberUpdateInTx(tx, {
        organizationId: orgId,
        targetUserId,
        actorUserId: auth.user.id,
        nextRole,
        nextSuspended,
        action,
        ip,
      });
      return { member, suspendedChanged: nextSuspended !== target.suspended };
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
      const locked = await lockOrgKindAndMembersInTx(tx, orgId);
      if (!locked) throw new GatewayError(404, "organization_not_found", "Organization not found");
      if (locked.kind === "PERSONAL") {
        throw new GatewayError(
          400,
          "personal_org_single_owner",
          "Personal organization owner cannot be removed",
        );
      }
      const target = locked.members.find((m) => m.user_id === targetUserId);
      if (!target) throw new GatewayError(404, "member_not_found", "Member not found");
      if (target.role === "OWNER" && countOtherActiveOwners(locked.members, targetUserId) < 1) {
        throw new GatewayError(
          409,
          "cannot_remove_sole_owner",
          "Cannot remove sole active organization owner",
        );
      }
      return executeOrgMemberRemovalInTx(tx, {
        organizationId: orgId,
        targetUserId,
        actorUserId: auth.user.id,
        allocationRevokeReason: "admin_member_removed",
        auditAction: "org_member.admin_remove",
        ip,
      });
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
}
