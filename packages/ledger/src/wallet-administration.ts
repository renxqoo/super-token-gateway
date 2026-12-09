import type {
  AdjustWalletInput,
  AdjustWalletResult,
  SetWalletFreezeInput,
  WalletSnapshot,
} from "./types.ts";
import {
  parseSignedAtoms,
  sha256Hex,
  toWalletRow,
  computeFreezeReason,
  leaseAdjustedWallet,
  addAvailableWalletFunds,
  flushDirtyWallets,
  insertJournalLines,
  sortLots,
  type JournalLine,
  expireLotsInMemory,
  flushDirtyLots,
  walletColumns,
  lockLots,
  lotExpired,
} from "./funds.ts";
import {
  DomainError,
  POINTS_BONUS_REFUND_REFERENCE_PREFIX,
  POINTS_REFUND_REFERENCE_PREFIX,
  SERVICE_POINTS,
} from "@gateway/kernel";
import { returnClosedEnterpriseAllocations } from "./enterprise-allocations.ts";
import { collectDebtInTx } from "./wallet-debt.ts";
import {
  flushActiveWalletLeaseSpendTx,
  lockActiveWalletLeaseSpendTx,
  type PendingLeaseSpend,
} from "./leases.ts";
import { createWalletQueryOperations } from "./wallet-queries.ts";
import { type LedgerDrizzle } from "./schema.ts";
import type { SQL } from "bun";

export async function assertWalletBillingUnit(tx: SQL, accountId: string, unit: string) {
  const [account] = await tx<{ currency: string }[]>`
    SELECT currency FROM public.billing_accounts WHERE id = ${accountId}::uuid
  `;
  if (!account) throw new DomainError("not_found", "Billing account not found");
  if ((account.currency === SERVICE_POINTS) !== (unit === SERVICE_POINTS)) {
    throw new DomainError(
      "invalid_billing_unit",
      "Wallet unit must match the billing account type",
    );
  }
}

type AdjustmentReceipt = Omit<
  AdjustWalletResult,
  "operation_id" | "replayed" | "debt_collected_charges"
> & { rejection_code?: "enterprise_bonus_allocated" };

