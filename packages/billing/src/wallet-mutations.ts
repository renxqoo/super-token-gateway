import { type ApiKeySpendWindow, NIL_UUID, type SubscriptionStatus } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { readOrgBalanceInTx, readOrgBalancesInTx } from "./hydration.ts";
import {
  BillingError,
  type ActivateOrResetSubscriptionInput,
  type AdminAdjustWalletInput,
  type CancelOrExpireSubscriptionInput,
  type CreditTopupInput,
  type GrantCreditInput,
  type HydratedKeySpend,
  type HydratedMemberAllocation,
  type HydratedOrgBalance,
  type QuotaGuard,
  type RefundUsageChargeInput,
  type SwitchOrganizationCurrencyInput,
  type SwitchOrganizationCurrencyResult,
  assertLuaSafeAtoms,
  assertNonNegAtoms,
  computeSpendWindowKey,
  extractPgCode,
  minBig,
  sha256Hex,
  toBigInt,
  toNum,
} from "./types.ts";
import {
  type LockedWallet,
  applyWalletDeltaInTx,
  assertPositiveAtoms,
  createWalletGrantInTx,
  failBilling,
  firstGrantId,
  lockWalletsAsc,
  readNonUsageIdempotency,
  runOrgMutation,
  singleGrantBreakdown,
  syncBalanceSnapshots,
  writeAdminAuditLog,
} from "./wallet-tx-primitives.ts";

export { lockWalletsAsc, type LockedWallet };

type UsageChargeRow = {
  id: string;
  organization_id: string;
  api_key_id: string | null;
  model_id: string;
  channel_id: string | null;
  member_user_id: string | null;
  customer_currency: SettlementCurrency;
  customer_cost_atoms: string;
  cash_deducted_atoms: string;
  refunded_atoms: string;
  day: string;
  created_at_iso: string;
};

type MemberAllocationSyncRow = {
  organization_id: string;
  user_id: string;
  currency: SettlementCurrency;
  allocated_atoms: string;
  spent_atoms: string;
  allocation_version: string;
  expires_at_ms: string;
};

type ApiKeySpendMetaRow = {
  spend_limit_window: ApiKeySpendWindow | null;
  spend_limit_atoms: string | null;
};

type KeySpendSyncRow = {
  api_key_id: string;
  window_key: string;
  currency: SettlementCurrency;
  spent_atoms: string;
  spend_version: string;
};

type ActiveSubscriptionRow = {
  id: string;
  plan_id: string;
  allowance_atoms: string;
  remaining_atoms: string;
};

type CancelSubscriptionRow = {
  id: string;
  status: SubscriptionStatus;
  remaining_atoms: string;
};

type DueGrantRow = {
  id: string;
  organization_id: string;
  remaining_atoms: string;
};

export function creditTopup(db: SQL, quotaGuard: QuotaGuard | null, input: CreditTopupInput) {
  const bonusAtoms = input.bonusAtoms ?? 0n;
  assertPositiveAtoms(input.cashAtoms, "cashAtoms");
  assertNonNegAtoms(bonusAtoms, "bonusAtoms");
  return runOrgMutation(db, quotaGuard, input, async (tx, wallet, existingTx) => {
    if (existingTx) {
      return { transactionId: existingTx.id, bonusGrantId: firstGrantId(existingTx) };
    }
    const bonusGrantId =
      bonusAtoms > 0n
        ? await createWalletGrantInTx(
            tx,
            wallet,
            "TOPUP_BONUS",
            bonusAtoms,
            input.bonusExpiresAt,
            input.referenceId,
          )
        : null;
    const reference: readonly [string, string | null] = [
      input.referenceType ?? "topup",
      input.referenceId ?? null,
    ];
    const grantBreakdown = bonusGrantId ? singleGrantBreakdown(bonusGrantId, bonusAtoms) : [];
    const transactionId = await applyWalletDeltaInTx(
      tx,
      wallet,
      input.idempotencyKey,
      "TOPUP",
      [0n, bonusAtoms, input.cashAtoms],
      { grantBreakdown, reference },
    );
    return { transactionId, bonusGrantId };
  });
}

