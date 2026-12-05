import type {
  SwitchSupplierInput,
  SwitchSupplierResult,
  HoldLotAllocation,
  SupplierHoldEntry,
} from "./types.ts";
import { lockExactCells, type CellTarget } from "./supplier-cell-locks.ts";
import type { HoldTransitionLeaseHooks } from "./hold-transitions.ts";
import { detachHoldFromLeaseTx } from "./leases.ts";
import {
  type KeySpendRow,
  keySpendColumns,
  toKeySpendRow,
  flushDirtyKeySpends,
} from "./key-spend.ts";
import {
  toWalletRow,
  type JournalLine,
  sortLots,
  expireLotsInMemory,
  walletAdmissionError,
  loadDeferredWalletLeaseSpend,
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
} from "./funds.ts";
import type { SQL } from "bun";
import { readEnterpriseFunding } from "./enterprise-allocations.ts";
import { allocateOrClampSwitchCustomerHold } from "./hold-clamping.ts";

export function activeSupplierAttemptIndex(
  holds: readonly SupplierHoldEntry[],
  { failed_attempt_id, next_attempt_id }: SwitchSupplierInput,
): number {
  if (holds.some((hold) => hold.attempt_id === next_attempt_id)) return -1;
  return holds.findIndex((hold) => hold.attempt_id === failed_attempt_id && hold.state === "HELD");
}

export function inactiveSupplierAttempt(): Extract<SwitchSupplierResult, { ok: false }> {
  return {
    ok: false,
    code: "hold_not_active",
    message: "Supplier attempt is no longer active or the next attempt ID already exists",
  };
}

