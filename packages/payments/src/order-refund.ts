import { type QuotaGuard, toBigInt } from "@gateway/billing";
import type { PaymentRefundView } from "@gateway/contracts";
import {
  type FiatCurrency,
  type PaymentOrderStatus,
  type PaymentProvider,
  type PaymentRefundKind,
  fastUuidV7,
} from "@gateway/db";
import type { SQL } from "bun";
import { RelockRetryError, UUID_PATTERN, withLockedWallets } from "./db-locks.ts";
import { ORDER_SELECT_ISO, type OrderRow } from "./order-checkout.ts";
import {
  type BonusClawbackEntry,
  type PendingRefundCompensation,
  type ReferralClawbackEntry,
  type ReferralRewardRow,
  type SubscriptionRevertState,
  applySubscriptionRefundInTx,
  applyTopupRefundInTx,
  compensateFailedRefund,
  voidIssuedInvoiceInTx,
} from "./order-refund-tx.ts";
import {
  PaymentError,
  type PaymentAdapter,
  type RefundCheckoutResult,
  type VerifiedWebhookEvent,
  failPayment,
} from "./types.ts";

type PaymentRefundRow = Omit<PaymentRefundView, "provider" | "created_at">;
type ResolvedRefundStatus = "PENDING" | "SUCCEEDED";

type OrderProbeRow = {
  id: string;
  organization_id: string;
  referrer_org_ids: string[] | null;
};

type ExecuteOrderRefundOptions = {
  orderId?: string | undefined;
  externalOrderId?: string | undefined;
  provider?: PaymentProvider | undefined;
  fiatCents: number;
  fiatCurrency?: FiatCurrency | undefined;
  kind: PaymentRefundKind;
  idempotencyKey: string;
  refundRequestId?: string | undefined;
  reserveForPsp: boolean;
  fromWebhook: boolean;
  adapter?: PaymentAdapter | undefined;
};

const DEFINITIVE_PRE_EXECUTION_CODES = new Set([
  "UNSUPPORTED_FIAT_CURRENCY",
  "INVALID_ARGUMENT",
  "INVALID_AMOUNT",
  "INVALID_URL",
  "UNSAFE_UPSTREAM_URL",
  "MISSING_PAYMENT_INTENT",
]);

const AMBIGUOUS_CLIENT_CODES = new Set(["INVALID_WEBHOOK_PAYLOAD"]);

export function isDefinitivePreExecutionRejection(error: unknown): boolean {
  if (!(error instanceof PaymentError)) return false;
  if (DEFINITIVE_PRE_EXECUTION_CODES.has(error.code)) return true;
  if (AMBIGUOUS_CLIENT_CODES.has(error.code)) return false;
  return (
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    error.statusCode !== 408 &&
    error.statusCode !== 409 &&
    error.statusCode !== 413
  );
}

const REFUND_SELECT_COLUMNS = `id, payment_order_id, external_refund_id, kind, fiat_cents, credit_atoms::text, bonus_clawback_atoms::text, status`;
const ORDER_PROBE_SQL = `SELECT o.id, o.organization_id, array_agg(DISTINCT r.referrer_org_id) FILTER (WHERE r.referrer_org_id IS NOT NULL) AS referrer_org_ids FROM public.payment_orders o LEFT JOIN public.referral_rewards r ON r.trigger_id = o.id::text AND r.trigger_type IN ('FIRST_TOPUP', 'TOPUP')`;

async function probeOrderForRefund(
  db: SQL,
  options: Pick<ExecuteOrderRefundOptions, "orderId" | "externalOrderId" | "provider">,
): Promise<OrderProbeRow> {
  let probe: OrderProbeRow | undefined;
  if (options.orderId && UUID_PATTERN.test(options.orderId)) {
    [probe] = await db.unsafe<OrderProbeRow[]>(
      `${ORDER_PROBE_SQL} WHERE o.id = $1::uuid GROUP BY o.id`,
      [options.orderId],
    );
  }
  if (!probe && options.externalOrderId && options.provider) {
    [probe] = await db.unsafe<OrderProbeRow[]>(
      `${ORDER_PROBE_SQL} WHERE o.provider = $1 AND o.external_id = $2 GROUP BY o.id`,
      [options.provider, options.externalOrderId],
    );
  }
  if (!probe) failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
  return probe;
}