export async function grantCreditInTx(tx: SQL, input: GrantCreditInput) {
  assertPositiveAtoms(input.amountAtoms, "amountAtoms");
  const kind =
    input.txKind ??
    (input.source === "REDEEM_CODE"
      ? "REDEEM"
      : input.source === "REFERRAL_REWARD"
        ? "REFERRAL_REWARD"
        : "GRANT_CREDIT");
  const wallet = (await lockWalletsAsc(tx, [input.organizationId])).get(input.organizationId)!;
  const existingTx = await readNonUsageIdempotency(tx, input.organizationId, input.idempotencyKey);
  const grantId = existingTx
    ? firstGrantId(existingTx)
    : await createWalletGrantInTx(
        tx,
        wallet,
        input.source,
        input.amountAtoms,
        input.expiresAt,
        input.referenceId,
      );
  const transactionId = existingTx
    ? existingTx.id
    : await applyWalletDeltaInTx(
        tx,
        wallet,
        input.idempotencyKey,
        kind,
        [0n, input.amountAtoms, 0n],
        {
          grantBreakdown: singleGrantBreakdown(grantId!, input.amountAtoms),
          reference: [input.referenceType ?? input.source.toLowerCase(), input.referenceId ?? null],
        },
      );
  const snapshot = await readOrgBalanceInTx(tx, input.organizationId);
  return {
    result: { transactionId, grantId, applied: !existingTx, snapshot },
    syncSnapshot: snapshot,
  };
}

export async function grantCredit(db: SQL, quotaGuard: QuotaGuard | null, input: GrantCreditInput) {
  assertPositiveAtoms(input.amountAtoms, "amountAtoms");
  const out = await db.begin("isolation level read committed", (tx) => grantCreditInTx(tx, input));
  await syncBalanceSnapshots(quotaGuard, [out.syncSnapshot]);
  return out.result;
}

export async function switchOrganizationCurrencyInTx(
  tx: SQL,
  input: SwitchOrganizationCurrencyInput,
) {
  const newCurrency = input.newCurrency.trim().toUpperCase();
  if (!newCurrency) failBilling("INVALID_ARGUMENT", "newCurrency is required", 400);
  const wallet = (await lockWalletsAsc(tx, [input.organizationId])).get(input.organizationId)!;
  const [currencyRow]: { code: SettlementCurrency; settlement_enabled: boolean }[] =
    await tx`SELECT code, settlement_enabled FROM public.currencies WHERE code = ${newCurrency}`;
  if (!currencyRow) failBilling("UNSUPPORTED_CURRENCY", `Currency not found: ${newCurrency}`, 400);
  if (!currencyRow.settlement_enabled) {
    failBilling("CURRENCY_DISABLED", `Currency is not enabled for settlement: ${newCurrency}`, 400);
  }
  const changed = wallet.currency !== currencyRow.code;
  if (changed) {
    try {
      await tx`UPDATE public.organizations SET settlement_currency = ${currencyRow.code} WHERE id = ${input.organizationId}::uuid`;
    } catch (error) {
      if (extractPgCode(error) === "23514") {
        throw new BillingError(
          "CURRENCY_LOCKED",
          "Organization settlement currency is locked after financial activity",
          409,
          { cause: error },
        );
      }
      throw error;
    }
  }
  const snapshot = await readOrgBalanceInTx(tx, input.organizationId);
  const result: SwitchOrganizationCurrencyResult = {
    organizationId: input.organizationId,
    previousCurrency: wallet.currency,
    newCurrency: currencyRow.code,
    changed,
    snapshot,
  };
  return { result, syncSnapshot: snapshot };
}

