import type { SQL } from "bun";
import { calculateCompiledCostAtoms, getCompiledPricing, type Pricing } from "@gateway/kernel";
import {
  computeFreezeReason,
  flushDirtyLots,
  flushDirtyWallets,
  lockLotsById,
  lotExpired,
  readWalletLotReservations,
  sha256Hex,
  toWalletRow,
  walletColumns,
} from "./funds.ts";
import { readWalletReserves, walletBacksSharedReservation } from "./leases.ts";
import type { HoldLotAllocation, SupplierHoldEntry } from "./types.ts";

function maximumCost(pricing: Pricing, prompt: string, output: string) {
  const { input_tokens: miss, cached_input_tokens: hit, output_tokens } = pricing.rates;
  if (!miss || !hit || !output_tokens || Object.keys(pricing.rates).length !== 3) return;
  const highest =
    BigInt(miss.numerator) * BigInt(hit.denominator) >=
    BigInt(hit.numerator) * BigInt(miss.denominator)
      ? miss
      : hit;
  return calculateCompiledCostAtoms(
    { input_tokens: prompt, output_tokens: output },
    getCompiledPricing({
      currency: pricing.currency,
      rates: { input_tokens: highest, output_tokens },
    }),
  );
}

export async function reduceConversationReservation(tx: SQL, requestId: string) {
  const [hold] =
    await tx`SELECT h.wallet_id,h.api_key_id,h.key_reserved_atoms::text,h.held_atoms::text,
      h.lot_allocations,h.supplier_holds->0 AS attempt,h.delivery_write
    FROM public.billing_holds h WHERE h.request_id=${requestId}
      AND h.state='UNKNOWN' AND h.customer_deadline_at>clock_timestamp()
      AND h.delivery_review IS NULL AND h.delivery_write->>'write_result'='completed'
      AND h.reconciliation_reason='usage_incomplete'
      AND h.delivery_write->'missing_dimensions'='["cached_input_tokens"]'::jsonb
      AND h.delivery_write->>'original_held_atoms'=h.held_atoms::text
      AND h.delivery_write->>'leased'='false'
      AND h.wallet_lease_id IS NULL AND h.supplier_lease_id IS NULL AND h.api_key_lease_id IS NULL
      AND h.credit_atoms=0 AND h.enterprise_member_id IS NULL
      AND h.key_reserved_atoms IN (0,h.held_atoms)
      AND jsonb_array_length(h.supplier_holds)=1
      AND h.supplier_holds->0->>'state'='UNKNOWN'
      AND NOT EXISTS(SELECT FROM public.billing_reconciliation_receipts WHERE request_id=h.request_id)
    FOR NO KEY UPDATE`;
  if (!hold) return;
  const attempt = hold.attempt as SupplierHoldEntry;
  const adjustment = attempt.customer_price_adjustment;
  if (
    !attempt.usage_authorization?.conversation_v1 ||
    !attempt.customer_price_version_id ||
    !adjustment ||
    adjustment.override_id ||
    adjustment.discount_denominator ||
    adjustment.discount_numerator ||
    attempt.customer_pricing_snapshot ||
    !attempt.price_digests?.customer
  )
    return;
  const [price] = await tx<
    Pricing[]
  >`SELECT rates,currency FROM public.price_versions WHERE id=${attempt.customer_price_version_id}
    AND side='CUSTOMER' AND basis='PROVIDER_USAGE'`;
  if (!price || sha256Hex({ ...price, basis: "PROVIDER_USAGE" }) !== attempt.price_digests.customer)
    return;
  const { prompt_tokens, output_tokens } = hold.delivery_write;
  if (!prompt_tokens || !output_tokens) return;
  const keep = maximumCost(price, prompt_tokens, output_tokens);
  const held = BigInt(hold.held_atoms);
  if (keep === undefined || keep <= 0n || keep >= held) return;
  const difference = held - keep;
  const allocations = hold.lot_allocations as HoldLotAllocation[];
  const reservations = readWalletLotReservations(allocations, held);
  if (!reservations) return;
  const counted = BigInt(hold.key_reserved_atoms) > 0n;
  if (counted) {
    const [key] =
      await tx`SELECT id FROM public.api_keys WHERE id=${hold.api_key_id} AND reserved_atoms>=${hold.held_atoms}::numeric FOR NO KEY UPDATE`;
    if (!key) return;
  }
  const [row] = await tx`SELECT ${walletColumns(tx)} FROM public.wallets WHERE id=${hold.wallet_id}
    AND currency=${price.currency} AND credit_limit_atoms=0 AND debt_atoms=0 FOR NO KEY UPDATE`;
  if (!row) return;
  const wallet = toWalletRow(row);
  const lots = await lockLotsById(tx, [...reservations.keys()].sort());
  const shared = (await readWalletReserves(tx, [wallet.id])).get(wallet.id);
  if (
    !walletBacksSharedReservation(wallet, held, 0n, reservations, lots, shared) ||
    [...lots.values()].some(
      (lot) => lot.kind !== "CASH" || lot.enterprise_allocation_id !== null || lotExpired(lot),
    )
  )
    return;
  let remaining = keep;
  const retained: HoldLotAllocation[] = [];
  for (const allocation of allocations) {
    const lot = lots.get(allocation.lot_id)!;
    const atoms = BigInt(allocation.amount_atoms);
    const reserved = atoms < remaining ? atoms : remaining;
    remaining -= reserved;
    if (reserved > 0n) retained.push({ lot_id: lot.id, amount_atoms: String(reserved) });
    lot.reserved_atoms -= atoms - reserved;
    lot.available_atoms += atoms - reserved;
    lot.dirty = true;
  }
  const changed = await tx`UPDATE public.billing_holds SET held_atoms=${String(keep)}::numeric,
    lot_allocations=${retained}::jsonb,key_reserved_atoms=${counted ? String(keep) : "0"}::numeric
    WHERE request_id=${requestId} AND customer_deadline_at>clock_timestamp()
      AND NOT EXISTS(SELECT FROM public.wallet_lots WHERE id=ANY(${[...reservations.keys()]}::uuid[]) AND expires_at<=clock_timestamp())
    RETURNING request_id`;
  if (!changed.length) return;
  if (counted)
    await tx`UPDATE public.api_keys SET reserved_atoms=reserved_atoms-${String(difference)}::numeric WHERE id=${hold.api_key_id}`;
  wallet.reserved_atoms -= difference;
  wallet.available_atoms += difference;
  wallet.freeze_reason = computeFreezeReason(wallet);
  wallet.dirty = true;
  await flushDirtyWallets(tx, [wallet]);
  await flushDirtyLots(tx, lots.values());
}
