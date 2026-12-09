import { z } from "zod";
import { parseUuid } from "./internal-request.ts";
import type { InternalApiDeps, InternalJsonRoute, InternalRoute } from "./internal-route-types.ts";

const memberSchema = z.strictObject({
  user_id: z.uuid(),
  active: z.boolean(),
  suspended: z.boolean().default(false),
  source_revision: z.number().int().min(1).max(2_147_483_647).default(1),
});
const operation = {
  operation_id: z.uuid(),
  actor_id: z.uuid(),
  reason: z.string().trim().min(1).max(500),
};
const grantSchema = z.strictObject({
  ...operation,
  member_id: z.uuid(),
  amount_atoms: z.string().regex(/^[1-9][0-9]{0,37}$/),
  replay_only: z.boolean().default(false),
  expires_at: z.iso
    .datetime({ offset: true, precision: 0 })
    .refine((value) => value.slice(17, 19) === "00")
    .nullable(),
});
const revokeSchema = z.strictObject({ ...operation, excluded_member_id: z.uuid().optional() });
const querySchema = z.strictObject({
  member_id: z.uuid().optional(),
  member_ids: z.string().max(8000).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

export function registerInternalEnterpriseRoutes({
  jsonRoute,
  route,
  ledger,
}: {
  jsonRoute: InternalJsonRoute;
  route: InternalRoute;
  ledger: InternalApiDeps["ledger"];
}) {
  const accountPath = "/internal/v1/console/billing-accounts/:billingAccountId/enterprise";
  const allocationPath = accountPath + "/allocations";
  jsonRoute("PUT", accountPath, "security", z.strictObject({}), async (c) =>
    c.json(
      await ledger.enableEnterpriseAllocations(
        parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
      ),
    ),
  );
  jsonRoute("PUT", accountPath + "/members/:memberId", "security", memberSchema, async (c, body) =>
    c.json(
      await ledger.applyEnterpriseMember({
        billing_account_id: parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        member_id: parseUuid(c.req.param("memberId"), "memberId"),
        user_id: body.user_id.toLowerCase(),
        active: body.active,
        suspended: body.suspended,
        source_revision: body.source_revision,
      }),
    ),
  );
  jsonRoute("POST", allocationPath, "finance", grantSchema, async (c, body) =>
    c.json(
      await ledger.allocateEnterpriseFunds({
        ...body,
        billing_account_id: parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        operation_id: body.operation_id.toLowerCase(),
        actor_id: body.actor_id.toLowerCase(),
        member_id: body.member_id.toLowerCase(),
      }),
    ),
  );
  jsonRoute("POST", allocationPath + "/:id/revoke", "finance", revokeSchema, async (c, body) =>
    c.json(
      await ledger.revokeEnterpriseAllocation({
        billing_account_id: parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        allocation_id: parseUuid(c.req.param("id"), "id"),
        operation_id: body.operation_id.toLowerCase(),
        actor_id: body.actor_id.toLowerCase(),
        reason: body.reason,
        ...(body.excluded_member_id
          ? { excluded_member_id: body.excluded_member_id.toLowerCase() }
          : {}),
      }),
    ),
  );
  route("GET", allocationPath, "auditor", async (c) => {
    const query = querySchema.parse(c.req.query());
    const memberIds =
      query.member_ids !== undefined
        ? query.member_ids
            .split(",")
            .map((v) => v.trim())
            .filter(Boolean)
            .slice(0, 1000)
            .map((v) => parseUuid(v, "member_ids"))
        : undefined;
    return c.json(
      await ledger.getEnterpriseAllocations({
        billing_account_id: parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        limit: query.limit,
        offset: query.offset,
        ...(query.member_id ? { member_id: query.member_id.toLowerCase() } : {}),
        ...(memberIds !== undefined ? { member_ids: memberIds } : {}),
      }),
    );
  });
  route("GET", accountPath + "/balance", "auditor", async (c) =>
    c.json(
      await ledger.getEnterpriseBalance(
        parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        c.req.query("member_id") ? parseUuid(c.req.query("member_id"), "member_id") : undefined,
        c.req.query("self_member_id")
          ? parseUuid(c.req.query("self_member_id"), "self_member_id")
          : undefined,
      ),
    ),
  );
  route("GET", allocationPath + "/operations/:operationId", "auditor", async (c) =>
    c.json(
      await ledger.getEnterpriseAllocationOperation(
        parseUuid(c.req.param("billingAccountId"), "billingAccountId"),
        parseUuid(c.req.param("operationId"), "operationId"),
        c.req.query("member_id") ? parseUuid(c.req.query("member_id"), "member_id") : undefined,
      ),
    ),
  );
  route("GET", "/internal/v1/console/enterprise-overruns", "auditor", async (c) => {
    const query = z
      .strictObject({
        billing_account_id: z.uuid().optional(),
        limit: querySchema.shape.limit,
        offset: querySchema.shape.offset,
      })
      .parse(c.req.query());
    return c.json(
      await ledger.listEnterpriseSettlementOverruns(
        query.billing_account_id?.toLowerCase() ?? null,
        query.limit,
        query.offset,
      ),
    );
  });
}