export async function switchOrganizationCurrency(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: SwitchOrganizationCurrencyInput,
): Promise<SwitchOrganizationCurrencyResult> {
  if (!input.newCurrency.trim()) failBilling("INVALID_ARGUMENT", "newCurrency is required", 400);
  const out = await db.begin("isolation level read committed", (tx) =>
    switchOrganizationCurrencyInTx(tx, input),
  );
  if (quotaGuard) await quotaGuard.syncBalance(out.syncSnapshot);
  if (quotaGuard && out.result.changed) await quotaGuard.publishConfigEpoch();
  return out.result;
}

export async function expireDueGrants(db: SQL, quotaGuard: QuotaGuard | null, nowMs = Date.now()) {
  const cutoffIso = new Date(nowMs).toISOString();
  const orgRows: { organization_id: string }[] =
    await db`SELECT DISTINCT organization_id FROM public.wallet_grants WHERE remaining_atoms > 0 AND expires_at IS NOT NULL AND expires_at <= ${cutoffIso}::timestamptz ORDER BY organization_id ASC`;
  let expiredGrantCount = 0;
  let orgsAffected = 0;
  let expiredAtomsTotal = 0n;
  for (let offset = 0; offset < orgRows.length; offset += 64) {
    const batchOrgIds = orgRows.slice(offset, offset + 64).map((row) => row.organization_id);
    const snapshots = await db.begin("isolation level read committed", async (tx) => {
      const wallets = await lockWalletsAsc(tx, batchOrgIds);
      const dueGrants: DueGrantRow[] =
        await tx`SELECT id, organization_id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ANY(${tx.array(batchOrgIds, "UUID")}) AND remaining_atoms > 0 AND expires_at IS NOT NULL AND expires_at <= ${cutoffIso}::timestamptz ORDER BY organization_id ASC, id ASC FOR UPDATE`;
      if (dueGrants.length === 0) return [] as HydratedOrgBalance[];
      const dueGrantIds = dueGrants.map((grant) => grant.id);
      await tx`UPDATE public.wallet_grants SET remaining_atoms = 0, expired_at = ${cutoffIso}::timestamptz WHERE id = ANY(${tx.array(dueGrantIds, "UUID")})`;
      const grantsByOrg = new Map<string, { id: string; remainingAtoms: bigint }[]>();
      for (const grant of dueGrants) {
        const list = grantsByOrg.get(grant.organization_id) ?? [];
        list.push({
          id: grant.id,
          remainingAtoms: toBigInt(grant.remaining_atoms, "remaining_atoms"),
        });
        grantsByOrg.set(grant.organization_id, list);
      }
      for (const [orgId, orgGrants] of grantsByOrg) {
        const expiredAtoms = orgGrants.reduce((sum, grant) => sum + grant.remainingAtoms, 0n);
        const grantBreakdown = orgGrants.map((grant) => ({
          grant_id: grant.id,
          delta_atoms: `${-grant.remainingAtoms}`,
        }));
        const idempotencyKey = `grant_expire:${orgId}:${sha256Hex(orgGrants.map((grant) => grant.id).join(","))}`;
        await applyWalletDeltaInTx(
          tx,
          wallets.get(orgId)!,
          idempotencyKey,
          "GRANT_EXPIRE",
          [0n, -expiredAtoms, 0n],
          { grantBreakdown, reference: ["grant_expire", orgGrants[0]!.id] },
        );
        expiredGrantCount += orgGrants.length;
        expiredAtomsTotal += expiredAtoms;
        orgsAffected += 1;
      }
      return readOrgBalancesInTx(tx, [...grantsByOrg.keys()], nowMs);
    });
    await syncBalanceSnapshots(quotaGuard, snapshots);
  }
  return { expiredGrantCount, expiredAtomsTotal, orgsAffected };
}

