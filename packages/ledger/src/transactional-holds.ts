import { SupplierCellBlocked, retryOutsideCustomerLocks } from "./supplier-cell-locks.ts";
import { initialSupplierHold } from "./supplier-reservations.ts";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { ActiveSupplierLease, ActiveWalletLease } from "./leases.ts";
import {
  insertWalletAndSupplierLeasesTx,
  prepareWalletAndSupplierLeases,
  type SupplierLeaseDemand,
  type WalletLeaseDemand,
} from "./transactional-lease-grants.ts";
import type {
  AcquireHoldInput,
  AcquireHoldResult,
  HoldLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import {
  apiKeyLeaseKey,
  insertApiKeyLeasesTx,
  prepareNewApiKeyLeases,
  type ActiveApiKeyLease,
  type ApiKeyLeaseDemand,
} from "./key-leases.ts";
import { flushDirtyKeySpends } from "./key-spend.ts";
import {
  supplierCellsPerLane,
  walletLane,
  type SettlementLanes,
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
  settlementLanes: SettlementLanes = leases.settlementLanes,
) {
  const cellsPerLane = supplierCellsPerLane(settlementLanes);
  const cellOffsets = new Bun.CryptoHasher("sha256").update(leases.nodeId).digest();
  const recentWalletHits = new Map<string, { count: number; windowStart: number }>();
  const recentSupplierHits = new Map<string, { count: number; windowStart: number }>();
  const recentApiKeyHits = new Map<string, { count: number; windowStart: number }>();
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
    const createdApiKeyLeases: ActiveApiKeyLease[] = [];
    const apiKeyGrant = leases.beginApiKeyGrant(keyIds);

    const apply = async (tx: SQL) => {
      const batchStartedAt = Date.now();
      if (batchStartedAt >= pruneDemandAt) {
        for (const [key, hit] of recentWalletHits) {
          if (batchStartedAt - hit.windowStart > demandWindowMs) recentWalletHits.delete(key);
        }
        for (const [key, hit] of recentSupplierHits) {
          if (batchStartedAt - hit.windowStart > DEMAND_WINDOW_MS) recentSupplierHits.delete(key);
        }
        for (const [key, hit] of recentApiKeyHits) {
          if (batchStartedAt - hit.windowStart > demandWindowMs) recentApiKeyHits.delete(key);
        }
        pruneDemandAt = batchStartedAt + Math.max(demandWindowMs, 1000);
      }

      const {
        walletsById,
        enterpriseAccounts,
        enterpriseKeys,
        enabledKeys,
        dbNowMs,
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
        settlementLanes,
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

      const walletLeaseDemand = new Map<string, WalletLeaseDemand>();
      const apiKeyLeaseDemand = new Map<string, ApiKeyLeaseDemand>();
      const supplierLeaseDemand = new Map<string, SupplierLeaseDemand>();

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
        const normalizedApiKeyId = item.api_key_id?.toLowerCase();
        const keySpendRow = normalizedApiKeyId ? keySpendsById.get(normalizedApiKeyId) : undefined;
        if (item.api_key_id && keySpendRow?.billing_account_id !== item.billing_account_id) {
          results[i] = holdTemporarilyUnavailable();
          continue;
        }
        const enterprise = enterpriseAccounts.has(item.billing_account_id);
        const memberId =
          enterprise && normalizedApiKeyId
            ? (enterpriseKeys.get(normalizedApiKeyId) ?? null)
            : null;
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
        const lane = walletLane(item.billing_account_id, settlementLanes);
        const firstCell = lane * cellsPerLane;
        const sameLane = (cell: SupplierCellRow) =>
          cell.cell >= firstCell && cell.cell < firstCell + cellsPerLane;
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
            ORDER BY (cell < ${firstCell} OR cell >= ${firstCell + cellsPerLane}), cell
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
          creditPart === 0n &&
          customerAtoms > 0n
        ) {
          const wHits = recordHit(recentWalletHits, wk, nowMs, demandWindowMs);
          const demandKey = `${acctCurKey}:${lane}`;
          const sHits =
            supplierAtoms > 0n && sameLane(chosenCell)
              ? recordHit(recentSupplierHits, demandKey, nowMs, DEMAND_WINDOW_MS)
              : 0;
          const supplierLeased = leases.hasSupplier(acctCurKey, lane);
          const highLoadSupplier = sHits >= 32 || supplierLeased;
          const walletHot =
            wHits >= 16 || (supplierLeased && wHits >= 1) || (highLoadSupplier && wHits >= 2);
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
          if (
            keySpendRow &&
            keySpendRow.spend_limit_atoms !== null &&
            enabledKeys.has(keySpendRow.id.toLowerCase()) &&
            !leases.hasApiKey(keySpendRow.id)
          ) {
            const kk = apiKeyLeaseKey(keySpendRow.id);
            const kHits = recordHit(recentApiKeyHits, kk, nowMs, demandWindowMs);
            const apiKeyHot =
              kHits >= 16 || (supplierLeased && kHits >= 1) || (highLoadSupplier && kHits >= 2);
            const kd = apiKeyLeaseDemand.get(kk);
            if (kd) {
              if (customerAtoms > kd.maxQuote) kd.maxQuote = customerAtoms;
              kd.count++;
            } else {
              apiKeyLeaseDemand.set(kk, {
                keyRow: keySpendRow,
                walletKey: wk,
                maxQuote: customerAtoms,
                count: 1,
              });
            }
            if (apiKeyHot) {
              const cur = apiKeyLeaseDemand.get(kk);
              if (cur && cur.count < 4) cur.count = 4;
            }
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

      const preparedFundLeases = prepareWalletAndSupplierLeases(
        walletLeaseDemand,
        supplierLeaseDemand,
        lotsByWallet,
        leases,
        nowMs,
        settlementLanes,
      );
      createdWalletLeases.push(...preparedFundLeases.createdWallets);
      createdSupplierLeases.push(...preparedFundLeases.createdSuppliers);

      const createdWalletKeys = new Set(
        createdWalletLeases.map((l) => walletKey(l.billingAccountId, l.currency)),
      );
      const preparedApiKeyLeases = prepareNewApiKeyLeases(
        apiKeyLeaseDemand,
        leases,
        createdWalletKeys,
        dbNowMs,
        nowMs,
      );
      createdApiKeyLeases.push(...preparedApiKeyLeases.created);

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
      await insertWalletAndSupplierLeasesTx(
        tx,
        leases.nodeId,
        preparedFundLeases.walletRows,
        preparedFundLeases.supplierRows,
      );
      await insertApiKeyLeasesTx(tx, leases.nodeId, preparedApiKeyLeases.rows);
    };
    const staleApiKeyLeases: ActiveApiKeyLease[] = [];
    try {
      await db.begin(classifyLedgerStatementCancellation(apply));

      for (const lease of createdWalletLeases) leases.registerWallet(lease);
      for (const lease of createdSupplierLeases) leases.registerSupplier(lease);
      for (const lease of createdApiKeyLeases) {
        if (apiKeyGrant.isStale(lease.apiKeyId)) staleApiKeyLeases.push(lease);
        else leases.registerApiKey(lease);
      }
    } finally {
      apiKeyGrant.finish();
    }
    if (staleApiKeyLeases.length > 0) {
      await Promise.all(staleApiKeyLeases.map((lease) => leases.discardApiKey(lease)));
    }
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