export function nextSupplierHold(
  input: SwitchSupplierInput,
  heldAtoms: bigint,
  cell: number,
): SupplierHoldEntry {
  return {
    attempt_id: input.next_attempt_id,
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

class ReclaimWalletLease extends Error {
  constructor(
    readonly walletId: string,
    readonly attachedLeaseId: string | null,
  ) {
    super("reclaim_wallet_lease");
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
      reclaimedWalletLease: boolean,
    ): Promise<SwitchSupplierResult> => {
      let reboundAttempt = false;
      let detached: {
        wlId: string | null;
        heldCust: bigint;
        slId: string | null;
        supAtoms: bigint;
        keptWalletLease: boolean;
      } | null = null;
      const result = await db
        .begin(async (tx): Promise<SwitchSupplierResult> => {
          const holdRows = await tx`
            SELECT request_id, billing_account_id, wallet_id, api_key_id, enterprise_member_id, key_reserved_atoms::text, operation, model, held_atoms::text, credit_atoms::text,
              lot_allocations, supplier_holds, wallet_lease_id, supplier_lease_id, state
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
          const supplierHolds = [...((hold.supplier_holds ?? []) as SupplierHoldEntry[])];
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
              supplierHolds.some(({ state }) => state === "UNKNOWN"))
          ) {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "hold_not_active",
              message: "Cannot switch models with unresolved supplier execution",
            });
          }
          const failedIdx = activeSupplierAttemptIndex(supplierHolds, input);
          if (failedIdx < 0) throw new SupplierSwitchRejected(inactiveSupplierAttempt());

          if (!reallocateCustomer && input.failed_outcome === "FAILED") {
            const oldSh = supplierHolds[failedIdx]!;
            if (
              oldSh.account_id === input.next_account_id &&
              oldSh.currency === input.next_currency &&
              BigInt(oldSh.held_atoms) === nextSup
            ) {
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
              supplierHolds[failedIdx] = { ...oldSh, state: "RELEASED" };
              supplierHolds.push(nextSupplierHold(input, nextSup, oldSh.cell));
              await tx`
                UPDATE public.billing_holds
                SET supplier_holds = ${supplierHolds}::jsonb,
                    expires_at = GREATEST(
                      expires_at,
                      COALESCE(${input.expires_at ?? null}::timestamptz, expires_at)
                    )
                WHERE request_id = ${input.request_id}
              `;
              reboundAttempt = true;
              return { ok: true, next_cell: oldSh.cell, held_atoms: heldAtoms.toString() };
            }
          }

          const hasWalletLease = hold.wallet_lease_id !== null;
          const hasSupplierLease = hold.supplier_lease_id !== null;
          const detachWallet = reallocateCustomer && hasWalletLease;
          if (detachWallet || hasSupplierLease) {
            const det = await detachHoldFromLeaseTx(
              tx,
              {
                request_id: String(hold.request_id),
                held_atoms: heldAtoms,
                wallet_lease_id: hold.wallet_lease_id ? String(hold.wallet_lease_id) : null,
                supplier_lease_id: hold.supplier_lease_id ? String(hold.supplier_lease_id) : null,
                lot_allocations: lotAllocs,
                supplier_holds: supplierHolds,
              },
              { detachWallet, detachSupplier: hasSupplierLease },
            );
            lotAllocs = det.lot_allocations;
            detached = {
              wlId: det.detachedWalletLeaseId,
              heldCust: heldAtoms,
              slId: det.detachedSupplierLeaseId,
              supAtoms: det.detachedSupplierAtoms,
              keptWalletLease: hasWalletLease && !detachWallet,
            };
          }

          if (reallocateCustomer) {
            let lockedKeySpend: KeySpendRow | null = null;
            if (holdApiKeyId) {
              const kRows = await tx`
                  SELECT ${keySpendColumns(tx)}
                  FROM public.api_keys
                  WHERE id = ${holdApiKeyId} AND (spend_limit_atoms IS NOT NULL OR reserved_atoms > 0)
                  FOR NO KEY UPDATE
                `;
              if (kRows.length > 0) lockedKeySpend = toKeySpendRow(kRows[0]!);
            }

            const walletId = String(hold.wallet_id);
            const wRows = await tx`
                SELECT ${walletColumns(tx)}
                FROM public.wallets WHERE id = ${walletId} FOR NO KEY UPDATE
              `;
            const wallet = toWalletRow(wRows[0]!);
            const journals: JournalLine[] = [];

            const operation = String(hold.operation);
            const memberId = hold.enterprise_member_id ? String(hold.enterprise_member_id) : null;
            const allLots = await lockLots(
              tx,
              switchingModel
                ? tx`wallet_id = ${walletId} AND (available_atoms > 0 OR id = ANY(${lotAllocs.map((entry) => entry.lot_id)}::uuid[]))`
                : tx`wallet_id = ${walletId} AND available_atoms > 0`,
            );
            if (switchingModel) {
              const lotsById = new Map(allLots.map((lot) => [lot.id, lot]));
              for (const allocation of lotAllocs) {
                const lot = lotsById.get(allocation.lot_id);
                if (!lot) throw new Error("Reserved lot not found during model switch");
                const atoms = BigInt(allocation.amount_atoms);
                lot.available_atoms += atoms;
                lot.reserved_atoms -= atoms;
                lot.dirty = true;
              }
              const funded = heldAtoms - creditAtoms;
              wallet.available_atoms += funded;
              wallet.reserved_atoms -= funded;
              wallet.credit_reserved_atoms -= creditAtoms;
              lotAllocs = [];
              creditAtoms = 0n;
            }
            const fundingLots = await readEnterpriseFunding(tx, allLots);
            const scopedLots = fundingLots(allLots, memberId);
            const lots = memberId ? scopedLots : sortLots(scopedLots, wallet.policy);
            expireLotsInMemory(wallet, switchingModel ? allLots : lots, journals);
            const deferredSpend =
              wallet.debt_atoms > 0n
                ? ((await loadDeferredWalletLeaseSpend(tx, [wallet.id])).get(wallet.id) ?? 0n)
                : 0n;
            const admissionError = walletAdmissionError(wallet, deferredSpend);
            if (admissionError) throw new SupplierSwitchRejected({ ok: false, ...admissionError });
            const attachedLeaseId = hold.wallet_lease_id ? String(hold.wallet_lease_id) : null;
            const canReclaimLocalLease =
              !reclaimedWalletLease &&
              leases.hasIdleWalletLeaseByWalletId(wallet.id, attachedLeaseId);
            const switched = allocateOrClampSwitchCustomerHold({
              wallet,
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
                throw new ReclaimWalletLease(wallet.id, attachedLeaseId);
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
            wallet.dirty = true;
            heldAtoms = switched.nextHeldAtoms;
            creditAtoms += switched.addCredit;
            if (
              lockedKeySpend &&
              (lockedKeySpend.spend_limit_atoms !== null || keyReservedAtoms > 0n) &&
              switched.keyReservationDelta !== 0n
            ) {
              lockedKeySpend.reserved_atoms += switched.keyReservationDelta;
              lockedKeySpend.dirty = true;
              keyReservedAtoms += switched.keyReservationDelta;
              await flushDirtyKeySpends(tx, [lockedKeySpend]);
            }
            await flushDirtyLots(tx, switchingModel ? allLots : lots);
            await flushDirtyWallets(tx, [wallet]);
            await insertJournalLines(tx, journals);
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

          const oldRelease = input.failed_outcome === "FAILED" ? supplierHolds[failedIdx]! : null;
          const cellTargets: CellTarget[] = [];
          if (oldRelease) {
            cellTargets.push({
              account_id: oldRelease.account_id,
              currency: oldRelease.currency,
              cell: oldRelease.cell,
            });
          }
          if (lockAllNextCells) {
            for (let c = 0; c < CELL_COUNT; c++) {
              cellTargets.push({
                account_id: input.next_account_id,
                currency: input.next_currency,
                cell: c,
              });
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

          const entry = supplierHolds[failedIdx]!;
          const sh = switchingModel && !entry.model ? { ...entry, model: previousModel } : entry;
          if (input.failed_outcome === "FAILED") {
            const oldCell = cellsByKey.get(cellKey(sh.account_id, sh.currency, sh.cell));
            if (oldCell) {
              oldCell.reserved_atoms -= BigInt(sh.held_atoms);
              oldCell.revision += 1n;
              oldCell.dirty = true;
            }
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

          const pickFromNext = (): SupplierCellRow | undefined => {
            const nextAcctCells = cells.filter(
              (c) => c.account_id === input.next_account_id && c.currency === input.next_currency,
            );
            if (nextAcctCells.length === 0) return undefined;
            const start = preferredCell(input.next_attempt_id);
            for (let offset = 0; offset < nextAcctCells.length; offset++) {
              const c = nextAcctCells[(start + offset) % nextAcctCells.length]!;
              if (c.balance_atoms - c.reserved_atoms >= effectiveSup) return c;
            }
            return undefined;
          };

          let chosen = pickFromNext();
          if (!chosen && !lockAllNextCells) {
            const alreadyLocked = cells
              .filter(
                (c) => c.account_id === input.next_account_id && c.currency === input.next_currency,
              )
              .map((c) => c.cell);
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
              cellsByKey.set(cellKey(c.account_id, c.currency, c.cell), c);
            }
            chosen = pickFromNext();
            const inspectedCount = cells.filter(
              (c) => c.account_id === input.next_account_id && c.currency === input.next_currency,
            ).length;
            if (!chosen && inspectedCount < CELL_COUNT) {
              throw new RetryWithAllCells();
            }
          }
          if (!chosen) {
            throw new SupplierSwitchRejected({
              ok: false,
              code: "supplier_insufficient_balance",
              message: "Fallback supplier account lacks balance",
            });
          }
          chosen.reserved_atoms += effectiveSup;
          chosen.revision += 1n;
          chosen.dirty = true;

          supplierHolds.push(nextSupplierHold(input, effectiveSup, chosen.cell));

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
          if (error instanceof SupplierSwitchRejected) return error.result;
          throw error;
        });
      if (result.ok) {
        if (reboundAttempt) {
          leases.rebindHoldAttempt(input.request_id, input.next_attempt_id, input.next_channel_id);
        } else if (detached) {
          const d = detached as {
            wlId: string | null;
            heldCust: bigint;
            slId: string | null;
            supAtoms: bigint;
            keptWalletLease: boolean;
          };
          if (d.keptWalletLease) {
            leases.notifySupplierDetachedLocal(input.request_id, d.slId, d.supAtoms);
          } else {
            leases.notifyDetachedLocal(input.request_id, d.wlId, d.heldCust, d.slId, d.supAtoms);
          }
        } else {
          leases.notifyDetachedLocal(input.request_id, null, 0n, null, 0n);
        }
      }
      return result;
    };

    let reclaimedWalletLease = false;
    return withPgConcurrencyRetry(async () => {
      for (;;) {
        try {
          return await executeSwitch(false, reclaimedWalletLease).catch((error: unknown) => {
            if (error instanceof RetryWithAllCells)
              return executeSwitch(true, reclaimedWalletLease);
            throw error;
          });
        } catch (error) {
          if (error instanceof ReclaimWalletLease && !reclaimedWalletLease) {
            reclaimedWalletLease = true;
            const pending = leases.reclaimIdleWalletLeaseByWalletId(
              error.walletId,
              true,
              error.attachedLeaseId,
            );
            if (pending) await pending;
            continue;
          }
          throw error;
        }
      }
    }, 2);
  };

  return { executeSingleSwitch };
}
