import type { SQL } from "bun";
import { and, asc, eq, ilike, or, sql, type AnyColumn, type SQL as DrizzleSQL } from "drizzle-orm";
import {
  GatewayError,
  type EnterpriseAllocationQuery,
  type EnterpriseMemberQuotaResponse,
} from "@gateway/contracts";
import { orgMembers, users, type ConsoleDrizzle, type OrgRole } from "./db/schema.ts";

const emptyMemberQuota = { available_atoms: "0", spent_atoms: "0", total_granted_atoms: "0" };

export async function attachMemberQuotas<T extends { member_id: string }>(
  enterpriseGateway: {
    getEnterpriseMemberQuotas(
      accountId: string,
      memberIds: readonly string[],
    ): Promise<EnterpriseMemberQuotaResponse>;
  },
  orgId: string,
  quotaAccount: { id: string; currency: string },
  items: readonly T[],
) {
  const quotas = items.length
    ? await enterpriseGateway
        .getEnterpriseMemberQuotas(
          quotaAccount.id,
          items.map((item) => item.member_id),
        )
        .catch((error: unknown) => {
          if (!(error instanceof GatewayError)) throw error;
          console.error(
            JSON.stringify({
              service: "console-api",
              level: "error",
              event: "enterprise_member_quotas_unavailable",
              org_id: orgId,
              billing_account_id: quotaAccount.id,
              code: error.code,
              status: error.status,
            }),
          );
          return null;
        })
    : { currency: quotaAccount.currency, items: [] };
  if (!quotas || quotas.currency !== quotaAccount.currency) {
    if (quotas && quotas.currency !== quotaAccount.currency) {
      console.error(
        JSON.stringify({
          service: "console-api",
          level: "error",
          event: "enterprise_member_quotas_currency_mismatch",
          org_id: orgId,
          billing_account_id: quotaAccount.id,
          console_currency: quotaAccount.currency,
          gateway_currency: quotas.currency,
        }),
      );
    }
    return { items, quota_currency: quotaAccount.currency, quota_unavailable: true as const };
  }
  const quotaByMember = new Map(quotas.items.map(({ member_id, ...quota }) => [member_id, quota]));
  return {
    quota_currency: quotaAccount.currency,
    items: items.map((item) => ({
      ...item,
      quota: quotaByMember.get(item.member_id) ?? emptyMemberQuota,
    })),
  };
}

type EnterpriseMemberSummary = {
  display_name: string;
  email: string;
  role: string | null;
};

const VALID_ORG_ROLES: readonly OrgRole[] = ["OWNER", "ADMIN", "FINANCE", "DEVELOPER", "VIEWER"];

export function orgRoleOrderSql(roleColumn: AnyColumn) {
  return sql<number>`CASE ${roleColumn}
    WHEN 'OWNER' THEN 0
    WHEN 'ADMIN' THEN 1
    WHEN 'FINANCE' THEN 2
    WHEN 'DEVELOPER' THEN 3
    ELSE 4
  END`;
}

export async function listOrgMembersPage<TIncludeActive extends boolean = false>(
  orm: ConsoleDrizzle,
  orgId: string,
  options: {
    limit: number;
    offset: number;
    search?: string | undefined;
    role?: string | undefined;
    includeActive?: TIncludeActive;
    enterpriseManaged?: boolean | undefined;
  },
) {
  const conds: DrizzleSQL[] = [eq(orgMembers.orgId, orgId)];
  if (options.search) {
    conds.push(
      or(
        ilike(users.displayName, `%${options.search}%`),
        ilike(users.email, `%${options.search}%`),
      )!,
    );
  }
  if (options.role && VALID_ORG_ROLES.includes(options.role as OrgRole)) {
    conds.push(eq(orgMembers.role, options.role as OrgRole));
  }
  const where = and(...conds);
  const roleOrder = orgRoleOrderSql(orgMembers.role);
  const baseFields = {
    user_id: users.id,
    member_id: orgMembers.scopeId,
    email: users.email,
    display_name: users.displayName,
    role: orgMembers.role,
    joined_at: orgMembers.createdAt,
  };
  const [items, countRows] = await Promise.all([
    options.includeActive
      ? orm
          .select({
            ...baseFields,
            membership_active: sql<boolean>`${users.status} = 'ACTIVE' AND NOT ${users.isPlatformAdmin} AND (
              ${!options.enterpriseManaged} OR (${orgMembers.enterpriseSynced} AND NOT ${orgMembers.enterpriseRemovalPending})
            )`,
          })
          .from(orgMembers)
          .innerJoin(users, eq(users.id, orgMembers.userId))
          .where(where)
          .orderBy(asc(roleOrder), asc(orgMembers.createdAt), asc(orgMembers.scopeId))
          .limit(options.limit)
          .offset(options.offset)
      : orm
          .select(baseFields)
          .from(orgMembers)
          .innerJoin(users, eq(users.id, orgMembers.userId))
          .where(where)
          .orderBy(asc(roleOrder), asc(orgMembers.createdAt), asc(orgMembers.scopeId))
          .limit(options.limit)
          .offset(options.offset),
    orm
      .select({ total: sql<number>`count(*)::int` })
      .from(orgMembers)
      .innerJoin(users, eq(users.id, orgMembers.userId))
      .where(where),
  ]);
  return {
    items: items as TIncludeActive extends true
      ? Array<{
          user_id: string;
          member_id: string;
          email: string;
          display_name: string;
          role: OrgRole;
          joined_at: Date;
          membership_active: boolean;
        }>
      : Array<{
          user_id: string;
          member_id: string;
          email: string;
          display_name: string;
          role: OrgRole;
          joined_at: Date;
        }>,
    total: Number(countRows[0]?.total ?? 0),
  };
}

