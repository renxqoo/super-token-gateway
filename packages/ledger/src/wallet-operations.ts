import type { SQL } from "bun";
import { returnClosedEnterpriseAllocations } from "./enterprise-allocations.ts";
import {
  DomainError,
  POINTS_BONUS_REFUND_REFERENCE_PREFIX,
  POINTS_ORDER_REFERENCE_PREFIX,
  POINTS_REFUND_REFERENCE_PREFIX,
  SERVICE_POINTS,
} from "@gateway/kernel";
import type { LedgerDrizzle } from "./schema.ts";
import type {
  AdjustChargeInput,
  ChargeLotAllocation,
  CreditWalletInput,
  RefundChargeInput,
  WalletPolicy,
  WalletSnapshot,
} from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import {
  parseAtoms,
  parseSignedAtoms,
  sha256Hex,
  computeFreezeReason,
  toWalletRow,
  leaseAdjustedWallet,
  addAvailableWalletFunds,
  insertJournalLines,
  flushDirtyWallets,
  flushDirtyLots,
  expireLotsInMemory,
  type WalletRow,
  type JournalLine,
  walletColumns,
  lockLotsById,
  lockLots,
  timestampMs,
  lotExpired,
} from "./funds.ts";
import {
  countKeySpend,
  flushAndInvalidateApiKeyLeasesTx,
  flushDirtyKeySpends,
  keySpendColumns,
  toKeySpendRow,
  type KeySpendRow,
} from "./key-spend.ts";
import { assertWalletBillingUnit, createWalletAdministration } from "./wallet-administration.ts";
import { normalizeChargeLotAllocations } from "./charge-lot-allocations.ts";
import { collectDebtInTx, findWalletsWithCollectableDebt } from "./wallet-debt.ts";
import {
  flushActiveWalletLeaseSpendTx,
  lockActiveWalletLeaseSpendTx,
  type PendingLeaseSpend,
} from "./leases.ts";

async function lockChargeContext(
  tx: SQL,
  chargeId: string,
): Promise<{
  wallet: WalletRow;
  keySpend: { row: KeySpendRow; heldAtMs: number } | null;
  pendingLeaseSpend: PendingLeaseSpend[];
}> {
  const metaRows = await tx`
    SELECT c.wallet_id, coalesce(h.api_key_id, c.api_key_id) AS api_key_id,
      (coalesce(h.key_reserved_atoms > 0, false) OR c.key_spend_counted) AS counted,
      coalesce(h.created_at, c.created_at) AS held_at
    FROM public.billing_charges c
    LEFT JOIN public.billing_holds h ON h.request_id = c.request_id
    WHERE c.id = ${chargeId}
  `;
  if (!metaRows.length) throw new Error("Charge not found");
  const walletId = String(metaRows[0]!.wallet_id);
  const countedKeyId =
    metaRows[0]!.api_key_id && metaRows[0]!.counted ? String(metaRows[0]!.api_key_id) : null;
  let keySpend: { row: KeySpendRow; heldAtMs: number } | null = null;
  if (countedKeyId) {
    const kRows = await tx`
      SELECT ${keySpendColumns(tx)},
        floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
      FROM public.api_keys
      WHERE id = ${countedKeyId}
      FOR NO KEY UPDATE
    `;
    if (kRows.length > 0) {
      const keyRow = toKeySpendRow({ ...kRows[0]!, now_ms: kRows[0]!.clock_ms });
      await flushAndInvalidateApiKeyLeasesTx(tx, keyRow, "flush_only");
      keySpend = { row: keyRow, heldAtMs: timestampMs(metaRows[0]!.held_at) };
    }
  }
  const pendingLeaseSpend = await lockActiveWalletLeaseSpendTx(tx, walletId);
  const [wallet] = await tx`
    SELECT ${walletColumns(tx)}
    FROM public.wallets
    WHERE id = ${walletId}
    FOR NO KEY UPDATE
  `;
  if (!wallet) throw new Error("Charge not found");
  return { wallet: toWalletRow(wallet), keySpend, pendingLeaseSpend };
}

