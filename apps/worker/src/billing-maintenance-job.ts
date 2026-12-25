import {
  activateOrResetSubscription,
  cancelOrExpireSubscription,
  expireDueGrants,
  type QuotaGuard,
} from "@gateway/billing";
import {
  dropExpiredInferenceRequestLogPartitions,
  ensureInferenceRequestLogPartitions,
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
  readonly ensuredRequestLogMonths: readonly string[];
  readonly droppedRequestLogPartitions: readonly string[];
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

const DAY_MS = 86_400_000;

function addUtcMonthsClamped(base: Date, months: number): number {
  const totalMonths = base.getUTCFullYear() * 12 + base.getUTCMonth() + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = totalMonths - targetYear * 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(base.getUTCDate(), lastDayOfTargetMonth);
  return Date.UTC(
    targetYear,
    targetMonth,
    clampedDay,
    base.getUTCHours(),
    base.getUTCMinutes(),
    base.getUTCSeconds(),
    base.getUTCMilliseconds(),
  );
}

export function computeNextResetAt(
  currentResetIso: string,
  periodEndIso: string,
  interval: PlanResetInterval,
  nowMs: number,
): string {
  const periodEndMs = Date.parse(periodEndIso);
  const parsedAnchorMs = Date.parse(currentResetIso);
  const anchorMs = Number.isFinite(parsedAnchorMs) ? parsedAnchorMs : nowMs;
  let nextMs: number;
  if (interval === "DAILY") {
    const steps = anchorMs <= nowMs ? Math.floor((nowMs - anchorMs) / DAY_MS) + 1 : 1;
    nextMs = anchorMs + steps * DAY_MS;
  } else {
    const base = new Date(anchorMs);
    const nowDate = new Date(nowMs);
    let months =
      anchorMs <= nowMs
        ? Math.max(
            1,
            (nowDate.getUTCFullYear() - base.getUTCFullYear()) * 12 +
              (nowDate.getUTCMonth() - base.getUTCMonth()),
          )
        : 1;
    nextMs = addUtcMonthsClamped(base, months);
    while (nextMs <= nowMs) {
      months += 1;
      nextMs = addUtcMonthsClamped(base, months);
    }
  }
  const targetMs = Math.min(nextMs, periodEndMs);
  return new Date(targetMs).toISOString();
}

export async function runBillingMaintenance(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  options?: {
    readonly partitionRunwayMonths?: number | undefined;
    readonly requestLogRetentionDays?: number | undefined;
    readonly nowMs?: number | undefined;
  },
): Promise<BillingMaintenanceSummary> {
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const targetRunway = options?.partitionRunwayMonths ?? 3;
  const requestLogRetentionDays = options?.requestLogRetentionDays ?? 30;

  const grantResult = await expireDueGrants(db, quotaGuard, nowMs);

  let expiredSubscriptions = 0;
  for (let iter = 0; iter < 50; iter++) {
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
    if (expiredSubRows.length === 0) break;
    let iterApplied = 0;
    for (const row of expiredSubRows) {
      const res = await cancelOrExpireSubscription(db, quotaGuard, {
        organizationId: row.organization_id,
        subscriptionId: row.id,
        status: "EXPIRED",
        idempotencyKey: `worker:sub_expire:${row.id}:${row.period_end}`,
      });
      if (res.applied) {
        expiredSubscriptions += 1;
        iterApplied += 1;
      }
    }
    if (expiredSubRows.length < 100 || iterApplied === 0) break;
  }

  let resetSubscriptions = 0;
  for (let iter = 0; iter < 50; iter++) {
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
    if (dueResetRows.length === 0) break;
    let iterApplied = 0;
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
        expectedSubscriptionId: row.id,
        expectedResetAt: row.next_allowance_reset_at,
      });
      if (res.applied) {
        resetSubscriptions += 1;
        iterApplied += 1;
      }
    }
    if (dueResetRows.length < 100 || iterApplied === 0) break;
  }

  const ensuredMonths = await ensureUsageChargesPartitionRunway(db, targetRunway);
  const ensuredRequestLogMonths = await ensureInferenceRequestLogPartitions(db, targetRunway);
  const partitionRunwayMonths = await getPartitionRunwayMonths(db);
  const droppedRequestLogPartitions = await dropExpiredInferenceRequestLogPartitions(
    db,
    requestLogRetentionDays,
  );

  return {
    expiredGrantCount: grantResult.expiredGrantCount,
    expiredGrantAtoms: grantResult.expiredAtomsTotal,
    expiredSubscriptions,
    resetSubscriptions,
    ensuredMonths,
    partitionRunwayMonths,
    ensuredRequestLogMonths,
    droppedRequestLogPartitions,
  };
}
