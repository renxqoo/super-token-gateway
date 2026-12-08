import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { and, asc, eq, sql } from "drizzle-orm";
import { recordAuditLog, requireOrgMember, type AuthUser } from "./auth.ts";
import { billingAccounts, type ConsoleDrizzle } from "./db/schema.ts";

export function openPersonalPointsAccount(orm: ConsoleDrizzle, actor: AuthUser, orgId: string) {
  return orm.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM public.organizations WHERE id = ${orgId}::uuid FOR UPDATE`);
    const { orgKind } = await requireOrgMember(tx, actor.id, orgId, ["OWNER"]);
    if (orgKind !== "PERSONAL") {
      throw new GatewayError(
        403,
        "forbidden",
        "Additional billing accounts require a personal workspace",
      );
    }
    const [existing] = await tx
      .select()
      .from(billingAccounts)
      .where(and(eq(billingAccounts.orgId, orgId), eq(billingAccounts.currency, SERVICE_POINTS)))
      .orderBy(asc(billingAccounts.createdAt), asc(billingAccounts.id))
      .limit(1);
    if (existing) return { account: existing, created: false };
    const id = crypto.randomUUID();
    const [account] = await tx
      .insert(billingAccounts)
      .values({
        id,
        orgId,
        gatewayBillingAccountId: id,
        name: `${actor.displayName} · ${SERVICE_POINTS}`,
        currency: SERVICE_POINTS,
      })
      .returning();
    await recordAuditLog(tx, {
      actor,
      orgId,
      action: "billing_account.create",
      targetType: "billing_account",
      targetId: id,
      metadata: { currency: SERVICE_POINTS },
    });
    return { account: account!, created: true };
  });
}