async function executeOrderRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  options: ExecuteOrderRefundOptions,
) {
  if (!Number.isSafeInteger(options.fiatCents) || options.fiatCents <= 0) {
    failPayment("INVALID_AMOUNT", "Invalid fiatCents");
  }
  const probe = await probeOrderForRefund(db, options);
  const initialOrgIds = [probe.organization_id, ...(probe.referrer_org_ids ?? [])];
  const { value } = await withLockedWallets(db, quotaGuard, initialOrgIds, async (tx, locked) => {
    const queryRows = <T>(sqlText: string, params: unknown[]) => tx.unsafe<T[]>(sqlText, params);
    const [order] = await queryRows<OrderRow>(
      `SELECT ${ORDER_SELECT_ISO} FROM public.payment_orders WHERE id = $1::uuid FOR UPDATE`,
      [probe.id],
    );
    if (!order) failPayment("ORDER_NOT_FOUND", "Payment order not found", 404);
    if (options.provider && order.provider !== options.provider) {
      failPayment("PROVIDER_MISMATCH", "Provider mismatch", 409);
    }
    if (options.fiatCurrency && order.fiat_currency !== options.fiatCurrency) {
      failPayment("CURRENCY_MISMATCH", "Currency mismatch", 409);
    }

    const buildNoopOutcome = (
      applied: boolean,
      refundRow?: PaymentRefundRow,
      invoiceVoided = false,
      externalRefundIdOverride?: string,
    ) => ({
      value: {
        applied,
        refundId: refundRow?.id ?? "",
        externalRefundId:
          externalRefundIdOverride ?? refundRow?.external_refund_id ?? options.idempotencyKey,
        orderId: order.id,
        orderStatus: order.status,
        refundStatus: (!applied && refundRow?.status === "PENDING"
          ? "PENDING"
          : "SUCCEEDED") as ResolvedRefundStatus,
        creditAtoms: refundRow ? toBigInt(refundRow.credit_atoms, "credit_atoms") : 0n,
        bonusClawbackAtoms: refundRow
          ? toBigInt(refundRow.bonus_clawback_atoms, "bonus_clawback_atoms")
          : 0n,
        referralClawbackAtoms: 0n,
        invoiceVoided,
        compensation: undefined as PendingRefundCompensation | undefined,
      },
      touchedOrgIds: [] as string[],
    });

    const transactionKey = `payment_refund:${order.provider}:${options.idempotencyKey}`;
    const refundSelectSql = `SELECT ${REFUND_SELECT_COLUMNS} FROM public.payment_refunds`;
    let [existingRefund] = await queryRows<PaymentRefundRow>(
      `${refundSelectSql} WHERE provider = $1 AND external_refund_id = $2 FOR UPDATE`,
      [order.provider, options.idempotencyKey],
    );
    if (!existingRefund && !options.fromWebhook) {
      const [existingTx]: { reference_id: string | null }[] =
        await tx`SELECT reference_id FROM public.wallet_transactions WHERE idempotency_key IN (${transactionKey}, ${`${transactionKey}:sub`}) AND reference_type = 'payment_refund' LIMIT 1`;
      if (existingTx?.reference_id && UUID_PATTERN.test(existingTx.reference_id)) {
        [existingRefund] = await queryRows<PaymentRefundRow>(
          `${refundSelectSql} WHERE id = $1::uuid`,
          [existingTx.reference_id],
        );
      }
    }
    if (existingRefund) {
      if (existingRefund.payment_order_id !== order.id) {
        failPayment("IDEMPOTENCY_KEY_CONFLICT", "Refund belongs to another order", 409);
      }
      if (options.fromWebhook && existingRefund.status === "PENDING") {
        await tx`UPDATE public.payment_refunds SET status = 'SUCCEEDED' WHERE id = ${existingRefund.id}::uuid`;
        return buildNoopOutcome(
          true,
          existingRefund,
          await voidIssuedInvoiceInTx(tx, order.id, order.status),
        );
      }
      if (!options.fromWebhook && existingRefund.status === "FAILED") {
        failPayment("REFUND_ALREADY_FAILED", "Refund already failed", 409);
      }
      return buildNoopOutcome(false, existingRefund);
    }

    const pendingRefunds = await queryRows<PaymentRefundRow>(
      `${refundSelectSql} WHERE payment_order_id = $1::uuid AND status = 'PENDING' FOR UPDATE`,
      [order.id],
    );
    if (pendingRefunds.length > 0) {
      const matchedPending = options.fromWebhook
        ? pendingRefunds.find(
            (row) =>
              row.kind === options.kind &&
              row.fiat_cents === options.fiatCents &&
              (row.external_refund_id === options.idempotencyKey ||
                (options.refundRequestId !== undefined &&
                  row.external_refund_id === options.refundRequestId)),
          )
        : undefined;
      if (matchedPending) {
        await tx`UPDATE public.payment_refunds SET status = 'SUCCEEDED', external_refund_id = ${options.idempotencyKey} WHERE id = ${matchedPending.id}::uuid`;
        return buildNoopOutcome(
          true,
          matchedPending,
          await voidIssuedInvoiceInTx(tx, order.id, order.status),
          options.idempotencyKey,
        );
      }
      if (!(options.fromWebhook && options.kind === "CHARGEBACK")) {
        failPayment("REFUND_IN_PROGRESS", "Another refund is already in progress", 409);
      }
    }

    if (order.status !== "PAID" && order.status !== "PARTIALLY_REFUNDED") {
      failPayment("ORDER_NOT_REFUNDABLE", "Order not refundable", 409);
    }
    if (
      options.reserveForPsp &&
      (!options.adapter || options.adapter.provider !== order.provider)
    ) {
      failPayment("ADAPTER_REQUIRED", "Matching adapter required");
    }
    if (options.reserveForPsp && !order.external_id) {
      failPayment("MISSING_EXTERNAL_ID", "Order missing external_id", 409);
    }
    if (order.refunded_fiat_cents + options.fiatCents > order.fiat_amount_cents) {
      failPayment("REFUND_EXCEEDS_ORDER", "Refund exceeds order", 409);
    }

    const referralRewards: ReferralRewardRow[] =
      order.kind === "TOPUP"
        ? await tx`SELECT id, referrer_org_id, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id FROM public.referral_rewards WHERE trigger_id = ${order.id} AND trigger_type IN ('FIRST_TOPUP', 'TOPUP') ORDER BY referrer_org_id ASC, id ASC FOR UPDATE`
        : [];
    const missingReferrerIds = referralRewards
      .map((reward) => reward.referrer_org_id)
      .filter((orgId) => !locked.has(orgId));
    if (missingReferrerIds.length > 0) throw new RelockRetryError(missingReferrerIds);

    const refereeWallet = locked.get(order.organization_id)!;
    const refundId = fastUuidV7();
    const touchedOrgIds = new Set([order.organization_id]);
    const previousRefundedCreditAtoms = toBigInt(
      order.refunded_credit_atoms,
      "refunded_credit_atoms",
    );
    const refundReference: readonly [string, string] = ["payment_refund", refundId];
    let creditAtoms = 0n;
    let bonusClawbackAtoms = 0n;
    let referralClawbackAtoms = 0n;
    let nextRefundedCreditAtoms = previousRefundedCreditAtoms;
    let bonusClawbacks: BonusClawbackEntry[] = [];
    let referralClawbacks: ReferralClawbackEntry[] = [];
    let subscriptionRevertState: SubscriptionRevertState | undefined;

    if (order.kind === "TOPUP") {
      const topupResult = await applyTopupRefundInTx(tx, {
        order,
        fiatCents: options.fiatCents,
        kind: options.kind,
        transactionKey,
        refundReference,
        previousRefundedCreditAtoms,
        refereeWallet,
        lockedWallets: locked,
        referralRewards,
        touchedOrgIds,
      });
      creditAtoms = topupResult.creditAtoms;
      bonusClawbackAtoms = topupResult.bonusClawbackAtoms;
      referralClawbackAtoms = topupResult.referralClawbackAtoms;
      nextRefundedCreditAtoms = topupResult.nextRefundedCreditAtoms;
      bonusClawbacks = topupResult.bonusClawbacks;
      referralClawbacks = topupResult.referralClawbacks;
    } else {
      const subResult = await applySubscriptionRefundInTx(tx, {
        order,
        fiatCents: options.fiatCents,
        kind: options.kind,
        transactionKey,
        refundReference,
        refereeWallet,
      });
      creditAtoms = subResult.creditAtoms;
      subscriptionRevertState = subResult.subscriptionRevertState;
    }

    const nextRefundedFiatCents = order.refunded_fiat_cents + options.fiatCents;
    const isFullyRefunded =
      nextRefundedFiatCents === order.fiat_amount_cents &&
      (order.kind === "SUBSCRIPTION" ||
        nextRefundedCreditAtoms === toBigInt(order.credit_atoms, "credit_atoms"));
    const nextOrderStatus: PaymentOrderStatus =
      options.kind === "CHARGEBACK"
        ? "CHARGEBACK"
        : isFullyRefunded
          ? "REFUNDED"
          : "PARTIALLY_REFUNDED";
    await tx`UPDATE public.payment_orders SET refunded_fiat_cents = ${nextRefundedFiatCents}, refunded_credit_atoms = ${`${nextRefundedCreditAtoms}`}::bigint, status = ${nextOrderStatus} WHERE id = ${order.id}::uuid`;
    const refundStatus: ResolvedRefundStatus = options.reserveForPsp ? "PENDING" : "SUCCEEDED";
    await tx`INSERT INTO public.payment_refunds (id, payment_order_id, provider, external_refund_id, kind, fiat_cents, credit_atoms, bonus_clawback_atoms, status) VALUES (${refundId}::uuid, ${order.id}::uuid, ${order.provider}, ${options.idempotencyKey}, ${options.kind}, ${options.fiatCents}, ${`${creditAtoms}`}::bigint, ${`${bonusClawbackAtoms}`}::bigint, ${refundStatus})`;
    const invoiceVoided = options.reserveForPsp
      ? false
      : await voidIssuedInvoiceInTx(tx, order.id, nextOrderStatus);
    const compensation: PendingRefundCompensation | undefined = options.reserveForPsp
      ? {
          refundId,
          order,
          fiatCents: options.fiatCents,
          kind: options.kind,
          idempotencyKey: options.idempotencyKey,
          creditAtoms,
          bonusClawbackAtoms,
          bonusClawbacks,
          referralClawbacks,
          subscriptionRevertState,
        }
      : undefined;
    return {
      value: {
        applied: true,
        refundId,
        externalRefundId: options.idempotencyKey,
        orderId: order.id,
        orderStatus: nextOrderStatus,
        refundStatus,
        creditAtoms,
        bonusClawbackAtoms,
        referralClawbackAtoms,
        invoiceVoided,
        compensation,
      },
      touchedOrgIds: [...touchedOrgIds],
    };
  });
  return value;
}

