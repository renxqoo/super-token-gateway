import type { SQL } from "bun";
import { DomainError } from "@gateway/kernel";
import {
  addAvailableWalletFunds,
  flushDirtyWallets,
  insertJournalLines,
  parseAtoms,
  toWalletRow,
  walletAdmissionError,
  walletColumns,
  type JournalLine,
  type WalletRow,
} from "./funds.ts";
import type { LeaseManager } from "./lease-manager.ts";

type TransferInput = {
  external_ref: string;
  actor_id: string;
  source_user_id: string;
  target_user_id: string;
  source_account_id: string;
  target_account_id: string;
  currency: string;
  amount_atoms: string;
  reason: string;
};

type Receipt = TransferInput & {
  id: string;
  created_at: Date;
  source_before_atoms: string;
  target_before_atoms: string;
  source_after_atoms: string;
  target_after_atoms: string;
};

function receiptColumns(tx: SQL) {
  return tx`id, external_ref, actor_id, source_user_id, target_user_id, source_account_id,
    target_account_id, currency, amount_atoms::text, reason, created_at,
    source_before_atoms::text, target_before_atoms::text,
    (source_before_atoms - amount_atoms)::text AS source_after_atoms,
    (target_before_atoms + amount_atoms)::text AS target_after_atoms`;
}

const maxTransferLots = 16384;

function eligible(tx: SQL) {
  return tx`kind = 'CASH' AND available_atoms > 0 AND enterprise_allocation_id IS NULL
    AND expires_at IS NULL AND cardinality(models) = 0 AND cardinality(operations) = 0`;
}

async function moveLots(tx: SQL, source: WalletRow, target: WalletRow, amount: bigint, id: string) {
  const lots = await tx<{ id: string; available_atoms: string }[]>`
    SELECT id, available_atoms::text FROM public.wallet_lots
    WHERE wallet_id = ${source.id} AND ${eligible(tx)}
    ORDER BY priority, created_at, id LIMIT ${maxTransferLots} FOR NO KEY UPDATE
  `;
  let remaining = amount;
  const entries: JournalLine[] = [];
  const debits: { source: string; target: string; atoms: string }[] = [];
  for (const lot of lots) {
    const available = BigInt(lot.available_atoms);
    const take = available < remaining ? available : remaining;
    const newLot = crypto.randomUUID();
    debits.push({ source: lot.id, target: newLot, atoms: take.toString() });
    const common = {
      journal_id: id,
      side: "CUSTOMER",
      request_id: null,
      reference: `transfer:${id}`,
      kind: "TRANSFER",
      currency: source.currency,
    } as const;
    entries.push({
      ...common,
      ordinal: entries.length,
      entity_id: source.id,
      account: `lot:${lot.id}:available`,
      atoms: -take,
    });
    entries.push({
      ...common,
      ordinal: entries.length,
      entity_id: target.id,
      account: `lot:${newLot}:available`,
      atoms: take,
    });
    remaining -= take;
    if (!remaining) break;
  }
  if (remaining) throw new DomainError("insufficient_balance", "Insufficient transferable balance");
  await addAvailableWalletFunds(tx, target, amount);
  source.available_atoms -= amount;
  source.dirty = true;
  await tx`
    WITH moves AS (
      SELECT * FROM unnest(${debits.map((d) => d.source)}::uuid[], ${debits.map((d) => d.target)}::uuid[],
        ${debits.map((d) => d.atoms)}::numeric[]) AS m(source_id,target_id,amount)
    ), changed AS (
      UPDATE public.wallet_lots l SET available_atoms = l.available_atoms - m.amount,
        adjusted_atoms = l.adjusted_atoms + m.amount
      FROM moves m WHERE l.id = m.source_id
      RETURNING m.target_id, m.amount, coalesce(l.transfer_origin_lot_id,l.id) AS origin
    )
    INSERT INTO public.wallet_lots(id,wallet_id,kind,external_ref,issued_atoms,available_atoms,transfer_origin_lot_id)
    SELECT target_id, ${target.id}, 'CASH', 'transfer:' || target_id::text, amount, amount, origin FROM changed
  `;
  await flushDirtyWallets(tx, [source, target]);
  await insertJournalLines(tx, entries);
}

