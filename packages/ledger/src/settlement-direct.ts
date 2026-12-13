import { inferenceAttemptInsert, writeInferenceAttempts } from "./inference-attempt-diagnostics.ts";
import {
  chargeSettlementBasis,
  insertChargeSettlementBases,
  type ChargeBasisRow,
} from "./charge-settlement-basis.ts";
import type { CellTarget } from "./supplier-cell-locks.ts";
import { restoreSupplierCoverage } from "./supplier-coverage.ts";
import {
  firstUnlockedCell,
  readSupplierDebits,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { settleSupplierAttempt } from "./supplier-overrun.ts";
import type { SQL } from "bun";
import { returnClosedEnterpriseAllocations } from "./enterprise-allocations.ts";
import { DomainError, SERVICE_POINTS } from "@gateway/kernel";
import type { ChargeLotAllocation, ChargePricingSnapshot, CommitTerminalResult } from "./types.ts";
import {
  consumeSharedWalletReserve,
  detachHoldFromLeaseTx,
  LeaseFundingMismatch,
  walletBacksSharedReservation,
} from "./leases.ts";
import {
  sha256Hex,
  computeFreezeReason,
  lotEligible,
  expireLotsInMemory,
  fundStateUpdates,
  type JournalLine,
  journalInsert,
  lotExpired,
  isolateSupplierAccounts,
  type SupplierFundingScope,
} from "./funds.ts";
import { priceSettlement } from "./settlement-pricing.ts";
import { countKeySpend, flushDirtyKeySpends } from "./key-spend.ts";
import { registerAdmittedTask } from "./async-tasks.ts";
import {
  loadDirectSettlementState,
  type DirectSettlementEntry,
  type DetachedHold,
} from "./settlement-direct-state.ts";

export class SupplierAccountLocksRequired extends Error {}

export async function applyDirectSettlements(
  tx: SQL,
  directEntries: DirectSettlementEntry[],
  results: CommitTerminalResult[],
  lockAccounts: boolean,
  deferred?: Map<number, CellTarget>,
): Promise<DetachedHold[]> {
  const detachedNotifications: DetachedHold[] = [];
  const {
    holdsByReq,
    selectedAttempts,
    reconciliationConflicts,
    existingCharges,
    keySpendsById,
    walletsById,
    walletReservations,
    walletReserves,
    lotsById,
    lotsByWallet,
    cellsByKey,
    backedCells,
    supplierRoots,
  } = await loadDirectSettlementState({
    tx,
    entries: directEntries,
    lockAccounts,
  });

  const journals: JournalLine[] = [];
  const taskRegistrations: { index: number; input: Parameters<typeof registerAdmittedTask>[1] }[] =
    [];
  const holdUpdates: {
    request_id: string;
    state: string;
    supplier_holds: StoredSupplierHoldEntry[];
  }[] = [];
  const newChargeBases: ChargeBasisRow[] = [];
  const newCharges: {
    id: string;
    request_id: string;
    billing_account_id: string;
    wallet_id: string;
    api_key_id: string | null;
    selected_attempt_id: string;
    channel_id: string;
    model: string;
    operation: string;
    currency: string;
    billing_price_id: string;
    cost_version_id: string;
    pricing_override_id: string | null;
    discount_numerator: string | null;
    discount_denominator: string | null;
    pricing_snapshot: ChargePricingSnapshot | null;
    usage: DirectSettlementEntry["item"]["usage"];
    usage_digest: string;
    customer_atoms: string;
    funded_atoms: string;
    debt_atoms: string;
    supplier_cost_atoms: string;
    supplier_currency: string;
    lot_allocations: ChargeLotAllocation[];
    plugin_audit: unknown[];
    charge_policy: "CHARGE_CUSTOMER" | "PLATFORM_ABSORB";
    outcome: "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED";
    customer_journal_id: string | null;
    supplier_journal_id: string | null;
  }[] = [];
  const outboxBatch: {
    event_id: string;
    kind: string;
    request_id: string;
    billing_account_id: string;
    payload: Record<string, unknown>;
  }[] = [];

  for (const entry of directEntries) {
    const { index: i, item } = entry;
    const existing = existingCharges.get(item.request_id);
    if (existing) {
      if (
        existing.selected_attempt_id !== item.selected_attempt_id ||
        existing.channel_id !== item.channel_id ||
        existing.supplier_currency !== item.supplier_currency
      ) {
        results[i] = {
          ok: false,
          code: "invalid_state",
          message: "Selected supplier attempt does not match the existing charge",
        };
        continue;
      }
      const [task] = item.async_task
        ? await tx<{ id: string }[]>`SELECT id FROM public.async_tasks
            WHERE request_id = ${item.request_id} AND charge_id = ${existing.id}`
        : [];
      results[i] = {
        ok: true,
        replayed: true,
        charge_id: existing.id,
        ...(task ? { async_task_id: task.id } : {}),
        outcome: existing.outcome,
        customer_atoms: existing.customer_atoms,
        funded_atoms: existing.funded_atoms,
        debt_atoms: existing.debt_atoms,
        supplier_cost_atoms: existing.supplier_cost_atoms,
      };
      continue;
    }
    const hold = holdsByReq.get(item.request_id);
    if (!hold) {
      results[i] = {
        ok: false,
        code: "hold_not_found",
        message: "Active billing hold not found",
      };
      continue;
    }
    if (hold.state !== "HELD" && hold.state !== "UNKNOWN") {
      results[i] = {
        ok: false,
        code: "invalid_state",
        message: `Hold in state ${hold.state}`,
      };
      continue;
    }
    if (item.async_task && hold.operation !== "videos") {
      results[i] = { ok: false, code: "invalid_state", message: "Hold is not for a video task" };
      continue;
    }
    const selection = selectedAttempts.get(entry);
    if (!selection) {
      results[i] = {
        ok: false,
        code: "invalid_state",
        message: reconciliationConflicts.has(entry)
          ? "Request already has a reconciliation receipt"
          : "Selected supplier attempt does not match a settleable hold",
      };
      continue;
    }
    const { attempt: selectedAttempt, settled } = selection;
    const wallet = walletsById.get(hold.wallet_id);
    const sharedReserves = walletReserves.get(hold.wallet_id);
    const heldFunded = hold.held_atoms - hold.credit_atoms;
    if (!wallet) {
      results[i] = {
        ok: false,
        code: "invalid_state",
        message: "Wallet funding does not cover the hold",
      };
      continue;
    }
    if (hold.wallet_lease_id === null) {
      const reservations = walletReservations.get(hold.request_id);
      if (
        !reservations ||
        !walletBacksSharedReservation(
          wallet,
          heldFunded,
          hold.credit_atoms,
          reservations,
          lotsById,
          sharedReserves,
        )
      ) {
        results[i] = {
          ok: false,
          code: "invalid_state",
          message: "Wallet funding does not cover the hold",
        };
        continue;
      }
    } else if (hold.credit_atoms > 0n) {
      results[i] = { ok: false, code: "invalid_state", message: "Wallet lease cannot back credit" };
      continue;
    }
    if (
      item.billing_pricing.currency !== wallet.currency ||
      (item.customer_pricing_snapshot &&
        item.customer_pricing_snapshot.currency !== wallet.currency)
    ) {
      results[i] = {
        ok: false,
        code: "currency_mismatch",
        message: "Billing pricing currency mismatches wallet currency",
      };
      continue;
    }

    let computedCustomerAtoms: bigint;
    let supplierCostAtoms: bigint;
    try {
      ({ customerAtoms: computedCustomerAtoms, supplierAtoms: supplierCostAtoms } = priceSettlement(
        settled ? { ...item, supplier_cost_atoms_override: settled.atoms } : item,
      ));
    } catch (err) {
      results[i] = {
        ok: false,
        code:
          err instanceof DomainError &&
          (err.code === "invalid_upstream_usage" || err.code === "usage_alias_conflict")
            ? err.code
            : "pricing_error",
        message: err instanceof Error ? err.message : "Pricing error",
      };
      continue;
    }

    const suppliers = hold.supplier_holds.filter(
      (sh) => sh.state === "HELD" || (sh === selectedAttempt && sh.state === "UNKNOWN"),
    );
    if (!lockAccounts && deferred) {
      const busy = firstUnlockedCell(suppliers, cellsByKey);
      if (busy) {
        deferred.set(i, busy);
        continue;
      }
    }
    const supplierDebits = readSupplierDebits(suppliers, cellsByKey, backedCells);
    if (!supplierDebits) {
      results[i] = {
        ok: false,
        code: "invalid_state",
        message: "Supplier funding does not cover the hold",
      };
      continue;
    }
    if (hold.wallet_lease_id || hold.supplier_lease_id) {
      const detachment = await detachHoldFromLeaseTx(tx, hold, {
        walletFunding: { wallet, lotsById, sharedReserves: sharedReserves ?? null },
        backedSupplierCells: backedCells,
      }).catch((error: unknown) => {
        if (error instanceof LeaseFundingMismatch) return null;
        throw error;
      });
      if (!detachment) {
        results[i] = {
          ok: false,
          code: "invalid_state",
          message: "Lease funding does not cover the hold",
        };
        continue;
      }
      hold.lot_allocations = detachment.lot_allocations;
      detachedNotifications.push({
        requestId: hold.request_id,
        wlId: detachment.detachedWalletLeaseId,
        heldCust: hold.held_atoms,
        slId: detachment.detachedSupplierLeaseId,
        supAtoms: detachment.detachedSupplierAtoms,
      });
    }

    const chargePolicy = item.charge_policy ?? "CHARGE_CUSTOMER";
    const absorbed = Boolean(item.moderation_blocked && chargePolicy === "PLATFORM_ABSORB");
    const prepaidPoints = wallet.currency === SERVICE_POINTS;
    const authorizedAtoms = prepaidPoints ? heldFunded : hold.held_atoms;
    const customerOverrun =
      (hold.enterprise_member_id || prepaidPoints) &&
      !absorbed &&
      computedCustomerAtoms > authorizedAtoms
        ? computedCustomerAtoms - authorizedAtoms
        : 0n;
    const billableCustomerAtoms = absorbed ? 0n : computedCustomerAtoms - customerOverrun;
    const waivedCustomerAtoms = absorbed ? computedCustomerAtoms : 0n;
    if (hold.enterprise_member_id && customerOverrun > 0n) {
      await tx`
        INSERT INTO public.enterprise_settlement_overruns (
          request_id, billing_account_id, member_id, currency, authorized_atoms, actual_atoms
        ) VALUES (
          ${hold.request_id}, ${hold.billing_account_id}, ${hold.enterprise_member_id}, ${wallet.currency},
          ${authorizedAtoms.toString()}::numeric, ${computedCustomerAtoms.toString()}::numeric
        )
      `;
    }

    let remaining = billableCustomerAtoms;
    let funded = 0n;
    let releasedToAvailable = 0n;
    let expiredFromHold = 0n;
    let extraFromAvailable = 0n;
    const chargeAllocMap = new Map<string, bigint>();
    const custLines: { account: string; atoms: bigint }[] = [];

    for (const alloc of hold.lot_allocations) {
      const lot = lotsById.get(alloc.lot_id);
      if (!lot) throw new Error(`Missing reserved lot ${alloc.lot_id}`);
      const heldAmt = BigInt(alloc.amount_atoms);
      const take = remaining < heldAmt ? remaining : heldAmt;
      const returned = heldAmt - take;
      remaining -= take;
      funded += take;
      lot.reserved_atoms -= heldAmt;
      lot.spent_atoms += take;
      lot.dirty = true;
      if (take > 0n) {
        chargeAllocMap.set(lot.id, (chargeAllocMap.get(lot.id) ?? 0n) + take);
        custLines.push({ account: `lot:${lot.id}:available`, atoms: -take });
      }
      if (returned > 0n) {
        if (lotExpired(lot)) {
          lot.expired_atoms += returned;
          expiredFromHold += returned;
          custLines.push(
            { account: `lot:${lot.id}:available`, atoms: -returned },
            { account: `lot:${lot.id}:expired`, atoms: returned },
          );
        } else {
          lot.available_atoms += returned;
          releasedToAvailable += returned;
        }
      }
    }

    const walletLots = lotsByWallet.get(wallet.id) ?? [];
    if (remaining > 0n) {
      expireLotsInMemory(wallet, walletLots, journals);
      for (const lot of walletLots) {
        if (remaining === 0n) break;
        if (lot.enterprise_allocation_id !== null) continue;
        if (!lotEligible(lot, hold.model, hold.operation)) continue;
        const take = remaining < lot.available_atoms ? remaining : lot.available_atoms;
        remaining -= take;
        funded += take;
        extraFromAvailable += take;
        lot.available_atoms -= take;
        lot.spent_atoms += take;
        lot.dirty = true;
        chargeAllocMap.set(lot.id, (chargeAllocMap.get(lot.id) ?? 0n) + take);
        custLines.push({ account: `lot:${lot.id}:available`, atoms: -take });
      }
    }

    const debtPart = remaining;
    if (billableCustomerAtoms > 0n) {
      if (debtPart > 0n) {
        custLines.push({ account: "system:receivable", atoms: -debtPart });
      }
      custLines.push({ account: "system:revenue", atoms: billableCustomerAtoms });
    }

    wallet.reserved_atoms -= heldFunded;
    wallet.credit_reserved_atoms -= hold.credit_atoms;
    consumeSharedWalletReserve(sharedReserves, heldFunded, hold.credit_atoms, hold.lot_allocations);
    wallet.available_atoms = wallet.available_atoms + releasedToAvailable - extraFromAvailable;
    wallet.spent_atoms += funded;
    wallet.expired_atoms += expiredFromHold;
    wallet.debt_atoms += debtPart;
    wallet.freeze_reason = computeFreezeReason(wallet);
    wallet.dirty = true;

    let customerJournalId: string | null = null;
    if (custLines.length >= 2) {
      const jid = crypto.randomUUID();
      customerJournalId = jid;
      const kind = billableCustomerAtoms === 0n ? "EXPIRE" : "SETTLE";
      for (let ord = 0; ord < custLines.length; ord++) {
        journals.push({
          journal_id: jid,
          ordinal: ord,
          side: "CUSTOMER",
          entity_id: wallet.id,
          request_id: item.request_id,
          reference: `settle:${item.request_id}`,
          kind,
          currency: wallet.currency,
          account: custLines[ord]!.account,
          atoms: custLines[ord]!.atoms,
        });
      }
    }

    if (waivedCustomerAtoms > 0n) {
      const mj = crypto.randomUUID();
      if (!customerJournalId) customerJournalId = mj;
      journals.push(
        {
          journal_id: mj,
          ordinal: 0,
          side: "CUSTOMER",
          entity_id: wallet.id,
          request_id: item.request_id,
          reference: `moderation_absorb:${item.request_id}`,
          kind: "MODERATION_ABSORB",
          currency: wallet.currency,
          account: "system:revenue",
          atoms: waivedCustomerAtoms,
        },
        {
          journal_id: mj,
          ordinal: 1,
          side: "CUSTOMER",
          entity_id: wallet.id,
          request_id: item.request_id,
          reference: `moderation_absorb:${item.request_id}`,
          kind: "MODERATION_ABSORB",
          currency: wallet.currency,
          account: "system:moderation_loss",
          atoms: -waivedCustomerAtoms,
        },
      );
    }

    let supplierJournalId = settled?.journalId ?? null;
    const updatedSupplierHolds: StoredSupplierHoldEntry[] = [];
    for (const sh of hold.supplier_holds) {
      const withProviderId =
        sh === selectedAttempt && !sh.provider_request_id && item.provider_request_id
          ? { ...sh, provider_request_id: item.provider_request_id }
          : sh;
      const debit = supplierDebits.get(sh);
      if (!debit) {
        updatedSupplierHolds.push(withProviderId);
        continue;
      }
      const { cell, atoms } = debit;
      cell.reserved_atoms -= atoms;
      cell.revision += 1n;
      cell.dirty = true;
      if (sh === selectedAttempt) {
        cell.balance_atoms -= supplierCostAtoms;
        cell.spent_atoms += supplierCostAtoms;
        if (supplierCostAtoms > 0n) {
          const sj = crypto.randomUUID();
          supplierJournalId = sj;
          journals.push(
            {
              journal_id: sj,
              ordinal: 0,
              side: "SUPPLIER",
              entity_id: sh.account_id,
              request_id: item.request_id,
              reference: `supplier_cost:${item.selected_attempt_id}`,
              kind: "SUPPLIER_COST",
              currency: sh.currency,
              account: "upstream:available",
              atoms: -supplierCostAtoms,
            },
            {
              journal_id: sj,
              ordinal: 1,
              side: "SUPPLIER",
              entity_id: sh.account_id,
              request_id: item.request_id,
              reference: `supplier_cost:${item.selected_attempt_id}`,
              kind: "SUPPLIER_COST",
              currency: sh.currency,
              account: "upstream:expense",
              atoms: supplierCostAtoms,
            },
          );
        }
        updatedSupplierHolds.push(settleSupplierAttempt(withProviderId, supplierCostAtoms));
      } else {
        updatedSupplierHolds.push({ ...sh, state: "RELEASED" });
      }
    }

    const chargeAllocations: ChargeLotAllocation[] = [...chargeAllocMap.entries()].map(
      ([lot_id, amt]) => ({
        lot_id,
        amount_atoms: amt.toString(),
        refunded_atoms: "0",
      }),
    );

    const outcome: "SETTLED" | "RELEASED" | "DEBT" | "MODERATION_BLOCKED" | "UNKNOWN_RESOLVED" =
      item.moderation_blocked
        ? "MODERATION_BLOCKED"
        : hold.state === "UNKNOWN"
          ? "UNKNOWN_RESOLVED"
          : debtPart > 0n
            ? "DEBT"
            : "SETTLED";

    const chargeId = crypto.randomUUID();
    const usageDigest = sha256Hex(item.usage);

    if (hold.api_key_id && hold.key_reserved_atoms > 0n) {
      const kRow = keySpendsById.get(hold.api_key_id);
      if (kRow) {
        kRow.reserved_atoms =
          kRow.reserved_atoms > hold.key_reserved_atoms
            ? kRow.reserved_atoms - hold.key_reserved_atoms
            : 0n;
        countKeySpend(kRow, hold.created_at_ms, billableCustomerAtoms);
      }
    }

    const effectiveApiKeyId = item.api_key_id ?? hold.api_key_id;
    const effectiveOverrideId =
      item.pricing_override_id === undefined ? hold.pricing_override_id : item.pricing_override_id;
    const effectiveDiscNum =
      item.discount_numerator === undefined ? hold.discount_numerator : item.discount_numerator;
    const effectiveDiscDen =
      item.discount_denominator === undefined
        ? hold.discount_denominator
        : item.discount_denominator;

    const pricingSnapshot: ChargePricingSnapshot | null =
      item.customer_pricing_snapshot || item.supplier_pricing_snapshot
        ? {
            ...(item.customer_pricing_snapshot ? { customer: item.customer_pricing_snapshot } : {}),
            ...(item.supplier_pricing_snapshot ? { supplier: item.supplier_pricing_snapshot } : {}),
          }
        : null;

    if (hold.pendingDeliveryReview && !entry.source)
      await tx`UPDATE public.billing_holds SET delivery_review=NULL WHERE request_id=${item.request_id}`;
    holdUpdates.push({
      request_id: item.request_id,
      state: "SETTLED",
      supplier_holds: updatedSupplierHolds,
    });
    newChargeBases.push({ charge_id: chargeId, ...chargeSettlementBasis(item, entry.source) });
    newCharges.push({
      id: chargeId,
      request_id: item.request_id,
      billing_account_id: hold.billing_account_id,
      wallet_id: wallet.id,
      api_key_id: effectiveApiKeyId,
      selected_attempt_id: item.selected_attempt_id,
      channel_id: item.channel_id,
      model: hold.model,
      operation: hold.operation,
      currency: wallet.currency,
      billing_price_id: item.billing_price_id,
      cost_version_id: item.cost_version_id,
      pricing_override_id: effectiveOverrideId,
      discount_numerator: effectiveDiscNum,
      discount_denominator: effectiveDiscDen,
      pricing_snapshot: pricingSnapshot,
      usage: item.usage,
      usage_digest: usageDigest,
      customer_atoms: billableCustomerAtoms.toString(),
      funded_atoms: funded.toString(),
      debt_atoms: debtPart.toString(),
      supplier_cost_atoms: supplierCostAtoms.toString(),
      supplier_currency: item.supplier_currency,
      lot_allocations: chargeAllocations,
      plugin_audit: item.plugin_audit ?? [],
      charge_policy: chargePolicy,
      outcome,
      customer_journal_id: customerJournalId,
      supplier_journal_id: supplierJournalId,
    });
    if (item.async_task) {
      taskRegistrations.push({
        index: i,
        input: {
          ...item.async_task,
          request_id: item.request_id,
          charge_id: chargeId,
          billing_account_id: hold.billing_account_id,
          api_key_id: hold.api_key_id,
          channel_id: item.channel_id,
          model: hold.model,
          operation: hold.operation,
        },
      });
    }
    outboxBatch.push({
      event_id: crypto.randomUUID(),
      kind: "billing.settled",
      request_id: item.request_id,
      billing_account_id: hold.billing_account_id,
      payload: {
        charge_id: chargeId,
        request_id: item.request_id,
        api_key_id: effectiveApiKeyId,
        ...(hold.enterprise_member_id ? { member_id: hold.enterprise_member_id } : {}),
        ...(customerOverrun > 0n
          ? {
              ...(prepaidPoints
                ? { points_overrun_atoms: customerOverrun.toString() }
                : { enterprise_overrun_atoms: customerOverrun.toString() }),
              quoted_customer_atoms: authorizedAtoms.toString(),
              computed_customer_atoms: computedCustomerAtoms.toString(),
            }
          : {}),
        attempt_id: item.selected_attempt_id,
        channel_id: item.channel_id,
        model: hold.model,
        operation: hold.operation,
        currency: wallet.currency,
        pricing_override_id: effectiveOverrideId,
        ...(pricingSnapshot ? { pricing_snapshot: pricingSnapshot } : {}),
        usage: item.usage,
        customer_atoms: billableCustomerAtoms.toString(),
        funded_atoms: funded.toString(),
        debt_atoms: debtPart.toString(),
        supplier_cost_atoms: supplierCostAtoms.toString(),
        lot_allocations: chargeAllocations,
        plugin_audit: item.plugin_audit ?? [],
        charge_policy: chargePolicy,
        outcome,
        wallet_available_atoms: wallet.available_atoms.toString(),
      },
    });

    existingCharges.set(item.request_id, {
      id: chargeId,
      selected_attempt_id: item.selected_attempt_id,
      channel_id: item.channel_id,
      supplier_currency: item.supplier_currency,
      outcome,
      customer_atoms: billableCustomerAtoms.toString(),
      funded_atoms: funded.toString(),
      debt_atoms: debtPart.toString(),
      supplier_cost_atoms: supplierCostAtoms.toString(),
    });

    results[i] = {
      ok: true,
      replayed: false,
      charge_id: chargeId,
      outcome,
      customer_atoms: billableCustomerAtoms.toString(),
      funded_atoms: funded.toString(),
      debt_atoms: debtPart.toString(),
      supplier_cost_atoms: supplierCostAtoms.toString(),
    };
  }

  await flushDirtyKeySpends(tx, keySpendsById.values());
  const dirtyWallets = [...walletsById.values()].filter((w) => w.dirty);
  const dirtyLots = [...lotsById.values()].filter((l) => l.dirty);
  let underfundedAccounts: SupplierFundingScope[] = [];
  if (
    [...cellsByKey.values()].some((cell) => cell.dirty && cell.balance_atoms < cell.reserved_atoms)
  ) {
    if (!lockAccounts) throw new SupplierAccountLocksRequired();
    underfundedAccounts = await restoreSupplierCoverage(tx, supplierRoots, cellsByKey.values());
  }
  const dirtyCells = [...cellsByKey.values()].filter((c) => c.dirty);
  const diagnostics = directEntries.flatMap(({ index, item, source }) =>
    !source && results[index]?.ok && item.diagnostics ? [item.diagnostics] : [],
  );
  if (
    dirtyWallets.length > 0 ||
    dirtyLots.length > 0 ||
    dirtyCells.length > 0 ||
    journals.length > 0 ||
    holdUpdates.length > 0 ||
    newCharges.length > 0 ||
    outboxBatch.length > 0
  ) {
    await tx`
      WITH
        ${fundStateUpdates(tx, dirtyWallets, dirtyLots, dirtyCells)},
        ins_le AS (${journalInsert(tx, journals)}),
        upd_h AS (
          UPDATE public.billing_holds AS h SET
            state = u.state,
            supplier_holds = u.supplier_holds::jsonb,
            closed_at = now()
          FROM unnest(
            ${holdUpdates.map((h) => h.request_id)}::uuid[],
            ${holdUpdates.map((h) => h.state)}::text[],
            ${holdUpdates.map((h) => JSON.stringify(h.supplier_holds))}::text[]
          ) AS u(request_id, state, supplier_holds)
          WHERE h.request_id = u.request_id
        ),
        ins_ch AS (
          INSERT INTO public.billing_charges (
            id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
            model, operation, currency, billing_price_id, cost_version_id,
            pricing_override_id, discount_numerator, discount_denominator, pricing_snapshot,
            usage, usage_digest,
            customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
            lot_allocations, plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id
          )
          SELECT
            u.id, u.request_id, u.billing_account_id, u.wallet_id, u.api_key_id, u.selected_attempt_id, u.channel_id,
            u.model, u.operation, u.currency, u.billing_price_id, u.cost_version_id,
            u.pricing_override_id, u.discount_numerator, u.discount_denominator, u.pricing_snapshot::jsonb,
            u.usage::jsonb, u.usage_digest,
            u.customer_atoms, u.funded_atoms, u.debt_atoms, u.supplier_cost_atoms, u.supplier_currency,
            u.lot_allocations::jsonb, u.plugin_audit::jsonb, u.charge_policy, u.outcome,
            u.customer_journal_id, u.supplier_journal_id
          FROM unnest(
            ${newCharges.map((c) => c.id)}::uuid[],
            ${newCharges.map((c) => c.request_id)}::uuid[],
            ${newCharges.map((c) => c.billing_account_id)}::uuid[],
            ${newCharges.map((c) => c.wallet_id)}::uuid[],
            ${newCharges.map((c) => c.api_key_id)}::uuid[],
            ${newCharges.map((c) => c.selected_attempt_id)}::uuid[],
            ${newCharges.map((c) => c.channel_id)}::uuid[],
            ${newCharges.map((c) => c.model)}::text[],
            ${newCharges.map((c) => c.operation)}::text[],
            ${newCharges.map((c) => c.currency)}::text[],
            ${newCharges.map((c) => c.billing_price_id)}::uuid[],
            ${newCharges.map((c) => c.cost_version_id)}::uuid[],
            ${newCharges.map((c) => c.pricing_override_id)}::uuid[],
            ${newCharges.map((c) => c.discount_numerator)}::numeric[],
            ${newCharges.map((c) => c.discount_denominator)}::numeric[],
            ${newCharges.map((c) => (c.pricing_snapshot === null ? null : JSON.stringify(c.pricing_snapshot)))}::text[],
            ${newCharges.map((c) => JSON.stringify(c.usage))}::text[],
            ${newCharges.map((c) => c.usage_digest)}::text[],
            ${newCharges.map((c) => c.customer_atoms)}::numeric[],
            ${newCharges.map((c) => c.funded_atoms)}::numeric[],
            ${newCharges.map((c) => c.debt_atoms)}::numeric[],
            ${newCharges.map((c) => c.supplier_cost_atoms)}::numeric[],
            ${newCharges.map((c) => c.supplier_currency)}::text[],
            ${newCharges.map((c) => JSON.stringify(c.lot_allocations))}::text[],
            ${newCharges.map((c) => JSON.stringify(c.plugin_audit))}::text[],
            ${newCharges.map((c) => c.charge_policy)}::text[],
            ${newCharges.map((c) => c.outcome)}::text[],
            ${newCharges.map((c) => c.customer_journal_id)}::uuid[],
            ${newCharges.map((c) => c.supplier_journal_id)}::uuid[]
          ) AS u(
            id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
            model, operation, currency, billing_price_id, cost_version_id,
            pricing_override_id, discount_numerator, discount_denominator, pricing_snapshot,
            usage, usage_digest,
            customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
            lot_allocations, plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id
          )
        ),
        ins_charge_basis AS (${insertChargeSettlementBases(tx, newChargeBases)})
        ${diagnostics.length ? tx`, recorded AS (${inferenceAttemptInsert(tx, diagnostics)})` : tx.unsafe("")}
      SELECT 1
    `;
  } else {
    await writeInferenceAttempts(tx, diagnostics);
  }
  await isolateSupplierAccounts(tx, underfundedAccounts);
  for (const { index, input } of taskRegistrations) {
    const task = await registerAdmittedTask(tx, input);
    const result = results[index];
    if (result?.ok) result.async_task_id = task.id;
  }
  const enterpriseWalletIds = [
    ...new Set(
      dirtyLots.filter((lot) => lot.enterprise_allocation_id !== null).map((lot) => lot.wallet_id),
    ),
  ];
  await returnClosedEnterpriseAllocations(tx, enterpriseWalletIds);
  if (outboxBatch.length) {
    await tx`
      INSERT INTO public.outbox_events (event_id, kind, request_id, billing_account_id, payload)
      SELECT u.event_id, u.kind, u.request_id, u.billing_account_id, u.payload
      FROM jsonb_to_recordset(${JSON.stringify(outboxBatch)}::text::jsonb) AS u(
        event_id uuid, kind text, request_id uuid, billing_account_id uuid, payload jsonb
      )
      ORDER BY public.outbox_shard(u.billing_account_id), u.request_id
    `;
  }
  return detachedNotifications;
}