export type InitiateOrderRefundParams = {
  paymentOrderId: string;
  reason: string;
  fiatCents: number;
  kind: PaymentRefundKind;
  provider?: PaymentProvider | undefined;
  idempotencyKey?: string | undefined;
  externalRefundId?: string | undefined;
  refundRequestId?: string | undefined;
  adapter?: PaymentAdapter | undefined;
};

export async function initiateOrderRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: InitiateOrderRefundParams,
) {
  const rawKey = input.idempotencyKey ?? input.refundRequestId ?? input.externalRefundId;
  const idempotencyKey = (rawKey ?? crypto.randomUUID()).trim();
  if (!idempotencyKey) failPayment("INVALID_ARGUMENT", "idempotencyKey must be non-empty");
  const requiresPspCall = !input.externalRefundId;
  const { compensation, ...result } = await executeOrderRefund(db, quotaGuard, {
    orderId: input.paymentOrderId,
    provider: input.provider,
    fiatCents: input.fiatCents,
    kind: input.kind,
    idempotencyKey,
    reserveForPsp: requiresPspCall,
    fromWebhook: false,
    adapter: input.adapter,
  });
  if (!result.applied || !requiresPspCall || !compensation) return result;

  let pspRefund: RefundCheckoutResult;
  try {
    pspRefund = await input.adapter!.refund({
      orderId: compensation.order.id,
      externalOrderId: compensation.order.external_id!,
      refundRequestId: idempotencyKey,
      fiatCurrency: compensation.order.fiat_currency,
      fiatCents: compensation.fiatCents,
      totalFiatCents: compensation.order.fiat_amount_cents,
      reason: input.reason,
    });
  } catch (error) {
    if (isDefinitivePreExecutionRejection(error)) {
      await compensateFailedRefund(db, quotaGuard, compensation);
      throw error;
    }
    failPayment(
      "PSP_REFUND_OUTCOME_UNKNOWN",
      `Payment provider refund outcome unknown; refund ${result.refundId} left PENDING for reconciliation`,
      502,
      error,
    );
  }

  const nextStatus: ResolvedRefundStatus =
    pspRefund.status === "SUCCEEDED" ? "SUCCEEDED" : "PENDING";
  const postRefund = await db.begin("isolation level read committed", async (tx) => {
    const [updated]: { status: ResolvedRefundStatus }[] =
      await tx`UPDATE public.payment_refunds SET status = ${nextStatus}, external_refund_id = COALESCE(${pspRefund.externalRefundId}, external_refund_id) WHERE id = ${result.refundId}::uuid AND status = 'PENDING' RETURNING status`;
    const refundStatus = updated?.status ?? "SUCCEEDED";
    return {
      refundStatus,
      invoiceVoided:
        refundStatus === "SUCCEEDED"
          ? await voidIssuedInvoiceInTx(tx, result.orderId, result.orderStatus)
          : false,
    };
  });
  return {
    ...result,
    externalRefundId: pspRefund.externalRefundId || idempotencyKey,
    ...postRefund,
  };
}