export function createWalletTransfers(db: SQL, invalidate: LeaseManager["invalidateWallet"]) {
  return {
    async getTransferBalance(accountId: string, currency: string) {
      const [row] = await db`
        SELECT ${walletColumns(db)},
          (SELECT enabled FROM public.billing_accounts a WHERE a.id=w.billing_account_id) AS enabled,
          (SELECT coalesce(sum(available_atoms),0)::text
          FROM (SELECT available_atoms FROM public.wallet_lots WHERE wallet_id=w.id AND ${eligible(db)} ORDER BY priority, created_at, id LIMIT ${maxTransferLots}) lots) AS transferable
        FROM public.wallets w WHERE billing_account_id=${accountId} AND currency=${currency}
      `;
      if (!row) throw new DomainError("not_found", "Wallet not found");
      if (!row.enabled) throw new DomainError("account_disabled", "Inactive transfer account");
      const wallet = toWalletRow(row);
      const blocked = walletAdmissionError(wallet);
      return {
        currency,
        available_atoms: wallet.available_atoms.toString(),
        transferable_atoms: blocked ? "0" : String(row.transferable),
        blocked: blocked?.code ?? null,
      };
    },

    async listWalletTransfers({
      reference,
      limit,
      offset,
    }: {
      reference?: string | undefined;
      limit: number;
      offset: number;
    }) {
      const items = await db<Receipt[]>`
        SELECT ${receiptColumns(db)} FROM public.wallet_transfers
        ${reference ? db`WHERE id = ${reference} OR external_ref = ${reference}` : db``}
        ORDER BY created_at DESC, id DESC LIMIT ${limit} OFFSET ${offset}
      `;
      return { items };
    },

    async transferWallet(input: TransferInput) {
      if (input.source_user_id.toLowerCase() === input.target_user_id.toLowerCase())
        throw new DomainError("validation_error", "Transfer users must differ");
      const amount = parseAtoms(input.amount_atoms);
      const ids = [input.source_account_id, input.target_account_id].map((id) => id.toLowerCase());
      if (!amount || ids[0] === ids[1] || !input.reason.trim()) {
        throw new DomainError(
          "invalid_amount",
          "Expected distinct accounts, positive amount and reason",
        );
      }
      const result = await db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"transfer:" + input.external_ref.toLowerCase()},0))`;
        const [previous] = await tx<Receipt[]>`
          SELECT ${receiptColumns(tx)} FROM public.wallet_transfers WHERE external_ref=${input.external_ref}
        `;
        if (previous) {
          for (const key of Object.keys(input) as (keyof TransferInput)[]) {
            if (previous[key] !== input[key])
              throw new DomainError("idempotency_conflict", "Transfer reference already used");
          }
          return { ...previous, replayed: true };
        }
        const accounts = await tx`
          SELECT id FROM public.billing_accounts WHERE id = ANY(${ids}::uuid[])
          AND enabled AND currency=${input.currency} ORDER BY id FOR SHARE
        `;
        if (accounts.length !== 2)
          throw new DomainError(
            "invalid_billing_unit",
            "Both accounts must be enabled and use the same billing unit",
          );
        const wallets = await tx`
          SELECT ${walletColumns(tx)} FROM public.wallets WHERE billing_account_id = ANY(${ids}::uuid[])
          AND currency=${input.currency} ORDER BY id FOR NO KEY UPDATE
        `;
        const [source, target] = ids.map((accountId) => {
          const row = wallets.find(
            (w: Record<string, unknown>) => w.billing_account_id === accountId,
          );
          if (!row) throw new DomainError("not_found", "Wallet not found");
          const wallet = toWalletRow(row);
          const error = walletAdmissionError(wallet);
          if (error) throw new DomainError(error.code, error.message);
          return wallet;
        });
        if (!source || !target) throw new DomainError("not_found", "Wallet not found");
        const id = crypto.randomUUID();
        const before = [source.available_atoms.toString(), target.available_atoms.toString()];
        await moveLots(tx, source, target, amount, id);
        const [receipt] = await tx<Receipt[]>`
          INSERT INTO public.wallet_transfers(id,external_ref,actor_id,source_user_id,target_user_id,
            source_account_id,target_account_id,currency,amount_atoms,reason,source_before_atoms,target_before_atoms,created_at)
          VALUES (${id},${input.external_ref},${input.actor_id},${input.source_user_id},${input.target_user_id},
            ${source.billing_account_id},${target.billing_account_id},${input.currency},${input.amount_atoms},
            ${input.reason},${before[0]},${before[1]},now()) RETURNING ${receiptColumns(tx)}
        `;
        return { ...receipt!, replayed: false };
      });
      for (const accountId of ids) invalidate(accountId, input.currency);
      return result;
    },
  };
}
