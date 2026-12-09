import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { billingAccounts } from "../db/schema.ts";
import {
  resolveEnterpriseMemberDirectory,
  searchOrgMemberIds,
} from "../enterprise-member-lookup.ts";
import {
  parseLimitOffset,
  parseUuid,
  safeFormatAtoms,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

export function enrichAdminEnterpriseBalanceFields(
  enterpriseBalance: Record<string, unknown> | null,
) {
  if (!enterpriseBalance) return {};
  const totalAtoms =
    enterpriseBalance.enterprise_total_available_atoms ??
    (
      BigInt(String(enterpriseBalance.assignable_atoms ?? "0")) +
      BigInt(String(enterpriseBalance.member_available_atoms ?? "0"))
    ).toString();
  return {
    assignable_atoms: enterpriseBalance.assignable_atoms,
    assignable_decimal: safeFormatAtoms(enterpriseBalance.assignable_atoms),
    member_available_atoms: enterpriseBalance.member_available_atoms,
    member_available_decimal: safeFormatAtoms(enterpriseBalance.member_available_atoms),
    member_reserved_atoms: enterpriseBalance.member_reserved_atoms,
    member_reserved_decimal: safeFormatAtoms(enterpriseBalance.member_reserved_atoms),
    member_spent_atoms: enterpriseBalance.member_spent_atoms,
    member_spent_decimal: safeFormatAtoms(enterpriseBalance.member_spent_atoms),
    enterprise_total_available_atoms: totalAtoms,
    enterprise_total_available_decimal: safeFormatAtoms(totalAtoms),
  };
}

export function registerAdminEnterpriseFinanceRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps) {
  app.get("/finance/billing-accounts/:billingAccountId/member-allocations", async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const [billingAccount] = await deps.orm
      .select()
      .from(billingAccounts)
      .where(eq(billingAccounts.id, billingAccountId))
      .limit(1);
    if (!billingAccount || !billingAccount.enterpriseManaged) {
      throw new GatewayError(404, "not_found", "Enterprise billing account not found");
    }
    const { limit, offset } = parseLimitOffset(c, 20, 200);
    const requested = c.req.query("member_id")?.trim();
    const memberId = requested ? parseUuid(requested, "member_id") : undefined;
    const search = c.req.query("search")?.trim();
    let memberIds: string[] | undefined;
    if (!memberId && search) {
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
      ...allocations,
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
}
