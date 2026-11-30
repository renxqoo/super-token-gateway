import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import type { GatewayClient } from "./gateway-client.ts";
import type { ConsoleSync } from "./sync.ts";

type EnterpriseMembership = {
  scope_id: string;
  user_id: string;
  org_id: string;
  enterprise_removal_pending: boolean;
  enterprise_revision: number;
  user_suspended: boolean;
  gateway_billing_account_id: string;
  billing_account_id: string;
};

export async function syncEnterpriseMember(
  deps: { db: SQL; gateway: GatewayClient; sync: ConsoleSync },
  scopeId: string,
) {
  const [membership] = await deps.db<EnterpriseMembership[]>`
    SELECT m.scope_id, m.user_id, m.org_id, m.enterprise_removal_pending, m.enterprise_revision,
      (u.status <> 'ACTIVE' OR u.is_platform_admin) AS user_suspended,
      a.gateway_billing_account_id, a.id AS billing_account_id
    FROM public.org_members m JOIN public.billing_accounts a ON a.org_id = m.org_id
    JOIN public.users u ON u.id = m.user_id
    WHERE m.scope_id = ${scopeId} AND a.enterprise_managed
  `;
  if (!membership) return false;
  await deps.sync.admission.ensureBillingAccountSynced(membership.billing_account_id);
  await deps.gateway.enterprise.enableEnterpriseAllocations(membership.gateway_billing_account_id);
  const result = await deps.gateway.enterprise.applyEnterpriseMember(
    membership.gateway_billing_account_id,
    membership.scope_id,
    membership.user_id,
    !membership.enterprise_removal_pending,
    membership.user_suspended,
    membership.enterprise_revision,
  );
  if (
    result.active === membership.enterprise_removal_pending ||
    result.member_id !== membership.scope_id ||
    result.suspended !== membership.user_suspended ||
    result.source_revision !== membership.enterprise_revision
  ) {
    throw new GatewayError(
      502,
      "gateway_invalid_response",
      "Enterprise member confirmation mismatches",
    );
  }
  if (membership.enterprise_removal_pending) {
    return deps.db.begin(async (tx) => {
      const [removed] = await tx`
        DELETE FROM public.org_members WHERE scope_id = ${scopeId} AND enterprise_removal_pending
          AND enterprise_revision = ${membership.enterprise_revision}
        RETURNING scope_id
      `;
      if (removed) {
        await tx`
          UPDATE public.api_key_records SET enabled = false, revoked_at = clock_timestamp(),
            desired_revision = desired_revision + 1, sync_status = 'PENDING', updated_at = clock_timestamp()
          WHERE billing_account_id = ${membership.billing_account_id}
            AND enterprise_member_id = ${scopeId} AND revoked_at IS NULL
        `;
        return true;
      }
      const [remaining] = await tx`SELECT 1 FROM public.org_members WHERE scope_id = ${scopeId}`;
      return !remaining;
    });
  }
  return deps.db.begin(async (tx) => {
    const [member] = await tx`
        UPDATE public.org_members SET enterprise_synced = true
        WHERE scope_id = ${scopeId} AND NOT enterprise_removal_pending
          AND enterprise_revision = ${membership.enterprise_revision}
        RETURNING org_id, user_id
      `;
    if (member) {
      await tx`
          INSERT INTO public.enterprise_membership_history (id, org_id, user_id)
          VALUES (${scopeId}, ${member.org_id}, ${member.user_id}) ON CONFLICT (id) DO NOTHING
        `;
      await tx`
          UPDATE public.enterprise_applications SET opened_at = clock_timestamp()
          WHERE organization_id = ${member.org_id} AND applicant_id = ${member.user_id}
            AND opened_at IS NULL
        `;
    }
    return Boolean(member);
  });
}

export async function reconcileEnterpriseMembers(
  deps: { db: SQL; gateway: GatewayClient; sync: ConsoleSync },
  intervalMs: number,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return;
  const pending = await deps.db<{ scope_id: string }[]>`
    UPDATE public.org_members SET enterprise_sync_retry_at = statement_timestamp()
      + ${Math.max(100, intervalMs)} * interval '1 millisecond'
    WHERE scope_id IN (
      SELECT m.scope_id FROM public.org_members m
      WHERE (NOT m.enterprise_synced OR m.enterprise_removal_pending)
        AND (m.enterprise_sync_retry_at IS NULL OR m.enterprise_sync_retry_at <= statement_timestamp())
        AND EXISTS (SELECT 1 FROM public.billing_accounts a WHERE a.org_id = m.org_id AND a.enterprise_managed)
      ORDER BY m.enterprise_sync_retry_at NULLS FIRST, m.enterprise_removal_pending DESC, m.created_at, m.scope_id
      LIMIT 50 FOR NO KEY UPDATE OF m SKIP LOCKED
    )
    RETURNING scope_id
  `;
  for (const row of pending) {
    if (signal?.aborted) return;
    await syncEnterpriseMember(deps, row.scope_id).catch(() => undefined);
  }
}
