import { hydrateOrgBalance } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import type { OrgMemberRole } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { TS_ISO_FMT } from "../http.ts";

export type OrgBudgetSummary = {
  readonly currency: SettlementCurrency;
  readonly wallet_available_atoms: string;
  readonly cash_atoms: string;
  readonly grant_atoms: string;
  readonly subscription_atoms: string;
  readonly frozen_debt: boolean;
  readonly active_allocation_count: number;
  readonly total_allocated_atoms: string;
  readonly total_allocation_spent_atoms: string;
  readonly total_allocation_remaining_atoms: string;
  readonly total_allocation_overspent_atoms: string;
  readonly has_overspent_member: boolean;
  readonly overallocated: boolean;
};

export type OrgMemberUsageItem = {
  readonly user_id: string;
  readonly user_email: string;
  readonly user_name: string;
  readonly role: OrgMemberRole;
  readonly suspended: boolean;
  readonly joined_at: string;
  readonly api_key_count: number;
  readonly request_count: string;
  readonly error_count: string;
  readonly gateway_rejected_count: string;
  readonly input_tokens: string;
  readonly output_tokens: string;
  readonly customer_cost_atoms: string;
  readonly refunded_atoms: string;
  readonly net_cost_atoms: string;
  readonly allocation_id: string | null;
  readonly allocated_atoms: string | null;
  readonly allocation_spent_atoms: string | null;
  readonly allocation_remaining_atoms: string | null;
  readonly allocation_overspent_atoms: string | null;
  readonly allocation_expires_at: string | null;
};

export type OrgMemberUsageReport = {
  readonly from: string;
  readonly to: string;
  readonly currency: SettlementCurrency;
  readonly budget_summary?: OrgBudgetSummary;
  readonly totals: {
    readonly request_count: string;
    readonly error_count: string;
    readonly gateway_rejected_count: string;
    readonly input_tokens: string;
    readonly output_tokens: string;
    readonly customer_cost_atoms: string;
    readonly refunded_atoms: string;
    readonly net_cost_atoms: string;
  };
  readonly items: OrgMemberUsageItem[];
};

export async function queryOrgBudgetSummary(
  db: SQL,
  organizationId: string,
): Promise<OrgBudgetSummary> {
  const [hydrated, [allocAgg]] = await Promise.all([
    hydrateOrgBalance(db, organizationId, Date.now()),
    db<
      {
        active_count: string;
        total_allocated: string;
        total_spent: string;
        total_remaining: string;
        total_overspent: string;
      }[]
    >`
      SELECT
        count(*)::text AS active_count,
        coalesce(sum(allocated_atoms), 0)::text AS total_allocated,
        coalesce(sum(spent_atoms), 0)::text AS total_spent,
        coalesce(sum(GREATEST(allocated_atoms - spent_atoms, 0)), 0)::text AS total_remaining,
        coalesce(sum(GREATEST(spent_atoms - allocated_atoms, 0)), 0)::text AS total_overspent
      FROM public.enterprise_member_allocations
      WHERE organization_id = ${organizationId}::uuid
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > now())
    `,
  ]);
  const totalAllocated = BigInt(allocAgg?.total_allocated ?? "0");
  const totalSpent = BigInt(allocAgg?.total_spent ?? "0");
  const totalRemaining = BigInt(allocAgg?.total_remaining ?? "0");
  const totalOverspent = BigInt(allocAgg?.total_overspent ?? "0");
  return {
    currency: hydrated.currency,
    wallet_available_atoms: hydrated.exactAvailAtoms.toString(),
    cash_atoms: hydrated.cashAtoms.toString(),
    grant_atoms: hydrated.grantAtoms.toString(),
    subscription_atoms: hydrated.subscriptionAtoms.toString(),
    frozen_debt: hydrated.frozenDebt,
    active_allocation_count: Number(allocAgg?.active_count ?? "0"),
    total_allocated_atoms: totalAllocated.toString(),
    total_allocation_spent_atoms: totalSpent.toString(),
    total_allocation_remaining_atoms: totalRemaining.toString(),
    total_allocation_overspent_atoms: totalOverspent.toString(),
    has_overspent_member: totalOverspent > 0n,
    overallocated: totalRemaining > hydrated.exactAvailAtoms,
  };
}

