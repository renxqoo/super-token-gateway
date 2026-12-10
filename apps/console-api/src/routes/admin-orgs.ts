import type { Hono } from "hono";
import { and, desc, eq, ilike, or, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { billingAccounts, organizations, orgMembers } from "../db/schema.ts";
import { attachMemberQuotas, listOrgMembersPage } from "../enterprise-member-lookup.ts";
import { parseLimitOffset, parseUuid, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

export function registerAdminOrgRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps) {
  app.get("/orgs", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const search = c.req.query("search")?.trim();
    const kind = c.req.query("kind");
    const status = c.req.query("status");
    const conds: DrizzleSQL[] = [];
    if (search) {
      conds.push(
        or(
          ilike(organizations.name, `%${search}%`),
          ilike(organizations.slug, `%${search}%`),
          sql`${organizations.id}::text ILIKE ${`%${search}%`}`,
        )!,
      );
    }
    if (kind === "PERSONAL" || kind === "ENTERPRISE") {
      conds.push(eq(organizations.kind, kind));
    }
    if (status === "ACTIVE" || status === "SUSPENDED") {
      conds.push(eq(organizations.status, status));
    }
    const where = conds.length > 0 ? and(...conds) : undefined;
    const [rows, countRows] = await Promise.all([
      deps.orm
        .select({
          id: organizations.id,
          slug: organizations.slug,
          name: organizations.name,
          kind: organizations.kind,
          status: organizations.status,
          owner_user_id: organizations.ownerUserId,
          inference_sync_pending: sql<boolean>`${organizations.inferenceSyncedRevision} < ${organizations.inferenceRevision}`,
          member_count: sql<number>`(SELECT count(*)::int FROM public.org_members om WHERE om.org_id = "organizations"."id")`,
          billing_account_count: sql<number>`(SELECT count(*)::int FROM public.billing_accounts ba WHERE ba.org_id = "organizations"."id")`,
          enterprise_managed: sql<boolean>`EXISTS (SELECT 1 FROM public.billing_accounts ba WHERE ba.org_id = "organizations"."id" AND ba.enterprise_managed)`,
          created_at: organizations.createdAt,
          updated_at: organizations.updatedAt,
        })
        .from(organizations)
        .where(where)
        .orderBy(desc(organizations.createdAt))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(organizations)
        .where(where),
    ]);
    return c.json({ items: rows, total: Number(countRows[0]?.total ?? 0), limit, offset });
  });

  app.get("/orgs/:orgId", async (c) => {
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.orm
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org) throw new GatewayError(404, "not_found", "Organization not found");
    const [memberCountRows, accounts] = await Promise.all([
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgMembers)
        .where(eq(orgMembers.orgId, orgId)),
      deps.orm
        .select({
          id: billingAccounts.id,
          name: billingAccounts.name,
          currency: billingAccounts.currency,
          enabled: billingAccounts.enabled,
          enterprise_managed: billingAccounts.enterpriseManaged,
          gateway_synced: billingAccounts.gatewaySynced,
          sync_status: billingAccounts.syncStatus,
          created_at: billingAccounts.createdAt,
        })
        .from(billingAccounts)
        .where(eq(billingAccounts.orgId, orgId))
        .orderBy(desc(billingAccounts.createdAt)),
    ]);
    return c.json({
      id: org.id,
      slug: org.slug,
      name: org.name,
      kind: org.kind,
      status: org.status,
      owner_user_id: org.ownerUserId,
      inference_sync_pending: org.inferenceSyncedRevision < org.inferenceRevision,
      created_at: org.createdAt,
      updated_at: org.updatedAt,
      member_count: Number(memberCountRows[0]?.total ?? 0),
      billing_accounts: accounts,
    });
  });

  app.get("/orgs/:orgId/members", async (c) => {
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const [org] = await deps.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);
    if (!org) throw new GatewayError(404, "not_found", "Organization not found");
    const requestedAccountId = c.req.query("billing_account_id");
    const [quotaAccount] =
      requestedAccountId === undefined
        ? []
        : await deps.orm
            .select({
              id: billingAccounts.gatewayBillingAccountId,
              currency: billingAccounts.currency,
            })
            .from(billingAccounts)
            .where(
              and(
                eq(billingAccounts.id, parseUuid(requestedAccountId, "billing_account_id")),
                eq(billingAccounts.orgId, orgId),
                eq(billingAccounts.enterpriseManaged, true),
              ),
            )
            .limit(1);
    if (requestedAccountId !== undefined && !quotaAccount) {
      throw new GatewayError(404, "not_found", "Enterprise billing account not found");
    }
    const { limit, offset } = parseLimitOffset(c, 20, 200);
    const search = c.req.query("search")?.trim();
    const roleFilter = c.req.query("role")?.trim();
    const { items, total } = await listOrgMembersPage(deps.orm, orgId, {
      limit,
      offset,
      search,
      role: roleFilter,
    });
    const page = { items, total, limit, offset };
    if (!quotaAccount) return c.json(page);
    const enriched = await attachMemberQuotas(deps.gateway.enterprise, orgId, quotaAccount, items);
    return c.json({ ...page, ...enriched });
  });

  app.get("/enterprise-openings", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const items = await deps.db`
      SELECT p.id, p.name, p.currency, p.purpose, i.email, i.display_name,
             CASE
               WHEN p.completed_at IS NOT NULL THEN 'COMPLETED'
               WHEN i.revoked_at IS NOT NULL THEN 'REVOKED'
               WHEN i.expires_at <= clock_timestamp() THEN 'EXPIRED'
               ELSE 'PENDING'
             END AS status,
             p.created_at, p.completed_at,
             i.expires_at, i.revoked_at, i.used_at
      FROM public.pending_enterprise_openings p
      LEFT JOIN public.console_user_invitations i ON i.id = p.id
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items, limit, offset });
  });
}
