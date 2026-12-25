import { fastUuidV7, type WalletTransactionGrantBreakdownItem } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalancesInTx } from "./hydration.ts";
import * as B from "./types.ts";
import { lockWalletsAsc, refundUsageChargeInTx } from "./wallet-mutations.ts";

export type CalibrateAsyncTaskChargeInput = {
  readonly taskId: string;
  readonly actualCustomerCostAtoms: bigint;
  readonly actualSupplierCostAtoms?: bigint | undefined;
  readonly actualSupplierCostUsdAtoms?: bigint | undefined;
  readonly reason?: string | undefined;
};

export type CalibrateAsyncTaskChargeResult = {
  readonly status: "SKIPPED" | "ALREADY_CALIBRATED" | "EXACT" | "REFUNDED" | "SURCHARGED";
  readonly initialAtoms: bigint;
  readonly actualAtoms: bigint;
  readonly deltaAtoms: bigint;
  readonly transactionId: string | null;
  readonly adjustmentChargeId: string | null;
};

type TaskProbeRow = {
  organization_id: string;
  charge_id: string | null;
  charge_created_at: string | null;
};

type LockedTaskRow = {
  id: string;
  organization_id: string;
  api_key_id: string | null;
  charge_id: string | null;
  status: string;
  result_json: Record<string, unknown> | string | null;
};

type OriginalChargeRow = {
  id: string;
  organization_id: string;
  api_key_id: string | null;
  member_user_id: string | null;
  model_id: string;
  channel_id: string | null;
  channel_key_id: string | null;
  operation: string;
  customer_currency: SettlementCurrency;
  customer_cost_atoms: string;
  supplier_currency: string;
  supplier_cost_atoms: string;
  supplier_cost_usd_atoms: string;
  fx_rate_snapshot: string | null;
  created_at_iso: string;
};

type BucketRow = { id: string; remaining_atoms: string };

type KeyWindowRow = {
  spend_limit_window: string | null;
};

type KeySpendRow = {
  api_key_id: string;
  window_key: string;
  currency: SettlementCurrency;
  spent_atoms: string;
  spend_version: string;
};

type MemberAllocRow = {
  organization_id: string;
  user_id: string;
  currency: SettlementCurrency;
  allocated_atoms: string;
  spent_atoms: string;
  allocation_version: string;
  expires_at_ms: string;
};

function parseResultJson(raw: Record<string, unknown> | string | null): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