export function activateOrResetSubscription(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: ActivateOrResetSubscriptionInput,
) {
  const isGuardedReset =
    input.mode === "RESET" && Boolean(input.expectedSubscriptionId || input.expectedResetAt);
  if (!isGuardedReset) assertPositiveAtoms(input.allowanceAtoms, "allowanceAtoms");
  return runOrgMutation(db, quotaGuard, input, async (tx, wallet, existingTx) => {
    if (existingTx) {
      return {
        subscriptionId: existingTx.subscription_id ?? "",
        transactionId: existingTx.id,
        expiredAtoms: 0n,
      };
    }
    const validatePlan = async () => {
      const [plan]: { currency: SettlementCurrency }[] =
        await tx`SELECT currency FROM public.plans WHERE id = ${input.planId}::uuid`;
      if (!plan) failBilling("PLAN_NOT_FOUND", "Plan not found", 404);
      if (plan.currency !== wallet.currency) {
        failBilling("CURRENCY_MISMATCH", "Plan currency mismatch");
      }
    };
    const expectedSubId = input.expectedSubscriptionId ?? null;
    const expectedResetAt = input.expectedResetAt ?? null;
    const [activeSub]: ActiveSubscriptionRow[] =
      input.mode === "RESET"
        ? await tx`SELECT id, plan_id, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${wallet.organizationId}::uuid AND status = 'ACTIVE' AND period_end > now() AND (${expectedSubId}::uuid IS NULL OR id = ${expectedSubId}::uuid) AND (${expectedResetAt}::timestamptz IS NULL OR next_allowance_reset_at = ${expectedResetAt}::timestamptz) FOR UPDATE`
        : await tx`SELECT id, plan_id, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${wallet.organizationId}::uuid AND status = 'ACTIVE' FOR UPDATE`;
    if (input.mode === "RESET" && !activeSub) {
      return {
        applied: false,
        subscriptionId: expectedSubId ?? "",
        transactionId: "",
        expiredAtoms: 0n,
      };
    }
    if (!isGuardedReset) await validatePlan();
    const allowanceAtoms = isGuardedReset
      ? toBigInt(activeSub!.allowance_atoms, "allowance_atoms")
      : input.allowanceAtoms;
    const allowanceText = `${allowanceAtoms}`;
    const insertSubscription = async () => {
      const rows: { id: string }[] =
        await tx`INSERT INTO public.subscriptions (organization_id, plan_id, currency, status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, external_subscription_id) VALUES (${wallet.organizationId}::uuid, ${input.planId}::uuid, ${wallet.currency}, 'ACTIVE', ${allowanceText}::bigint, ${allowanceText}::bigint, ${input.periodStart}::timestamptz, ${input.periodEnd}::timestamptz, ${input.nextAllowanceResetAt}::timestamptz, ${input.externalSubscriptionId ?? null}) RETURNING id`;
      return rows[0]!.id;
    };
    let expiredAtoms = 0n;
    let subscriptionId = "";
    let kind: "SUBSCRIPTION_GRANT" | "SUBSCRIPTION_RESET" = "SUBSCRIPTION_GRANT";
    if (activeSub) {
      const priorRemainingAtoms = toBigInt(activeSub.remaining_atoms, "remaining_atoms");
      if (priorRemainingAtoms > 0n) {
        expiredAtoms = priorRemainingAtoms;
        await applyWalletDeltaInTx(
          tx,
          wallet,
          `${input.idempotencyKey}:expire`,
          "SUBSCRIPTION_EXPIRE",
          [-priorRemainingAtoms, 0n, 0n],
          {
            subscriptionId: activeSub.id,
            reference: ["subscription", activeSub.id],
            skipWalletUpdate: true,
          },
        );
      }
      if (
        input.mode === "RESET" ||
        (input.mode === undefined && activeSub.plan_id === input.planId)
      ) {
        subscriptionId = activeSub.id;
        kind = "SUBSCRIPTION_RESET";
        if (isGuardedReset) {
          await tx`UPDATE public.subscriptions SET remaining_atoms = allowance_atoms, next_allowance_reset_at = LEAST(${input.nextAllowanceResetAt}::timestamptz, period_end), updated_at = now() WHERE id = ${activeSub.id}::uuid`;
        } else {
          await tx`UPDATE public.subscriptions SET plan_id = ${input.planId}::uuid, allowance_atoms = ${allowanceText}::bigint, remaining_atoms = ${allowanceText}::bigint, period_start = ${input.periodStart}::timestamptz, period_end = ${input.periodEnd}::timestamptz, next_allowance_reset_at = ${input.nextAllowanceResetAt}::timestamptz, updated_at = now() WHERE id = ${activeSub.id}::uuid`;
        }
      } else {
        await tx`UPDATE public.subscriptions SET status = 'EXPIRED', remaining_atoms = 0, updated_at = now() WHERE id = ${activeSub.id}::uuid`;
        subscriptionId = await insertSubscription();
      }
    } else {
      subscriptionId = await insertSubscription();
    }
    const transactionId = await applyWalletDeltaInTx(
      tx,
      wallet,
      input.idempotencyKey,
      kind,
      [allowanceAtoms, 0n, 0n],
      { subscriptionId, reference: ["subscription", subscriptionId] },
    );
    return { subscriptionId, transactionId, expiredAtoms };
  });
}

