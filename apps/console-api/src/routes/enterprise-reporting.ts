import { Hono } from "hono";
import { GatewayError } from "@gateway/contracts";
import { canReadEnterpriseFinance, requireBillingAccountAccess } from "../auth.ts";
import { sanitizeCustomerCharge } from "./billing-response.ts";
import {
  parseIsoDateParam,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

export function createEnterpriseReportingRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);
  app.get("/billing-accounts/:billingAccountId/charges/by-request/:requestId", auth, async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, enterpriseMemberId, role } = await requireBillingAccountAccess(
      deps.orm,
      c.get("user").id,
      billingAccountId,
    );
    if (!billingAccount.gatewaySynced) throw new GatewayError(404, "not_found", "Charge not found");
    const result = (await deps.gateway.listCharges({
      billing_account_id: billingAccount.gatewayBillingAccountId,
      request_id: parseUuid(c.req.param("requestId"), "requestId"),
      member_id: canReadEnterpriseFinance(role) ? undefined : (enterpriseMemberId ?? undefined),
      limit: "1",
    })) as { items?: Record<string, unknown>[] };
    const charge = result.items?.[0];
    if (!charge) throw new GatewayError(404, "not_found", "Charge not found");
    return c.json(sanitizeCustomerCharge(charge, billingAccountId));
  });

  app.get("/billing-accounts/:billingAccountId/usage/by-member", auth, async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const { billingAccount, enterpriseMemberId, role } = await requireBillingAccountAccess(
      deps.orm,
      c.get("user").id,
      billingAccountId,
    );
    if (!enterpriseMemberId || !canReadEnterpriseFinance(role)) {
      throw new GatewayError(403, "forbidden", "Requires enterprise financial permission");
    }
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const from = parseIsoDateParam(c.req.query("from"), "from");
    const to = parseIsoDateParam(c.req.query("to"), "to");
    const model = c.req.query("model") ?? null;
    const requestedMember = c.req.query("user_id");
    const member = requestedMember ? parseUuid(requestedMember, "user_id") : null;
    const items = await deps.db`
      SELECT m.user_id, u.display_name, r.model, r.bucket_day,
        sum(r.request_count)::text AS request_count, sum(r.customer_atoms)::text AS customer_atoms,
        sum(r.input_tokens)::text AS input_tokens, sum(r.output_tokens)::text AS output_tokens
      FROM public.usage_daily_rollups r
      JOIN public.api_key_records k ON k.id::text = r.api_key_id AND k.billing_account_id = r.billing_account_id
      JOIN public.enterprise_membership_history m ON m.id = k.enterprise_member_id
      JOIN public.users u ON u.id = m.user_id
      WHERE r.billing_account_id = ${billingAccountId} AND r.currency = ${billingAccount.currency}
        AND (${from ?? null}::date IS NULL OR r.bucket_day >= ${from ?? null}::date)
        AND (${to ?? null}::date IS NULL OR r.bucket_day <= ${to ?? null}::date)
        AND (${model}::text IS NULL OR r.model = ${model})
        AND (${member}::uuid IS NULL OR m.user_id = ${member})
      GROUP BY m.user_id, u.display_name, r.model, r.bucket_day
      ORDER BY r.bucket_day DESC, m.user_id, r.model LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ currency: billingAccount.currency, items, limit, offset });
  });

  return app;
}