type RefundChargeResult = {
  operation_id: string;
  replayed: boolean;
  refunded_atoms: string;
  waived_debt_atoms: string;
  expired_atoms: string;
};

export async function refundChargeInTransaction(
  tx: SQL,
  input: Omit<RefundChargeInput, "amount_atoms"> & { amount_atoms?: string },
  chargeAdjustment = false,
): Promise<RefundChargeResult | null> {
  const requestedAtoms = input.amount_atoms === undefined ? null : parseAtoms(input.amount_atoms);
  if (input.amount_atoms !== undefined && (requestedAtoms === null || requestedAtoms <= 0n)) {
    throw new Error("Refund amount must be positive");
  }
  const fingerprint = (amountAtoms: string) =>
    sha256Hex({ charge_id: input.charge_id, amount_atoms: amountAtoms, reason: input.reason });

  const { wallet, keySpend, pendingLeaseSpend } = await lockChargeContext(tx, input.charge_id);
  const chRows = await tx`
      SELECT id, request_id, billing_account_id, wallet_id, api_key_id, model, operation, currency,
        customer_atoms::text, funded_atoms::text, debt_atoms::text, refunded_atoms::text,
        debt_refunded_atoms::text, primary_lot_id::text, lot_allocations, created_at::text
      FROM public.billing_charges WHERE id = ${input.charge_id} FOR UPDATE
    `;
  if (!chRows.length) throw new Error("Charge not found");
  const ch = chRows[0]!;
  const customerAtoms = BigInt(String(ch.customer_atoms));
  const alreadyRefunded = BigInt(String(ch.refunded_atoms));
  const remaining = customerAtoms - alreadyRefunded;
  if (requestedAtoms === null && remaining <= 0n) return null;

  const kind = chargeAdjustment ? "ADJUST" : "REFUND";
  const requestedFingerprint =
    input.amount_atoms === undefined ? null : fingerprint(input.amount_atoms);
  const existingOp = await tx`
      SELECT id, amount_atoms > 0 AND kind = 'ADJUST' AS positive_adjustment, fingerprint, receipt
      FROM public.funding_operations
      WHERE side = 'CUSTOMER' AND entity_id = ${ch.id} AND external_ref = ${input.external_ref}
        AND (kind = ${kind} OR (${chargeAdjustment} AND kind = 'REFUND'
          AND payload @> '{"unclassified_refund":true}'::jsonb))
      ORDER BY (fingerprint = ${requestedFingerprint}) DESC NULLS LAST, (kind = ${kind}) DESC LIMIT 1
    `;
  if (existingOp.length > 0) {
    if (
      existingOp[0]!.positive_adjustment ||
      requestedFingerprint === null ||
      String(existingOp[0]!.fingerprint) !== requestedFingerprint
    ) {
      throw new DomainError(
        chargeAdjustment ? "adjustment_conflict" : "refund_external_ref_conflict",
        "Charge external_ref conflict",
      );
    }
    const rec = existingOp[0]!.receipt as {
      refunded_atoms: string;
      waived_debt_atoms: string;
      expired_atoms: string;
    };
    return {
      operation_id: String(existingOp[0]!.id),
      replayed: true,
      refunded_atoms: rec.refunded_atoms,
      waived_debt_atoms: rec.waived_debt_atoms,
      expired_atoms: rec.expired_atoms,
    };
  }

  const atoms = requestedAtoms ?? remaining;
  if (atoms > remaining) {
    throw new Error("Refund exceeds remaining refundable charge amount");
  }

  if (pendingLeaseSpend.length > 0) {
    await flushActiveWalletLeaseSpendTx(tx, wallet, pendingLeaseSpend);
  }

  const chargeDebt = BigInt(String(ch.debt_atoms));
  const waivedDebt = atoms < chargeDebt ? atoms : chargeDebt;
  let rem = atoms - waivedDebt;
  const refundedFromFunded = rem;

  const allocs = normalizeChargeLotAllocations(
    ch.lot_allocations as ChargeLotAllocation[] | null | undefined,
    ch.primary_lot_id ? String(ch.primary_lot_id) : null,
    String(ch.funded_atoms),
  );
  const lotIds = allocs.map((a) => a.lot_id);
  const lotsById = await lockLotsById(tx, lotIds);

  const lines: { account: string; atoms: bigint }[] = [
    { account: "system:revenue", atoms: -atoms },
  ];
  if (waivedDebt > 0n) lines.push({ account: "system:receivable", atoms: waivedDebt });

  let availBack = 0n;
  let expBack = 0n;
  for (let idx = allocs.length - 1; idx >= 0 && rem > 0n; idx--) {
    const a = allocs[idx]!;
    const refundable = BigInt(a.amount_atoms) - BigInt(a.refunded_atoms);
    if (refundable <= 0n) continue;
    const take = rem < refundable ? rem : refundable;
    rem -= take;
    a.refunded_atoms = (BigInt(a.refunded_atoms) + take).toString();
    const lot = lotsById.get(a.lot_id)!;
    lot.spent_atoms -= take;
    if (lotExpired(lot)) {
      lot.expired_atoms += take;
      expBack += take;
      lines.push({ account: `lot:${lot.id}:expired`, atoms: take });
    } else {
      lot.available_atoms += take;
      availBack += take;
      lines.push({ account: `lot:${lot.id}:available`, atoms: take });
    }
    lot.dirty = true;
  }
  if (rem !== 0n) throw new Error("Refund allocation invariant violation");

  await addAvailableWalletFunds(tx, wallet, availBack);
  wallet.expired_atoms += expBack;
  wallet.spent_atoms -= refundedFromFunded;
  wallet.debt_atoms -= waivedDebt;
  wallet.freeze_reason = computeFreezeReason(wallet);
  wallet.dirty = true;

  if (keySpend) {
    countKeySpend(keySpend.row, keySpend.heldAtMs, -atoms);
    await flushDirtyKeySpends(tx, [keySpend.row]);
  }

  await flushDirtyLots(tx, lotsById.values());
  const enterpriseReturnJournals: JournalLine[] = [];
  if ([...lotsById.values()].some((lot) => lot.enterprise_allocation_id !== null)) {
    await returnClosedEnterpriseAllocations(tx, [wallet.id], enterpriseReturnJournals);
  }
  await flushDirtyWallets(tx, [wallet]);

  const opId = crypto.randomUUID();
  await tx`
      UPDATE public.billing_charges
      SET debt_atoms = ${(chargeDebt - waivedDebt).toString()}::numeric,
          outcome = CASE WHEN outcome = 'DEBT' AND debt_atoms = ${waivedDebt.toString()}::numeric
            THEN 'SETTLED' ELSE outcome END,
          debt_refunded_atoms = ${(BigInt(String(ch.debt_refunded_atoms)) + waivedDebt).toString()}::numeric,
          refunded_atoms = ${(alreadyRefunded + atoms).toString()}::numeric,
          primary_lot_id = NULL,
          lot_allocations = ${allocs}::jsonb
      WHERE id = ${ch.id} AND created_at = ${String(ch.created_at)}::timestamptz
    `;
  await insertJournalLines(tx, [
    ...enterpriseReturnJournals,
    ...lines.map((line, ord) => ({
      journal_id: opId,
      ordinal: ord,
      side: "CUSTOMER" as const,
      entity_id: wallet.id,
      request_id: String(ch.request_id),
      reference: `refund:${input.external_ref}`,
      kind: "REFUND" as const,
      currency: wallet.currency,
      account: line.account,
      atoms: line.atoms,
    })),
  ]);
  const receipt = {
    refunded_atoms: atoms.toString(),
    waived_debt_atoms: waivedDebt.toString(),
    expired_atoms: expBack.toString(),
  };
  const opPayload = {
    billing_account_id: String(ch.billing_account_id),
    wallet_id: wallet.id,
    charge_id: String(ch.id),
  };
  await tx`
    INSERT INTO public.funding_operations (id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, reason, payload, receipt)
    VALUES (${opId}, 'CUSTOMER', ${ch.id}, ${kind}, ${input.external_ref}, ${fingerprint(input.amount_atoms ?? atoms.toString())}, ${(chargeAdjustment ? -atoms : atoms).toString()}::numeric, ${wallet.currency}, ${input.reason}, ${opPayload}::jsonb, ${chargeAdjustment ? { ...receipt, delta_atoms: (-atoms).toString() } : receipt}::jsonb)`;
  const outboxPayload = {
    operation_id: opId,
    charge_id: String(ch.id),
    request_id: String(ch.request_id),
    billing_account_id: String(ch.billing_account_id),
    api_key_id: ch.api_key_id ? String(ch.api_key_id) : null,
    model: String(ch.model),
    operation: String(ch.operation),
    currency: wallet.currency,
    refunded_atoms: atoms.toString(),
    delta_atoms: (-atoms).toString(),
    reason: input.reason,
  };
  await tx`
      INSERT INTO public.outbox_events (event_id, kind, request_id, billing_account_id, payload)
      VALUES (${crypto.randomUUID()}::uuid, 'billing.refunded', ${ch.request_id}::uuid, ${ch.billing_account_id}::uuid, ${outboxPayload}::jsonb)
    `;

  if (availBack > 0n && wallet.debt_atoms > 0n) {
    await collectDebtInTx(tx, wallet.id);
  }

  return {
    operation_id: opId,
    replayed: false,
    ...receipt,
  };
}

