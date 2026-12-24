import {
  batchUpsertMemberAllocations,
  revokeMemberAllocation,
  updateMemberAllocation,
  upsertMemberAllocation,
} from "@gateway/billing";
import {
  batchMemberAllocationsInputSchema,
  createMemberAllocationInputSchema,
  GatewayError,
  updateMemberAllocationInputSchema,
  upsertOrgBillingProfileInputSchema,
  upsertOrgRoutingPreferencesInputSchema,
  type OrgBillingProfileView,
  type OrgRoutingPreferencesView,
} from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  mapAllocationRow,
  withAllocationOverspent,
  type AllocationQueryRow,
} from "../allocations.ts";
import {
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  readRawJsonObject,
  requireUuid,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";
import { queryOrgBudgetSummary, queryOrgMemberUsage } from "./org-member-usage.ts";

const listAllocationsQuerySchema = z
  .object({
    include_revoked: z.enum(["true", "false"]).optional(),
  })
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

type RawOrgPrefRow = Omit<OrgRoutingPreferencesView, "playground_presets"> & {
  playground_presets: Record<string, unknown> | string;
};

type OrgAuditRow = {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  actor_role: UserRole | null;
  organization_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  payload: Record<string, unknown> | string;
  ip: string | null;
  created_at: string;
  cursor_ts?: string | undefined;
};

const SUPER_ADMIN_REDACTED_PAYLOAD_KEYS = new Set([
  "review_note",
  "internal_note",
  "admin_note",
  "notes",
  "note",
  "reason",
  "ip",
  "user_agent",
  "actor_email",
  "actor_user_id",
  "admin_user_id",
  "resolved_by_user_id",
]);

function redactSuperAdminAuditPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!SUPER_ADMIN_REDACTED_PAYLOAD_KEYS.has(key)) {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

function formatClientOrgAuditRow(row: OrgAuditRow) {
  const parsedPayload = parseJsonField<Record<string, unknown>>(row.payload, {});
  const isSuperAdmin = row.actor_role === "SUPER_ADMIN";
  return {
    id: row.id,
    actor_user_id: isSuperAdmin ? null : row.actor_user_id,
    actor_email: isSuperAdmin ? null : row.actor_email,
    actor_name: isSuperAdmin ? "Platform Administrator" : row.actor_name,
    organization_id: row.organization_id,
    action: row.action,
    target_type: row.target_type,
    target_id: row.target_id,
    payload: isSuperAdmin ? redactSuperAdminAuditPayload(parsedPayload) : parsedPayload,
    ip: isSuperAdmin ? null : row.ip,
    created_at: row.created_at,
  };
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function mapPrefRow(row: RawOrgPrefRow): OrgRoutingPreferencesView {
  return {
    organization_id: row.organization_id,
    default_provider_sort: row.default_provider_sort,
    allowed_providers: Array.isArray(row.allowed_providers) ? row.allowed_providers : [],
    ignored_providers: Array.isArray(row.ignored_providers) ? row.ignored_providers : [],
    fallback_models: Array.isArray(row.fallback_models) ? row.fallback_models : [],
    zdr_only: Boolean(row.zdr_only),
    playground_presets: parseJsonField<Record<string, unknown>>(row.playground_presets, {}),
    updated_at: row.updated_at,
  };
}

export function registerClientEnterpriseRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

  app.get("/api/v1/orgs/:orgId/allocations", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, listAllocationsQuerySchema);
    const includeRevoked = query.include_revoked === "true";
    const filterUserId = membership.role === "MEMBER" ? auth.user.id : null;

    const [rows, budgetSummary] = await Promise.all([
      deps.db<AllocationQueryRow[]>`
        SELECT
          a.id,
          a.organization_id,
          a.user_id,
          u.email AS user_email,
          u.name AS user_name,
          a.currency,
          a.allocated_atoms::text,
          a.spent_atoms::text,
          to_char(a.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(a.revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
          a.revoked_by_user_id,
          a.reason,
          a.allocation_version::text,
          to_char(a.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.enterprise_member_allocations a
        LEFT JOIN public.users u ON u.id = a.user_id
        WHERE a.organization_id = ${orgId}::uuid
          AND (${includeRevoked}::boolean OR a.revoked_at IS NULL)
          AND (${filterUserId}::uuid IS NULL OR a.user_id = ${filterUserId}::uuid)
        ORDER BY a.created_at DESC, a.id DESC
      `,
      membership.role !== "MEMBER"
        ? queryOrgBudgetSummary(deps.db, orgId)
        : Promise.resolve(undefined),
    ]);
    return c.json({
      items: rows.map(mapAllocationRow),
      ...(budgetSummary ? { budget_summary: budgetSummary } : {}),
    });
  });

  app.get("/api/v1/orgs/:orgId/usage/by-member", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const membership = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, memberUsageQuerySchema);
    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const fromIso = query.from ?? new Date(Date.parse(toIso) - 30 * 86_400_000).toISOString();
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
    const { allocation } = await upsertMemberAllocation(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      userId: input.user_id,
      actorUserId: auth.user.id,
      allocatedAtoms: BigInt(input.allocated_atoms),
      expiresAt: input.expires_at,
      reason: input.reason,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "member_allocation.upsert",
      targetType: "member_allocation",
      targetId: allocation.id,
      payload: {
        user_id: allocation.user_id,
        allocated_atoms: allocation.allocated_atoms,
        expires_at: allocation.expires_at,
        reason: allocation.reason,
      },
      ip: getClientIp(c),
    });
    return c.json({ allocation: withAllocationOverspent(allocation) }, 201);
  });

  app.post("/api/v1/orgs/:orgId/allocations/batch", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, batchMemberAllocationsInputSchema);
    const { allocations } = await batchUpsertMemberAllocations(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      actorUserId: auth.user.id,
      items: input.items.map((item) => ({
        userId: item.user_id,
        allocatedAtoms: BigInt(item.allocated_atoms),
        expiresAt: item.expires_at,
        reason: item.reason,
      })),
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "member_allocation.batch_upsert",
      targetType: "organization",
      targetId: orgId,
      payload: {
        count: allocations.length,
        user_ids: allocations.map((a) => a.user_id),
      },
      ip: getClientIp(c),
    });
    return c.json({ items: allocations.map(withAllocationOverspent) }, 201);
  });

  app.patch("/api/v1/orgs/:orgId/allocations/:allocationId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const input = await parseJsonBody(c, updateMemberAllocationInputSchema);
    const { allocation } = await updateMemberAllocation(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      allocationId,
      actorUserId: auth.user.id,
      allocatedAtoms:
        input.allocated_atoms !== undefined ? BigInt(input.allocated_atoms) : undefined,
      expiresAt: input.expires_at,
      reason: input.reason,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "member_allocation.update",
      targetType: "member_allocation",
      targetId: allocation.id,
      payload: {
        user_id: allocation.user_id,
        allocated_atoms: allocation.allocated_atoms,
        expires_at: allocation.expires_at,
        reason: allocation.reason,
      },
      ip: getClientIp(c),
    });
    return c.json({ allocation: withAllocationOverspent(allocation) });
  });

  app.delete("/api/v1/orgs/:orgId/allocations/:allocationId", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const { revoked, allocation } = await revokeMemberAllocation(deps.db, deps.quotaGuard, {
      organizationId: orgId,
      allocationId,
      actorUserId: auth.user.id,
    });
    await writeAuditLog(deps.db, {
      actorUserId: auth.user.id,
      organizationId: orgId,
      action: "member_allocation.revoke",
      targetType: "member_allocation",
      targetId: allocation.id,
      payload: {
        user_id: allocation.user_id,
        revoked,
      },
      ip: getClientIp(c),
    });
    return c.json({ revoked, allocation: withAllocationOverspent(allocation) });
  });

  app.get("/api/v1/orgs/:orgId/preferences", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id);
    const [row] = await deps.db<RawOrgPrefRow[]>`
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
    `;
    if (row) {
      return c.json({ preferences: mapPrefRow(row) });
    }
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
    const input = upsertOrgRoutingPreferencesInputSchema.parse(rawBody);
    const hasExplicitRoutingField =
      rawBody.default_provider_sort !== undefined ||
      rawBody.allowed_providers !== undefined ||
      rawBody.ignored_providers !== undefined ||
      rawBody.fallback_models !== undefined ||
      rawBody.zdr_only !== undefined;
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          default_provider_sort: OrgRoutingPreferencesView["default_provider_sort"];
          allowed_providers: string[] | null;
          ignored_providers: string[] | null;
          fallback_models: string[] | null;
          zdr_only: boolean;
        }[]
      >`
        SELECT
          default_provider_sort,
          allowed_providers,
          ignored_providers,
          fallback_models,
          zdr_only
        FROM public.org_routing_preferences
        WHERE organization_id = ${orgId}::uuid
        FOR UPDATE
      `;

      const existingAllowed = Array.isArray(existing?.allowed_providers)
        ? existing.allowed_providers
        : [];
      const existingIgnored = Array.isArray(existing?.ignored_providers)
        ? existing.ignored_providers
        : [];
      const existingFallback = Array.isArray(existing?.fallback_models)
        ? existing.fallback_models
        : [];

      const nextSort =
        !hasExplicitRoutingField && existing
          ? existing.default_provider_sort
          : input.default_provider_sort;
      const nextAllowed =
        !hasExplicitRoutingField && existing ? existingAllowed : input.allowed_providers;
      const nextIgnored =
        !hasExplicitRoutingField && existing ? existingIgnored : input.ignored_providers;
      const nextFallback =
        !hasExplicitRoutingField && existing ? existingFallback : input.fallback_models;
      const nextZdr =
        !hasExplicitRoutingField && existing ? Boolean(existing.zdr_only) : input.zdr_only;

      const routingChanged = existing
        ? nextSort !== existing.default_provider_sort ||
          !stringArraysEqual(nextAllowed, existingAllowed) ||
          !stringArraysEqual(nextIgnored, existingIgnored) ||
          !stringArraysEqual(nextFallback, existingFallback) ||
          nextZdr !== Boolean(existing.zdr_only)
        : nextSort !== "default" ||
          nextAllowed.length > 0 ||
          nextIgnored.length > 0 ||
          nextFallback.length > 0 ||
          nextZdr !== false;

      const [row] = routingChanged
        ? await tx<RawOrgPrefRow[]>`
            INSERT INTO public.org_routing_preferences (
              organization_id, default_provider_sort, allowed_providers, ignored_providers,
              fallback_models, zdr_only, playground_presets, updated_at
            )
            VALUES (
              ${orgId}::uuid,
              ${nextSort},
              ${tx.array(nextAllowed, "TEXT")},
              ${tx.array(nextIgnored, "TEXT")},
              ${tx.array(nextFallback, "TEXT")},
              ${nextZdr},
              ${tx.json(input.playground_presets)},
              now()
            )
            ON CONFLICT (organization_id) DO UPDATE SET
              default_provider_sort = EXCLUDED.default_provider_sort,
              allowed_providers = EXCLUDED.allowed_providers,
              ignored_providers = EXCLUDED.ignored_providers,
              fallback_models = EXCLUDED.fallback_models,
              zdr_only = EXCLUDED.zdr_only,
              playground_presets = EXCLUDED.playground_presets,
              updated_at = now()
            RETURNING
              organization_id,
              default_provider_sort,
              allowed_providers,
              ignored_providers,
              fallback_models,
              zdr_only,
              playground_presets,
              to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
          `
        : await tx<RawOrgPrefRow[]>`
            INSERT INTO public.org_routing_preferences (
              organization_id, default_provider_sort, allowed_providers, ignored_providers,
              fallback_models, zdr_only, playground_presets, updated_at
            )
            VALUES (
              ${orgId}::uuid,
              ${nextSort},
              ${tx.array(nextAllowed, "TEXT")},
              ${tx.array(nextIgnored, "TEXT")},
              ${tx.array(nextFallback, "TEXT")},
              ${nextZdr},
              ${tx.json(input.playground_presets)},
              COALESCE((SELECT created_at FROM public.organizations WHERE id = ${orgId}::uuid), now())
            )
            ON CONFLICT (organization_id) DO UPDATE SET
              playground_presets = EXCLUDED.playground_presets
            RETURNING
              organization_id,
              default_provider_sort,
              allowed_providers,
              ignored_providers,
              fallback_models,
              zdr_only,
              playground_presets,
              to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
          `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        organizationId: orgId,
        action: "org_preferences.update",
        targetType: "org_routing_preferences",
        targetId: orgId,
        payload: {
          default_provider_sort: nextSort,
          allowed_providers: nextAllowed,
          ignored_providers: nextIgnored,
          fallback_models: nextFallback,
          zdr_only: nextZdr,
          routing_changed: routingChanged,
        },
        ip,
      });
      return { preferences: mapPrefRow(row!), routingChanged };
    });

    if (outcome.routingChanged) {
      await deps.invalidator.bumpConfigEpoch();
    }
    return c.json({ preferences: outcome.preferences });
  });

  app.get("/api/v1/orgs/:orgId/billing-profile", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const [row] = await deps.db<OrgBillingProfileView[]>`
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
      const [row] = await tx<OrgBillingProfileView[]>`
        INSERT INTO public.org_billing_profiles (
          organization_id, legal_name, tax_id, billing_email, address_line1, city, country, updated_at
        )
        VALUES (
          ${orgId}::uuid,
          ${input.legal_name},
          ${input.tax_id ?? null},
          ${input.billing_email ?? null},
          ${input.address_line1 ?? null},
          ${input.city ?? null},
          ${input.country ?? null},
          now()
        )
        ON CONFLICT (organization_id) DO UPDATE SET
          legal_name = EXCLUDED.legal_name,
          tax_id = EXCLUDED.tax_id,
          billing_email = EXCLUDED.billing_email,
          address_line1 = EXCLUDED.address_line1,
          city = EXCLUDED.city,
          country = EXCLUDED.country,
          updated_at = now()
        RETURNING
          organization_id,
          legal_name,
          tax_id,
          billing_email,
          address_line1,
          city,
          country,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;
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
      return row!;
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
        l.id,
        l.actor_user_id,
        u.email AS actor_email,
        u.name AS actor_name,
        u.role AS actor_role,
        l.organization_id,
        l.action,
        l.target_type,
        l.target_id,
        l.payload,
        l.ip,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_ts
      FROM public.admin_audit_logs l
      LEFT JOIN public.users u ON u.id = l.actor_user_id
      WHERE l.organization_id = ${orgId}::uuid
        AND l.action NOT LIKE 'usage_monitor_finding.%'
        AND l.action NOT LIKE 'enterprise_application.%'
        AND l.action <> 'organization.admin_create'
        AND l.action NOT LIKE 'platform_admin.%'
        AND l.action NOT LIKE 'channel.%'
        AND l.action NOT LIKE 'price_version.%'
        AND l.action NOT LIKE 'fx_rate.%'
        AND l.action NOT LIKE 'platform_settings.%'
        AND (${query.action ?? null}::text IS NULL OR l.action = ${query.action ?? null}::text)
        AND (${query.target_type ?? null}::text IS NULL OR l.target_type = ${query.target_type ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (l.created_at, l.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${query.limit + 1}
    `;
    const hasMore = rows.length > query.limit;
    const sliced = rows.slice(0, query.limit);
    const items = sliced.map(formatClientOrgAuditRow);
    const lastRaw = sliced.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && lastRaw
          ? { before_created_at: lastRaw.cursor_ts ?? lastRaw.created_at, before_id: lastRaw.id }
          : null,
    });
  });
}