export async function queryOrgMemberUsage(
  db: SQL,
  input: {
    readonly organizationId: string;
    readonly fromIso: string;
    readonly toIso: string;
    readonly filterUserId?: string | null | undefined;
    readonly includeBudgetSummary?: boolean | undefined;
  },
): Promise<OrgMemberUsageReport> {
  const fromMs = Date.parse(input.fromIso);
  const toMs = Date.parse(input.toIso);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs > toMs) {
    throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
  }
  if (toMs - fromMs > 93 * 86_400_000) {
    throw new GatewayError(400, "invalid_date_range", "Usage query range cannot exceed 93 days");
  }

  const includeBudgetSummary = input.includeBudgetSummary ?? true;
  const filterUserId = input.filterUserId ?? null;
  const [budgetSummary, currencyRow, rows] = await Promise.all([
    includeBudgetSummary
      ? queryOrgBudgetSummary(db, input.organizationId)
      : Promise.resolve(undefined),
    includeBudgetSummary
      ? Promise.resolve(undefined)
      : db<{ settlement_currency: SettlementCurrency }[]>`
          SELECT settlement_currency
          FROM public.organizations
          WHERE id = ${input.organizationId}::uuid
        `.then((r) => r[0]),
    db<
      {
        user_id: string;
        user_email: string;
        user_name: string;
        role: OrgMemberRole;
        suspended: boolean;
        joined_at: string;
        api_key_count: string;
        request_count: string;
        error_count: string;
        gateway_rejected_count: string;
        input_tokens: string;
        output_tokens: string;
        customer_cost_atoms: string;
        refunded_atoms: string;
        allocation_id: string | null;
        allocated_atoms: string | null;
        allocation_spent_atoms: string | null;
        allocation_expires_at: string | null;
      }[]
    >`
      WITH usage_agg AS (
        SELECT
          member_user_id AS user_id,
          count(*)::bigint AS request_count,
          count(*) FILTER (WHERE status = 'ERROR')::bigint AS error_count,
          coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
          coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
          coalesce(sum(customer_cost_atoms), 0)::bigint AS customer_cost_atoms,
          coalesce(sum(refunded_atoms), 0)::bigint AS refunded_atoms
        FROM public.usage_charges
        WHERE organization_id = ${input.organizationId}::uuid
          AND member_user_id IS NOT NULL
          AND (${filterUserId}::uuid IS NULL OR member_user_id = ${filterUserId}::uuid)
          AND created_at >= ${input.fromIso}::timestamptz
          AND created_at <= ${input.toIso}::timestamptz
        GROUP BY member_user_id
      ),
      rejected_agg AS (
        SELECT
          k.member_user_id AS user_id,
          count(*)::bigint AS gateway_rejected_count
        FROM public.inference_request_logs l
        JOIN public.api_keys k
          ON k.id = l.api_key_id
         AND k.organization_id = ${input.organizationId}::uuid
        WHERE l.organization_id = ${input.organizationId}::uuid
          AND l.http_status >= 400
          AND l.charge_id IS NULL
          AND l.started_at >= ${input.fromIso}::timestamptz
          AND l.started_at <= ${input.toIso}::timestamptz
          AND k.member_user_id IS NOT NULL
          AND (${filterUserId}::uuid IS NULL OR k.member_user_id = ${filterUserId}::uuid)
        GROUP BY k.member_user_id
      ),
      key_agg AS (
        SELECT member_user_id AS user_id, count(*) FILTER (WHERE enabled = true)::bigint AS key_count
        FROM public.api_keys
        WHERE organization_id = ${input.organizationId}::uuid
          AND member_user_id IS NOT NULL
          AND (${filterUserId}::uuid IS NULL OR member_user_id = ${filterUserId}::uuid)
        GROUP BY member_user_id
      )
      SELECT
        m.user_id,
        u.email AS user_email,
        u.name AS user_name,
        m.role,
        m.suspended,
        to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS joined_at,
        coalesce(ka.key_count, 0)::text AS api_key_count,
        coalesce(ua.request_count, 0)::text AS request_count,
        coalesce(ua.error_count, 0)::text AS error_count,
        coalesce(ra.gateway_rejected_count, 0)::text AS gateway_rejected_count,
        coalesce(ua.input_tokens, 0)::text AS input_tokens,
        coalesce(ua.output_tokens, 0)::text AS output_tokens,
        coalesce(ua.customer_cost_atoms, 0)::text AS customer_cost_atoms,
        coalesce(ua.refunded_atoms, 0)::text AS refunded_atoms,
        a.id AS allocation_id,
        a.allocated_atoms::text AS allocated_atoms,
        a.spent_atoms::text AS allocation_spent_atoms,
        to_char(a.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS allocation_expires_at
      FROM public.org_members m
      JOIN public.users u ON u.id = m.user_id
      LEFT JOIN usage_agg ua ON ua.user_id = m.user_id
      LEFT JOIN rejected_agg ra ON ra.user_id = m.user_id
      LEFT JOIN key_agg ka ON ka.user_id = m.user_id
      LEFT JOIN public.enterprise_member_allocations a
        ON a.organization_id = m.organization_id
        AND a.user_id = m.user_id
        AND a.revoked_at IS NULL
        AND (a.expires_at IS NULL OR a.expires_at > now())
      WHERE m.organization_id = ${input.organizationId}::uuid
        AND (${filterUserId}::uuid IS NULL OR m.user_id = ${filterUserId}::uuid)
      ORDER BY coalesce(ua.customer_cost_atoms, 0) DESC, m.created_at ASC
    `,
  ]);

  let totalRequests = 0n;
  let totalErrors = 0n;
  let totalGatewayRejected = 0n;
  let totalInput = 0n;
  let totalOutput = 0n;
  let totalCost = 0n;
  let totalRefunded = 0n;

  const items: OrgMemberUsageItem[] = rows.map((row) => {
    const reqs = BigInt(row.request_count);
    const errs = BigInt(row.error_count);
    const rejected = BigInt(row.gateway_rejected_count);
    const inp = BigInt(row.input_tokens);
    const out = BigInt(row.output_tokens);
    const cost = BigInt(row.customer_cost_atoms);
    const ref = BigInt(row.refunded_atoms);
    totalRequests += reqs;
    totalErrors += errs;
    totalGatewayRejected += rejected;
    totalInput += inp;
    totalOutput += out;
    totalCost += cost;
    totalRefunded += ref;

    let remainingStr: string | null = null;
    let overspentStr: string | null = null;
    if (row.allocated_atoms !== null && row.allocation_spent_atoms !== null) {
      const alloc = BigInt(row.allocated_atoms);
      const spent = BigInt(row.allocation_spent_atoms);
      remainingStr = (alloc > spent ? alloc - spent : 0n).toString();
      overspentStr = (spent > alloc ? spent - alloc : 0n).toString();
    }

    return {
      user_id: row.user_id,
      user_email: row.user_email,
      user_name: row.user_name,
      role: row.role,
      suspended: row.suspended,
      joined_at: row.joined_at,
      api_key_count: Number(row.api_key_count),
      request_count: row.request_count,
      error_count: row.error_count,
      gateway_rejected_count: row.gateway_rejected_count,
      input_tokens: row.input_tokens,
      output_tokens: row.output_tokens,
      customer_cost_atoms: row.customer_cost_atoms,
      refunded_atoms: row.refunded_atoms,
      net_cost_atoms: (cost - ref).toString(),
      allocation_id: row.allocation_id,
      allocated_atoms: row.allocated_atoms,
      allocation_spent_atoms: row.allocation_spent_atoms,
      allocation_remaining_atoms: remainingStr,
      allocation_overspent_atoms: overspentStr,
      allocation_expires_at: row.allocation_expires_at,
    };
  });

  const currency: SettlementCurrency =
    budgetSummary?.currency ?? currencyRow?.settlement_currency ?? "USD";

  return {
    from: input.fromIso,
    to: input.toIso,
    currency,
    ...(budgetSummary ? { budget_summary: budgetSummary } : {}),
    totals: {
      request_count: totalRequests.toString(),
      error_count: totalErrors.toString(),
      gateway_rejected_count: totalGatewayRejected.toString(),
      input_tokens: totalInput.toString(),
      output_tokens: totalOutput.toString(),
      customer_cost_atoms: totalCost.toString(),
      refunded_atoms: totalRefunded.toString(),
      net_cost_atoms: (totalCost - totalRefunded).toString(),
    },
    items,
  };
}
