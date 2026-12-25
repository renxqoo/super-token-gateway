import {
  type LockedWallet,
  type QuotaGuard,
  type WalletDeltaOptions,
  applyWalletDeltaInTx,
  bumpWalletVersionInTx,
  ceilProportion,
  minBig,
  singleGrantBreakdown,
  toBigInt,
} from "@gateway/billing";
import type {
  PaymentOrderStatus,
  PaymentRefundKind,
  PaymentRefundStatus,
  SubscriptionStatus,
  WalletTransactionGrantBreakdownItem,
} from "@gateway/db";
import type { SQL } from "bun";
import { withLockedWallets } from "./db-locks.ts";
import { type OrderRow, computeProportionalCreditAtoms } from "./order-checkout.ts";
import { failPayment } from "./types.ts";

export type LockedSubscriptionRow = {
  id: string;
  status: SubscriptionStatus;
  allowance_atoms: string;
  remaining_atoms: string;
};

export type ReferralRewardRow = {
  id: string;
  referrer_org_id: string;
  reward_atoms: string;
  clawed_back_atoms: string;
  wallet_grant_id: string;
};

export type LockedGrantRow = {
  id: string;
  remaining_atoms: string;
};

export type BonusClawbackEntry = {
  grantId: string;
  atoms: bigint;
};

export type ReferralClawbackEntry = {
  rewardId: string;
  referrerOrgId: string;
  grantId: string;
  atoms: bigint;
};

export type SubscriptionRevertState = {
  subscriptionId: string;
  previousStatus: SubscriptionStatus;
  priorRemainingAtoms: bigint;
};

export type PendingRefundCompensation = {
  refundId: string;
  order: OrderRow;
  fiatCents: number;
  kind: PaymentRefundKind;
  idempotencyKey: string;
  creditAtoms: bigint;
  bonusClawbackAtoms: bigint;
  bonusClawbacks: readonly BonusClawbackEntry[];
  referralClawbacks: readonly ReferralClawbackEntry[];
  subscriptionRevertState?: SubscriptionRevertState | undefined;
};

export async function voidIssuedInvoiceInTx(
  tx: SQL,
  orderId: string,
  orderStatus: PaymentOrderStatus,
): Promise<boolean> {
  if (orderStatus !== "REFUNDED" && orderStatus !== "CHARGEBACK") return false;
  const rows: { id: string }[] =
    await tx`UPDATE public.invoices SET status = 'VOID' WHERE payment_order_id = ${orderId}::uuid AND status = 'ISSUED' RETURNING id`;
  return rows.length > 0;
}

function adjustGrantRemainingInTx(tx: SQL, grantId: string, deltaAtoms: bigint) {
  return tx`UPDATE public.wallet_grants SET remaining_atoms = remaining_atoms + ${`${deltaAtoms}`}::bigint WHERE id = ${grantId}::uuid`;
}

async function isLiveGrantInTx(tx: SQL, grantId: string): Promise<boolean> {
  const [grantRow]: { expired_at: unknown; expired: boolean }[] =
    await tx`SELECT id, expired_at, (expires_at IS NOT NULL AND expires_at <= now()) AS expired FROM public.wallet_grants WHERE id = ${grantId}::uuid FOR UPDATE`;
  return Boolean(grantRow && grantRow.expired_at === null && !grantRow.expired);
}

async function adjustReferralClawbackInTx(
  tx: SQL,
  referrerWallet: LockedWallet,
  rewardId: string,
  grantId: string,
  idempotencyKey: string,
  deltaAtoms: bigint,
): Promise<void> {
  await adjustGrantRemainingInTx(tx, grantId, deltaAtoms);
  await tx`UPDATE public.referral_rewards SET clawed_back_atoms = clawed_back_atoms - ${`${deltaAtoms}`}::bigint WHERE id = ${rewardId}::uuid`;
  const deltaOptions: WalletDeltaOptions = {
    grantBreakdown: singleGrantBreakdown(grantId, deltaAtoms),
    reference: ["referral_reward", rewardId],
  };
  await applyWalletDeltaInTx(
    tx,
    referrerWallet,
    idempotencyKey,
    "REFERRAL_CLAWBACK",
    [0n, deltaAtoms, 0n],
    deltaOptions,
  );
}

