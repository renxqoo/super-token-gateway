import type { Hono } from "hono";
import { and, asc, desc, eq, ilike, or, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { billingAccounts, organizations, orgMembers, users, type OrgRole } from "../db/schema.ts";
import { orgRoleOrderSql } from "../enterprise-member-lookup.ts";
import { parseLimitOffset, parseUuid, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

const emptyMemberQuota = { available_atoms: "0", spent_atoms: "0", total_granted_atoms: "0" };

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
    const roleOrder = orgRoleOrderSql(orgMembers.role);
    const [members, memberCountRows, accounts] = await Promise.all([
      deps.orm
        .select({
          user_id: users.id,
          member_id: orgMembers.scopeId,
          email: users.email,
          display_name: users.displayName,
          role: orgMembers.role,
          joined_at: orgMembers.createdAt,
        })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(eq(orgMembers.orgId, orgId))
        .orderBy(asc(roleOrder), asc(orgMembers.createdAt), asc(orgMembers.scopeId))
        .limit(200),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgMembers)
        .where(eq(orgMembers.orgId, orgId)),
      deps.orm
        .select()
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
      member_count: Number(memberCountRows[0]?.total ?? members.length),
      members,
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
    const conds: DrizzleSQL[] = [eq(orgMembers.orgId, orgId)];
    if (search) {
      conds.push(or(ilike(users.displayName, `%${search}%`), ilike(users.email, `%${search}%`))!);
    }
    if (roleFilter && ["OWNER", "ADMIN", "FINANCE", "DEVELOPER", "VIEWER"].includes(roleFilter)) {
      conds.push(eq(orgMembers.role, roleFilter as OrgRole));
    }
    const where = and(...conds);
    const roleOrder = orgRoleOrderSql(orgMembers.role);
    const [items, countRows] = await Promise.all([
      deps.orm
        .select({
          user_id: users.id,
          member_id: orgMembers.scopeId,
          email: users.email,
          display_name: users.displayName,
          role: orgMembers.role,
          joined_at: orgMembers.createdAt,
        })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(where)
        .orderBy(asc(roleOrder), asc(orgMembers.createdAt), asc(orgMembers.scopeId))
        .limit(limit)
        .offset(offset),
      deps.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(orgMembers)
        .innerJoin(users, eq(users.id, orgMembers.userId))
        .where(where),
    ]);
    const page = { items, total: Number(countRows[0]?.total ?? 0), limit, offset };
    if (!quotaAccount) return c.json(page);
    const quotas = items.length
      ? await deps.gateway.enterprise
          .getEnterpriseMemberQuotas(
            quotaAccount.id,
            items.map((item) => item.member_id),
          )
          .catch((error: unknown) => {
            if (!(error instanceof GatewayError)) throw error;
            return null;
          })
      : { currency: quotaAccount.currency, items: [] };
    if (!quotas || quotas.currency !== quotaAccount.currency) {
      return c.json({ ...page, quota_currency: quotaAccount.currency, quota_unavailable: true });
    }
    const quotaByMember = new Map(
      quotas.items.map(({ member_id, ...quota }) => [member_id, quota]),
    );
    return c.json({
      ...page,
      quota_currency: quotaAccount.currency,
      items: items.map((item) => ({
        ...item,
        quota: quotaByMember.get(item.member_id) ?? emptyMemberQuota,
      })),
    });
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
