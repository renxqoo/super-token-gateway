import type { SQL } from "bun";
import { sql, type AnyColumn } from "drizzle-orm";

export type EnterpriseMemberSummary = {
  display_name: string;
  email: string;
  role: string | null;
};

export function orgRoleOrderSql(roleColumn: AnyColumn) {
  return sql<number>`CASE ${roleColumn}
    WHEN 'OWNER' THEN 0
    WHEN 'ADMIN' THEN 1
    WHEN 'FINANCE' THEN 2
    WHEN 'DEVELOPER' THEN 3
    ELSE 4
  END`;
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
    SELECT DISTINCT member_id AS id FROM (
      SELECT m.scope_id AS member_id FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      WHERE m.org_id = ${orgId}
        AND (u.display_name ILIKE ${pattern} OR u.email ILIKE ${pattern})
      UNION
      SELECT h.id AS member_id FROM public.enterprise_membership_history h
      JOIN public.users u ON u.id = h.user_id
      WHERE h.org_id = ${orgId}
        AND (u.display_name ILIKE ${pattern} OR u.email ILIKE ${pattern})
    ) matched_members
    ORDER BY member_id ASC
    LIMIT 1000
  `;
  return matched.map((row) => row.id);
}
