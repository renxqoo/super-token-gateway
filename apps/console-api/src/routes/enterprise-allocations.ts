import { Hono } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { canReadEnterpriseFinance, requireBillingAccountAccess } from "../auth.ts";
import {
  resolveEnterpriseMemberDirectory,
  searchOrgMemberIds,
} from "../enterprise-member-lookup.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  positiveAtomsSchema,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const operation = { operation_id: z.uuid(), reason: z.string().trim().min(1).max(500) };
const grantSchema = z.strictObject({
  ...operation,
  member_id: z.uuid(),
  amount_atoms: positiveAtomsSchema,
  expires_at: z.iso
    .datetime({ offset: true, precision: 0 })
    .refine((value) => value.slice(17, 19) === "00")
    .nullable(),
});
const revokeSchema = z.strictObject(operation);

async function submitAllocation(
  operationId: string,
  submit: () => Promise<Record<string, unknown>>,
) {
  try {
    return { ...(await submit()), operation_id: operationId, status: "APPLIED" as const };
  } catch (error) {
    if (error instanceof GatewayError && error.status >= 500) {
      return { operation_id: operationId, status: "PENDING_CONFIRMATION" as const };
    }
    throw error;
  }
}

export function createEnterpriseAllocationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);
  const path = "/billing-accounts/:billingAccountId/member-allocations";
  const lookup = "/billing-accounts/:billingAccountId/member-allocation-operations/:operationId";
  const scope = async (billingAccountId: string, userId: string) => {
    const result = await requireBillingAccountAccess(deps.orm, userId, billingAccountId);
    if (!result.enterpriseMemberId)
      throw new GatewayError(404, "not_found", "Enterprise account not found");
    return { ...result, enterpriseMemberId: result.enterpriseMemberId };
  };

  app.get(path, auth, async (c) => {
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await scope(id, c.get("user").id);
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const requested = c.req.query("member_id");
    const search = c.req.query("search")?.trim();
    const requestedMemberId = requested ? parseUuid(requested, "member_id") : undefined;
    if (
      !canReadEnterpriseFinance(role) &&
      requestedMemberId &&
      requestedMemberId !== enterpriseMemberId
    ) {
      throw new GatewayError(404, "not_found", "Member not found");
    }
    const memberId = canReadEnterpriseFinance(role) ? requestedMemberId : enterpriseMemberId;
    let memberIds: string[] | undefined;
    if (canReadEnterpriseFinance(role) && !memberId && search) {
      memberIds = await searchOrgMemberIds(deps.db, billingAccount.orgId, search);
      if (memberIds.length === 0) {
        return c.json({
          items: [],
          total: 0,
          limit,
          offset,
          currency: billingAccount.currency,
        });
      }
    }
    const allocations = await deps.gateway.enterprise.getEnterpriseAllocations(
      billingAccount.gatewayBillingAccountId,
      {
        limit,
        offset,
        ...(memberId ? { member_id: memberId } : {}),
        ...(memberIds ? { member_ids: memberIds } : {}),
      },
    );
    const memberById = await resolveEnterpriseMemberDirectory(
      deps.db,
      allocations.items.map((item) => (typeof item.member_id === "string" ? item.member_id : null)),
    );
    return c.json({
      total: allocations.total,
      limit: allocations.limit,
      offset: allocations.offset,
      items: allocations.items.map((item) => {
        const info =
          typeof item.member_id === "string" ? memberById.get(item.member_id) : undefined;
        return {
          ...item,
          ...(info
            ? {
                member_display_name: info.display_name,
                member_email: info.email,
                member_role: info.role,
              }
            : {}),
        };
      }),
      currency: billingAccount.currency,
    });
  });

  app.post(path + "/batch", auth, async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await scope(id, user.id);
    if (!canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(
      c,
      z.strictObject({
        items: z.array(grantSchema).min(1).max(200),
      }),
    );
    const succeeded: Array<Record<string, unknown>> = [];
    const failed: Array<{
      member_id: string;
      operation_id: string;
      code: string;
      message: string;
    }> = [];
    for (const item of body.items) {
      const memberId = item.member_id.toLowerCase();
      const opId = item.operation_id.toLowerCase();
      if (role === "FINANCE" && memberId === enterpriseMemberId) {
        failed.push({
          member_id: memberId,
          operation_id: opId,
          code: "forbidden",
          message: "Only owners can allocate to a finance user acting for themselves",
        });
        continue;
      }
      const [target] = await deps.db`
        SELECT m.enterprise_synced, m.enterprise_removal_pending, u.status, u.is_platform_admin
        FROM public.org_members m JOIN public.users u ON u.id = m.user_id
        WHERE m.org_id = ${billingAccount.orgId} AND m.scope_id = ${memberId}
      `;
      const targetActive =
        target?.enterprise_synced &&
        !target.enterprise_removal_pending &&
        target.status === "ACTIVE" &&
        !target.is_platform_admin;
      try {
        const receipt = await submitAllocation(opId, async () => {
          try {
            return await deps.gateway.enterprise.grantEnterpriseAllocation(
              billingAccount.gatewayBillingAccountId,
              { ...item, member_id: memberId, actor_id: user.id, replay_only: !targetActive },
            );
          } catch (error) {
            if (!targetActive && error instanceof GatewayError && error.code === "not_found") {
              if (!target) throw new GatewayError(404, "not_found", "Member not found");
              throw new GatewayError(
                409,
                "member_not_active",
                "Enterprise membership has not activated",
              );
            }
            throw error;
          }
        });
        succeeded.push(receipt);
      } catch (err) {
        if (err instanceof GatewayError) {
          failed.push({
            member_id: memberId,
            operation_id: opId,
            code: err.code,
            message: err.message,
          });
        } else {
          failed.push({
            member_id: memberId,
            operation_id: opId,
            code: "allocation_failed",
            message: "Allocation could not be applied",
          });
        }
      }
    }
    return c.json({ succeeded, failed }, succeeded.length > 0 ? 201 : 200);
  });

  app.get(lookup, auth, async (c) => {
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await scope(id, c.get("user").id);
    return c.json(
      await deps.gateway.enterprise.getEnterpriseAllocationOperation(
        billingAccount.gatewayBillingAccountId,
        parseUuid(c.req.param("operationId"), "operationId"),
        canReadEnterpriseFinance(role) ? undefined : enterpriseMemberId,
      ),
    );
  });

  app.post(path, auth, async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await scope(id, user.id);
    if (!canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(c, grantSchema);
    const memberId = body.member_id.toLowerCase();
    if (role === "FINANCE" && memberId === enterpriseMemberId) {
      throw new GatewayError(
        403,
        "forbidden",
        "Only owners can allocate to a finance user acting for themselves",
      );
    }
    const [target] = await deps.db`
      SELECT m.enterprise_synced, m.enterprise_removal_pending, u.status, u.is_platform_admin
      FROM public.org_members m JOIN public.users u ON u.id = m.user_id
      WHERE m.org_id = ${billingAccount.orgId} AND m.scope_id = ${memberId}
    `;
    const targetActive =
      target?.enterprise_synced &&
      !target.enterprise_removal_pending &&
      target.status === "ACTIVE" &&
      !target.is_platform_admin;
    const receipt = await submitAllocation(body.operation_id.toLowerCase(), async () => {
      try {
        return await deps.gateway.enterprise.grantEnterpriseAllocation(
          billingAccount.gatewayBillingAccountId,
          { ...body, member_id: memberId, actor_id: user.id, replay_only: !targetActive },
        );
      } catch (error) {
        if (!targetActive && error instanceof GatewayError && error.code === "not_found") {
          if (!target) throw new GatewayError(404, "not_found", "Member not found");
          throw new GatewayError(
            409,
            "member_not_active",
            "Enterprise membership has not activated",
          );
        }
        throw error;
      }
    });
    return c.json(receipt, receipt.status === "PENDING_CONFIRMATION" ? 202 : 201);
  });

  app.post(path + "/:id/revoke", auth, async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, role, enterpriseMemberId } = await scope(id, user.id);
    if (!canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const body = await parseJsonBody(c, revokeSchema);
    const allocationId = parseUuid(c.req.param("id"), "id");
    const receipt = await submitAllocation(body.operation_id.toLowerCase(), () =>
      deps.gateway.enterprise.revokeEnterpriseAllocation(
        billingAccount.gatewayBillingAccountId,
        allocationId,
        {
          ...body,
          actor_id: user.id,
          ...(role === "FINANCE" ? { excluded_member_id: enterpriseMemberId } : {}),
        },
      ),
    );
    return c.json(receipt, receipt.status === "PENDING_CONFIRMATION" ? 202 : 200);
  });
  return app;
}