export function createWalletAdministration({
  invalidateWallet,
  db,
  orm,
}: {
  invalidateWallet: (billingAccountId: string, currency: string) => void;
  db: SQL;
  orm: LedgerDrizzle;
}) {
  return {
    async adjustWallet(input: AdjustWalletInput): Promise<AdjustWalletResult> {
      const delta = parseSignedAtoms(input.delta_atoms);
      if (delta === null || delta === 0n) {
        throw new DomainError("validation_error", "Wallet adjustment delta_atoms must be non-zero");
      }
      const lotKind = delta > 0n ? (input.lot_kind ?? "CASH") : (input.lot_kind ?? null);
      const forceDebt = Boolean(input.force_debt);
      const points = input.currency === SERVICE_POINTS;
      const targetLotId = input.target_lot_id?.toLowerCase();
      const { reverse_adjustment_ref: reverseRef } = input;
      const refundDebit = input.point_refund_debit === true;
      if (
        refundDebit &&
        (!points ||
          !targetLotId ||
          delta >= 0n ||
          forceDebt ||
          (lotKind === "CASH"
            ? !input.external_ref.startsWith(POINTS_REFUND_REFERENCE_PREFIX)
            : lotKind !== "GRANT" ||
              !input.external_ref.startsWith(POINTS_BONUS_REFUND_REFERENCE_PREFIX)))
      ) {
        throw new DomainError("invalid_lot_adjustment", "Invalid points refund debit");
      }
      if (points && delta > 0n && !reverseRef) {
        throw new DomainError(
          "points_manual_credit_unsupported",
          "Issue a points grant for compensation",
        );
      }
      if (
        (targetLotId || reverseRef) &&
        (!targetLotId ||
          !points ||
          lotKind === null ||
          forceDebt ||
          (delta > 0n && (!reverseRef || input.external_ref !== `restore:${reverseRef}`)) ||
          (delta < 0n && reverseRef))
      ) {
        throw new DomainError("invalid_lot_adjustment", "Invalid points lot adjustment");
      }
      invalidateWallet(input.billing_account_id, input.currency);
      const intent = {
        billing_account_id: input.billing_account_id,
        currency: input.currency,
        delta_atoms: input.delta_atoms,
        lot_kind: lotKind,
        force_debt: forceDebt,
        reason: input.reason,
        ...(targetLotId ? { target_lot_id: targetLotId } : {}),
        ...(reverseRef ? { reverse_adjustment_ref: reverseRef } : {}),
      };
      const refundIntent = refundDebit ? { point_refund_debit: true } : {};
      const fingerprint = sha256Hex({ ...intent, ...refundIntent });

      const result = await db.begin<AdjustWalletResult & AdjustmentReceipt>(async (tx) => {
        await assertWalletBillingUnit(tx, input.billing_account_id, input.currency);
        await tx`
          INSERT INTO public.wallets (id, billing_account_id, currency)
          VALUES (${crypto.randomUUID()}, ${input.billing_account_id}::uuid, ${input.currency})
          ON CONFLICT (billing_account_id, currency) DO NOTHING
        `;
        let pendingLeaseSpend: PendingLeaseSpend[] = [];
        if (delta < 0n) {
          const wIdRows = await tx<{ id: string }[]>`
            SELECT id::text AS id
            FROM public.wallets
            WHERE billing_account_id = ${input.billing_account_id}::uuid AND currency = ${input.currency}
          `;
          if (wIdRows.length > 0) {
            pendingLeaseSpend = await lockActiveWalletLeaseSpendTx(tx, wIdRows[0]!.id);
          }
        }
        const wRows = await tx`
          SELECT ${walletColumns(tx)}
          FROM public.wallets
          WHERE billing_account_id = ${input.billing_account_id}::uuid AND currency = ${input.currency}
          FOR NO KEY UPDATE
        `;
        if (!wRows.length) throw new DomainError("wallet_not_found", "Wallet not found");
        const wallet = toWalletRow(wRows[0]!);

        const existingOp = await tx`
          SELECT id, fingerprint, receipt, payload ? 'lot_kind_enforced' AS scoped_lots,
            payload->>'target_lot_id' AS target_lot_id
          FROM public.funding_operations
          WHERE side = 'CUSTOMER' AND entity_id = ${wallet.id}::uuid
            AND kind = 'ADJUST' AND external_ref = ${input.external_ref}
        `;
        if (existingOp.length > 0) {
          const original = existingOp[0]!;
          const saved = String(original.fingerprint);
          const storedTarget = original.target_lot_id as string | null;
          const legacyIntent =
            storedTarget && storedTarget.toLowerCase() === targetLotId
              ? { ...intent, target_lot_id: storedTarget }
              : intent;
          const matches =
            saved === fingerprint ||
            (legacyIntent !== intent && saved === sha256Hex({ ...legacyIntent, ...refundIntent }));
          const legacyUnspecified =
            !original.scoped_lots &&
            lotKind === null &&
            saved === sha256Hex({ ...intent, lot_kind: "CASH" });
          const rec = original.receipt as AdjustmentReceipt;
          const legacyRefund =
            refundDebit &&
            typeof rec.funded_atoms === "string" &&
            BigInt(rec.funded_atoms) > 0n &&
            (lotKind === "GRANT"
              ? BigInt(rec.funded_atoms) <= -delta
              : BigInt(rec.funded_atoms) === -delta) &&
            saved === sha256Hex({ ...legacyIntent, delta_atoms: rec.delta_atoms });
          if (!matches && !legacyUnspecified && !legacyRefund) {
            throw new DomainError("adjustment_conflict", "Wallet adjustment external_ref conflict");
          }
          if (refundDebit && lotKind === "CASH") {
            const [restored] = await tx`
              SELECT 1 FROM public.funding_operations
              WHERE side = 'CUSTOMER' AND entity_id = ${wallet.id}::uuid AND kind = 'ADJUST'
                AND external_ref = ${`restore:${input.external_ref}`}
            `;
            if (restored) {
              return {
                operation_id: String(original.id),
                wallet_id: wallet.id,
                replayed: true,
                delta_atoms: "0",
                lot_id: rec.lot_id,
                funded_atoms: "0",
                debt_delta_atoms: "0",
                available_atoms: rec.available_atoms,
                debt_atoms: rec.debt_atoms,
                freeze_reason: rec.freeze_reason,
                debt_collected_charges: 0,
              };
            }
          }
          return {
            ...rec,
            operation_id: String(original.id),
            wallet_id: wallet.id,
            replayed: true,
            debt_collected_charges: 0,
          };
        }

        const opId = crypto.randomUUID();
        const recordAdjustment = async (
          receipt: AdjustmentReceipt,
          debtCollectedCharges: number,
        ): Promise<AdjustWalletResult & AdjustmentReceipt> => {
          const payload = {
            actor: input.actor ?? null,
            billing_account_id: input.billing_account_id,
            lot_kind: lotKind,
            lot_kind_enforced: delta < 0,
            force_debt: delta < 0n && forceDebt,
            ...(targetLotId ? { target_lot_id: targetLotId } : {}),
            ...(reverseRef ? { reverse_adjustment_ref: reverseRef } : {}),
            ...(refundDebit ? { point_refund_debit: true } : {}),
          };
          await tx`
            INSERT INTO public.funding_operations (
              id, side, entity_id, kind, external_ref, fingerprint,
              amount_atoms, currency, reason, payload, receipt
            )
            VALUES (
              ${opId}::uuid, 'CUSTOMER', ${wallet.id}::uuid, 'ADJUST',
              ${input.external_ref}, ${fingerprint}, ${receipt.delta_atoms}::numeric,
              ${wallet.currency}, ${input.reason}, ${payload}::jsonb, ${receipt}::jsonb
            )
          `;
          if (refundDebit && receipt.funded_atoms !== "0") {
            await tx`
              INSERT INTO public.point_refund_capacity (wallet_id, external_ref, atoms)
              VALUES (${wallet.id}::uuid, ${input.external_ref}, ${receipt.funded_atoms}::numeric)
            `;
          }
          return {
            operation_id: opId,
            replayed: false,
            ...receipt,
            debt_collected_charges: debtCollectedCharges,
          };
        };
        if (delta > 0n) {
          const lotId = targetLotId ?? crypto.randomUUID();
          let expired = 0n;
          if (reverseRef) {
            const [debit] = await tx`
              SELECT 1 FROM public.funding_operations WHERE side = 'CUSTOMER'
                AND entity_id = ${wallet.id}::uuid AND kind = 'ADJUST' AND external_ref = ${reverseRef}
                AND amount_atoms = ${(-delta).toString()}::numeric
                AND lower(payload->>'target_lot_id') = ${lotId}
            `;
            const [lot] = await lockLots(
              tx,
              tx`wallet_id = ${wallet.id}::uuid AND id = ${lotId}::uuid`,
            );
            let restored = false;
            if (debit && lot?.kind === lotKind) {
              expired = lotExpired(lot) ? delta : 0n;
              const [updated] = await tx`
                UPDATE public.wallet_lots
                SET adjusted_atoms = adjusted_atoms - ${delta.toString()}::numeric,
                  available_atoms = available_atoms + ${(delta - expired).toString()}::numeric,
                  expired_atoms = expired_atoms + ${expired.toString()}::numeric
                WHERE id = ${lotId}::uuid AND adjusted_atoms >= ${delta.toString()}::numeric
                RETURNING id
              `;
              restored = Boolean(updated);
            }
            if (!restored) {
              throw new DomainError(
                "adjustment_conflict",
                "Original points refund debit not found",
              );
            }
            await tx`
              DELETE FROM public.point_refund_capacity
              WHERE wallet_id = ${wallet.id}::uuid AND external_ref = ${reverseRef}
            `;
          } else {
            await tx`
              INSERT INTO public.wallet_lots (
                id, wallet_id, external_ref, kind, priority, models, operations, expires_at, issued_atoms, available_atoms
              )
              VALUES (
                ${lotId}::uuid, ${wallet.id}::uuid, ${`adjust:${input.external_ref}`},
                ${lotKind}, 100, '{}'::text[], '{}'::text[], NULL,
                ${delta.toString()}::numeric, ${delta.toString()}::numeric
              )
            `;
          }
          await addAvailableWalletFunds(tx, wallet, delta - expired);
          wallet.expired_atoms += expired;
          wallet.dirty = true;
          wallet.freeze_reason = computeFreezeReason(wallet);
          await flushDirtyWallets(tx, [wallet]);
          await insertJournalLines(tx, [
            {
              journal_id: opId,
              ordinal: 0,
              side: "CUSTOMER",
              entity_id: wallet.id,
              request_id: null,
              reference: `wallet_adjust:${input.external_ref}`,
              kind: "ADJUST",
              currency: wallet.currency,
              account: `lot:${lotId}:${expired > 0n ? "expired" : "available"}`,
              atoms: delta,
            },
            {
              journal_id: opId,
              ordinal: 1,
              side: "CUSTOMER",
              entity_id: wallet.id,
              request_id: null,
              reference: `wallet_adjust:${input.external_ref}`,
              kind: "ADJUST",
              currency: wallet.currency,
              account: "system:adjustment",
              atoms: -delta,
            },
          ]);
          const collected = await collectDebtInTx(tx, wallet.id);
          const [refreshed] = await tx<
            {
              available_atoms: string;
              debt_atoms: string;
              freeze_reason: string | null;
            }[]
          >`
            SELECT available_atoms::text, debt_atoms::text, freeze_reason
            FROM public.wallets WHERE id = ${wallet.id}::uuid
          `;
          const receipt = {
            wallet_id: wallet.id,
            lot_id: lotId,
            delta_atoms: delta.toString(),
            funded_atoms: delta.toString(),
            debt_delta_atoms: "0",
            available_atoms: String(refreshed!.available_atoms),
            debt_atoms: String(refreshed!.debt_atoms),
            freeze_reason: refreshed!.freeze_reason,
          };
          return recordAdjustment(receipt, collected);
        }

        if (pendingLeaseSpend.length > 0) {
          await flushActiveWalletLeaseSpendTx(tx, wallet, pendingLeaseSpend);
        }

        const [enterprise] = await tx`
          SELECT 1 FROM public.enterprise_accounts WHERE billing_account_id = ${input.billing_account_id}
        `;
        if (enterprise) await returnClosedEnterpriseAllocations(tx, [wallet.id]);
        let amount = -delta;
        let rejectionCode: AdjustmentReceipt["rejection_code"];
        const lots = sortLots(
          await lockLots(
            tx,
            tx`wallet_id = ${wallet.id}::uuid AND available_atoms > 0 AND enterprise_allocation_id IS NULL
              ${targetLotId ? tx`AND id = ${targetLotId}::uuid` : tx``}
              ${enterprise && !refundDebit && !points ? tx`AND kind = 'CASH' AND expires_at IS NULL AND cardinality(models) = 0 AND cardinality(operations) = 0` : tx``}`,
          ),
          wallet.policy,
        );
        const journals: JournalLine[] = [];
        const expired = expireLotsInMemory(wallet, lots, journals);
        if (points && expired > 0n) await flushDirtyLots(tx, lots);

        if (refundDebit) {
          const [target] = await tx<{ kind: string; reserved: boolean }[]>`
            SELECT kind, (reserved_atoms > 0 AND (expires_at IS NULL OR expires_at > now())) AS reserved
            FROM public.wallet_lots WHERE wallet_id = ${wallet.id}::uuid AND id = ${targetLotId!}::uuid
          `;
          if (!target || target.kind !== lotKind) {
            throw new DomainError("invalid_lot_adjustment", "Original purchase lot not found");
          }
          const available = lots[0] && !lotExpired(lots[0]) ? lots[0].available_atoms : 0n;
          if (available < amount) {
            if (target.reserved) {
              throw new DomainError(
                "active_wallet_leases",
                "Original purchase points are still reserved",
              );
            }
            if (enterprise && lotKind === "GRANT") {
              const [childState] = await tx<{ has_reserved: boolean; has_allocated: boolean }[]>`
                SELECT
                  coalesce(bool_or(c.reserved_atoms > 0), false) AS has_reserved,
                  coalesce(bool_or(
                    c.available_atoms > 0
                    AND a.revoked_at IS NULL AND m.revoked_at IS NULL
                    AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
                  ), false) AS has_allocated
                FROM public.wallet_lots c
                JOIN public.enterprise_allocations a ON a.id = c.enterprise_allocation_id
                JOIN public.enterprise_members m ON m.id = a.member_id
                WHERE c.wallet_id = ${wallet.id}::uuid
                  AND c.enterprise_source_lot_id = ${targetLotId!}::uuid
                  AND (c.expires_at IS NULL OR c.expires_at > statement_timestamp())
              `;
              if (childState?.has_reserved) {
                throw new DomainError(
                  "active_wallet_leases",
                  "Original purchase bonus points are still reserved",
                );
              }
              if (childState?.has_allocated) {
                rejectionCode = "enterprise_bonus_allocated";
              }
            }
            amount = lotKind === "CASH" || rejectionCode ? 0n : available;
          }
        }

        let rem = amount;
        let fundedPart = 0n;
        const debits: { lotId: string; atoms: bigint }[] = [];
        for (const lot of lots) {
          if (rem === 0n) break;
          if (lot.available_atoms <= 0n || (lotKind !== null && lot.kind !== lotKind)) continue;
          if (lotExpired(lot)) continue;
          const take = rem < lot.available_atoms ? rem : lot.available_atoms;
          rem -= take;
          fundedPart += take;
          lot.available_atoms -= take;
          if (!points) lot.spent_atoms += take;
          lot.dirty = true;
          debits.push({ lotId: lot.id, atoms: take });
        }

        const lines = debits.map(({ lotId, atoms }) => ({
          account: `lot:${lotId}:available`,
          atoms: -atoms,
        }));
        const shortfall = rem;
        if (shortfall > 0n) {
          if (targetLotId) {
            const [target] = await tx<{ reserved: boolean }[]>`
              SELECT reserved_atoms > 0 AS reserved FROM public.wallet_lots
              WHERE wallet_id = ${wallet.id}::uuid AND id = ${targetLotId}::uuid
            `;
            if (target?.reserved) {
              throw new DomainError(
                "active_wallet_leases",
                "Original purchase points are still reserved",
              );
            }
          }
          if (enterprise || lotKind === "GRANT" || targetLotId || points) {
            throw new DomainError(
              "insufficient_balance",
              enterprise
                ? "Insufficient unallocated enterprise funds"
                : targetLotId
                  ? "Insufficient unused points in the original purchase"
                  : points && lotKind !== "GRANT"
                    ? "Insufficient points balance"
                    : "Insufficient grant balance",
            );
          }
          if (!forceDebt) {
            if (wallet.credit_limit_atoms === 0n) {
              throw new DomainError(
                "insufficient_balance",
                "Wallet has insufficient available balance and zero credit limit",
              );
            }
            if (
              wallet.debt_atoms + wallet.credit_reserved_atoms + shortfall >
              wallet.credit_limit_atoms
            ) {
              throw new DomainError(
                "credit_limit_exceeded",
                "Adjustment exceeds available wallet balance and credit limit",
              );
            }
          }
          wallet.debt_atoms += shortfall;
          lines.push({ account: "system:receivable", atoms: -shortfall });
        }

        if (amount > 0n) lines.push({ account: "system:adjustment", atoms: amount });
        wallet.available_atoms -= fundedPart;
        if (!points) wallet.spent_atoms += fundedPart;
        wallet.freeze_reason = computeFreezeReason(wallet);
        wallet.dirty = true;

        for (let ord = 0; ord < lines.length; ord++) {
          journals.push({
            journal_id: opId,
            ordinal: ord,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: null,
            reference: `wallet_adjust:${input.external_ref}`,
            kind: "ADJUST",
            currency: wallet.currency,
            account: lines[ord]!.account,
            atoms: lines[ord]!.atoms,
          });
        }

        if (points) {
          await tx`
            UPDATE public.wallet_lots AS l
            SET adjusted_atoms = l.adjusted_atoms + d.atoms,
              available_atoms = l.available_atoms - d.atoms
            FROM unnest(
              ${debits.map(({ lotId }) => lotId)}::uuid[],
              ${debits.map(({ atoms }) => atoms.toString())}::numeric[]
            ) AS d(id, atoms)
            WHERE l.id = d.id
          `;
        } else {
          await flushDirtyLots(tx, lots);
        }
        await flushDirtyWallets(tx, [wallet]);
        await insertJournalLines(tx, journals);

        const receipt = {
          wallet_id: wallet.id,
          lot_id: null,
          delta_atoms: (-amount).toString(),
          funded_atoms: fundedPart.toString(),
          debt_delta_atoms: shortfall.toString(),
          available_atoms: wallet.available_atoms.toString(),
          debt_atoms: wallet.debt_atoms.toString(),
          freeze_reason: wallet.freeze_reason,
          ...(rejectionCode && { rejection_code: rejectionCode }),
        };
        return recordAdjustment(receipt, 0);
      });
      if (result.rejection_code) {
        throw new DomainError(
          result.rejection_code,
          "Original purchase bonus points are still allocated to enterprise members",
        );
      }
      return result;
    },

    async setWalletFreeze(input: SetWalletFreezeInput): Promise<WalletSnapshot> {
      invalidateWallet(input.billing_account_id, input.currency);
      return db.begin(async (tx) => {
        const rows = await tx`
          SELECT ${walletColumns(tx)}
          FROM public.wallets
          WHERE billing_account_id = ${input.billing_account_id}::uuid AND currency = ${input.currency}
          FOR NO KEY UPDATE
        `;
        if (!rows.length) throw new DomainError("wallet_not_found", "Wallet not found");
        const w = toWalletRow(rows[0]!);
        w.manual_frozen = input.frozen;
        w.freeze_reason = computeFreezeReason(w);
        await tx`
          UPDATE public.wallets
          SET manual_frozen = ${w.manual_frozen},
              freeze_reason = ${w.freeze_reason}
          WHERE id = ${w.id}::uuid
        `;
        return leaseAdjustedWallet(tx, w);
      });
    },

    ...createWalletQueryOperations(db, orm),
  };
}
