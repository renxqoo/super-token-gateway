import { SupplierCellBlocked, retryOutsideCustomerLocks } from "./supplier-cell-locks.ts";
import { initialSupplierHold } from "./supplier-reservations.ts";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import { earliestExpiryOf, type ActiveSupplierLease, type ActiveWalletLease } from "./leases.ts";
import {
  LEASE_MIN_MULTIPLIER,
  LEASE_MIN_SUPPLIER_CHUNK,
  LEASE_MIN_WALLET_CHUNK,
  LEASE_SUPPLIER_TARGET_MULTIPLIER,
  LEASE_TARGET_MULTIPLIER,
  allocateWalletLeaseLots,
  computeAdaptiveLeaseChunk,
} from "./lease-refill.ts";
import type {
  AcquireHoldInput,
  AcquireHoldResult,
  HoldLotAllocation,
  LeaseLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import { flushDirtyKeySpends } from "./key-spend.ts";
import {
  SETTLEMENT_LANES,
  SUPPLIER_CELLS_PER_LANE,
  MAX_ATOMS,
  walletLane,
  parseAtoms,
  walletAdmissionError,
  preferredCell,
  walletKey,
  supplierKey,
  toCellRow,
  insertJournalLines,
  holdTemporarilyUnavailable,
  riskBudgetRefusal,
  classifyLedgerStatementCancellation,
  isRetryableLedgerTransactionError,
  expireLotsInMemory,
  fundStateUpdates,
  type WalletRow,
  type SupplierCellRow,
  type JournalLine,
  lotExpired,
} from "./funds.ts";

import {
  lockTransactionalHoldState,
  type SupplierFundingLock,
} from "./transactional-hold-state.ts";
import { readEnterpriseFunding } from "./enterprise-allocations.ts";
import { readSupplierFundingRevision } from "./supplier-funds.ts";
import {
  gatherSupplierCell,
  pickFundedSupplierCell,
  supplierFundingShortfall,
} from "./supplier-coverage.ts";
import { allocateOrClampCustomerHold } from "./hold-clamping.ts";

const DEMAND_WINDOW_MS = 2000;

function recordHit(
  map: Map<string, { count: number; windowStart: number }>,
  key: string,
  nowMs: number,
  windowMs: number,
): number {
  const prev = map.get(key);
  if (!prev || nowMs - prev.windowStart > windowMs) {
    map.set(key, { count: 1, windowStart: nowMs });
    return 1;
  }
  prev.count++;
  return prev.count;
}

export function createTransactionalHoldBatch(
  db: SQL,
  leases: LeaseManager,
  enqueueContended?: (input: AcquireHoldInput) => Promise<AcquireHoldResult>,
  checkExistingCharges = false,
) {
  const cellOffsets = new Bun.CryptoHasher("sha256").update(leases.nodeId).digest();
  const recentWalletHits = new Map<string, { count: number; windowStart: number }>();
  const recentSupplierHits = new Map<string, { count: number; windowStart: number }>();
  const demandWindowMs =
    leases.walletIdleReleaseMs <= 0
      ? 0
      : Math.max(250, Math.min(DEMAND_WINDOW_MS, Math.floor(leases.walletIdleReleaseMs * 0.9)));

  let pruneDemandAt = 0;

  async function acquireBatch(items: AcquireHoldInput[], fundingLock: SupplierFundingLock) {
    const retry: number[] = [];
    const results = Array.from<AcquireHoldResult>({ length: items.length });
    const parsed = items.map((item) => ({
      item,
      customerAtoms: parseAtoms(item.customer_atoms),
      supplierAtoms: parseAtoms(item.supplier_atoms),
    }));

    const billingAccountIds = [...new Set(items.map((i) => i.billing_account_id))];
    const keyIds = [
      ...new Set(items.flatMap((item) => (item.api_key_id ? [item.api_key_id] : []))),
    ].sort();
    const supplierAccounts = [...new Set(items.map((i) => i.supplier_account_id))];

    const createdWalletLeases: ActiveWalletLease[] = [];
    const createdSupplierLeases: ActiveSupplierLease[] = [];

    const apply = async (tx: SQL) => {
      const batchStartedAt = Date.now();
      if (batchStartedAt >= pruneDemandAt) {
        for (const [key, hit] of recentWalletHits) {
          if (batchStartedAt - hit.windowStart > demandWindowMs) recentWalletHits.delete(key);
        }
        for (const [key, hit] of recentSupplierHits) {
          if (batchStartedAt - hit.windowStart > DEMAND_WINDOW_MS) recentSupplierHits.delete(key);
        }
        pruneDemandAt = batchStartedAt + Math.max(demandWindowMs, 1000);
      }

      const {
        walletsById,
        enterpriseAccounts,
        enterpriseKeys,
        lotsByWallet,
        walletsByKey,
        activeAccounts,
        keySpendsById,
        cellsByAcctCur,
        rootsByAcctCur,
        targetCells,
        allCells,
        allLots,
        existingIdem,
        existingChargedIds,
        existingHoldIds,
      } = await lockTransactionalHoldState({
        keyIds,
        tx,
        billingAccountIds,
        supplierAccounts,
        cellOffsets,
        items,
        fundingLock,
        checkExistingCharges,
      });

      const nowMs = Date.now();
      const fundingLots = await readEnterpriseFunding(tx, allLots);
      const journals: JournalLine[] = [];
      const smallestUnfundedQuote = new Map<string, bigint>();
      for (const w of walletsById.values()) {
        const wLots = lotsByWallet.get(w.id);
        if (wLots) expireLotsInMemory(w, wLots, journals);
      }

      const newHolds: {
        request_id: string;
        billing_account_id: string;
        wallet_id: string;
        api_key_id: string | null;
        enterprise_member_id: string | null;
        key_reserved_atoms: string;
        pricing_override_id: string | null;
        discount_numerator: string | null;
        discount_denominator: string | null;
        operation: string;
        model: string;
        idempotency_key: string | null;
        fingerprint: string;
        held_atoms: string;
        credit_atoms: string;
        lot_allocations: HoldLotAllocation[];
        supplier_holds: SupplierHoldEntry[];
        expires_at: string;
      }[] = [];

      const walletLeaseDemand = new Map<
        string,
        { wallet: WalletRow; maxQuote: bigint; count: number }
      >();
      const supplierLeaseDemand = new Map<
        string,
        {
          accountCurrency: string;
          lane: number;
          cell: SupplierCellRow;
          maxQuote: bigint;
          count: number;
        }
      >();

      for (let i = 0; i < parsed.length; i++) {
        const {
          item,
          customerAtoms: parsedCustomerAtoms,
          supplierAtoms: parsedSupplierAtoms,
        } = parsed[i]!;
        if (parsedCustomerAtoms === null || parsedSupplierAtoms === null) {
          results[i] = { ok: false, code: "invalid_amount", message: "Invalid reservation atoms" };
          continue;
        }
        let customerAtoms = parsedCustomerAtoms;
        let supplierAtoms = parsedSupplierAtoms;
        if (item.idempotency_key !== null) {
          const ik = `${item.billing_account_id}:${item.operation}:${item.idempotency_key}`;
          const prev = existingIdem.get(ik);
          if (prev) {
            if (prev.fingerprint !== item.fingerprint) {
              results[i] = {
                ok: false,
                code: "idempotency_conflict",
                message: "Idempotency key reused with different request fingerprint",
              };
            } else {
              results[i] = {
                ok: true,
                replayed: true,
                request_id: prev.request_id,
                wallet_id: prev.wallet_id,
                held_atoms: prev.held_atoms,
                credit_atoms: prev.credit_atoms,
                supplier_cell: prev.supplier_cell,
                existing_state: prev.state,
              };
            }
            continue;
          }
        }

        const reqKey = item.request_id.toLowerCase();
        if (existingChargedIds.has(reqKey) || existingHoldIds.has(reqKey)) {
          results[i] = {
            ok: false,
            code: "idempotency_conflict",
            message: existingChargedIds.has(reqKey)
              ? "Request already settled"
              : "Request ID is already held",
          };
          continue;
        }

        const wk = walletKey(item.billing_account_id, item.currency);
        const wallet = walletsByKey.get(wk);
        if (!wallet) {
          results[i] = {
            ok: false,
            code: "wallet_not_found",
            message: "BillingAccount wallet not found",
          };
          continue;
        }
        const admissionError = walletAdmissionError(wallet);
        if (admissionError) {
          results[i] = { ok: false, ...admissionError };
          continue;
        }

        if (!activeAccounts.has(item.supplier_account_id)) {
          results[i] = {
            ok: false,
            code: "supplier_unavailable",
            message: "Supplier account is not active",
          };
          continue;
        }
        const keySpendRow = item.api_key_id ? keySpendsById.get(item.api_key_id) : undefined;
        if (item.api_key_id && keySpendRow?.billing_account_id !== item.billing_account_id) {
          results[i] = holdTemporarilyUnavailable();
          continue;
        }
        const enterprise = enterpriseAccounts.has(item.billing_account_id);
        const memberId =
          enterprise && item.api_key_id ? (enterpriseKeys.get(item.api_key_id) ?? null) : null;
        if (enterprise && !memberId) {
          results[i] = {
            ok: false,
            code: "member_not_active",
            message: "No active enterprise membership",
          };
          continue;
        }

        const walletLots = fundingLots(
          lotsByWallet.get(wallet.id) ?? [],
          memberId,
          wallet.currency === SERVICE_POINTS,
        );
        const allocated = allocateOrClampCustomerHold({
          wallet,
          lots: walletLots,
          model: item.model,
          operation: item.operation,
          enterprise,
          keySpendRow: keySpendRow ?? null,
          customerAtoms,
          supplierAtoms,
          clamp: item.clamp_to_budget,
        });
        if (!allocated.ok) {
          results[i] = allocated;
          continue;
        }
        const { plan, creditPart, fundedPart, effectiveOutputBound } = allocated;
        customerAtoms = allocated.customerAtoms;
        supplierAtoms = allocated.supplierAtoms;

        const acctCurKey = supplierKey(item.supplier_account_id, item.supplier_currency);
        const lane = walletLane(item.billing_account_id);
        const firstCell = lane * SUPPLIER_CELLS_PER_LANE;
        const sameLane = (cell: SupplierCellRow) =>
          cell.cell >= firstCell && cell.cell < firstCell + SUPPLIER_CELLS_PER_LANE;
        const acctCells = cellsByAcctCur.get(acctCurKey) ?? [];
        const preferred = preferredCell(item.attempt_id);
        let chosenCell =
          fundingLock === "account"
            ? await gatherSupplierCell(
                tx,
                acctCells,
                rootsByAcctCur.get(acctCurKey),
                supplierAtoms,
                preferred,
              )
            : (pickFundedSupplierCell(acctCells.filter(sameLane), supplierAtoms, preferred) ??
              pickFundedSupplierCell(acctCells, supplierAtoms, preferred));
        const hint = item.supplier_funding_hint;
        const recentDenial =
          hint &&
          hint.expires_at_epoch_ms > Date.now() &&
          supplierAtoms >= BigInt(hint.rejected_atoms);
        const priorUnfundedQuote = smallestUnfundedQuote.get(acctCurKey);
        if (
          !chosenCell &&
          (fundingLock === "funded_cell" ||
            (fundingLock === "lane" &&
              !recentDenial &&
              (priorUnfundedQuote === undefined || supplierAtoms < priorUnfundedQuote)))
        ) {
          const select = tx`
            SELECT account_id, currency, cell, balance_atoms::text, reserved_atoms::text, spent_atoms::text, revision::text
            FROM public.supplier_cells
            WHERE account_id = ${item.supplier_account_id} AND currency = ${item.supplier_currency}
              AND cell <> ALL(${[...targetCells, ...acctCells.map((cell) => cell.cell)]}::smallint[])
              AND balance_atoms - reserved_atoms >= ${supplierAtoms.toString()}::numeric
            ORDER BY (cell < ${firstCell} OR cell >= ${firstCell + SUPPLIER_CELLS_PER_LANE}), cell
            LIMIT 1
          `;
          const [extra] = await tx`${select} FOR NO KEY UPDATE SKIP LOCKED`;
          if (!extra && fundingLock === "funded_cell") {
            const [busy] = await select;
            if (busy) throw new SupplierCellBlocked(toCellRow(busy));
          }
          if (extra) {
            chosenCell = toCellRow(extra);
            allCells.push(chosenCell);
            acctCells.push(chosenCell);
            cellsByAcctCur.set(acctCurKey, acctCells);
          } else {
            smallestUnfundedQuote.set(acctCurKey, supplierAtoms);
          }
        }
        if (
          !chosenCell ||
          (fundingLock === "funded_cell" && plan.some(({ lot }) => lotExpired(lot)))
        ) {
          if (fundingLock !== "account") {
            retry.push(i);
            results[i] = holdTemporarilyUnavailable();
            continue;
          }
          results[i] = {
            ok: false,
            code: "supplier_insufficient_balance",
            message: "Supplier account lacks sufficient available balance",
            funding: supplierFundingShortfall(
              acctCells,
              rootsByAcctCur.get(acctCurKey),
              supplierAtoms,
              effectiveOutputBound,
            ),
          };
          continue;
        }

        const allocations: HoldLotAllocation[] = [];
        for (const step of plan) {
          step.lot.available_atoms -= step.take;
          step.lot.reserved_atoms += step.take;
          step.lot.dirty = true;
          allocations.push({ lot_id: step.lot.id, amount_atoms: step.take.toString() });
        }
        wallet.available_atoms -= fundedPart;
        wallet.reserved_atoms += fundedPart;
        wallet.credit_reserved_atoms += creditPart;
        wallet.dirty = true;

        let keyReservedAtoms = 0n;
        if (keySpendRow && keySpendRow.spend_limit_atoms !== null && customerAtoms > 0n) {
          keySpendRow.reserved_atoms += customerAtoms;
          keySpendRow.dirty = true;
          keyReservedAtoms = customerAtoms;
        }

        chosenCell.reserved_atoms += supplierAtoms;
        chosenCell.revision += 1n;
        chosenCell.dirty = true;

        const supplierHold = initialSupplierHold(
          item,
          chosenCell.cell,
          supplierAtoms,
          effectiveOutputBound,
        );

        if (wallet.credit_limit_atoms > 0n && supplierHold.usage_authorization)
          delete supplierHold.usage_authorization.conversation_v1;

        newHolds.push({
          request_id: item.request_id,
          billing_account_id: item.billing_account_id,
          wallet_id: wallet.id,
          api_key_id: item.api_key_id ?? null,
          enterprise_member_id: memberId,
          key_reserved_atoms: keyReservedAtoms.toString(),
          pricing_override_id: item.pricing_override_id ?? null,
          discount_numerator: item.discount_numerator ?? null,
          discount_denominator: item.discount_denominator ?? null,
          operation: item.operation,
          model: item.model,
          idempotency_key: item.idempotency_key,
          fingerprint: item.fingerprint,
          held_atoms: customerAtoms.toString(),
          credit_atoms: creditPart.toString(),
          lot_allocations: allocations,
          supplier_holds: [supplierHold],
          expires_at: item.expires_at,
        });
        existingHoldIds.add(reqKey);

        if (item.idempotency_key !== null) {
          existingIdem.set(`${item.billing_account_id}:${item.operation}:${item.idempotency_key}`, {
            request_id: item.request_id,
            wallet_id: wallet.id,
            fingerprint: item.fingerprint,
            held_atoms: customerAtoms.toString(),
            credit_atoms: creditPart.toString(),
            state: "HELD",
            supplier_cell: chosenCell.cell,
          });
        }
        if (
          !enterprise &&
          wallet.currency !== SERVICE_POINTS &&
          leases.canAcquire() &&
          item.customer_pricing_snapshot === undefined &&
          item.supplier_pricing_snapshot === undefined &&
          (keySpendRow === undefined || keySpendRow.spend_limit_atoms === null) &&
          creditPart === 0n &&
          customerAtoms > 0n
        ) {
          const wHits = recordHit(recentWalletHits, wk, nowMs, demandWindowMs);
          const demandKey = `${acctCurKey}:${lane}`;
          const sHits =
            supplierAtoms > 0n && sameLane(chosenCell)
              ? recordHit(recentSupplierHits, demandKey, nowMs, DEMAND_WINDOW_MS)
              : 0;
          const highLoadSupplier = sHits >= 32 || leases.hasSupplier(acctCurKey, lane);
          const walletHot = wHits >= 16 || (highLoadSupplier && wHits >= 2);
          if (!leases.hasWallet(wk)) {
            const d = walletLeaseDemand.get(wk);
            if (d) {
              if (customerAtoms > d.maxQuote) d.maxQuote = customerAtoms;
              d.count++;
            } else {
              walletLeaseDemand.set(wk, { wallet, maxQuote: customerAtoms, count: 1 });
            }
          }
          if (walletHot && !leases.hasWallet(wk)) {
            const d = walletLeaseDemand.get(wk);
            if (d && d.count < 4) d.count = 4;
          }
          if (supplierAtoms > 0n && sameLane(chosenCell) && !leases.hasSupplier(acctCurKey, lane)) {
            const demand = supplierLeaseDemand.get(demandKey);
            if (demand) {
              if (supplierAtoms > demand.maxQuote) demand.maxQuote = supplierAtoms;
              demand.count++;
              if (sHits >= 16 && demand.count < 4) demand.count = 4;
            } else {
              supplierLeaseDemand.set(demandKey, {
                accountCurrency: acctCurKey,
                lane,
                cell: chosenCell,
                maxQuote: supplierAtoms,
                count: sHits >= 16 ? 4 : 1,
              });
            }
          }
        }

        results[i] = {
          ok: true,
          replayed: false,
          request_id: item.request_id,
          wallet_id: wallet.id,
          held_atoms: customerAtoms.toString(),
          credit_atoms: creditPart.toString(),
          supplier_cell: chosenCell.cell,
          ...(supplierHold.usage_authorization?.conversation_v1 && {
            conversation_settlement: true,
          }),
          ...(hint && {
            funding_revision: await readSupplierFundingRevision(
              tx,
              item.supplier_account_id,
              item.supplier_currency,
            ),
          }),
          ...(effectiveOutputBound !== undefined
            ? { effective_output_bound: effectiveOutputBound }
            : {}),
        };
      }

      const newWalletLeaseRows: {
        id: string;
        wallet_id: string;
        currency: string;
        lot_allocations: LeaseLotAllocation[];
        remaining_atoms: string;
        earliest_lot_expires_at: string | null;
        expires_at: string;
      }[] = [];

      for (const [wk, demand] of walletLeaseDemand) {
        if (demand.count < 4 || leases.hasWallet(wk)) continue;
        const w = demand.wallet;
        if (w.freeze_reason !== null || w.debt_atoms > 0n || w.credit_reserved_atoms > 0n) continue;
        if (w.available_atoms < demand.maxQuote * LEASE_MIN_MULTIPLIER) continue;
        const wLots = lotsByWallet.get(w.id) ?? [];
        const activeLots = wLots.filter((l) => l.available_atoms > 0n);
        if (activeLots.length === 0) continue;
        if (activeLots.some((l) => l.models.length > 0 || l.operations.length > 0)) continue;
        const chunk = computeAdaptiveLeaseChunk({
          burnedAtoms: 0n,
          elapsedMs: 0,
          maxQuote: demand.maxQuote,
          baseTargetMultiplier: LEASE_TARGET_MULTIPLIER,
          minChunk: LEASE_MIN_WALLET_CHUNK,
          availableCap: w.available_atoms,
          storageHeadroom: MAX_ATOMS - w.reserved_atoms,
        });
        if (chunk === 0n) continue;

        const allocatedLease = allocateWalletLeaseLots(activeLots, chunk, demand.maxQuote * 8n);
        if (!allocatedLease) continue;
        const { leaseLots, reserved } = allocatedLease;
        w.available_atoms -= reserved;
        w.reserved_atoms += reserved;
        w.dirty = true;
        const leaseId = crypto.randomUUID();
        const earliestMs = earliestExpiryOf(leaseLots);
        const expiresAtMs = nowMs + leases.ttlMs;
        newWalletLeaseRows.push({
          id: leaseId,
          wallet_id: w.id,
          currency: w.currency,
          lot_allocations: leaseLots,
          remaining_atoms: reserved.toString(),
          earliest_lot_expires_at: earliestMs === null ? null : new Date(earliestMs).toISOString(),
          expires_at: new Date(expiresAtMs).toISOString(),
        });
        createdWalletLeases.push({
          leaseId,
          walletId: w.id,
          billingAccountId: w.billing_account_id,
          currency: w.currency,
          initialGrantAtoms: reserved,
          burnedAtoms: 0n,
          burnWindowStartMs: nowMs,
          maxObservedQuote: demand.maxQuote,
          remainingInPg: reserved,
          freeInMemory: reserved,
          earliestLotExpiresAtMs: earliestMs,
          expiresAtMs,
          inFlightHolds: 0,
          closing: false,
          lastUsedAtMs: nowMs,
        });
      }

      const newSupplierLeaseRows: {
        id: string;
        account_id: string;
        currency: string;
        cell: number;
        remaining_atoms: string;
        expires_at: string;
      }[] = [];

      const hasAnyWalletLease = leases.hasAnyWallet() || createdWalletLeases.length > 0;
      for (const demand of supplierLeaseDemand.values()) {
        const { accountCurrency, lane } = demand;
        if (!hasAnyWalletLease || demand.count < 4 || leases.hasSupplier(accountCurrency, lane))
          continue;
        const cell = demand.cell;
        const free = cell.balance_atoms - cell.reserved_atoms;
        if (free < demand.maxQuote * LEASE_MIN_MULTIPLIER) continue;
        const budget = BigInt(SETTLEMENT_LANES);
        const chunk = computeAdaptiveLeaseChunk({
          burnedAtoms: 0n,
          elapsedMs: 0,
          maxQuote: demand.maxQuote,
          baseTargetMultiplier: LEASE_SUPPLIER_TARGET_MULTIPLIER / budget,
          minChunk: LEASE_MIN_SUPPLIER_CHUNK / budget,
          availableCap: free,
          storageHeadroom: MAX_ATOMS - cell.reserved_atoms,
        });
        if (chunk === 0n) continue;
        cell.reserved_atoms += chunk;
        cell.revision += 1n;
        cell.dirty = true;
        const leaseId = crypto.randomUUID();
        const expiresAtMs = nowMs + leases.ttlMs;
        newSupplierLeaseRows.push({
          id: leaseId,
          account_id: cell.account_id,
          currency: cell.currency,
          cell: cell.cell,
          remaining_atoms: chunk.toString(),
          expires_at: new Date(expiresAtMs).toISOString(),
        });
        createdSupplierLeases.push({
          lane,
          leaseId,
          accountId: cell.account_id,
          currency: cell.currency,
          cell: cell.cell,
          initialGrantAtoms: chunk,
          burnedAtoms: 0n,
          burnWindowStartMs: nowMs,
          maxObservedQuote: demand.maxQuote,
          remainingInPg: chunk,
          freeInMemory: chunk,
          expiresAtMs,
          inFlightHolds: 0,
          closing: false,
          lastUsedAtMs: nowMs,
        });
      }

      await flushDirtyKeySpends(tx, keySpendsById.values());
      const dirtyWallets = [...walletsById.values()].filter((w) => w.dirty);
      const dirtyLots = allLots.filter((l) => l.dirty);
      const dirtyCells = allCells.filter((c) => c.dirty);
      if (
        dirtyWallets.length > 0 ||
        dirtyLots.length > 0 ||
        dirtyCells.length > 0 ||
        newHolds.length > 0
      ) {
        await tx`
          WITH
            ${fundStateUpdates(tx, dirtyWallets, dirtyLots, dirtyCells)},
            ins_h AS (
              INSERT INTO public.billing_holds (
                request_id, billing_account_id, wallet_id, api_key_id, enterprise_member_id, key_reserved_atoms,
                pricing_override_id, discount_numerator, discount_denominator,
                operation, model, idempotency_key, fingerprint,
                held_atoms, credit_atoms, lot_allocations, supplier_holds, state, expires_at
              )
              SELECT
                u.request_id, u.billing_account_id, u.wallet_id, u.api_key_id, u.enterprise_member_id, u.key_reserved_atoms,
                u.pricing_override_id, u.discount_numerator, u.discount_denominator,
                u.operation, u.model, u.idempotency_key, u.fingerprint,
                u.held_atoms, u.credit_atoms, u.lot_allocations::jsonb, u.supplier_holds::jsonb, 'HELD', u.expires_at
              FROM unnest(
                ${newHolds.map((h) => h.request_id)}::uuid[],
                ${newHolds.map((h) => h.billing_account_id)}::uuid[],
                ${newHolds.map((h) => h.wallet_id)}::uuid[],
                ${newHolds.map((h) => h.api_key_id)}::uuid[],
                ${newHolds.map((h) => h.enterprise_member_id)}::uuid[],
                ${newHolds.map((h) => h.key_reserved_atoms)}::numeric[],
                ${newHolds.map((h) => h.pricing_override_id)}::uuid[],
                ${newHolds.map((h) => h.discount_numerator)}::numeric[],
                ${newHolds.map((h) => h.discount_denominator)}::numeric[],
                ${newHolds.map((h) => h.operation)}::text[],
                ${newHolds.map((h) => h.model)}::text[],
                ${newHolds.map((h) => h.idempotency_key)}::text[],
                ${newHolds.map((h) => h.fingerprint)}::text[],
                ${newHolds.map((h) => h.held_atoms)}::numeric[],
                ${newHolds.map((h) => h.credit_atoms)}::numeric[],
                ${newHolds.map((h) => JSON.stringify(h.lot_allocations))}::text[],
                ${newHolds.map((h) => JSON.stringify(h.supplier_holds))}::text[],
                ${newHolds.map((h) => h.expires_at)}::timestamptz[]
              ) AS u(
                request_id, billing_account_id, wallet_id, api_key_id, enterprise_member_id, key_reserved_atoms,
                pricing_override_id, discount_numerator, discount_denominator,
                operation, model, idempotency_key, fingerprint,
                held_atoms, credit_atoms, lot_allocations, supplier_holds, expires_at
              )
            )
          SELECT 1
        `;
      }
      await insertJournalLines(tx, journals);

      if (newWalletLeaseRows.length > 0) {
        await tx`
          INSERT INTO public.wallet_leases (
            id, node_id, wallet_id, currency, lot_allocations, remaining_atoms, earliest_lot_expires_at, state, expires_at
          )
          SELECT
            u.id, ${leases.nodeId}, u.wallet_id, u.currency, u.lot_allocations::jsonb, u.remaining_atoms,
            u.earliest_lot_expires_at, 'ACTIVE', u.expires_at
          FROM unnest(
            ${newWalletLeaseRows.map((l) => l.id)}::uuid[],
            ${newWalletLeaseRows.map((l) => l.wallet_id)}::uuid[],
            ${newWalletLeaseRows.map((l) => l.currency)}::text[],
            ${newWalletLeaseRows.map((l) => JSON.stringify(l.lot_allocations))}::text[],
            ${newWalletLeaseRows.map((l) => l.remaining_atoms)}::numeric[],
            ${newWalletLeaseRows.map((l) => l.earliest_lot_expires_at)}::timestamptz[],
            ${newWalletLeaseRows.map((l) => l.expires_at)}::timestamptz[]
          ) AS u(id, wallet_id, currency, lot_allocations, remaining_atoms, earliest_lot_expires_at, expires_at)
        `;
      }

      if (newSupplierLeaseRows.length > 0) {
        await tx`
          INSERT INTO public.supplier_leases (
            id, node_id, account_id, currency, cell, remaining_atoms, state, expires_at
          )
          SELECT
            u.id, ${leases.nodeId}, u.account_id, u.currency, u.cell, u.remaining_atoms, 'ACTIVE', u.expires_at
          FROM unnest(
            ${newSupplierLeaseRows.map((l) => l.id)}::uuid[],
            ${newSupplierLeaseRows.map((l) => l.account_id)}::uuid[],
            ${newSupplierLeaseRows.map((l) => l.currency)}::text[],
            ${newSupplierLeaseRows.map((l) => l.cell)}::smallint[],
            ${newSupplierLeaseRows.map((l) => l.remaining_atoms)}::numeric[],
            ${newSupplierLeaseRows.map((l) => l.expires_at)}::timestamptz[]
          ) AS u(id, account_id, currency, cell, remaining_atoms, expires_at)
        `;
      }
    };
    await db.begin(classifyLedgerStatementCancellation(apply));

    for (const lease of createdWalletLeases) leases.registerWallet(lease);
    for (const lease of createdSupplierLeases) leases.registerSupplier(lease);
    return { results, retry };
  }

  return async (
    items: AcquireHoldInput[],
  ): Promise<(AcquireHoldResult | Promise<AcquireHoldResult>)[]> => {
    try {
      if (!enqueueContended) {
        const { admission } = items[0]!;
        const deadline = Math.min(performance.now() + 5000, admission?.deadline ?? Infinity);
        return await retryOutsideCustomerLocks(
          db,
          async () => {
            const single = await acquireBatch(items, "funded_cell");
            if (!single.retry.length || admission?.signal.aborted || performance.now() >= deadline)
              return single.results;
            return (await acquireBatch(items, "account")).results;
          },
          deadline,
          admission?.signal,
        );
      }
      const { results, retry } = await acquireBatch(items, "lane");
      if (!retry.length) return results;
      const deferred = new Set(retry);
      return results.map((result, index) =>
        deferred.has(index) ? enqueueContended(items[index]!) : result,
      );
    } catch (error) {
      const refusal = riskBudgetRefusal(error);
      if (refusal && items.length === 1) return [refusal];
      if (
        !refusal &&
        !(error instanceof SupplierCellBlocked) &&
        !isRetryableLedgerTransactionError(error)
      )
        throw error;
      return items.map((item) =>
        enqueueContended ? enqueueContended(item) : holdTemporarilyUnavailable(),
      );
    }
  };
}