export function cancelOrExpireSubscription(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: CancelOrExpireSubscriptionInput,
) {
  return runOrgMutation(db, quotaGuard, input, async (tx, wallet, existingTx) => {
    if (existingTx) {
      return {
        subscriptionId: existingTx.subscription_id ?? input.subscriptionId,
        transactionId: existingTx.id,
        expiredAtoms: 0n,
      };
    }
    const [subscription]: CancelSubscriptionRow[] =
      await tx`SELECT id, status, remaining_atoms::text FROM public.subscriptions WHERE id = ${input.subscriptionId}::uuid AND organization_id = ${wallet.organizationId}::uuid FOR UPDATE`;
    if (!subscription) failBilling("SUBSCRIPTION_NOT_FOUND", "Subscription not found", 404);
    const priorRemainingAtoms = toBigInt(subscription.remaining_atoms, "remaining_atoms");
    if (
      (subscription.status === "CANCELLED" || subscription.status === "EXPIRED") &&
      priorRemainingAtoms === 0n
    ) {
      return {
        applied: false,
        subscriptionId: subscription.id,
        transactionId: "",
        expiredAtoms: 0n,
      };
    }
    await tx`UPDATE public.subscriptions SET status = ${input.status}, remaining_atoms = 0, updated_at = now() WHERE id = ${subscription.id}::uuid`;
    const transactionId = await applyWalletDeltaInTx(
      tx,
      wallet,
      input.idempotencyKey,
      "SUBSCRIPTION_EXPIRE",
      [-priorRemainingAtoms, 0n, 0n],
      { subscriptionId: subscription.id, reference: ["subscription", subscription.id] },
    );
    return { subscriptionId: subscription.id, transactionId, expiredAtoms: priorRemainingAtoms };
  });
}

export function adminAdjustWallet(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: AdminAdjustWalletInput,
) {
  if (input.cashDeltaAtoms === 0n || !input.reason.trim()) {
    failBilling("INVALID_ARGUMENT", "Non-zero delta and reason required", 400);
  }
  assertLuaSafeAtoms(input.cashDeltaAtoms, "cashDeltaAtoms");
  return runOrgMutation<{ transactionId: string; auditLogId: string | null }>(
    db,
    quotaGuard,
    input,
    async (tx, wallet, existingTx) => {
      if (existingTx) return { transactionId: existingTx.id, auditLogId: null };
      const reason = input.reason.trim();
      const transactionId = await applyWalletDeltaInTx(
        tx,
        wallet,
        input.idempotencyKey,
        "ADMIN_ADJUST",
        [0n, 0n, input.cashDeltaAtoms],
        { reference: ["admin_adjust", reason] },
      );
      const auditLogId = await writeAdminAuditLog(
        tx,
        { actorUserId: input.actorUserId, organizationId: wallet.organizationId, ip: input.ip },
        "wallet.admin_adjust",
        ["organization", wallet.organizationId],
        {
          cash_delta_atoms: `${input.cashDeltaAtoms}`,
          reason,
          idempotency_key: input.idempotencyKey,
          transaction_id: transactionId,
        },
      );
      return { transactionId, auditLogId };
    },
  );
}

