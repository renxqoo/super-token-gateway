import {
  activateOrResetSubscription,
  cancelOrExpireSubscription,
  expireDueGrants,
  type QuotaGuard,
} from "@gateway/billing";
import {
  ensureUsageChargesPartitionRunway,
  getPartitionRunwayMonths,
  type PlanResetInterval,
} from "@gateway/db";
import type { SQL } from "bun";

export type BillingMaintenanceSummary = {
  readonly expiredGrantCount: number;
  readonly expiredGrantAtoms: bigint;
  readonly expiredSubscriptions: number;
  readonly resetSubscriptions: number;
  readonly ensuredMonths: readonly string[];
  readonly partitionRunwayMonths: number;
};

type ExpiredSubRow = {
  id: string;
  organization_id: string;
  period_end: string;
};

type DueResetSubRow = {
  id: string;
  organization_id: string;
  plan_id: string;
  allowance_atoms: string;
  period_start: string;
  period_end: string;
  next_allowance_reset_at: string;
  reset_interval: PlanResetInterval;
};

function computeNextResetAt(
  currentResetIso: string,
  periodEndIso: string,
  interval: PlanResetInterval,
  nowMs: number,
): string {
  const periodEndMs = Date.parse(periodEndIso);
  let cursor = new Date(Math.max(Date.parse(currentResetIso), nowMs));
  if (interval === "DAILY") {
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1),
    );
  } else {
    cursor = new Date(
      Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate()),
    );
  }
  const targetMs = Math.min(cursor.getTime(), periodEndMs);
  return new Date(targetMs).toISOString();
}

export async function runBillingMaintenance(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  options?: {
    readonly partitionRunwayMonths?: number | undefined;
    readonly nowMs?: number | undefined;
  },
): Promise<BillingMaintenanceSummary> {
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const targetRunway = options?.partitionRunwayMonths ?? 3;

  const grantResult = await expireDueGrants(db, quotaGuard, nowMs);

  const expiredSubRows = await db<ExpiredSubRow[]>`
    SELECT
      id,
      organization_id,
      to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS period_end
    FROM public.subscriptions
    WHERE status = 'ACTIVE'
      AND period_end <= ${nowIso}::timestamptz
    ORDER BY period_end ASC, id ASC
    LIMIT 100
  `;

  let expiredSubscriptions = 0;
  for (const row of expiredSubRows) {
    const res = await cancelOrExpireSubscription(db, quotaGuard, {
      organizationId: row.organization_id,
      subscriptionId: row.id,
      status: "EXPIRED",
      idempotencyKey: `worker:sub_expire:${row.id}:${row.period_end}`,
    });
    if (res.applied) expiredSubscriptions += 1;
  }

  const dueResetRows = await db<DueResetSubRow[]>`
    SELECT
      s.id,
      s.organization_id,
      s.plan_id,
      s.allowance_atoms::text,
      to_char(s.period_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS period_start,
      to_char(s.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS period_end,
      to_char(s.next_allowance_reset_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next_allowance_reset_at,
      p.reset_interval
    FROM public.subscriptions s
    JOIN public.plans p ON p.id = s.plan_id
    WHERE s.status = 'ACTIVE'
      AND s.period_end > ${nowIso}::timestamptz
      AND s.next_allowance_reset_at <= ${nowIso}::timestamptz
    ORDER BY s.next_allowance_reset_at ASC, s.id ASC
    LIMIT 100
  `;

  let resetSubscriptions = 0;
  for (const row of dueResetRows) {
    const nextResetAt = computeNextResetAt(
      row.next_allowance_reset_at,
      row.period_end,
      row.reset_interval,
      nowMs,
    );
    const res = await activateOrResetSubscription(db, quotaGuard, {
      organizationId: row.organization_id,
      planId: row.plan_id,
      allowanceAtoms: BigInt(row.allowance_atoms),
      periodStart: row.period_start,
      periodEnd: row.period_end,
      nextAllowanceResetAt: nextResetAt,
      idempotencyKey: `worker:sub_reset:${row.id}:${row.next_allowance_reset_at}`,
      mode: "RESET",
    });
    if (res.applied) resetSubscriptions += 1;
  }

  const ensuredMonths = await ensureUsageChargesPartitionRunway(db, targetRunway);
  const partitionRunwayMonths = await getPartitionRunwayMonths(db);

  return {
    expiredGrantCount: grantResult.expiredGrantCount,
    expiredGrantAtoms: grantResult.expiredAtomsTotal,
    expiredSubscriptions,
    resetSubscriptions,
    ensuredMonths,
    partitionRunwayMonths,
  };
}