export async function applyTopupRefundInTx(
  tx: SQL,
  params: {
    order: OrderRow;
    fiatCents: number;
    kind: PaymentRefundKind;
    transactionKey: string;
    refundReference: readonly [string, string];
    previousRefundedCreditAtoms: bigint;
    refereeWallet: LockedWallet;
    lockedWallets: Map<string, LockedWallet>;
    referralRewards: readonly ReferralRewardRow[];
    touchedOrgIds: Set<string>;
  },
): Promise<{
  creditAtoms: bigint;
  bonusClawbackAtoms: bigint;
  referralClawbackAtoms: bigint;
  nextRefundedCreditAtoms: bigint;
  bonusClawbacks: BonusClawbackEntry[];
  referralClawbacks: ReferralClawbackEntry[];
}> {
  const { order, refereeWallet, lockedWallets, referralRewards, touchedOrgIds } = params;
  const orderCreditAtoms = toBigInt(order.credit_atoms, "credit_atoms");
  const orderBonusAtoms = toBigInt(order.bonus_atoms, "bonus_atoms");
  const creditAtoms = computeProportionalCreditAtoms(order, params.fiatCents);
  if (params.previousRefundedCreditAtoms + creditAtoms > orderCreditAtoms) {
    failPayment("REFUND_EXCEEDS_ORDER", "Refund exceeds order", 409);
  }
  if (params.kind === "REFUND" && refereeWallet.cashAtoms < creditAtoms) {
    failPayment("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash balance", 409);
  }

  let bonusClawbackAtoms = 0n;
  let targetBonusClawback = ceilProportion(orderBonusAtoms, creditAtoms, orderCreditAtoms);
  const bonusClawbacks: BonusClawbackEntry[] = [];
  const grantBreakdown: WalletTransactionGrantBreakdownItem[] = [];
  if (targetBonusClawback > 0n) {
    const bonusGrants: LockedGrantRow[] =
      await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE organization_id = ${order.organization_id}::uuid AND source = 'TOPUP_BONUS' AND reference_id = ${order.id} AND remaining_atoms > 0 ORDER BY id ASC FOR UPDATE`;
    for (const grant of bonusGrants) {
      const takeAtoms = minBig(
        toBigInt(grant.remaining_atoms, "remaining_atoms"),
        targetBonusClawback,
      );
      if (takeAtoms <= 0n) continue;
      await adjustGrantRemainingInTx(tx, grant.id, -takeAtoms);
      targetBonusClawback -= takeAtoms;
      bonusClawbackAtoms += takeAtoms;
      bonusClawbacks.push({ grantId: grant.id, atoms: takeAtoms });
      grantBreakdown.push({ grant_id: grant.id, delta_atoms: `${-takeAtoms}` });
      if (targetBonusClawback <= 0n) break;
    }
  }
  await applyWalletDeltaInTx(
    tx,
    refereeWallet,
    params.transactionKey,
    params.kind,
    [0n, -bonusClawbackAtoms, -creditAtoms],
    { grantBreakdown, reference: params.refundReference },
  );

  let referralClawbackAtoms = 0n;
  const referralClawbacks: ReferralClawbackEntry[] = [];
  for (const rewardRow of referralRewards) {
    const totalRewardAtoms = toBigInt(rewardRow.reward_atoms, "reward_atoms");
    const alreadyClawedAtoms = toBigInt(rewardRow.clawed_back_atoms, "clawed_back_atoms");
    const desiredClawback = minBig(
      ceilProportion(totalRewardAtoms, creditAtoms, orderCreditAtoms),
      totalRewardAtoms - alreadyClawedAtoms,
    );
    if (desiredClawback <= 0n) continue;
    const [rewardGrant]: LockedGrantRow[] =
      await tx`SELECT id, remaining_atoms::text FROM public.wallet_grants WHERE id = ${rewardRow.wallet_grant_id}::uuid FOR UPDATE`;
    const actualClawback = rewardGrant
      ? minBig(toBigInt(rewardGrant.remaining_atoms, "remaining_atoms"), desiredClawback)
      : 0n;
    if (!rewardGrant || actualClawback <= 0n) continue;
    const referrerWallet = lockedWallets.get(rewardRow.referrer_org_id)!;
    await adjustReferralClawbackInTx(
      tx,
      referrerWallet,
      rewardRow.id,
      rewardGrant.id,
      `${params.transactionKey}:ref:${rewardRow.id}`,
      -actualClawback,
    );
    referralClawbackAtoms += actualClawback;
    referralClawbacks.push({
      rewardId: rewardRow.id,
      referrerOrgId: rewardRow.referrer_org_id,
      grantId: rewardGrant.id,
      atoms: actualClawback,
    });
    touchedOrgIds.add(rewardRow.referrer_org_id);
  }
  return {
    creditAtoms,
    bonusClawbackAtoms,
    referralClawbackAtoms,
    nextRefundedCreditAtoms: params.previousRefundedCreditAtoms + creditAtoms,
    bonusClawbacks,
    referralClawbacks,
  };
}

export async function applySubscriptionRefundInTx(
  tx: SQL,
  params: {
    order: OrderRow;
    fiatCents: number;
    kind: PaymentRefundKind;
    transactionKey: string;
    refundReference: readonly [string, string];
    refereeWallet: LockedWallet;
  },
): Promise<{
  creditAtoms: bigint;
  subscriptionRevertState?: SubscriptionRevertState | undefined;
}> {
  const { order, refereeWallet } = params;
  if (params.kind === "REFUND" && params.fiatCents !== order.fiat_amount_cents) {
    failPayment(
      "PARTIAL_SUBSCRIPTION_REFUND_UNSUPPORTED",
      "Subscription refunds must be for the full order amount",
      400,
    );
  }
  const [subscription]: LockedSubscriptionRow[] = order.plan_id
    ? await tx`SELECT id, status, allowance_atoms::text, remaining_atoms::text FROM public.subscriptions WHERE organization_id = ${order.organization_id}::uuid AND plan_id = ${order.plan_id}::uuid AND status IN ('ACTIVE', 'PAST_DUE') ORDER BY (status = 'ACTIVE') DESC, updated_at DESC LIMIT 1 FOR UPDATE`
    : [];
  const priorRemainingAtoms = subscription
    ? toBigInt(subscription.remaining_atoms, "remaining_atoms")
    : 0n;
  const consumedAtoms = subscription
    ? toBigInt(subscription.allowance_atoms, "allowance_atoms") - priorRemainingAtoms
    : 0n;
  if (params.kind === "REFUND" && refereeWallet.cashAtoms < consumedAtoms) {
    failPayment("INSUFFICIENT_CASH_FOR_REFUND", "Insufficient cash balance", 409);
  }
  let subscriptionRevertState: SubscriptionRevertState | undefined;
  if (subscription) {
    subscriptionRevertState = {
      subscriptionId: subscription.id,
      previousStatus: subscription.status,
      priorRemainingAtoms,
    };
    await tx`UPDATE public.subscriptions SET status = 'CANCELLED', remaining_atoms = 0, updated_at = now() WHERE id = ${subscription.id}::uuid`;
    const subDeltaOptions: WalletDeltaOptions = {
      subscriptionId: subscription.id,
      reference: params.refundReference,
      skipWalletUpdate: consumedAtoms > 0n,
    };
    if (priorRemainingAtoms > 0n) {
      await applyWalletDeltaInTx(
        tx,
        refereeWallet,
        `${params.transactionKey}:sub`,
        "SUBSCRIPTION_EXPIRE",
        [-priorRemainingAtoms, 0n, 0n],
        subDeltaOptions,
      );
    }
  }
  if (consumedAtoms > 0n || priorRemainingAtoms === 0n) {
    await applyWalletDeltaInTx(
      tx,
      refereeWallet,
      params.transactionKey,
      params.kind,
      [0n, 0n, -consumedAtoms],
      { reference: params.refundReference },
    );
  }
  return { creditAtoms: consumedAtoms, subscriptionRevertState };
}

export async function compensateFailedRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  compensation: PendingRefundCompensation,
): Promise<void> {
  const orgIds = [
    compensation.order.organization_id,
    ...compensation.referralClawbacks.map((entry) => entry.referrerOrgId),
  ];
  await withLockedWallets(db, quotaGuard, orgIds, async (tx, locked) => {
    const [currentRefund]: { status: PaymentRefundStatus }[] =
      await tx`SELECT status FROM public.payment_refunds WHERE id = ${compensation.refundId}::uuid FOR UPDATE`;
    if (!currentRefund || currentRefund.status !== "PENDING") {
      return { value: undefined, touchedOrgIds: [] as string[] };
    }
    await tx`UPDATE public.payment_refunds SET status = 'FAILED' WHERE id = ${compensation.refundId}::uuid`;
    const [currentOrder]: {
      status: PaymentOrderStatus;
      refunded_fiat_cents: number;
      refunded_credit_atoms: string;
    }[] =
      await tx`SELECT status, refunded_fiat_cents, refunded_credit_atoms::text FROM public.payment_orders WHERE id = ${compensation.order.id}::uuid FOR UPDATE`;
    if (currentOrder) {
      const nextRefundedFiat = Math.max(
        0,
        currentOrder.refunded_fiat_cents - compensation.fiatCents,
      );
      const currentRefundedCredit = toBigInt(
        currentOrder.refunded_credit_atoms,
        "refunded_credit_atoms",
      );
      const nextRefundedCredit =
        currentRefundedCredit > compensation.creditAtoms
          ? currentRefundedCredit - compensation.creditAtoms
          : 0n;
      const nextStatus: PaymentOrderStatus =
        currentOrder.status === "CHARGEBACK"
          ? "CHARGEBACK"
          : nextRefundedFiat === 0
            ? "PAID"
            : "PARTIALLY_REFUNDED";
      await tx`UPDATE public.payment_orders SET refunded_fiat_cents = ${nextRefundedFiat}, refunded_credit_atoms = ${`${nextRefundedCredit}`}::bigint, status = ${nextStatus} WHERE id = ${compensation.order.id}::uuid`;
    }

    const refereeWallet = locked.get(compensation.order.organization_id)!;
    const transactionKey = `payment_refund:${compensation.order.provider}:${compensation.idempotencyKey}`;
    const touchedOrgIds = new Set([compensation.order.organization_id]);
    const revertReference: readonly [string, string] = [
      "payment_refund_revert",
      compensation.refundId,
    ];

    if (compensation.order.kind === "TOPUP") {
      let restoredBonusAtoms = 0n;
      const grantBreakdown: WalletTransactionGrantBreakdownItem[] = [];
      for (const entry of compensation.bonusClawbacks) {
        if (!(await isLiveGrantInTx(tx, entry.grantId))) continue;
        await adjustGrantRemainingInTx(tx, entry.grantId, entry.atoms);
        restoredBonusAtoms += entry.atoms;
        grantBreakdown.push({ grant_id: entry.grantId, delta_atoms: `${entry.atoms}` });
      }
      await applyWalletDeltaInTx(
        tx,
        refereeWallet,
        `${transactionKey}:revert`,
        compensation.kind,
        [0n, restoredBonusAtoms, compensation.creditAtoms],
        { grantBreakdown, reference: revertReference },
      );
      for (const entry of compensation.referralClawbacks) {
        if (!(await isLiveGrantInTx(tx, entry.grantId))) continue;
        await adjustReferralClawbackInTx(
          tx,
          locked.get(entry.referrerOrgId)!,
          entry.rewardId,
          entry.grantId,
          `${transactionKey}:ref:${entry.rewardId}:revert`,
          entry.atoms,
        );
        touchedOrgIds.add(entry.referrerOrgId);
      }
    } else {
      let restoredSubscription = false;
      if (compensation.subscriptionRevertState) {
        const { subscriptionId, previousStatus, priorRemainingAtoms } =
          compensation.subscriptionRevertState;
        const [otherActiveSub]: { id: string }[] =
          previousStatus === "ACTIVE"
            ? await tx`SELECT id FROM public.subscriptions WHERE organization_id = ${compensation.order.organization_id}::uuid AND status = 'ACTIVE' AND id <> ${subscriptionId}::uuid FOR UPDATE`
            : [];
        if (!otherActiveSub) {
          await tx`UPDATE public.subscriptions SET status = ${previousStatus}, remaining_atoms = ${`${priorRemainingAtoms}`}::bigint, updated_at = now() WHERE id = ${subscriptionId}::uuid`;
          if (priorRemainingAtoms > 0n) {
            restoredSubscription = true;
            await applyWalletDeltaInTx(
              tx,
              refereeWallet,
              `${transactionKey}:sub_revert`,
              "SUBSCRIPTION_RESET",
              [priorRemainingAtoms, 0n, 0n],
              {
                subscriptionId,
                reference: revertReference,
                skipWalletUpdate: compensation.creditAtoms > 0n,
              },
            );
          }
        }
      }
      if (compensation.creditAtoms > 0n) {
        await applyWalletDeltaInTx(
          tx,
          refereeWallet,
          `${transactionKey}:revert`,
          compensation.kind,
          [0n, 0n, compensation.creditAtoms],
          { reference: revertReference },
        );
      } else if (!restoredSubscription) {
        await bumpWalletVersionInTx(tx, refereeWallet);
      }
    }
    return { value: undefined, touchedOrgIds: [...touchedOrgIds] };
  });
}