export type ChargeRefundInTxInput = {
  readonly chargeId: string;
  readonly idempotencyKey: string;
  readonly reason: string;
  readonly chargeCreatedAt?: string | undefined;
  readonly amountAtoms?: bigint | undefined;
  readonly actorUserId?: string | null | undefined;
  readonly ip?: string | null | undefined;
};

export type ChargeRefundInTxResult = {
  readonly applied: boolean;
  readonly alreadyFullyRefunded: boolean;
  readonly transactionId: string | null;
  readonly refundedAtoms: bigint;
  readonly cashRefundAtoms: bigint;
  readonly grantRefundAtoms: bigint;
  readonly refundGrantId: string | null;
  readonly keySpendSnapshot: HydratedKeySpend | null;
  readonly memberAllocationSnapshot: HydratedMemberAllocation | null;
};

function buildChargeRefundResult(
  applied: boolean,
  alreadyFullyRefunded: boolean,
  transactionId: string | null,
  cashRefundAtoms: bigint,
  grantRefundAtoms: bigint,
  refundGrantId: string | null,
  keySpendSnapshot: HydratedKeySpend | null,
  memberAllocationSnapshot: HydratedMemberAllocation | null,
): ChargeRefundInTxResult {
  return {
    applied,
    alreadyFullyRefunded,
    transactionId,
    refundedAtoms: cashRefundAtoms + grantRefundAtoms,
    cashRefundAtoms,
    grantRefundAtoms,
    refundGrantId,
    keySpendSnapshot,
    memberAllocationSnapshot,
  };
}