export async function resolveEnterpriseMemberDirectory(
  db: SQL,
  memberIds: readonly (string | null | undefined)[],
): Promise<Map<string, EnterpriseMemberSummary>> {
  const uniqueIds = Array.from(
    new Set(memberIds.filter((v): v is string => typeof v === "string" && v.length > 0)),
  );
  const map = new Map<string, EnterpriseMemberSummary>();
  if (uniqueIds.length === 0) return map;
  const rows = await db<
    { member_id: string; display_name: string; email: string; role: string | null }[]
  >`
    SELECT member_id, display_name, email, role FROM (
      SELECT m.scope_id AS member_id, u.display_name, u.email, m.role::text AS role, 0 AS prio
      FROM public.org_members m JOIN public.users u ON u.id = m.user_id
      WHERE m.scope_id = ANY(${uniqueIds}::uuid[])
      UNION ALL
      SELECT h.id AS member_id, u.display_name, u.email, NULL::text AS role, 1 AS prio
      FROM public.enterprise_membership_history h JOIN public.users u ON u.id = h.user_id
      WHERE h.id = ANY(${uniqueIds}::uuid[])
    ) resolved
    ORDER BY prio ASC
  `;
  for (const row of rows) {
    if (!map.has(row.member_id)) {
      map.set(row.member_id, {
        display_name: row.display_name,
        email: row.email,
        role: row.role,
      });
    }
  }
  return map;
}

export async function searchOrgMemberIds(
  db: SQL,
  orgId: string,
  search: string,
): Promise<string[]> {
  const pattern = `%${search}%`;
  const matched = await db<{ id: string }[]>`
    SELECT m.scope_id AS id FROM public.org_members m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.org_id = ${orgId}
      AND (u.display_name ILIKE ${pattern} OR u.email ILIKE ${pattern})
    UNION
    SELECT h.id AS id FROM public.enterprise_membership_history h
    JOIN public.users u ON u.id = h.user_id
    WHERE h.org_id = ${orgId}
      AND (u.display_name ILIKE ${pattern} OR u.email ILIKE ${pattern})
  `;
  return matched.map((row) => row.id);
}

export async function queryEnrichedEnterpriseAllocations(
  deps: {
    db: SQL;
    gateway: {
      enterprise: {
        getEnterpriseAllocations(
          accountId: string,
          input: EnterpriseAllocationQuery,
        ): Promise<{
          currency: string;
          items: Record<string, unknown>[];
          total: number;
          total_granted_atoms?: string;
          limit: number;
          offset: number;
        }>;
      };
    };
  },
  input: {
    billingAccount: {
      orgId: string;
      gatewayBillingAccountId: string;
      currency: string;
    };
    limit: number;
    offset: number;
    memberId?: string | undefined;
    search?: string | undefined;
    includeTotalGranted: boolean;
  },
) {
  let memberIds: string[] | undefined;
  if (!input.memberId && input.search) {
    memberIds = await searchOrgMemberIds(deps.db, input.billingAccount.orgId, input.search);
    if (memberIds.length === 0) {
      return {
        items: [],
        total: 0,
        limit: input.limit,
        offset: input.offset,
        currency: input.billingAccount.currency,
      };
    }
  }
  const allocations = await deps.gateway.enterprise.getEnterpriseAllocations(
    input.billingAccount.gatewayBillingAccountId,
    {
      limit: input.limit,
      offset: input.offset,
      ...(input.memberId ? { member_id: input.memberId } : {}),
      ...(memberIds ? { member_ids: memberIds } : {}),
    },
  );
  if (allocations.currency !== input.billingAccount.currency) {
    throw new GatewayError(
      503,
      "currency_mismatch",
      "Gateway and Console billing account currencies do not match",
    );
  }
  const memberById = await resolveEnterpriseMemberDirectory(
    deps.db,
    allocations.items.map((item) => (typeof item.member_id === "string" ? item.member_id : null)),
  );
  return {
    total: allocations.total,
    limit: allocations.limit,
    offset: allocations.offset,
    ...(input.includeTotalGranted && allocations.total_granted_atoms !== undefined
      ? { total_granted_atoms: allocations.total_granted_atoms }
      : {}),
    items: allocations.items.map((item) => {
      const info = typeof item.member_id === "string" ? memberById.get(item.member_id) : undefined;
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
    currency: input.billingAccount.currency,
  };
}
