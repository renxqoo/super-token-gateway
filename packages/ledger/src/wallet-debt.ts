import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { ChargeLotAllocation } from "./types.ts";
import { normalizeChargeLotAllocations } from "./charge-lot-allocations.ts";
import {
  computeFreezeReason,
  sortLots,
  lotEligible,
  toWalletRow,
  insertJournalLines,
  flushDirtyWallets,
  flushDirtyLots,
  expireLotsInMemory,
  type JournalLine,
  walletColumns,
  lockLots,
  lotExpired,
} from "./funds.ts";

function collectableCash(sql: SQL) {
  return sql`cash.kind = 'CASH' AND cash.available_atoms > 0
    AND cash.enterprise_allocation_id IS NULL
    AND (cash.expires_at IS NULL OR cash.expires_at > statement_timestamp())`;
}

function matchesCharge(sql: SQL) {
  return sql`(cardinality(cash.models) = 0 OR charge.model = ANY(cash.models))
    AND (cardinality(cash.operations) = 0 OR charge.operation = ANY(cash.operations))`;
}

export async function findWalletsWithCollectableDebt(db: SQL, limit: number) {
  return db<{ id: string }[]>`
    SELECT wallet.id FROM public.wallets wallet
    WHERE wallet.debt_atoms > 0 AND wallet.available_atoms > 0 AND (
      EXISTS (
        SELECT 1 FROM public.wallet_lots lot
        WHERE lot.wallet_id = wallet.id AND lot.available_atoms > 0
          AND lot.enterprise_allocation_id IS NULL AND lot.expires_at <= statement_timestamp()
      )
      OR EXISTS (
        SELECT 1 FROM public.wallet_lots cash
        WHERE cash.wallet_id = wallet.id AND ${collectableCash(db)} AND (
          EXISTS (
            SELECT 1 FROM public.billing_charges charge
            WHERE charge.wallet_id = wallet.id AND charge.debt_atoms > 0 AND ${matchesCharge(db)}
          )
          OR (cardinality(cash.models) = 0 AND cardinality(cash.operations) = 0
            AND wallet.debt_atoms > (
              SELECT coalesce(sum(debt_atoms), 0) FROM public.billing_charges
              WHERE wallet_id = wallet.id AND debt_atoms > 0
            ))
        )
      )
    )
    ORDER BY wallet.id LIMIT ${limit}
  `;
}

