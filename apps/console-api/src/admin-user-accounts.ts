import { GatewayError, type EnterpriseMemberQuota } from "@gateway/contracts";
import type { OrgKind, OrgRole } from "./db/schema.ts";
import { attachMemberQuotas } from "./enterprise-member-lookup.ts";
import type { ConsoleDeps } from "./routes/shared.ts";

type Membership = {
  member_id: string;
  role: OrgRole | null;
  joined_at: string | null;
  status: "ACTIVE" | "SYNCING" | "REMOVAL_PENDING" | "FORMER";
};

type BillingAccount = {
  id: string;
  gateway_billing_account_id: string;
  name: string;
  currency: string;
  enabled: boolean;
  enterprise_managed: boolean;
};

type UserOrganization = {
  id: string;
  slug: string;
  name: string;
  kind: OrgKind;
  status: "ACTIVE" | "SUSPENDED";
  memberships: Membership[];
  billing_accounts: BillingAccount[];
};

type MemberQuota =
  ({ status: "ASSIGNED" } & EnterpriseMemberQuota) | { status: "UNASSIGNED" | "UNAVAILABLE" };

async function queryMemberQuota(
  gateway: ConsoleDeps["gateway"]["enterprise"],
  orgId: string,
  account: BillingAccount,
  member: Membership,
): Promise<MemberQuota> {
  if (member.status === "SYNCING") return { status: "UNAVAILABLE" };
  const result = await attachMemberQuotas(
    gateway,
    orgId,
    { id: account.gateway_billing_account_id, currency: account.currency },
    [member],
  );
  const item = result.items[0];
  if (!item || !("quota" in item)) return { status: "UNAVAILABLE" };
  if (item.quota.total_granted_atoms === "0") return { status: "UNASSIGNED" };
  return { status: "ASSIGNED", ...item.quota };
}

async function userMemberQuotas(
  gateway: ConsoleDeps["gateway"]["enterprise"],
  rows: UserOrganization[],
) {
  const targets = rows.flatMap((org) => {
    const member = org.memberships.find(({ status }) => status !== "FORMER");
    if (org.kind !== "ENTERPRISE" || !member) return [];
    return org.billing_accounts
      .filter((account) => account.enterprise_managed)
      .map((account) => ({ orgId: org.id, account, member }));
  });
  const quotas = new Map<string, MemberQuota>();
  const concurrency = 8;
  for (let offset = 0; offset < targets.length; offset += concurrency) {
    await Promise.all(
      targets.slice(offset, offset + concurrency).map(async ({ orgId, account, member }) => {
        quotas.set(account.id, await queryMemberQuota(gateway, orgId, account, member));
      }),
    );
  }
  return quotas;
}

export async function listAdminUserOrganizations(
  deps: Pick<ConsoleDeps, "db" | "gateway">,
  userId: string,
) {
  const rows = await deps.db<UserOrganization[]>`
    WITH memberships AS (
      SELECT m.org_id, m.scope_id AS member_id, m.role, m.created_at AS joined_at,
        CASE WHEN m.enterprise_removal_pending THEN 'REMOVAL_PENDING'
          WHEN NOT m.enterprise_synced AND EXISTS (
            SELECT 1 FROM public.billing_accounts a
            WHERE a.org_id = m.org_id AND a.enterprise_managed
          ) THEN 'SYNCING'
          ELSE 'ACTIVE' END AS status
      FROM public.org_members m
      WHERE m.user_id = ${userId}::uuid
      UNION ALL
      SELECT h.org_id, h.id, NULL, NULL, 'FORMER'
      FROM public.enterprise_membership_history h
      WHERE h.user_id = ${userId}::uuid
        AND NOT EXISTS (SELECT 1 FROM public.org_members m WHERE m.scope_id = h.id)
    )
    SELECT o.id, o.slug, o.name, o.kind, o.status,
      jsonb_agg(jsonb_build_object(
        'member_id', m.member_id, 'role', m.role, 'joined_at', m.joined_at, 'status', m.status
      ) ORDER BY (m.status = 'FORMER'), m.joined_at DESC NULLS LAST, m.member_id) AS memberships,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', ba.id, 'gateway_billing_account_id', ba.gateway_billing_account_id,
          'name', ba.name, 'currency', ba.currency,
          'enabled', ba.enabled, 'enterprise_managed', ba.enterprise_managed
        ) ORDER BY ba.name, ba.id)
        FROM public.billing_accounts ba WHERE ba.org_id = o.id
      ), '[]'::jsonb) AS billing_accounts
    FROM memberships m JOIN public.organizations o ON o.id = m.org_id
    GROUP BY o.id
    ORDER BY o.kind, lower(o.name), o.id
  `;
  const personalIds = rows.flatMap((org) =>
    org.kind === "PERSONAL"
      ? org.billing_accounts.map((account) => account.gateway_billing_account_id)
      : [],
  );
  const [wallets, quotas] = await Promise.all([
    deps.gateway.ext.queryWallets(personalIds).catch((error: unknown) => {
      if (!(error instanceof GatewayError)) throw error;
      return null;
    }),
    userMemberQuotas(deps.gateway.enterprise, rows),
  ]);
  return rows.map(({ billing_accounts, ...org }) => ({
    ...org,
    billing_accounts: billing_accounts.map(({ gateway_billing_account_id, ...account }) => {
      const wallet = wallets?.get(`${gateway_billing_account_id}:${account.currency}`);
      return {
        ...account,
        wallet: wallet ? { available_atoms: wallet.available_atoms } : null,
        member_quota: quotas.get(account.id) ?? null,
      };
    }),
  }));
}