export async function refundUsageChargeInTx(
  tx: SQL,
  wallet: LockedWallet,
  input: ChargeRefundInTxInput,
): Promise<ChargeRefundInTxResult> {
  const existingTx = await readNonUsageIdempotency(tx, wallet.organizationId, input.idempotencyKey);
  if (existingTx) {
    return buildChargeRefundResult(
      false,
      false,
      existingTx.id,
      toBigInt(existingTx.cash_delta_atoms, "cash_delta_atoms"),
      toBigInt(existingTx.grant_delta_atoms, "grant_delta_atoms"),
      firstGrantId(existingTx),
      null,
      null,
    );
  }
  const [charge]: UsageChargeRow[] = input.chargeCreatedAt
    ? await tx`SELECT id, organization_id, api_key_id, model_id, channel_id, member_user_id, customer_currency, customer_cost_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso FROM public.usage_charges WHERE id = ${input.chargeId}::uuid AND created_at = ${input.chargeCreatedAt}::timestamptz FOR UPDATE`
    : await tx`SELECT id, organization_id, api_key_id, model_id, channel_id, member_user_id, customer_currency, customer_cost_atoms::text, cash_deducted_atoms::text, refunded_atoms::text, to_char((created_at AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS day, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso FROM public.usage_charges WHERE id = ${input.chargeId}::uuid FOR UPDATE`;
  if (!charge || charge.organization_id !== wallet.organizationId) {
    failBilling("CHARGE_NOT_FOUND", "Usage charge not found", 404);
  }
  const totalCostAtoms = toBigInt(charge.customer_cost_atoms, "customer_cost_atoms");
  const cashDeductedAtoms = toBigInt(charge.cash_deducted_atoms, "cash_deducted_atoms");
  const alreadyRefundedAtoms = toBigInt(charge.refunded_atoms, "refunded_atoms");
  const remainingRefundableAtoms = totalCostAtoms - alreadyRefundedAtoms;
  let amountAtoms: bigint;
  if (input.amountAtoms !== undefined) {
    assertPositiveAtoms(input.amountAtoms, "amountAtoms");
    if (alreadyRefundedAtoms + input.amountAtoms > totalCostAtoms) {
      failBilling("REFUND_EXCEEDS_CHARGE", "Refund exceeds charge");
    }
    amountAtoms = input.amountAtoms;
  } else {
    if (remainingRefundableAtoms <= 0n) {
      return buildChargeRefundResult(false, true, null, 0n, 0n, null, null, null);
    }
    assertLuaSafeAtoms(remainingRefundableAtoms, "amountAtoms");
    amountAtoms = remainingRefundableAtoms;
  }
  const cashRefundAtoms = minBig(
    amountAtoms,
    cashDeductedAtoms - minBig(alreadyRefundedAtoms, cashDeductedAtoms),
  );
  const grantRefundAtoms = amountAtoms - cashRefundAtoms;
  const refundGrantId =
    grantRefundAtoms > 0n
      ? await createWalletGrantInTx(tx, wallet, "ADMIN_GRANT", grantRefundAtoms, null, charge.id)
      : null;
  await tx`UPDATE public.usage_charges SET refunded_atoms = refunded_atoms + ${`${amountAtoms}`}::bigint WHERE id = ${charge.id}::uuid AND created_at = ${charge.created_at_iso}::timestamptz`;
  let keySpendSnapshot: HydratedKeySpend | null = null;
  if (charge.api_key_id) {
    const [keyMeta]: ApiKeySpendMetaRow[] =
      await tx`SELECT spend_limit_window, spend_limit_atoms::text FROM public.api_keys WHERE id = ${charge.api_key_id}::uuid`;
    if (keyMeta?.spend_limit_window) {
      const chargeCreatedMs = Date.parse(charge.created_at_iso);
      const windowKey = computeSpendWindowKey(
        keyMeta.spend_limit_window,
        Number.isFinite(chargeCreatedMs) ? chargeCreatedMs : Date.now(),
      );
      const [keyRow]: KeySpendSyncRow[] =
        await tx`UPDATE public.api_key_spend_buckets SET spent_atoms = GREATEST(0, spent_atoms - ${`${amountAtoms}`}::bigint), spend_version = spend_version + 1, updated_at = now() WHERE api_key_id = ${charge.api_key_id}::uuid AND window_key = ${windowKey} RETURNING api_key_id, window_key, currency, spent_atoms::text, spend_version::text`;
      if (keyRow) {
        keySpendSnapshot = {
          apiKeyId: keyRow.api_key_id,
          windowKey: keyRow.window_key,
          currency: keyRow.currency,
          spentAtoms: toBigInt(keyRow.spent_atoms, "spent_atoms"),
          spendVersion: toBigInt(keyRow.spend_version, "spend_version"),
        };
      }
    }
  }
  let memberAllocationSnapshot: HydratedMemberAllocation | null = null;
  if (charge.member_user_id) {
    const [memberRow]: MemberAllocationSyncRow[] =
      await tx`UPDATE public.enterprise_member_allocations SET spent_atoms = GREATEST(0, spent_atoms - ${`${amountAtoms}`}::bigint), allocation_version = allocation_version + 1 WHERE organization_id = ${charge.organization_id}::uuid AND user_id = ${charge.member_user_id}::uuid AND revoked_at IS NULL RETURNING organization_id, user_id, currency, allocated_atoms::text, spent_atoms::text, allocation_version::text, CASE WHEN expires_at IS NULL THEN '0' ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text END AS expires_at_ms`;
    if (memberRow) {
      memberAllocationSnapshot = {
        organizationId: memberRow.organization_id,
        userId: memberRow.user_id,
        currency: memberRow.currency,
        allocatedAtoms: toBigInt(memberRow.allocated_atoms, "allocated_atoms"),
        spentAtoms: toBigInt(memberRow.spent_atoms, "spent_atoms"),
        allocationVersion: toBigInt(memberRow.allocation_version, "allocation_version"),
        expiresAtMs: toNum(memberRow.expires_at_ms, "expires_at_ms"),
        revoked: false,
      };
    }
  }
  const transactionId = await applyWalletDeltaInTx(
    tx,
    wallet,
    input.idempotencyKey,
    "CHARGE_REFUND",
    [0n, grantRefundAtoms, cashRefundAtoms],
    {
      grantBreakdown: refundGrantId ? singleGrantBreakdown(refundGrantId, grantRefundAtoms) : [],
      reference: ["usage_charge", charge.id],
    },
  );
  await tx`INSERT INTO public.usage_daily_rollups (day, organization_id, api_key_id, model_id, channel_id, customer_currency, refunded_atoms) VALUES (${charge.day}::date, ${charge.organization_id}::uuid, ${charge.api_key_id ?? NIL_UUID}::uuid, ${charge.model_id}::uuid, ${charge.channel_id ?? NIL_UUID}::uuid, ${charge.customer_currency}, ${`${amountAtoms}`}::bigint) ON CONFLICT (day, organization_id, api_key_id, model_id, channel_id) DO UPDATE SET refunded_atoms = public.usage_daily_rollups.refunded_atoms + EXCLUDED.refunded_atoms`;
  await writeAdminAuditLog(
    tx,
    { actorUserId: input.actorUserId, organizationId: charge.organization_id, ip: input.ip },
    "billing.charge_refund",
    ["usage_charge", charge.id],
    {
      organization_id: charge.organization_id,
      amount_atoms: `${amountAtoms}`,
      cash_refund_atoms: `${cashRefundAtoms}`,
      grant_refund_atoms: `${grantRefundAtoms}`,
      reason: input.reason.trim(),
      idempotency_key: input.idempotencyKey,
      transaction_id: transactionId,
    },
  );
  return buildChargeRefundResult(
    true,
    false,
    transactionId,
    cashRefundAtoms,
    grantRefundAtoms,
    refundGrantId,
    keySpendSnapshot,
    memberAllocationSnapshot,
  );
}