export async function collectDebtInTx(tx: SQL, walletId: string): Promise<number> {
  const wRows = await tx`
      SELECT ${walletColumns(tx)}
      FROM public.wallets WHERE id = ${walletId} FOR NO KEY UPDATE
    `;
  if (!wRows.length) return 0;
  const wallet = toWalletRow(wRows[0]!);
  if (wallet.debt_atoms <= 0n || wallet.available_atoms <= 0n) return 0;

  const chargeRows = await tx`
      SELECT id, request_id, model, operation, debt_atoms::text, funded_atoms::text, primary_lot_id::text, lot_allocations, created_at::text
      FROM public.billing_charges charge
      WHERE wallet_id = ${walletId} AND debt_atoms > 0 AND EXISTS (
        SELECT 1 FROM public.wallet_lots cash
        WHERE cash.wallet_id = charge.wallet_id AND ${collectableCash(tx)} AND ${matchesCharge(tx)}
      )
      ORDER BY created_at, id
      LIMIT 32
      FOR UPDATE
    `;

  const lots = sortLots(
    await lockLots(
      tx,
      tx`wallet_id = ${walletId} AND available_atoms > 0 AND enterprise_allocation_id IS NULL`,
    ),
    wallet.policy,
  );
  const journals: JournalLine[] = [];
  expireLotsInMemory(wallet, lots, journals);

  let collectedCharges = 0;
  for (const ch of chargeRows) {
    let debt = BigInt(String(ch.debt_atoms));
    if (debt <= 0n) continue;
    let paid = 0n;
    const allocs = normalizeChargeLotAllocations(
      ch.lot_allocations as ChargeLotAllocation[] | null | undefined,
      ch.primary_lot_id ? String(ch.primary_lot_id) : null,
      String(ch.funded_atoms),
    );
    const allocByLot = new Map<string, ChargeLotAllocation>();
    for (const a of allocs) allocByLot.set(a.lot_id, a);
    const lines: { account: string; atoms: bigint }[] = [];
    for (const lot of lots) {
      if (debt === 0n) break;
      if (lot.kind !== "CASH" || !lotEligible(lot, String(ch.model), String(ch.operation)))
        continue;
      const take = debt < lot.available_atoms ? debt : lot.available_atoms;
      debt -= take;
      paid += take;
      lot.available_atoms -= take;
      lot.spent_atoms += take;
      lot.dirty = true;
      const existing = allocByLot.get(lot.id);
      if (existing) {
        existing.amount_atoms = (BigInt(existing.amount_atoms) + take).toString();
      } else {
        allocByLot.set(lot.id, {
          lot_id: lot.id,
          amount_atoms: take.toString(),
          refunded_atoms: "0",
        });
      }
      lines.push({ account: `lot:${lot.id}:available`, atoms: -take });
    }
    if (paid === 0n) continue;
    collectedCharges++;
    wallet.available_atoms -= paid;
    wallet.spent_atoms += paid;
    wallet.debt_atoms -= paid;
    wallet.freeze_reason = computeFreezeReason(wallet);
    wallet.dirty = true;
    lines.push({ account: "system:receivable", atoms: paid });
    const jid = crypto.randomUUID();
    for (let ord = 0; ord < lines.length; ord++) {
      journals.push({
        journal_id: jid,
        ordinal: ord,
        side: "CUSTOMER",
        entity_id: wallet.id,
        request_id: String(ch.request_id),
        reference: `debt_collect:${ch.id}:${jid}`,
        kind: "DEBT_COLLECT",
        currency: wallet.currency,
        account: lines[ord]!.account,
        atoms: lines[ord]!.atoms,
      });
    }
    const newFunded = BigInt(String(ch.funded_atoms)) + paid;
    const newOutcome = debt === 0n ? "SETTLED" : "DEBT";
    await tx`
        UPDATE public.billing_charges
        SET funded_atoms = ${newFunded.toString()}::numeric,
            debt_atoms = ${debt.toString()}::numeric,
            primary_lot_id = NULL,
            lot_allocations = ${[...allocByLot.values()]}::jsonb,
            outcome = ${newOutcome}
        WHERE id = ${ch.id} AND created_at = ${String(ch.created_at)}::timestamptz
      `;
  }

  if (wallet.debt_atoms > 0n && wallet.available_atoms > 0n) {
    const [remRow] = await tx<{ total: string }[]>`
      SELECT coalesce(sum(debt_atoms), 0)::text AS total
      FROM public.billing_charges
      WHERE wallet_id = ${walletId} AND debt_atoms > 0
    `;
    const chargeDebtTotal = BigInt(remRow?.total ?? "0");
    let accountDebt = wallet.debt_atoms - chargeDebtTotal;
    if (accountDebt > 0n) {
      let paidAccount = 0n;
      const points = wallet.currency === SERVICE_POINTS;
      const lines: { account: string; atoms: bigint }[] = [];
      const pointDebits: { id: string; atoms: string }[] = [];
      for (const lot of lots) {
        if (accountDebt === 0n) break;
        if (lot.kind !== "CASH" || lot.available_atoms <= 0n) continue;
        if (lotExpired(lot)) continue;
        if (lot.models.length > 0 || lot.operations.length > 0) continue;
        const take = accountDebt < lot.available_atoms ? accountDebt : lot.available_atoms;
        accountDebt -= take;
        paidAccount += take;
        lot.available_atoms -= take;
        if (points) pointDebits.push({ id: lot.id, atoms: take.toString() });
        else lot.spent_atoms += take;
        lot.dirty = true;
        lines.push({ account: `lot:${lot.id}:available`, atoms: -take });
      }
      if (paidAccount > 0n) {
        collectedCharges++;
        wallet.available_atoms -= paidAccount;
        if (!points) wallet.spent_atoms += paidAccount;
        wallet.debt_atoms -= paidAccount;
        wallet.freeze_reason = computeFreezeReason(wallet);
        wallet.dirty = true;
        lines.push({ account: "system:receivable", atoms: paidAccount });
        const jid = crypto.randomUUID();
        for (let ord = 0; ord < lines.length; ord++) {
          journals.push({
            journal_id: jid,
            ordinal: ord,
            side: "CUSTOMER",
            entity_id: wallet.id,
            request_id: null,
            reference: `debt_collect:wallet:${wallet.id}:${jid}`,
            kind: "DEBT_COLLECT",
            currency: wallet.currency,
            account: lines[ord]!.account,
            atoms: lines[ord]!.atoms,
          });
        }
      }
      if (pointDebits.length) {
        await tx`
          UPDATE public.wallet_lots l
          SET available_atoms = l.available_atoms - d.atoms,
            adjusted_atoms = l.adjusted_atoms + d.atoms
          FROM unnest(${pointDebits.map(({ id }) => id)}::uuid[],
            ${pointDebits.map(({ atoms }) => atoms)}::numeric[]) AS d(id, atoms)
          WHERE l.id = d.id
        `;
      }
    }
  }

  await flushDirtyWallets(tx, [wallet]);
  await flushDirtyLots(tx, lots);
  await insertJournalLines(tx, journals);
  return collectedCharges;
}
