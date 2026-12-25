import {
  batchMemberAllocationsInputSchema,
  createMemberAllocationInputSchema,
  GatewayError,
  updateMemberAllocationInputSchema,
  upsertOrgBillingProfileInputSchema,
  upsertOrgRoutingPreferencesInputSchema,
  type OrgBillingProfileView,
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import {
  batchUpsertOrgMemberAllocationsWithAudit,
  queryOrgAllocations,
  revokeOrgMemberAllocationWithAudit,
  updateOrgMemberAllocationWithAudit,
  upsertOrgMemberAllocationWithAudit,
} from "../allocations.ts";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  parseQuery,
  readRawJsonObject,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  formatClientOrgAuditRow,
  mapOrgRoutingPrefRow,
  redactSuperAdminAuditPayload,
  upsertOrgBillingProfileInTx,
  upsertOrgRoutingPreferencesInTx,
  type OrgAuditRow,
  type RawOrgPrefRow,
} from "../lib/org-queries.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";
import { queryOrgBudgetSummary, queryOrgMemberUsage } from "./org-member-usage.ts";

export { redactSuperAdminAuditPayload };

const listAllocationsQuerySchema = z
  .object({ include_revoked: z.enum(["true", "false"]).optional() })
  .strict();

const memberUsageQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  })
  .strict();

const orgAuditLogsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    action: z.string().trim().max(128).optional(),
    target_type: z.string().trim().max(64).optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export function registerClientEnterpriseRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/allocations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, listAllocationsQuerySchema);
    const [items, budgetSummary] = await Promise.all([
      queryOrgAllocations(deps.db, {
        organizationId: orgId,
        includeRevoked: query.include_revoked === "true",
        filterUserId: membership.role === "MEMBER" ? auth.user.id : null,
      }),
      membership.role !== "MEMBER"
        ? queryOrgBudgetSummary(deps.db, orgId)
        : Promise.resolve(undefined),
    ]);
    return c.json({ items, ...(budgetSummary ? { budget_summary: budgetSummary } : {}) });
  });

  app.get("/api/v1/orgs/:orgId/usage/by-member", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, memberUsageQuerySchema);
    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const fromIso = query.from ?? new Date(Date.parse(toIso) - 30 * 86_400_000).toISOString();
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }
    if (toMs - fromMs > 93 * 86_400_000) {
      throw new GatewayError(400, "invalid_date_range", "Usage query range cannot exceed 93 days");
    }
    const report = await queryOrgMemberUsage(deps.db, {
      organizationId: orgId,
      fromIso,
      toIso,
      filterUserId: membership.role === "MEMBER" ? auth.user.id : null,
      includeBudgetSummary: membership.role !== "MEMBER",
    });
    return c.json(report);
  });

  app.post("/api/v1/orgs/:orgId/allocations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, createMemberAllocationInputSchema);
    const allocation = await upsertOrgMemberAllocationWithAudit(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      userId: input.user_id,
      actorUserId: auth.user.id,
      allocatedAtoms: BigInt(input.allocated_atoms),
      expiresAt: input.expires_at,
      reason: input.reason,
      ip: getClientIp(c),
    });
    return c.json({ allocation }, 201);
  });

  app.post("/api/v1/orgs/:orgId/allocations/batch", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, batchMemberAllocationsInputSchema);
    const items = await batchUpsertOrgMemberAllocationsWithAudit(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      actorUserId: auth.user.id,
      items: input.items.map((item) => ({
        userId: item.user_id,
        allocatedAtoms: BigInt(item.allocated_atoms),
        expiresAt: item.expires_at,
        reason: item.reason,
      })),
      ip: getClientIp(c),
    });
    return c.json({ items }, 201);
  });

  app.patch("/api/v1/orgs/:orgId/allocations/:allocationId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, updateMemberAllocationInputSchema);
    const allocation = await updateOrgMemberAllocationWithAudit(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      allocationId,
      actorUserId: auth.user.id,
      allocatedAtoms:
        input.allocated_atoms !== undefined ? BigInt(input.allocated_atoms) : undefined,
      expiresAt: input.expires_at,
      reason: input.reason,
      ip: getClientIp(c),
    });
    return c.json({ allocation });
  });

  app.delete("/api/v1/orgs/:orgId/allocations/:allocationId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const result = await revokeOrgMemberAllocationWithAudit(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      allocationId,
      actorUserId: auth.user.id,
      ip: getClientIp(c),
    });
    return c.json(result);
  });

  app.get("/api/v1/orgs/:orgId/preferences", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const [row] = await deps.db<RawOrgPrefRow[]>`
      SELECT
        organization_id, default_provider_sort, allowed_providers, ignored_providers,
        fallback_models, zdr_only, playground_presets,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.org_routing_preferences
      WHERE organization_id = ${orgId}::uuid
    `;
    if (row) return c.json({ preferences: mapOrgRoutingPrefRow(row) });
    const [orgRow] = await deps.db<{ created_at: string }[]>`
      SELECT to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.organizations
      WHERE id = ${orgId}::uuid
    `;
    if (!orgRow) throw new GatewayError(404, "organization_not_found", "Organization not found");
    return c.json({
      preferences: {
        organization_id: orgId,
        default_provider_sort: "default",
        allowed_providers: [],
        ignored_providers: [],
        fallback_models: [],
        zdr_only: false,
        playground_presets: {},
        updated_at: orgRow.created_at,
      },
    });
  });

  app.put("/api/v1/orgs/:orgId/preferences", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const rawBody = await readRawJsonObject(c);
    const parsed = upsertOrgRoutingPreferencesInputSchema.parse(rawBody);
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const result = await upsertOrgRoutingPreferencesInTx(tx, {
        organizationId: orgId,
        rawBody,
        parsed,
      });
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_preferences.update",
        targetType: "org_routing_preferences",
        targetId: orgId,
        payload: {
          default_provider_sort: result.preferences.default_provider_sort,
          allowed_providers: result.preferences.allowed_providers,
          ignored_providers: result.preferences.ignored_providers,
          fallback_models: result.preferences.fallback_models,
          zdr_only: result.preferences.zdr_only,
          routing_changed: result.routingChanged,
        },
        ip,
      });
      return result;
    });

    if (outcome.routingChanged) await deps.invalidator.bumpConfigEpoch();
    return c.json({ preferences: outcome.preferences });
  });

  app.get("/api/v1/orgs/:orgId/billing-profile", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const [row] = await deps.db<OrgBillingProfileView[]>`
      SELECT
        organization_id, legal_name, tax_id, billing_email, address_line1, city, country,
        to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      FROM public.org_billing_profiles
      WHERE organization_id = ${orgId}::uuid
    `;
    return c.json({ billing_profile: row ?? null });
  });

  app.put("/api/v1/orgs/:orgId/billing-profile", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, upsertOrgBillingProfileInputSchema);
    const ip = getClientIp(c);

    const billingProfile = await deps.db.begin("isolation level read committed", async (tx) => {
      const row = await upsertOrgBillingProfileInTx(tx, orgId, input);
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_billing_profile.update",
        targetType: "org_billing_profile",
        targetId: orgId,
        payload: {
          legal_name: input.legal_name,
          tax_id: input.tax_id ?? null,
          billing_email: input.billing_email ?? null,
          country: input.country ?? null,
        },
        ip,
      });
      return row;
    });
    return c.json({ billing_profile: billingProfile });
  });

  app.get("/api/v1/orgs/:orgId/audit-logs", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, orgAuditLogsQuerySchema);
    const rows = await deps.db<OrgAuditRow[]>`
      SELECT
        l.id, l.actor_user_id, u.email AS actor_email, u.name AS actor_name, u.role AS actor_role,
        l.organization_id, l.action, l.target_type, l.target_id, l.payload, l.ip,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts
      FROM public.admin_audit_logs l
      LEFT JOIN public.users u ON u.id = l.actor_user_id
      WHERE l.organization_id = ${orgId}::uuid
        AND (
          l.action IN (
            'org.create',
            'org.update',
            'org.currency_switch',
            'organization.update',
            'subscription.create',
            'subscription.cancel',
            'redeem_code.claim',
            'async_task.cancel'
          )
          OR (l.action LIKE 'org_member.%' AND l.action NOT LIKE 'org_member.admin_%')
          OR (l.action LIKE 'org_invitation.%' AND l.action NOT LIKE 'org_invitation.admin_%')
          OR (l.action LIKE 'api_key.%' AND l.action NOT LIKE 'api_key.admin_%')
          OR l.action LIKE 'alert_rule.%'
          OR l.action LIKE 'org_preferences.%'
          OR l.action LIKE 'org_routing_preferences.%'
          OR l.action LIKE 'org_billing_profile.%'
          OR l.action LIKE 'member_allocation.%'
          OR l.action LIKE 'key_model_limit.%'
          OR l.action LIKE 'enterprise_application.%'
          OR l.action LIKE 'payment.%'
        )
        AND (${query.action ?? null}::text IS NULL OR l.action = ${query.action ?? null}::text)
        AND (${query.target_type ?? null}::text IS NULL OR l.target_type = ${query.target_type ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (l.created_at, l.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${query.limit + 1}
    `;
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({
        before_created_at: last.cursor_ts ?? last.created_at,
        before_id: last.id,
      }),
      formatClientOrgAuditRow,
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });
}