export async function refundUsageCharge(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: RefundUsageChargeInput,
) {
  assertPositiveAtoms(input.amountAtoms, "amountAtoms");
  const [probe]: { id: string; organization_id: string; created_at: string }[] =
    await db`SELECT id, organization_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM public.usage_charges WHERE id = ${input.chargeId}::uuid`;
  if (!probe) failBilling("CHARGE_NOT_FOUND", "Usage charge not found", 404);
  const key = { organizationId: probe.organization_id, idempotencyKey: input.idempotencyKey };
  let keySpendSnapshot: HydratedKeySpend | null = null;
  let memberAllocationSnapshot: HydratedMemberAllocation | null = null;
  const result = await runOrgMutation(db, quotaGuard, key, async (tx, wallet) => {
    const out = await refundUsageChargeInTx(tx, wallet, {
      chargeId: probe.id,
      chargeCreatedAt: probe.created_at,
      amountAtoms: input.amountAtoms,
      idempotencyKey: input.idempotencyKey,
      reason: input.reason,
      actorUserId: input.actorUserId,
      ip: input.ip,
    });
    keySpendSnapshot = out.keySpendSnapshot;
    memberAllocationSnapshot = out.memberAllocationSnapshot;
    return {
      applied: out.applied,
      transactionId: out.transactionId!,
      cashRefundAtoms: out.cashRefundAtoms,
      grantRefundAtoms: out.grantRefundAtoms,
      refundGrantId: out.refundGrantId,
    };
  });
  if (quotaGuard && keySpendSnapshot) {
    await quotaGuard.hydrateKey(keySpendSnapshot).catch(() => undefined);
  }
  if (quotaGuard && memberAllocationSnapshot) {
    await quotaGuard.syncMemberAllocation(memberAllocationSnapshot).catch(() => undefined);
  }
  return result;
}
