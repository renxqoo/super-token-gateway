import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { billingAccounts } from "../db/schema.ts";
import { queryEnrichedEnterpriseAllocations } from "../enterprise-member-lookup.ts";
import { parseLimitOffset, parseUuid, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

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
    return c.json(
      await queryEnrichedEnterpriseAllocations(deps, {
        billingAccount,
        limit,
        offset,
        memberId,
        search,
        includeTotalGranted: true,
      }),
    );
  });
}