async function expireWalletLotsInTx(tx: SQL, wallet: WalletRow, outJournals?: JournalLine[]) {
  const lots = await lockLots(
    tx,
    tx`wallet_id = ${wallet.id} AND available_atoms > 0 AND expires_at <= statement_timestamp()`,
  );
  const journals: JournalLine[] = outJournals ?? [];
  if (expireLotsInMemory(wallet, lots, journals) === 0n) return false;
  await flushDirtyWallets(tx, [wallet]);
  await flushDirtyLots(tx, lots);
  if (!outJournals) await insertJournalLines(tx, journals);
  return true;
}

export function createWalletOperations(
  db: SQL,
  orm: LedgerDrizzle,
  invalidateWallet: LeaseManager["invalidateWallet"],
) {
  async function refundCharge(input: RefundChargeInput): Promise<RefundChargeResult> {
    const result = await db.begin((tx) => refundChargeInTransaction(tx, input));
    if (!result) throw new Error("Refund amount must be positive");
    return result;
  }

  async function lockCreditWallet(
    tx: SQL,
    accountId: string,
    currency: string,
    receiptOnly = false,
  ) {
    if (!receiptOnly) {
      await assertWalletBillingUnit(tx, accountId, currency);
      await tx`
      INSERT INTO public.wallets (id, billing_account_id, currency)
      VALUES (${crypto.randomUUID()}, ${accountId}, ${currency})
      ON CONFLICT (billing_account_id, currency) DO NOTHING
    `;
    }
    const [row] = await tx`
      SELECT ${walletColumns(tx)}
      FROM public.wallets
      WHERE billing_account_id = ${accountId} AND currency = ${currency}
      ${receiptOnly ? tx`` : tx`FOR NO KEY UPDATE`}
    `;
    if (!row) throw new DomainError("credit_receipt_not_found", "Credit receipt not found");
    return toWalletRow(row);
  }

  return {
    refundCharge,
    async finalizePointRefund(accountId: string, refundId: string): Promise<void> {
      await db.begin(async (tx) => {
        const wallet = await lockCreditWallet(tx, accountId, SERVICE_POINTS);
        const cash = POINTS_REFUND_REFERENCE_PREFIX + refundId;
        const bonus = POINTS_BONUS_REFUND_REFERENCE_PREFIX + refundId;
        await tx`
          DELETE FROM public.point_refund_capacity
          WHERE wallet_id = ${wallet.id}::uuid AND external_ref IN (${cash}, ${bonus})
        `;
      });
    },
    async blockPointPurchaseCredit(accountId: string, orderId: string): Promise<void> {
      const externalRef = POINTS_ORDER_REFERENCE_PREFIX + orderId.toLowerCase();
      await db.begin(async (tx) => {
        const wallet = await lockCreditWallet(tx, accountId, SERVICE_POINTS);
        const [credit] = await tx`
          SELECT 1 FROM public.funding_operations
          WHERE side = 'CUSTOMER' AND entity_id = ${wallet.id}
            AND kind = 'CREDIT' AND external_ref = ${externalRef}
        `;
        if (credit) {
          throw new DomainError(
            "point_purchase_already_credited",
            "Points were already issued for this order",
          );
        }
        await tx`
          INSERT INTO public.point_purchase_credit_blocks (wallet_id, external_ref)
          VALUES (${wallet.id}, ${externalRef})
          ON CONFLICT DO NOTHING
        `;
      });
    },
    async creditWallet(
      input: CreditWalletInput,
      receiptOnly = false,
    ): Promise<{
      lot_id: string;
      wallet_id: string;
      replayed: boolean;
      available_atoms: string;
      debt_collected_charges: number;
    }> {
      const atoms = parseAtoms(input.amount_atoms);
      if (atoms === null || atoms <= 0n) {
        throw new Error("Credit amount must be a positive integer");
      }
      if (!receiptOnly) invalidateWallet(input.billing_account_id, input.currency);
      const fingerprint = sha256Hex({
        billing_account_id: input.billing_account_id,
        currency: input.currency,
        amount_atoms: input.amount_atoms,
        kind: input.kind,
        priority: input.priority ?? 100,
        expires_at: input.expires_at ?? null,
        models: input.models ?? [],
        operations: input.operations ?? [],
      });
      const readOrIssueCredit = async (tx: SQL) => {
        const wallet = await lockCreditWallet(
          tx,
          input.billing_account_id,
          input.currency,
          receiptOnly,
        );
        const existingOp = await tx`
          SELECT fingerprint, reason, receipt FROM public.funding_operations
          WHERE side = 'CUSTOMER' AND entity_id = ${wallet.id} AND kind = 'CREDIT' AND external_ref = ${input.external_ref}
        `;
        if (existingOp.length > 0) {
          if (
            String(existingOp[0]!.fingerprint) !== fingerprint ||
            existingOp[0]!.reason !== (input.reason ?? "")
          ) {
            throw new DomainError(
              "credit_external_ref_conflict",
              "Credit external_ref conflict with different payload",
            );
          }
          const rec = existingOp[0]!.receipt as {
            lot_id: string;
            available_atoms?: string;
            debt_collected_charges?: number;
          };
          return {
            lot_id: rec.lot_id,
            wallet_id: wallet.id,
            replayed: true,
            available_atoms: rec.available_atoms ?? wallet.available_atoms.toString(),
            debt_collected_charges: rec.debt_collected_charges ?? 0,
          };
        }
        if (receiptOnly)
          throw new DomainError("credit_receipt_not_found", "Credit receipt not found");

        if (
          input.currency === SERVICE_POINTS &&
          input.kind === "CASH" &&
          (!input.external_ref.startsWith(POINTS_ORDER_REFERENCE_PREFIX) ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
              input.external_ref.slice(POINTS_ORDER_REFERENCE_PREFIX.length),
            ))
        ) {
          throw new DomainError(
            "points_manual_credit_unsupported",
            "Paid points require an order reference",
          );
        }
        if (input.currency === SERVICE_POINTS && input.kind === "CASH" && input.expires_at) {
          throw new DomainError("invalid_billing_unit", "Paid points do not expire");
        }
        if (
          input.currency === SERVICE_POINTS &&
          input.external_ref.startsWith(POINTS_ORDER_REFERENCE_PREFIX)
        ) {
          const [blocked] = await tx`
            SELECT 1 FROM public.point_purchase_credit_blocks
            WHERE wallet_id = ${wallet.id} AND external_ref = ${input.external_ref}
          `;
          if (blocked) {
            throw new DomainError(
              "point_purchase_credit_blocked",
              "This payment was reserved for a refund",
            );
          }
        }
        const expiredJournals: JournalLine[] = [];
        try {
          await addAvailableWalletFunds(tx, wallet, atoms);
        } catch (error) {
          if (
            wallet.currency !== SERVICE_POINTS ||
            !(error instanceof DomainError) ||
            error.code !== "wallet_balance_limit_exceeded"
          )
            throw error;
          if (!(await expireWalletLotsInTx(tx, wallet, expiredJournals))) throw error;
          await addAvailableWalletFunds(tx, wallet, atoms);
        }
        const lotId = crypto.randomUUID();
        const opId = crypto.randomUUID();
        const priority = input.priority ?? 100;
        const models = input.models ?? [];
        const operations = input.operations ?? [];
        const expiresAt = input.expires_at ?? null;

        await tx`
          INSERT INTO public.wallet_lots (id, wallet_id, external_ref, kind, priority, models, operations, expires_at, issued_atoms, available_atoms)
          VALUES (${lotId}, ${wallet.id}, ${input.external_ref}, ${input.kind}, ${priority}, ${models}, ${operations}, ${expiresAt}::timestamptz, ${atoms.toString()}::numeric, ${atoms.toString()}::numeric)
        `;
        await flushDirtyWallets(tx, [wallet]);

        const collected = await collectDebtInTx(tx, wallet.id);
        const jid = crypto.randomUUID();
        await insertJournalLines(tx, [
          ...expiredJournals,
          {
            journal_id: jid,
            ordinal: 0,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: null,
            reference: `credit:${input.external_ref}`,
            kind: "CREDIT",
            currency: wallet.currency,
            account: `lot:${lotId}:available`,
            atoms,
          },
          {
            journal_id: jid,
            ordinal: 1,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: null,
            reference: `credit:${input.external_ref}`,
            kind: "CREDIT",
            currency: wallet.currency,
            account: "system:funding",
            atoms: -atoms,
          },
        ]);
        const refreshed =
          await tx`SELECT available_atoms::text FROM public.wallets WHERE id = ${wallet.id}`;
        const receipt = {
          lot_id: lotId,
          wallet_id: wallet.id,
          amount_atoms: atoms.toString(),
          available_atoms: String(refreshed[0]!.available_atoms),
          debt_collected_charges: collected,
          kind: input.kind,
        };
        const payload = {
          kind: input.kind,
          billing_account_id: input.billing_account_id,
          priority,
          expires_at: expiresAt,
        };
        await tx`
          INSERT INTO public.funding_operations (id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, reason, payload, receipt)
          VALUES (${opId}, 'CUSTOMER', ${wallet.id}, 'CREDIT', ${input.external_ref}, ${fingerprint}, ${atoms.toString()}::numeric, ${wallet.currency}, ${input.reason ?? ""}, ${payload}::jsonb, ${receipt}::jsonb)
        `;
        return {
          lot_id: lotId,
          wallet_id: wallet.id,
          replayed: false,
          available_atoms: receipt.available_atoms,
          debt_collected_charges: receipt.debt_collected_charges,
        };
      };
      return receiptOnly ? db.begin("read only", readOrIssueCredit) : db.begin(readOrIssueCredit);
    },

    async adjustCharge(input: AdjustChargeInput): Promise<{
      operation_id: string;
      replayed: boolean;
      delta_atoms: string;
    }> {
      const delta = parseSignedAtoms(input.delta_atoms);
      if (delta === null || delta === 0n) throw new Error("Adjustment delta must be non-zero");
      if (delta < 0n) {
        const res = await db.begin((tx) =>
          refundChargeInTransaction(tx, { ...input, amount_atoms: (-delta).toString() }, true),
        );
        if (!res) throw new Error("Adjustment refund did not apply");
        return {
          operation_id: res.operation_id,
          replayed: res.replayed,
          delta_atoms: delta.toString(),
        };
      }
      const fingerprint = sha256Hex({
        charge_id: input.charge_id,
        delta_atoms: input.delta_atoms,
        reason: input.reason,
      });
      return db.begin(async (tx) => {
        const { wallet, keySpend, pendingLeaseSpend } = await lockChargeContext(
          tx,
          input.charge_id,
        );
        const chRows = await tx`
          SELECT id, request_id, billing_account_id, wallet_id, api_key_id, model, operation, currency,
            customer_atoms::text, debt_atoms::text, created_at::text
          FROM public.billing_charges WHERE id = ${input.charge_id} FOR UPDATE
        `;
        if (!chRows.length) throw new Error("Charge not found");
        const ch = chRows[0]!;
        const [enterpriseHold] = await tx`
          SELECT 1 FROM public.billing_holds
          WHERE request_id = ${ch.request_id} AND enterprise_member_id IS NOT NULL
        `;
        if (enterpriseHold) {
          throw new DomainError(
            "enterprise_charge_limit",
            "Enterprise charges cannot exceed authorized funds",
          );
        }
        const existingOp = await tx`
          SELECT id, kind, fingerprint FROM public.funding_operations
          WHERE side = 'CUSTOMER' AND entity_id = ${ch.id} AND external_ref = ${input.external_ref}
            AND (kind = 'ADJUST' OR (kind = 'REFUND' AND payload @> '{"unclassified_refund":true}'::jsonb))
          ORDER BY (kind = 'ADJUST') DESC LIMIT 1
        `;
        if (existingOp.length > 0) {
          if (
            existingOp[0]!.kind !== "ADJUST" ||
            String(existingOp[0]!.fingerprint) !== fingerprint
          ) {
            throw new DomainError("adjustment_conflict", "Charge external_ref conflict");
          }
          return {
            operation_id: String(existingOp[0]!.id),
            replayed: true,
            delta_atoms: delta.toString(),
          };
        }
        if (pendingLeaseSpend.length > 0) {
          await flushActiveWalletLeaseSpendTx(tx, wallet, pendingLeaseSpend);
        }
        if (keySpend) {
          countKeySpend(keySpend.row, keySpend.heldAtMs, delta);
          await flushDirtyKeySpends(tx, [keySpend.row]);
        }
        wallet.debt_atoms += delta;
        wallet.freeze_reason = computeFreezeReason(wallet);
        wallet.dirty = true;
        await flushDirtyWallets(tx, [wallet]);
        const opId = crypto.randomUUID();
        await tx`UPDATE public.billing_charges
          SET customer_atoms = ${(BigInt(String(ch.customer_atoms)) + delta).toString()}::numeric,
              debt_atoms = ${(BigInt(String(ch.debt_atoms)) + delta).toString()}::numeric,
              outcome = 'DEBT' WHERE id = ${ch.id} AND created_at = ${String(ch.created_at)}::timestamptz`;
        await insertJournalLines(tx, [
          {
            journal_id: opId,
            ordinal: 0,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: String(ch.request_id),
            reference: `adjust:${input.external_ref}`,
            kind: "ADJUST",
            currency: wallet.currency,
            account: "system:receivable",
            atoms: -delta,
          },
          {
            journal_id: opId,
            ordinal: 1,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: String(ch.request_id),
            reference: `adjust:${input.external_ref}`,
            kind: "ADJUST",
            currency: wallet.currency,
            account: "system:revenue",
            atoms: delta,
          },
        ]);
        const opPayload = {
          billing_account_id: String(ch.billing_account_id),
          wallet_id: wallet.id,
          charge_id: String(ch.id),
        };
        await tx`INSERT INTO public.funding_operations (id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, reason, payload, receipt)
          VALUES (${opId}, 'CUSTOMER', ${ch.id}, 'ADJUST', ${input.external_ref}, ${fingerprint}, ${delta.toString()}::numeric, ${wallet.currency}, ${input.reason}, ${opPayload}::jsonb, ${{ delta_atoms: delta.toString() }}::jsonb)`;
        const adjustPayload = {
          operation_id: opId,
          charge_id: String(ch.id),
          request_id: String(ch.request_id),
          billing_account_id: String(ch.billing_account_id),
          api_key_id: ch.api_key_id ? String(ch.api_key_id) : null,
          model: String(ch.model),
          operation: String(ch.operation),
          currency: wallet.currency,
          delta_atoms: delta.toString(),
          reason: input.reason,
        };
        await tx`
          INSERT INTO public.outbox_events (event_id, kind, request_id, billing_account_id, payload)
          VALUES (${crypto.randomUUID()}::uuid, 'billing.adjusted', ${ch.request_id}::uuid, ${ch.billing_account_id}::uuid, ${adjustPayload}::jsonb)
        `;
        await collectDebtInTx(tx, wallet.id);
        if (wallet.currency === SERVICE_POINTS) {
          const [unfunded] = await tx`
            SELECT 1 FROM public.wallets WHERE id = ${wallet.id} AND debt_atoms > 0
          `;
          if (unfunded) {
            throw new DomainError(
              "insufficient_balance",
              "Points charge adjustments require sufficient prepaid funds",
            );
          }
        }
        return { operation_id: opId, replayed: false, delta_atoms: delta.toString() };
      });
    },

    async configureWalletCredit(input: {
      billing_account_id: string;
      currency: string;
      expected_version: string;
      credit_limit_atoms: string;
      policy?: WalletPolicy;
    }): Promise<WalletSnapshot> {
      const limit = parseAtoms(input.credit_limit_atoms);
      if (limit === null) throw new Error("Invalid credit_limit_atoms");
      if (
        input.currency === SERVICE_POINTS &&
        (limit !== 0n || (input.policy !== undefined && input.policy !== "GIFT_FIRST"))
      ) {
        throw new DomainError(
          "invalid_billing_unit",
          "Points wallets are prepaid and spend gift points first",
        );
      }
      invalidateWallet(input.billing_account_id, input.currency);
      return db.begin(async (tx) => {
        const rows = await tx`
          SELECT ${walletColumns(tx)}
          FROM public.wallets
          WHERE billing_account_id = ${input.billing_account_id} AND currency = ${input.currency}
          FOR NO KEY UPDATE
        `;
        if (!rows.length) throw new Error("Wallet not found");
        const w = toWalletRow(rows[0]!);
        if (w.credit_policy_version.toString() !== input.expected_version) {
          throw new DomainError("credit_policy_version_conflict", "Credit policy version conflict");
        }
        w.credit_limit_atoms = limit;
        w.credit_policy_version += 1n;
        if (input.policy) w.policy = input.policy;
        w.freeze_reason = computeFreezeReason(w);
        await tx`
          UPDATE public.wallets
          SET credit_limit_atoms = ${w.credit_limit_atoms.toString()}::numeric,
              credit_policy_version = ${w.credit_policy_version.toString()}::numeric,
              policy = ${w.policy},
              freeze_reason = ${w.freeze_reason}
          WHERE id = ${w.id}
        `;
        return leaseAdjustedWallet(tx, w);
      });
    },

    async expireAllLots(limit = 100): Promise<number> {
      const targetWallets = await db`
        SELECT DISTINCT wallet_id FROM public.wallet_lots
        WHERE available_atoms > 0 AND expires_at IS NOT NULL AND expires_at <= now()
        LIMIT ${limit}
      `;
      let totalWallets = 0;
      for (const row of targetWallets) {
        const wid = String(row.wallet_id);
        const expired = await db.begin(async (tx) => {
          const wRows = await tx`
            SELECT ${walletColumns(tx)}
            FROM public.wallets WHERE id = ${wid} FOR NO KEY UPDATE
          `;
          return wRows.length > 0 && expireWalletLotsInTx(tx, toWalletRow(wRows[0]!));
        });
        if (expired) totalWallets++;
      }
      return totalWallets;
    },

    async collectAllDebts(limit = 50): Promise<number> {
      const rows = await findWalletsWithCollectableDebt(db, limit);
      let total = 0;
      for (const r of rows) {
        total += await db.begin((tx) => collectDebtInTx(tx, String(r.id)));
      }
      return total;
    },

    ...createWalletAdministration({ invalidateWallet, db, orm }),
  };
}
