import { freezePriceDigests } from "./settlement-pricing.ts";
import type {
  SwitchSupplierInput,
  SwitchSupplierResult,
  HoldLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import { lockExactCells, type CellTarget } from "./supplier-cell-locks.ts";
import { writeInferenceAttempts } from "./inference-attempt-diagnostics.ts";
import type { HoldTransitionLeaseHooks } from "./hold-transitions.ts";
import {
  detachHoldFromLeaseTx,
  LeaseFundingMismatch,
  readWalletReserves,
  walletBacksSharedReservation,
} from "./leases.ts";
import {
  allSupplierAttemptsKnown,
  backedSupplierCells,
  decodeSupplierHolds,
  readBackedSupplierLeaseIds,
  readSupplierAttemptFunding,
  readSupplierReserves,
  type StoredSupplierHoldEntry,
  type SupplierLeaseReservation,
} from "./supplier-reservations.ts";
import {
  type KeySpendRow,
  keySpendColumns,
  toKeySpendRow,
  flushDirtyKeySpends,
} from "./key-spend.ts";
import {
  toWalletRow,
  riskBudgetRefusal,
  type JournalLine,
  sortLots,
  expireLotsInMemory,
  walletAdmissionError,
  flushDirtyLots,
  flushDirtyWallets,
  insertJournalLines,
  CELL_COUNT,
  preferredCell,
  withPgConcurrencyRetry,
  type SupplierCellRow,
  cellKey,
  toCellRow,
  flushDirtyCells,
  walletColumns,
  lockLots,
  readWalletLotReservations,
} from "./funds.ts";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import {
  readEnterpriseFunding,
  returnClosedEnterpriseAllocations,
} from "./enterprise-allocations.ts";
import {
  gatherSupplierCell,
  lockSupplierRoots,
  pickFundedSupplierCell,
  supplierFundingShortfall,
} from "./supplier-coverage.ts";
import { allocateOrClampSwitchCustomerHold } from "./hold-clamping.ts";
import { lockLeaseAdvisoryTx } from "./lease-advisory.ts";

export function activeSupplierAttemptIndex(
  holds: readonly StoredSupplierHoldEntry[],
  { failed_attempt_id, next_attempt_id }: SwitchSupplierInput,
): number {
  if (
    !allSupplierAttemptsKnown(holds) ||
    holds.some(
      (hold) => typeof hold?.attempt_id !== "string" || hold.attempt_id === next_attempt_id,
    )
  ) {
    return -1;
  }
  return holds.findIndex((hold) => hold.attempt_id === failed_attempt_id && hold.state === "HELD");
}

export function inactiveSupplierAttempt(): Extract<SwitchSupplierResult, { ok: false }> {
  return {
    ok: false,
    code: "hold_not_active",
    message: "Supplier attempt is no longer active or the next attempt ID already exists",
  };
}

export function inactiveSwitchFunding(): Extract<SwitchSupplierResult, { ok: false }> {
  return {
    ok: false,
    code: "hold_not_active",
    message: "Billing hold funding does not match its reservations",
  };
}

export type SupplierRebindFunding = {
  requestId: string;
  supplierLeaseId: string | null;
  source: CellTarget;
};

export async function checkSupplierRebindFunding(
  tx: SQL,
  candidates: readonly SupplierRebindFunding[],
): Promise<Map<string, Extract<SwitchSupplierResult, { ok: false }>>> {
  const rejected = new Map<string, Extract<SwitchSupplierResult, { ok: false }>>();
  if (candidates.length === 0) return rejected;

  const leaseIds = [
    ...new Set(
      candidates.flatMap(({ supplierLeaseId }) => (supplierLeaseId ? [supplierLeaseId] : [])),
    ),
  ];
  const accountIds = [...new Set(candidates.map(({ source }) => source.account_id))];
  await lockLeaseAdvisoryTx(tx, "supplier", leaseIds);
  const [snapshot] = await tx<
    {
      leases: (CellTarget & {
        id: string;
        state: string;
        remaining_atoms: string;
        spent_atoms: string;
      })[];
      accounts: { id: string; state: string }[];
    }[]
  >`
    WITH locked_leases AS MATERIALIZED (
      SELECT id, state, account_id, currency, cell, remaining_atoms::text, spent_atoms::text
      FROM public.supplier_leases WHERE id = ANY(${leaseIds}::uuid[])
      ORDER BY id FOR UPDATE
    ), locked_accounts AS MATERIALIZED (
      SELECT id, state FROM public.upstream_accounts
      WHERE (SELECT count(*) FROM locked_leases) >= 0 AND id = ANY(${accountIds}::uuid[])
      ORDER BY id FOR SHARE
    )
    SELECT COALESCE((SELECT jsonb_agg(locked_leases) FROM locked_leases), '[]'::jsonb) AS leases,
      COALESCE((SELECT jsonb_agg(locked_accounts) FROM locked_accounts), '[]'::jsonb) AS accounts
  `;
  const activeAccounts = new Set(
    snapshot!.accounts.filter(({ state }) => state === "ACTIVE").map(({ id }) => id),
  );
  const leaseById = new Map<string, SupplierLeaseReservation>(
    snapshot!.leases.map((lease) => [
      lease.id,
      {
        account_id: lease.account_id,
        currency: lease.currency,
        cell: lease.cell,
        state: lease.state,
        remaining: BigInt(lease.remaining_atoms),
        spent: BigInt(lease.spent_atoms),
      },
    ]),
  );
  const backedLeases = await readBackedSupplierLeaseIds(tx, leaseById);
  const eligible: SupplierRebindFunding[] = [];
  for (const candidate of candidates) {
    const { requestId, supplierLeaseId, source } = candidate;
    if (!activeAccounts.has(source.account_id)) {
      rejected.set(requestId, {
        ok: false,
        code: "supplier_unavailable",
        message: "Fallback supplier account is not active",
      });
    } else if (supplierLeaseId && !backedLeases.has(supplierLeaseId)) {
      rejected.set(requestId, inactiveSwitchFunding());
    } else {
      eligible.push(candidate);
    }
  }
  const scopes = eligible.map(({ source }) => source);
  const cells = await lockExactCells(tx, scopes);
  const backed = backedSupplierCells(cells, await readSupplierReserves(tx, scopes));
  for (const { requestId, source } of eligible) {
    if (!backed.has(cellKey(source.account_id, source.currency, source.cell))) {
      rejected.set(requestId, inactiveSwitchFunding());
    }
  }
  return rejected;
}

export function nextSupplierHold(
  input: SwitchSupplierInput,
  heldAtoms: bigint,
  cell: number,
  effectiveOutputBound?: number,
): SupplierHoldEntry {
  return {
    attempt_id: input.next_attempt_id,
    ...(input.next_pricing_terms && {
      price_digests: freezePriceDigests(
        input.next_pricing_terms,
        input.next_customer_pricing_snapshot,
        input.next_supplier_pricing_snapshot,
      ),
    }),
    ...(input.next_usage_authorization && {
      usage_authorization: {
        ...input.next_usage_authorization,
        ...(effectiveOutputBound !== undefined && { output_tokens: String(effectiveOutputBound) }),
      },
    }),
    ...(input.next_model ? { model: input.next_model } : {}),
    ...(input.next_supplier_cost_version_id
      ? { cost_version_id: input.next_supplier_cost_version_id }
      : {}),
    ...(input.next_customer_price_version_id
      ? {
          customer_price_version_id: input.next_customer_price_version_id,
          ...(input.next_customer_price_adjustment
            ? { customer_price_adjustment: input.next_customer_price_adjustment }
            : {}),
        }
      : {}),
    ...(input.next_customer_pricing_snapshot
      ? { customer_pricing_snapshot: input.next_customer_pricing_snapshot }
      : {}),
    ...(input.next_supplier_pricing_snapshot
      ? { supplier_pricing_snapshot: input.next_supplier_pricing_snapshot }
      : {}),
    account_id: input.next_account_id,
    channel_id: input.next_channel_id,
    currency: input.next_currency,
    cell,
    held_atoms: heldAtoms.toString(),
    state: "HELD",
  };
}

class SupplierSwitchRejected extends Error {
  constructor(readonly result: Extract<SwitchSupplierResult, { ok: false }>) {
    super(result.message);
  }
}

class RetryWithAllCells extends Error {
  constructor() {
    super("retry_all_cells");
  }
}

class ReclaimLocalLeases extends Error {
  constructor(
    readonly walletId: string | null,
    readonly attachedWalletLeaseId: string | null,
    readonly apiKeyId: string | null,
    readonly attachedApiKeyLeaseId: string | null,
  ) {
    super("reclaim_local_leases");
  }
}

export function createSupplierSwitch({
  db,
  leases,
}: {
  db: SQL;
  leases: HoldTransitionLeaseHooks;
}) {
  const executeSingleSwitch = async (
    input: SwitchSupplierInput,
    nextSup: bigint,
    reqCust: bigint | null,
  ): Promise<SwitchSupplierResult> => {
    const executeSwitch = async (
      lockAllNextCells: boolean,
      reclaimedLocalLeases: boolean,
    ): Promise<SwitchSupplierResult> => {
      let reboundAttempt: SupplierHoldEntry | undefined;
      let keptCustomerLease = false;
      const detached: {
        wlId: string | null;
        heldCust: bigint;
        slId: string | null;
        supAtoms: bigint;
        klId: string | null;
      } = { wlId: null, heldCust: 0n, slId: null, supAtoms: 0n, klId: null };
      const result = await db
        .begin(async (tx): Promise<SwitchSupplierResult> => {
          const holdRows = await tx`
            SELECT request_id, billing_account_id, wallet_id, api_key_id, enterprise_member_id, key_reserved_atoms::text, operation, model, held_atoms::text, credit_atoms::text,
              lot_allocations, supplier_holds::text, wallet_lease_id, supplier_lease_id, api_key_lease_id, state
            FROM public.billing_holds WHERE request_id = ${input.request_id} FOR NO KEY UPDATE
          `;
          if (!holdRows.length || holdRows[0]!.state !== "HELD") {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "hold_not_active",
              message: "Billing hold is no longer active",
            });
          }
          const hold = holdRows[0]!;
          let heldAtoms = BigInt(String(hold.held_atoms));
          let creditAtoms = BigInt(String(hold.credit_atoms));
          const holdApiKeyId = hold.api_key_id ? String(hold.api_key_id) : null;
          let keyReservedAtoms = BigInt(String(hold.key_reserved_atoms ?? "0"));
          let lotAllocs = [...((hold.lot_allocations ?? []) as HoldLotAllocation[])];
          const supplierHolds = decodeSupplierHolds(hold.supplier_holds);
          const previousModel = String(hold.model);
          const model = input.next_model ?? previousModel;
          const switchingModel = model !== previousModel;
          const topUpAtoms = reqCust !== null && reqCust > heldAtoms ? reqCust - heldAtoms : 0n;
          const nextHeldAtoms = switchingModel ? (reqCust ?? heldAtoms) : heldAtoms + topUpAtoms;
          const reallocateCustomer = switchingModel || topUpAtoms > 0n;
          let effectiveSup = nextSup;
          let effectiveOutputBound: number | undefined;
          if (
            switchingModel &&
            (input.failed_outcome === "UNKNOWN" ||
              supplierHolds.some((hold) => hold?.state === "UNKNOWN"))
          ) {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "hold_not_active",
              message: "Cannot switch models with unresolved supplier execution",
            });
          }
          const failedIdx = activeSupplierAttemptIndex(supplierHolds, input);
          if (failedIdx < 0) throw new SupplierSwitchRejected(inactiveSupplierAttempt());
          const previousFunding = readSupplierAttemptFunding(supplierHolds[failedIdx]);
          if (!previousFunding) throw new SupplierSwitchRejected(inactiveSwitchFunding());

          if (!reallocateCustomer && input.failed_outcome === "FAILED") {
            const oldSh = supplierHolds[failedIdx]!;
            if (
              previousFunding.account_id === input.next_account_id &&
              previousFunding.currency === input.next_currency &&
              previousFunding.atoms === nextSup
            ) {
              const rejected = await checkSupplierRebindFunding(tx, [
                {
                  requestId: input.request_id,
                  supplierLeaseId: hold.supplier_lease_id,
                  source: previousFunding,
                },
              ]);
              const failure = rejected.get(input.request_id);
              if (failure) throw new SupplierSwitchRejected(failure);
              supplierHolds[failedIdx] = { ...oldSh, state: "RELEASED" };
              reboundAttempt = nextSupplierHold(input, nextSup, previousFunding.cell);
              supplierHolds.push(reboundAttempt);
              await tx`
                UPDATE public.billing_holds
                SET supplier_holds = ${supplierHolds}::jsonb,
                    expires_at = GREATEST(
                      expires_at,
                      COALESCE(${input.expires_at ?? null}::timestamptz, expires_at)
                    )
                WHERE request_id = ${input.request_id}
              `;
              if (input.failed_diagnostics)
                await writeInferenceAttempts(tx, [input.failed_diagnostics]);
              return {
                ok: true,
                next_cell: previousFunding.cell,
                held_atoms: heldAtoms.toString(),
              };
            }
          }

          const hasWalletLease = hold.wallet_lease_id !== null;
          const hasApiKeyLease = hold.api_key_lease_id !== null;
          const hasSupplierLease = hold.supplier_lease_id !== null;
          const detachWallet = reallocateCustomer && hasWalletLease;
          const detachApiKey = reallocateCustomer && hasApiKeyLease;
          keptCustomerLease = !reallocateCustomer && (hasWalletLease || hasApiKeyLease);
          let lockedKeySpend: KeySpendRow | null = null;
          if (reallocateCustomer && holdApiKeyId) {
            const kRows = await tx`
                SELECT ${keySpendColumns(tx)}
                FROM public.api_keys
                WHERE id = ${holdApiKeyId} AND (spend_limit_atoms IS NOT NULL OR reserved_atoms > 0)
                FOR NO KEY UPDATE
              `;
            if (kRows.length > 0) lockedKeySpend = toKeySpendRow(kRows[0]!);
          }
          if (detachApiKey) {
            await lockLeaseAdvisoryTx(tx, "api_key", [String(hold.api_key_lease_id)]);
            await tx`SELECT id FROM public.api_key_leases WHERE id = ${hold.api_key_lease_id}::uuid FOR UPDATE`;
          }
          const leaseLotIds = new Set<string>();
          if (detachWallet) {
            await lockLeaseAdvisoryTx(tx, "wallet", [String(hold.wallet_lease_id)]);
            const [wl] = await tx<
              {
                lot_allocations: HoldLotAllocation[] | null;
                remaining_atoms: string;
                spent_lot_id: string | null;
              }[]
            >`
              SELECT lot_allocations, remaining_atoms::text, spent_lot_id::text
              FROM public.wallet_leases WHERE id = ${hold.wallet_lease_id} FOR UPDATE
            `;
            if (wl) {
              const leaseReservations = readWalletLotReservations(
                wl.lot_allocations ?? [],
                BigInt(wl.remaining_atoms),
              );
              if (leaseReservations) {
                for (const id of leaseReservations.keys()) leaseLotIds.add(id);
              }
              if (wl.spent_lot_id) leaseLotIds.add(wl.spent_lot_id);
            }
          }
          if (hasSupplierLease) {
            await lockLeaseAdvisoryTx(tx, "supplier", [String(hold.supplier_lease_id)]);
            await tx`SELECT id FROM public.supplier_leases WHERE id = ${hold.supplier_lease_id} FOR UPDATE`;
          }

          if (reallocateCustomer) {
            const existingFunded = heldAtoms - creditAtoms;
            const directReservations = detachWallet
              ? null
              : readWalletLotReservations(lotAllocs, existingFunded);
            if (!detachWallet && !directReservations)
              throw new SupplierSwitchRejected(inactiveSwitchFunding());

            const walletId = String(hold.wallet_id);
            const wRows = await tx`
                SELECT ${walletColumns(tx)}
                FROM public.wallets WHERE id = ${walletId} FOR NO KEY UPDATE
              `;
            if (!wRows.length) throw new SupplierSwitchRejected(inactiveSwitchFunding());
            const wallet = toWalletRow(wRows[0]!);
            const journals: JournalLine[] = [];

            const operation = String(hold.operation);
            const memberId = hold.enterprise_member_id ? String(hold.enterprise_member_id) : null;
            const neededLotIds = [
              ...new Set([
                ...(directReservations ? directReservations.keys() : []),
                ...leaseLotIds,
              ]),
            ];
            const allLots = await lockLots(
              tx,
              tx`wallet_id = ${walletId} AND (available_atoms > 0 ${
                neededLotIds.length > 0 ? tx`OR id = ANY(${neededLotIds}::uuid[])` : tx``
              })`,
            );
            const lotsById = new Map(allLots.map((lot) => [lot.id, lot]));
            const sharedReserves = (await readWalletReserves(tx, [walletId])).get(walletId);
            if (detachWallet || detachApiKey) {
              const det = await detachHoldFromLeaseTx(
                tx,
                {
                  request_id: String(hold.request_id),
                  billing_account_id: String(hold.billing_account_id),
                  wallet_id: walletId,
                  api_key_id: holdApiKeyId,
                  held_atoms: heldAtoms,
                  credit_atoms: creditAtoms,
                  key_reserved_atoms: keyReservedAtoms,
                  state: String(hold.state),
                  wallet_lease_id: detachWallet ? String(hold.wallet_lease_id) : null,
                  supplier_lease_id: null,
                  api_key_lease_id: detachApiKey ? String(hold.api_key_lease_id) : null,
                  lot_allocations: lotAllocs,
                  supplier_holds: supplierHolds,
                },
                {
                  detachApiKey,
                  detachWallet,
                  detachSupplier: false,
                  walletFunding: { wallet, lotsById, sharedReserves: sharedReserves ?? null },
                },
              );
              lotAllocs = det.lot_allocations;
              keyReservedAtoms = det.key_reserved_atoms;
              detached.wlId = det.detachedWalletLeaseId;
              detached.klId = det.detachedApiKeyLeaseId;
              detached.heldCust = heldAtoms;
            }
            const reservations =
              directReservations ?? readWalletLotReservations(lotAllocs, existingFunded);
            if (
              !reservations ||
              !walletBacksSharedReservation(
                wallet,
                existingFunded,
                creditAtoms,
                reservations,
                lotsById,
                sharedReserves,
              )
            ) {
              throw new SupplierSwitchRejected(inactiveSwitchFunding());
            }
            let restoredEnterpriseLot = false;
            if (switchingModel) {
              for (const [lotId, atoms] of reservations) {
                const lot = lotsById.get(lotId)!;
                lot.available_atoms += atoms;
                lot.reserved_atoms -= atoms;
                lot.dirty = true;
                if (lot.enterprise_allocation_id !== null) restoredEnterpriseLot = true;
              }
              wallet.available_atoms += existingFunded;
              wallet.reserved_atoms -= existingFunded;
              wallet.credit_reserved_atoms -= creditAtoms;
              lotAllocs = [];
              creditAtoms = 0n;
            }
            const fundingLots = await readEnterpriseFunding(tx, allLots);
            const scopedLots = fundingLots(allLots, memberId, wallet.currency === SERVICE_POINTS);
            const lots = memberId ? scopedLots : sortLots(scopedLots, wallet.policy);
            expireLotsInMemory(wallet, switchingModel ? allLots : lots, journals);
            const admissionError = walletAdmissionError(wallet);
            const attachedLeaseId = hold.wallet_lease_id ? String(hold.wallet_lease_id) : null;
            const attachedKeyLeaseId = hold.api_key_lease_id ? String(hold.api_key_lease_id) : null;
            const canReclaimWalletLease =
              !admissionError &&
              !reclaimedLocalLeases &&
              leases.hasIdleWalletLeaseByWalletId(wallet.id, attachedLeaseId);
            const canReclaimKeyLease =
              !admissionError &&
              !reclaimedLocalLeases &&
              Boolean(holdApiKeyId && leases.hasIdleApiKeyLease(holdApiKeyId, attachedKeyLeaseId));
            const canReclaimLocalLease = canReclaimWalletLease || canReclaimKeyLease;
            const switched = allocateOrClampSwitchCustomerHold({
              wallet,
              admissionError,
              lots,
              model,
              operation,
              enterprise: Boolean(memberId),
              keySpendRow: lockedKeySpend,
              switchingModel,
              heldAtoms,
              creditAtoms,
              keyReservedAtoms,
              nextHeldAtoms,
              nextSupplierAtoms: nextSup,
              clamp: canReclaimLocalLease ? undefined : input.clamp_to_budget,
            });
            if (!switched.ok) {
              if (canReclaimLocalLease) {
                throw new ReclaimLocalLeases(
                  canReclaimWalletLease ? wallet.id : null,
                  attachedLeaseId,
                  canReclaimKeyLease ? holdApiKeyId : null,
                  attachedKeyLeaseId,
                );
              }
              throw new SupplierSwitchRejected(switched);
            }
            effectiveSup = switched.nextSupplierAtoms;
            effectiveOutputBound = switched.effectiveOutputBound;
            for (const step of switched.addPlan) {
              step.lot.available_atoms -= step.take;
              step.lot.reserved_atoms += step.take;
              step.lot.dirty = true;
              const existing = lotAllocs.find((a) => a.lot_id === step.lot.id);
              if (existing) {
                existing.amount_atoms = (BigInt(existing.amount_atoms) + step.take).toString();
              } else {
                lotAllocs.push({ lot_id: step.lot.id, amount_atoms: step.take.toString() });
              }
            }
            wallet.available_atoms -= switched.addFunded;
            wallet.reserved_atoms += switched.addFunded;
            wallet.credit_reserved_atoms += switched.addCredit;
            wallet.dirty ||= switchingModel || switched.addFunded > 0n || switched.addCredit > 0n;
            heldAtoms = switched.nextHeldAtoms;
            creditAtoms += switched.addCredit;
            if (lockedKeySpend && switched.keyReservationDelta !== 0n) {
              lockedKeySpend.reserved_atoms += switched.keyReservationDelta;
              lockedKeySpend.dirty = true;
              keyReservedAtoms += switched.keyReservationDelta;
              await flushDirtyKeySpends(tx, [lockedKeySpend]);
            }
            await flushDirtyLots(tx, switchingModel ? allLots : lots);
            await flushDirtyWallets(tx, [wallet]);
            await insertJournalLines(tx, journals);
            if (restoredEnterpriseLot) {
              await returnClosedEnterpriseAllocations(tx, [wallet.id]);
            }
          }

          const acctRows = await tx`
              SELECT id, state FROM public.upstream_accounts
              WHERE id = ${input.next_account_id} FOR SHARE
            `;
          if (!acctRows.length || acctRows[0]!.state !== "ACTIVE") {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "supplier_unavailable",
              message: "Fallback supplier account is not active",
            });
          }

          const nextScope = { account_id: input.next_account_id, currency: input.next_currency };
          const [nextRoot] = lockAllNextCells ? await lockSupplierRoots(tx, [nextScope]) : [];
          const cellTargets: CellTarget[] = [previousFunding];
          if (lockAllNextCells) {
            for (let c = 0; c < CELL_COUNT; c++) {
              cellTargets.push({ ...nextScope, cell: c });
            }
          } else {
            cellTargets.push({
              account_id: input.next_account_id,
              currency: input.next_currency,
              cell: preferredCell(input.next_attempt_id),
            });
          }

          const cells = await lockExactCells(tx, cellTargets);
          const cellsByKey = new Map<string, SupplierCellRow>();
          for (const c of cells) cellsByKey.set(cellKey(c.account_id, c.currency, c.cell), c);
          const previousKey = cellKey(
            previousFunding.account_id,
            previousFunding.currency,
            previousFunding.cell,
          );
          const oldCell = cellsByKey.get(previousKey);
          const backedCells = backedSupplierCells(
            cells,
            await readSupplierReserves(tx, [previousFunding]),
          );
          if (!oldCell || !backedCells.has(previousKey)) {
            throw new SupplierSwitchRejected(inactiveSwitchFunding());
          }
          if (hasSupplierLease) {
            const det = await detachHoldFromLeaseTx(
              tx,
              {
                request_id: String(hold.request_id),
                wallet_id: String(hold.wallet_id),
                held_atoms: heldAtoms,
                credit_atoms: creditAtoms,
                state: String(hold.state),
                wallet_lease_id: null,
                supplier_lease_id: String(hold.supplier_lease_id),
                lot_allocations: lotAllocs,
                supplier_holds: supplierHolds,
              },
              { detachWallet: false, detachSupplier: true, backedSupplierCells: backedCells },
            );
            detached.slId = det.detachedSupplierLeaseId;
            detached.supAtoms = det.detachedSupplierAtoms;
          }

          const entry = supplierHolds[failedIdx]!;
          const sh = switchingModel && !entry.model ? { ...entry, model: previousModel } : entry;
          if (input.failed_outcome === "FAILED") {
            oldCell.reserved_atoms -= previousFunding.atoms;
            oldCell.revision += 1n;
            oldCell.dirty = true;
            supplierHolds[failedIdx] = { ...sh, state: "RELEASED" };
          } else {
            supplierHolds[failedIdx] = {
              ...sh,
              ...(input.failed_provider_request_id
                ? { provider_request_id: input.failed_provider_request_id }
                : {}),
              state: "UNKNOWN",
            };
          }

          const nextAcctCells = cells.filter(
            (c) => c.account_id === input.next_account_id && c.currency === input.next_currency,
          );
          const preferred = preferredCell(input.next_attempt_id);
          let chosen = lockAllNextCells
            ? await gatherSupplierCell(tx, nextAcctCells, nextRoot, effectiveSup, preferred)
            : pickFundedSupplierCell(nextAcctCells, effectiveSup, preferred);
          if (!chosen && !lockAllNextCells) {
            const alreadyLocked = nextAcctCells.map((c) => c.cell);
            const extraRows = await tx`
                SELECT account_id, currency, cell, balance_atoms::text, reserved_atoms::text, spent_atoms::text, revision::text
                FROM public.supplier_cells
                WHERE account_id = ${input.next_account_id}
                  AND currency = ${input.next_currency}
                  AND cell <> ALL(${alreadyLocked}::smallint[])
                ORDER BY cell
                FOR NO KEY UPDATE SKIP LOCKED
              `;
            for (const r of extraRows) {
              const c = toCellRow(r);
              cells.push(c);
              nextAcctCells.push(c);
            }
            chosen = pickFundedSupplierCell(nextAcctCells, effectiveSup, preferred);
            if (!chosen) throw new RetryWithAllCells();
          }
          if (!chosen) {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "supplier_insufficient_balance",
              message: "Fallback supplier account lacks balance",
              funding: supplierFundingShortfall(
                nextAcctCells,
                nextRoot,
                effectiveSup,
                effectiveOutputBound,
              ),
            });
          }
          chosen.reserved_atoms += effectiveSup;
          chosen.revision += 1n;
          chosen.dirty = true;

          supplierHolds.push(
            nextSupplierHold(input, effectiveSup, chosen.cell, effectiveOutputBound),
          );

          await flushDirtyCells(tx, cells);
          const modelUpdate = switchingModel ? tx`model = ${model},` : tx``;
          await tx`
              UPDATE public.billing_holds
              SET ${modelUpdate}
                  held_atoms = ${heldAtoms.toString()}::numeric,
                  credit_atoms = ${creditAtoms.toString()}::numeric,
                  key_reserved_atoms = ${keyReservedAtoms.toString()}::numeric,
                  lot_allocations = ${lotAllocs}::jsonb,
                  supplier_holds = ${supplierHolds}::jsonb,
                  expires_at = GREATEST(
                    expires_at,
                    COALESCE(${input.expires_at ?? null}::timestamptz, expires_at)
                  )
              WHERE request_id = ${input.request_id}
            `;

          if (input.failed_diagnostics)
            await writeInferenceAttempts(tx, [input.failed_diagnostics]);
          return {
            ok: true,
            next_cell: chosen.cell,
            held_atoms: heldAtoms.toString(),
            ...(effectiveOutputBound !== undefined
              ? { effective_output_bound: effectiveOutputBound }
              : {}),
          };
        })
        .catch((error: unknown) => {
          const refusal = riskBudgetRefusal(error);
          if (refusal) return refusal;
          if (error instanceof SupplierSwitchRejected) return error.result;
          if (error instanceof LeaseFundingMismatch) return inactiveSwitchFunding();
          throw error;
        });
      if (result.ok) {
        if (reboundAttempt) {
          leases.rebindHoldAttempt(input.request_id, reboundAttempt);
        } else if (keptCustomerLease) {
          leases.notifySupplierDetachedLocal(input.request_id, detached.slId, detached.supAtoms);
        } else {
          const { wlId, heldCust, slId, supAtoms, klId } = detached;
          leases.notifyDetachedLocal(input.request_id, wlId, heldCust, slId, supAtoms, klId);
        }
      }
      return result;
    };

    let reclaimedLocalLeases = false;
    return withPgConcurrencyRetry(async () => {
      for (;;) {
        try {
          return await executeSwitch(false, reclaimedLocalLeases).catch((error: unknown) => {
            if (error instanceof RetryWithAllCells)
              return executeSwitch(true, reclaimedLocalLeases);
            throw error;
          });
        } catch (error) {
          if (error instanceof ReclaimLocalLeases && !reclaimedLocalLeases) {
            reclaimedLocalLeases = true;
            const walletWait = error.walletId
              ? leases.reclaimIdleWalletLeaseByWalletId(
                  error.walletId,
                  true,
                  error.attachedWalletLeaseId,
                )
              : null;
            const keyWait = error.apiKeyId
              ? leases.reclaimIdleApiKeyLease(
                  error.apiKeyId,
                  true,
                  error.attachedApiKeyLeaseId,
                  true,
                )
              : null;
            if (walletWait || keyWait) await Promise.all([walletWait, keyWait]);
            continue;
          }
          throw error;
        }
      }
    }, 2);
  };

  return { executeSingleSwitch };
}
