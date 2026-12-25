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
} from "@gateway/contracts";
import type { Hono } from "hono";
import { z } from "zod";
import {
  mapAllocationRow,
  withAllocationOverspent,
  type AllocationQueryRow,
} from "../allocations.ts";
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
import { queryOrgBudgetSummary } from "./org-member-usage.ts";

const adminAllocationsQuerySchema = z
  .object({
    include_revoked: z.enum(["true", "false"]).optional(),
  })
  .strict();

export function registerAdminOrgAllocationRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/orgs/:orgId/allocations", requireAdmin, async (c) => {
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const query = parseQuery(c, adminAllocationsQuerySchema);
    const includeRevoked = query.include_revoked === "true";
    const [org] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.organizations WHERE id = ${orgId}::uuid
    `;
    if (!org) throw new GatewayError(404, "organization_not_found", "Organization not found");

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
        ORDER BY a.created_at DESC, a.id DESC
      `,
      queryOrgBudgetSummary(deps.db, orgId),
    ]);
    return c.json({ items: rows.map(mapAllocationRow), budget_summary: budgetSummary });
  });

  app.post("/admin/v1/orgs/:orgId/allocations", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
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

  app.post("/admin/v1/orgs/:orgId/allocations/batch", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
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

  app.patch("/admin/v1/orgs/:orgId/allocations/:allocationId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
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

  app.delete("/admin/v1/orgs/:orgId/allocations/:allocationId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const allocationId = requireUuid(c.req.param("allocationId"), "allocationId");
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
      payload: { user_id: allocation.user_id, revoked },
      ip: getClientIp(c),
    });
    return c.json({ revoked, allocation: withAllocationOverspent(allocation) });
  });
}