export async function applyWebhookOrderRefund(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  event: Extract<VerifiedWebhookEvent, { type: "order.refunded" | "order.chargeback" }>,
) {
  const kind: PaymentRefundKind = event.type === "order.chargeback" ? "CHARGEBACK" : "REFUND";
  const items =
    event.type === "order.refunded" && event.refundItems?.length
      ? event.refundItems
      : [
          {
            externalRefundId: event.externalRefundId,
            fiatCents: event.fiatCents,
            refundRequestId: event.refundRequestId,
          },
        ];
  const applyRefundItem = (item: {
    externalRefundId: string;
    fiatCents: number;
    refundRequestId?: string | undefined;
  }) =>
    executeOrderRefund(db, quotaGuard, {
      orderId: event.orderId,
      externalOrderId: event.externalOrderId,
      provider: event.provider,
      fiatCents: item.fiatCents,
      fiatCurrency: event.fiatCurrency,
      kind,
      idempotencyKey: item.externalRefundId,
      refundRequestId: item.refundRequestId,
      reserveForPsp: false,
      fromWebhook: true,
    });
  let lastResult = await applyRefundItem(items[0]!);
  let applied = lastResult.applied;
  let refundId = lastResult.refundId || undefined;
  for (const item of items.slice(1)) {
    lastResult = await applyRefundItem(item);
    if (lastResult.applied) {
      applied = true;
      refundId = lastResult.refundId || undefined;
    }
  }
  return { applied, orderId: lastResult.orderId, orderStatus: lastResult.orderStatus, refundId };
}