export async function calibrateAsyncTaskCharge(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: CalibrateAsyncTaskChargeInput,
): Promise<CalibrateAsyncTaskChargeResult> {
  if (input.actualCustomerCostAtoms < 0n) {
    throw new B.BillingError("INVALID_CHARGE", "Negative calibrated charge amount", 400);
  }
  const [probe] = await db<TaskProbeRow[]>`
    SELECT
      t.organization_id,
      t.charge_id,
      to_char(uc.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS charge_created_at
    FROM public.async_tasks t
    LEFT JOIN public.usage_charges uc
      ON uc.id = t.charge_id AND uc.organization_id = t.organization_id
    WHERE t.id = ${input.taskId}::uuid
    LIMIT 1
  `;
  if (!probe) {
    return {
      status: "SKIPPED",
      initialAtoms: 0n,
      actualAtoms: input.actualCustomerCostAtoms,
      deltaAtoms: 0n,
      transactionId: null,
      adjustmentChargeId: null,
    };
  }
  const committed = await db.begin("isolation level read committed", async (tx) => {
    const lockedWallets = await lockWalletsAsc(tx, [probe.organization_id]);
    const w = lockedWallets.get(probe.organization_id)!;

    const [task] = await tx<LockedTaskRow[]>`
      SELECT id, organization_id, api_key_id, charge_id, status, result_json
      FROM public.async_tasks
      WHERE id = ${input.taskId}::uuid
      FOR UPDATE
    `;
    if (
      !task ||
      task.organization_id !== probe.organization_id ||
      task.status !== "SUCCEEDED" ||
      !task.charge_id
    ) {
      return {
        result: {
          status: "SKIPPED" as const,
          initialAtoms: 0n,
          actualAtoms: input.actualCustomerCostAtoms,
          deltaAtoms: 0n,
          transactionId: null,
          adjustmentChargeId: null,
        },
        orgSnap: null,
        keySnap: null,
        memberSnap: null,
      };
    }

    const resultObj = parseResultJson(task.result_json);
    const existingCal = resultObj.billing_calibration as Record<string, unknown> | undefined;
    if (existingCal && typeof existingCal === "object") {
      return {
        result: {
          status: "ALREADY_CALIBRATED" as const,
          initialAtoms: BigInt(String(existingCal.initial_atoms ?? "0")),
          actualAtoms: BigInt(String(existingCal.actual_atoms ?? "0")),
          deltaAtoms: BigInt(String(existingCal.delta_atoms ?? "0")),
          transactionId:
            typeof existingCal.calibration_tx_id === "string"
              ? existingCal.calibration_tx_id
              : null,
          adjustmentChargeId:
            typeof existingCal.calibration_charge_id === "string"
              ? existingCal.calibration_charge_id
              : null,
        },
        orgSnap: null,
        keySnap: null,
        memberSnap: null,
      };
    }

    const probeChargeCreatedAt =
      probe.charge_id === task.charge_id && probe.charge_created_at
        ? probe.charge_created_at
        : null;
    const [orig] = probeChargeCreatedAt
      ? await tx<OriginalChargeRow[]>`
          SELECT
            id, organization_id, api_key_id, member_user_id, model_id, channel_id, channel_key_id,
            operation, customer_currency, customer_cost_atoms::text, supplier_currency,
            supplier_cost_atoms::text, supplier_cost_usd_atoms::text, fx_rate_snapshot::text,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
          FROM public.usage_charges
          WHERE id = ${task.charge_id}::uuid
            AND organization_id = ${w.organizationId}::uuid
            AND created_at = ${probeChargeCreatedAt}::timestamptz
          FOR UPDATE
        `
      : await tx<OriginalChargeRow[]>`
          SELECT
            id, organization_id, api_key_id, member_user_id, model_id, channel_id, channel_key_id,
            operation, customer_currency, customer_cost_atoms::text, supplier_currency,
            supplier_cost_atoms::text, supplier_cost_usd_atoms::text, fx_rate_snapshot::text,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso
          FROM public.usage_charges
          WHERE id = ${task.charge_id}::uuid
            AND organization_id = ${w.organizationId}::uuid
          FOR UPDATE
        `;
    if (!orig) {
      return {
        result: {
          status: "SKIPPED" as const,
          initialAtoms: 0n,
          actualAtoms: input.actualCustomerCostAtoms,
          deltaAtoms: 0n,
          transactionId: null,
          adjustmentChargeId: null,
        },
        orgSnap: null,
        keySnap: null,
        memberSnap: null,
      };
    }

    const initialAtoms = B.toBigInt(orig.customer_cost_atoms, "customer_cost_atoms");
    const actualAtoms = input.actualCustomerCostAtoms;
    const calibratedAt = new Date().toISOString();

    if (actualAtoms === initialAtoms) {
      const nextResult = {
        ...resultObj,
        billing_calibration: {
          status: "EXACT",
          initial_atoms: initialAtoms.toString(),
          actual_atoms: actualAtoms.toString(),
          delta_atoms: "0",
          calibrated_at: calibratedAt,
        },
      };
      await tx`
        UPDATE public.async_tasks
        SET result_json = ${tx.json(nextResult)}, updated_at = now()
        WHERE id = ${task.id}::uuid
      `;
      return {
        result: {
          status: "EXACT" as const,
          initialAtoms,
          actualAtoms,
          deltaAtoms: 0n,
          transactionId: null,
          adjustmentChargeId: null,
        },
        orgSnap: null,
        keySnap: null,
        memberSnap: null,
      };
    }

    if (actualAtoms < initialAtoms) {
      const refundDiff = initialAtoms - actualAtoms;
      const chargeCreatedAt = orig.created_at_iso || probeChargeCreatedAt || undefined;
      const refundRes = await refundUsageChargeInTx(tx, w, {
        chargeId: orig.id,
        ...(chargeCreatedAt ? { chargeCreatedAt } : {}),
        amountAtoms: refundDiff,
        idempotencyKey: `async_calibrate_refund:${task.id}`,
        reason: input.reason ?? "Async task final usage calibration refund",
      });
      const nextResult = {
        ...resultObj,
        billing_calibration: {
          status: "REFUNDED",
          initial_atoms: initialAtoms.toString(),
          actual_atoms: actualAtoms.toString(),
          delta_atoms: (-refundDiff).toString(),
          calibration_tx_id: refundRes.transactionId,
          calibrated_at: calibratedAt,
        },
      };
      await tx`
        UPDATE public.async_tasks
        SET result_json = ${tx.json(nextResult)}, updated_at = now()
        WHERE id = ${task.id}::uuid
      `;
      const [orgSnap] = await readOrgBalancesInTx(tx, [task.organization_id]);
      return {
        result: {
          status: "REFUNDED" as const,
          initialAtoms,
          actualAtoms,
          deltaAtoms: -refundDiff,
          transactionId: refundRes.transactionId,
          adjustmentChargeId: null,
        },
        orgSnap: orgSnap ?? null,
        keySnap: refundRes.keySpendSnapshot,
        memberSnap: refundRes.memberAllocationSnapshot,
      };
    }

    const delta = actualAtoms - initialAtoms;
    const [sub] = await tx<BucketRow[]>`
      SELECT id, remaining_atoms::text
      FROM public.subscriptions
      WHERE organization_id = ${task.organization_id}::uuid
        AND status = 'ACTIVE'
        AND period_end > now()
      ORDER BY id ASC
      LIMIT 1
      FOR UPDATE
    `;
    const grants = await tx<BucketRow[]>`
      SELECT id, remaining_atoms::text
      FROM public.wallet_grants
      WHERE organization_id = ${task.organization_id}::uuid
        AND remaining_atoms > 0
        AND (expires_at IS NULL OR expires_at > now())
      ORDER BY expires_at ASC NULLS LAST, id ASC
      FOR UPDATE
    `;

    let rem = delta;
    let subDed = 0n;
    let subId: string | null = null;
    if (rem > 0n && sub) {
      const subRem = B.toBigInt(sub.remaining_atoms, "sub_rem");
      if (subRem > 0n) {
        subDed = B.minBig(rem, subRem);
        rem -= subDed;
        subId = sub.id;
        await tx`
          UPDATE public.subscriptions
          SET remaining_atoms = ${(subRem - subDed).toString()}::bigint, updated_at = now()
          WHERE id = ${sub.id}::uuid
        `;
      }
    }

    let grantDed = 0n;
    const grantBreakdown: WalletTransactionGrantBreakdownItem[] = [];
    for (const g of grants) {
      if (rem === 0n) break;
      const gRem = B.toBigInt(g.remaining_atoms, "grant_rem");
      const take = B.minBig(rem, gRem);
      if (take <= 0n) continue;
      rem -= take;
      grantDed += take;
      grantBreakdown.push({ grant_id: g.id, delta_atoms: (-take).toString() });
      await tx`
        UPDATE public.wallet_grants
        SET remaining_atoms = ${(gRem - take).toString()}::bigint
        WHERE id = ${g.id}::uuid
      `;
    }

    const cashDed = rem;
    w.cashAtoms -= cashDed;
    w.balanceVersion += 1n;
    await tx`
      UPDATE public.wallets
      SET cash_atoms = ${w.cashAtoms.toString()}::bigint,
          balance_version = ${w.balanceVersion.toString()}::bigint,
          updated_at = now()
      WHERE organization_id = ${task.organization_id}::uuid
    `;

    const origSup = B.toBigInt(orig.supplier_cost_atoms, "sup");
    const origSupUsd = B.toBigInt(orig.supplier_cost_usd_atoms, "sup_usd");
    const deltaSup =
      input.actualSupplierCostAtoms !== undefined && input.actualSupplierCostAtoms > origSup
        ? input.actualSupplierCostAtoms - origSup
        : 0n;
    const deltaSupUsd =
      input.actualSupplierCostUsdAtoms !== undefined &&
      input.actualSupplierCostUsdAtoms > origSupUsd
        ? input.actualSupplierCostUsdAtoms - origSupUsd
        : 0n;

    const adjChargeId = fastUuidV7();
    const adjRequestId = fastUuidV7();
    await tx`
      INSERT INTO public.usage_charges (
        id, request_id, created_at, organization_id, api_key_id, member_user_id,
        model_id, channel_id, channel_key_id, operation, status,
        customer_currency, customer_cost_atoms, sub_deducted_atoms, grant_deducted_atoms,
        cash_deducted_atoms, supplier_currency, supplier_cost_atoms, supplier_cost_usd_atoms,
        subsidy_atoms, fx_rate_snapshot, pricing_snapshot, latency_ms
      ) VALUES (
        ${adjChargeId}::uuid,
        ${adjRequestId}::uuid,
        now(),
        ${orig.organization_id}::uuid,
        ${orig.api_key_id}::uuid,
        ${orig.member_user_id}::uuid,
        ${orig.model_id}::uuid,
        ${orig.channel_id}::uuid,
        ${orig.channel_key_id}::uuid,
        ${orig.operation},
        'SETTLED',
        ${orig.customer_currency},
        ${delta.toString()}::bigint,
        ${subDed.toString()}::bigint,
        ${grantDed.toString()}::bigint,
        ${cashDed.toString()}::bigint,
        ${orig.supplier_currency},
        ${deltaSup.toString()}::bigint,
        ${deltaSupUsd.toString()}::bigint,
        0,
        ${orig.fx_rate_snapshot},
        ${tx.json({ calibrated_from_task_id: task.id })},
        0
      )
    `;

    const txId = fastUuidV7();
    await tx`
      INSERT INTO public.wallet_transactions (
        id, organization_id, idempotency_key, kind, currency,
        sub_delta_atoms, grant_delta_atoms, cash_delta_atoms,
        grant_breakdown, subscription_id, reference_type, reference_id,
        batch_count, batch_request_ids, balance_version
      ) VALUES (
        ${txId}::uuid,
        ${orig.organization_id}::uuid,
        ${`async_calibrate_charge:${task.id}`},
        'USAGE_BATCH',
        ${w.currency},
        ${(-subDed).toString()}::bigint,
        ${(-grantDed).toString()}::bigint,
        ${(-cashDed).toString()}::bigint,
        ${tx.json(grantBreakdown)},
        ${subId}::uuid,
        'async_task_calibration',
        ${task.id},
        1,
        ${tx.array([adjRequestId], "TEXT")},
        ${w.balanceVersion.toString()}::bigint
      )
    `;

    let keySnap: B.HydratedKeySpend | null = null;
    if (orig.api_key_id) {
      const [keyInfo] = await tx<KeyWindowRow[]>`
        SELECT spend_limit_window FROM public.api_keys WHERE id = ${orig.api_key_id}::uuid
      `;
      if (keyInfo?.spend_limit_window) {
        const wk = B.computeSpendWindowKey(
          keyInfo.spend_limit_window as "DAILY" | "MONTHLY" | "LIFETIME",
          Date.now(),
        );
        const [kRow] = await tx<KeySpendRow[]>`
          INSERT INTO public.api_key_spend_buckets (api_key_id, window_key, currency, spent_atoms, spend_version)
          VALUES (${orig.api_key_id}::uuid, ${wk}, ${orig.customer_currency}, ${delta.toString()}::bigint, 1)
          ON CONFLICT (api_key_id, window_key) DO UPDATE
            SET spent_atoms = public.api_key_spend_buckets.spent_atoms + EXCLUDED.spent_atoms,
                spend_version = public.api_key_spend_buckets.spend_version + 1,
                updated_at = now()
          RETURNING api_key_id, window_key, currency, spent_atoms::text, spend_version::text
        `;
        if (kRow) {
          keySnap = {
            apiKeyId: kRow.api_key_id,
            windowKey: kRow.window_key,
            currency: kRow.currency,
            spentAtoms: B.toBigInt(kRow.spent_atoms, "spent"),
            spendVersion: B.toBigInt(kRow.spend_version, "ver"),
          };
        }
      }
    }

    let memberSnap: B.HydratedMemberAllocation | null = null;
    if (orig.member_user_id) {
      const [mRow] = await tx<MemberAllocRow[]>`
        UPDATE public.enterprise_member_allocations
        SET spent_atoms = spent_atoms + ${delta.toString()}::bigint,
            allocation_version = allocation_version + 1
        WHERE organization_id = ${orig.organization_id}::uuid
          AND user_id = ${orig.member_user_id}::uuid
          AND revoked_at IS NULL
        RETURNING
          organization_id, user_id, currency, allocated_atoms::text, spent_atoms::text,
          allocation_version::text,
          CASE WHEN expires_at IS NULL THEN '0'
               ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
          END AS expires_at_ms
      `;
      if (mRow) {
        memberSnap = {
          organizationId: mRow.organization_id,
          userId: mRow.user_id,
          currency: mRow.currency,
          allocatedAtoms: B.toBigInt(mRow.allocated_atoms, "al"),
          spentAtoms: B.toBigInt(mRow.spent_atoms, "sp"),
          allocationVersion: B.toBigInt(mRow.allocation_version, "av"),
          expiresAtMs: B.toNum(mRow.expires_at_ms, "exp"),
          revoked: false,
        };
      }
    }

    const nextResult = {
      ...resultObj,
      billing_calibration: {
        status: "SURCHARGED",
        initial_atoms: initialAtoms.toString(),
        actual_atoms: actualAtoms.toString(),
        delta_atoms: delta.toString(),
        calibration_tx_id: txId,
        calibration_charge_id: adjChargeId,
        calibrated_at: calibratedAt,
      },
    };
    await tx`
      UPDATE public.async_tasks
      SET result_json = ${tx.json(nextResult)}, updated_at = now()
      WHERE id = ${task.id}::uuid
    `;
    const [orgSnap] = await readOrgBalancesInTx(tx, [task.organization_id]);
    return {
      result: {
        status: "SURCHARGED" as const,
        initialAtoms,
        actualAtoms,
        deltaAtoms: delta,
        transactionId: txId,
        adjustmentChargeId: adjChargeId,
      },
      orgSnap: orgSnap ?? null,
      keySnap,
      memberSnap,
    };
  });

  if (quotaGuard) {
    if (committed.orgSnap) {
      await quotaGuard.syncBalance(committed.orgSnap).catch(() => undefined);
    }
    if (committed.keySnap) {
      await quotaGuard.hydrateKey(committed.keySnap).catch(() => undefined);
    }
    if (committed.memberSnap) {
      await quotaGuard.syncMemberAllocation(committed.memberSnap).catch(() => undefined);
    }
  }
  return committed.result;
}
