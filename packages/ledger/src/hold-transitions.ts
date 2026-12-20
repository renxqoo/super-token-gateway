import {
  markSettledHoldDeliveryReview,
  recordProviderRequestId,
  registerDelivery,
  type PendingDelivery,
} from "./conversation-delivery.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import type { SQL } from "bun";
import {
  detachHoldFromLeaseTx,
  HoldFundingError,
  LeaseFundingMismatch,
  readWalletReserves,
  walletBacksSharedReservation,
} from "./leases.ts";
import { resolveSupplierAttemptInTx } from "./supplier-attempt-resolution.ts";
import { matchesSettlementAuthorization, priceSettlement } from "./settlement-pricing.ts";
import type {
  CommitTerminalInput,
  DeliveryReview,
  HoldLotAllocation,
  SwitchSupplierInput,
  SwitchSupplierResult,
} from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import type { LeasedFastController } from "./leased-fast.ts";
import { releaseKeyReservationInTx } from "./key-spend.ts";
import {
  isTransientPgConcurrencyError,
  postgresState,
  holdTemporarilyUnavailable,
  parseAtoms,
  readWalletLotReservations,
  withPgConcurrencyRetry,
  computeFreezeReason,
  cellKey,
  toWalletRow,
  insertJournalLines,
  flushDirtyWallets,
  flushDirtyLots,
  flushDirtyCells,
  type SupplierCellRow,
  type JournalLine,
  walletColumns,
  lockLotsById,
  lotExpired,
} from "./funds.ts";
import { createSupplierSwitchQueues } from "./supplier-switch-queues.ts";
import { createSupplierSwitch } from "./supplier-switch.ts";
import {
  lockAvailableCells,
  lockExactCells,
  retryOutsideCustomerLocks,
  type CellTarget,
} from "./supplier-cell-locks.ts";
import {
  allSupplierAttemptsKnown,
  backedSupplierCells,
  decodeSupplierHolds,
  readSupplierAttemptFunding,
  readSupplierDebits,
  readSupplierReserves,
  type StoredSupplierHoldEntry,
} from "./supplier-reservations.ts";
import { returnClosedEnterpriseAllocations } from "./enterprise-allocations.ts";
import {
  writeInferenceAttempts,
  type InferenceAttemptWrite,
  type ReconciliationReason,
} from "./inference-attempt-diagnostics.ts";

type HoldRelease = {
  released: boolean;
  detachment?: {
    wlId: string | null;
    heldCust: bigint;
    slId: string | null;
    supAtoms: bigint;
  };
};

type DetachableHoldRow = {
  request_id: unknown;
  wallet_id: unknown;
  state: unknown;
  wallet_lease_id: unknown;
  supplier_lease_id: unknown;
  lot_allocations: unknown;
};

async function detachHoldRow(
  tx: SQL,
  hold: DetachableHoldRow,
  heldAtoms: bigint,
  creditAtoms: bigint,
  supHolds: readonly StoredSupplierHoldEntry[],
  options?: Parameters<typeof detachHoldFromLeaseTx>[2],
): Promise<{
  lotAllocs: HoldLotAllocation[];
  detachment?: HoldRelease["detachment"];
}> {
  const lotAllocs = (hold.lot_allocations ?? []) as HoldLotAllocation[];
  if (!hold.wallet_lease_id && !hold.supplier_lease_id) return { lotAllocs };
  const det = await detachHoldFromLeaseTx(
    tx,
    {
      request_id: String(hold.request_id),
      wallet_id: String(hold.wallet_id),
      held_atoms: heldAtoms,
      credit_atoms: creditAtoms,
      state: String(hold.state),
      wallet_lease_id: hold.wallet_lease_id ? String(hold.wallet_lease_id) : null,
      supplier_lease_id: hold.supplier_lease_id ? String(hold.supplier_lease_id) : null,
      lot_allocations: lotAllocs,
      supplier_holds: supHolds,
    },
    options,
  );
  return {
    lotAllocs: det.lot_allocations,
    detachment: {
      wlId: det.detachedWalletLeaseId,
      heldCust: heldAtoms,
      slId: det.detachedSupplierLeaseId,
      supAtoms: det.detachedSupplierAtoms,
    },
  };
}

export async function releaseHoldInTx(
  tx: SQL,
  requestId: string,
  scope: "ALL" | "CUSTOMER" = "ALL",
  providerRequestIds?: ReadonlyMap<string, string>,
  cellMode: "wait" | "defer" = "wait",
): Promise<HoldRelease> {
  const rows = await tx`
          SELECT request_id, wallet_id, api_key_id, key_reserved_atoms::text, held_atoms::text, credit_atoms::text, lot_allocations, supplier_holds::text, wallet_lease_id, supplier_lease_id, state
          FROM public.billing_holds WHERE request_id = ${requestId} FOR NO KEY UPDATE
        `;
  if (!rows.length) return { released: false };
  const hold = rows[0]!;
  if (hold.state === "RELEASED") return { released: true };
  if (hold.state !== "HELD" && hold.state !== "UNKNOWN") return { released: false };

  const heldAtoms = BigInt(String(hold.held_atoms));
  const creditAtoms = BigInt(String(hold.credit_atoms));
  const heldFunded = heldAtoms - creditAtoms;
  const holdApiKeyId = hold.api_key_id ? String(hold.api_key_id) : null;
  const keyReservedAtoms = BigInt(String(hold.key_reserved_atoms ?? "0"));
  let lotAllocs = (hold.lot_allocations ?? []) as HoldLotAllocation[];
  const supHolds = decodeSupplierHolds(hold.supplier_holds);
  const directReservations = hold.wallet_lease_id
    ? null
    : readWalletLotReservations(lotAllocs, heldFunded);
  if (!hold.wallet_lease_id && !directReservations) {
    throw new HoldFundingError(`Wallet funding allocation is invalid for hold ${requestId}`);
  }
  if (scope === "ALL" && !allSupplierAttemptsKnown(supHolds)) {
    throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
  }
  const cellTargets =
    scope === "ALL" ? supHolds.filter((sh) => sh?.state === "HELD" || sh?.state === "UNKNOWN") : [];
  const targets: CellTarget[] = cellTargets.map((attempt) => {
    const funding = readSupplierAttemptFunding(attempt);
    if (!funding)
      throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
    return funding;
  });

  await releaseKeyReservationInTx(tx, holdApiKeyId, keyReservedAtoms);

  const leaseLotIds = new Set<string>();
  if (hold.wallet_lease_id) {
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
      const leaseRes = readWalletLotReservations(
        wl.lot_allocations ?? [],
        BigInt(wl.remaining_atoms),
      );
      if (leaseRes) {
        for (const id of leaseRes.keys()) leaseLotIds.add(id);
      }
      if (wl.spent_lot_id) leaseLotIds.add(wl.spent_lot_id);
    }
  }
  const allCellTargets = [...targets];
  if (hold.supplier_lease_id) {
    const [sl] = await tx<{ account_id: string; currency: string; cell: number }[]>`
      SELECT account_id, currency, cell
      FROM public.supplier_leases WHERE id = ${hold.supplier_lease_id} FOR UPDATE
    `;
    if (sl) {
      allCellTargets.push({
        account_id: sl.account_id,
        currency: sl.currency,
        cell: Number(sl.cell),
      });
    }
  }

  const wRows = await tx`
          SELECT ${walletColumns(tx)}
          FROM public.wallets WHERE id = ${hold.wallet_id} FOR NO KEY UPDATE
        `;
  if (!wRows.length) {
    throw new HoldFundingError(`Wallet funding does not cover hold ${requestId}`);
  }
  const wallet = toWalletRow(wRows[0]!);
  const neededLotIds = [
    ...new Set([...(directReservations ? directReservations.keys() : []), ...leaseLotIds]),
  ].sort();
  const lotsById = await lockLotsById(tx, neededLotIds);
  const sharedReserves = (await readWalletReserves(tx, [wallet.id])).get(wallet.id);

  const cells =
    cellMode === "defer"
      ? await lockAvailableCells(tx, allCellTargets)
      : await lockExactCells(tx, allCellTargets);
  const cellsByKey = new Map<string, SupplierCellRow>();
  for (const c of cells) cellsByKey.set(cellKey(c.account_id, c.currency, c.cell), c);
  const required = await readSupplierReserves(tx, cells);
  const backedCells = backedSupplierCells(cells, required);

  const detached = await detachHoldRow(tx, hold, heldAtoms, creditAtoms, supHolds, {
    walletFunding: { wallet, lotsById, sharedReserves: sharedReserves ?? null },
    backedSupplierCells: backedCells,
  });
  lotAllocs = detached.lotAllocs;
  const detachment = detached.detachment;

  const reservations = directReservations ?? readWalletLotReservations(lotAllocs, heldFunded);
  if (
    !reservations ||
    !walletBacksSharedReservation(
      wallet,
      heldFunded,
      creditAtoms,
      reservations,
      lotsById,
      sharedReserves,
    )
  ) {
    throw new HoldFundingError(`Wallet funding does not cover hold ${requestId}`);
  }

  const debits =
    scope === "ALL" ? readSupplierDebits(cellTargets, cellsByKey, backedCells) : new Map();
  if (!debits) {
    throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
  }

  const journals: JournalLine[] = [];
  let returnedAvail = 0n;
  let expiredHold = 0n;
  for (const alloc of lotAllocs) {
    const lot = lotsById.get(alloc.lot_id)!;
    const amt = BigInt(alloc.amount_atoms);
    lot.reserved_atoms -= amt;
    if (lotExpired(lot)) {
      lot.expired_atoms += amt;
      expiredHold += amt;
      const base = {
        journal_id: crypto.randomUUID(),
        side: "CUSTOMER" as const,
        entity_id: wallet.id,
        request_id: requestId,
        reference: `release_expire:${requestId}:${lot.id}`,
        kind: "EXPIRE" as const,
        currency: wallet.currency,
      };
      journals.push(
        { ...base, ordinal: 0, account: `lot:${lot.id}:available`, atoms: -amt },
        { ...base, ordinal: 1, account: `lot:${lot.id}:expired`, atoms: amt },
      );
    } else {
      lot.available_atoms += amt;
      returnedAvail += amt;
    }
    lot.dirty = true;
  }

  wallet.reserved_atoms -= heldFunded;
  wallet.credit_reserved_atoms -= creditAtoms;
  wallet.available_atoms += returnedAvail;
  wallet.expired_atoms += expiredHold;
  wallet.freeze_reason = computeFreezeReason(wallet);
  wallet.dirty = true;

  const updatedSup = supHolds.map((sh) => {
    if (sh && (sh.state === "HELD" || sh.state === "UNKNOWN")) {
      if (scope === "CUSTOMER") {
        const providerRequestId = sh.provider_request_id ?? providerRequestIds?.get(sh.attempt_id);
        return {
          ...sh,
          ...(providerRequestId ? { provider_request_id: providerRequestId } : {}),
          state: "UNKNOWN" as const,
        };
      }
      const { cell, atoms } = debits.get(sh)!;
      cell.reserved_atoms -= atoms;
      cell.revision += 1n;
      cell.dirty = true;
      return { ...sh, state: "RELEASED" as const };
    }
    return sh;
  });

  await flushDirtyWallets(tx, [wallet]);
  await flushDirtyLots(tx, lotsById.values());
  if ([...lotsById.values()].some((lot) => lot.enterprise_allocation_id !== null)) {
    await returnClosedEnterpriseAllocations(tx, [wallet.id]);
  }
  await flushDirtyCells(tx, cells);
  await insertJournalLines(tx, journals);
  await tx`
          UPDATE public.billing_holds
          SET state = 'RELEASED', supplier_holds = ${updatedSup}::jsonb, closed_at = now()
            ${scope === "CUSTOMER" && hold.state === "HELD" && updatedSup.some((entry) => entry?.state === "UNKNOWN") ? tx`,reconciliation_started_at=COALESCE(reconciliation_started_at,now())` : tx``}
          WHERE request_id = ${requestId}
        `;
  return { released: true, ...(detachment ? { detachment } : {}) };
}

export function notifyHoldRelease(
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
  requestId: string,
  { released, detachment }: HoldRelease,
): void {
  if (released) {
    notifyDetachedLocal(
      requestId,
      detachment?.wlId ?? null,
      detachment?.heldCust ?? 0n,
      detachment?.slId ?? null,
      detachment?.supAtoms ?? 0n,
    );
  }
}

export type HoldTransitionLeaseHooks = Pick<
  LeaseManager,
  | "notifyDetachedLocal"
  | "notifySupplierDetachedLocal"
  | "rebindHoldAttempt"
  | "hasIdleWalletLeaseByWalletId"
  | "reclaimIdleWalletLeaseByWalletId"
>;

export function createHoldTransitions(
  db: SQL,
  leases: HoldTransitionLeaseHooks &
    Pick<
      LeaseManager,
      "trackHoldDetachment" | "holdById" | "releaseUnmaterializedHold" | "wasUnmaterializedReleased"
    >,
  fast: LeasedFastController,
  batchWindowMs = 2,
  maxBatchSize = 256,
  maxBatchConcurrency = 4,
  compactSettlementEvidence = false,
) {
  const { executeSingleSwitch } = createSupplierSwitch({ db, leases });
  const singles = new MicroBatchQueue<Parameters<typeof executeSingleSwitch>, SwitchSupplierResult>(
    async (jobs) => [await executeSingleSwitch(...jobs[0]!)],
    1,
    0,
    maxBatchConcurrency,
  );
  const queueSingle = (...args: Parameters<typeof executeSingleSwitch>) => singles.enqueue(args);

  const { fastSwitchQueue, unknownSwitchQueue } = createSupplierSwitchQueues({
    db,
    leases,
    executeSingleSwitch: queueSingle,
    maxBatchSize,
    batchWindowMs,
  });
  function runHoldTransition<
    T extends { detachment?: HoldRelease["detachment"]; resync?: boolean },
  >(requestId: string, run: () => Promise<T>): Promise<T> {
    return leases.trackHoldDetachment(requestId, async () => {
      const result = await run();
      if (result.detachment) {
        const { wlId, heldCust, slId, supAtoms } = result.detachment;
        leases.notifyDetachedLocal(requestId, wlId, heldCust, slId, supAtoms);
      } else if (result.resync !== false) {
        leases.notifyDetachedLocal(requestId, null, 0n, null, 0n);
      }
      return result;
    });
  }

  const pendingSwitches = new Set<Promise<unknown>>();

  type HoldSweepCursor = { request_id: string; expires_at: string };
  let timeoutSweepAfter: HoldSweepCursor | undefined;

  return {
    switchSupplierAttempt(input: SwitchSupplierInput): Promise<SwitchSupplierResult> {
      const nextSup = parseAtoms(input.next_supplier_atoms);
      if (nextSup === null) {
        return Promise.resolve({
          ok: false,
          code: "invalid_amount",
          message: "Invalid supplier atoms",
        });
      }
      const reqCust =
        input.required_customer_atoms !== undefined
          ? parseAtoms(input.required_customer_atoms)
          : null;
      if (input.required_customer_atoms !== undefined && reqCust === null) {
        return Promise.resolve({
          ok: false,
          code: "invalid_amount",
          message: "Invalid customer atoms",
        });
      }
      const run = leases
        .trackHoldDetachment(input.request_id, async () => {
          const mat = await fast.ensureMaterialized(input.request_id);
          if (!mat.ok) {
            return {
              ok: false as const,
              code:
                mat.reason === "risk_budget_exhausted"
                  ? ("risk_budget_exhausted" as const)
                  : ("hold_not_active" as const),
              message: mat.message,
            };
          }
          if (reqCust === null && input.next_model === undefined) {
            const queue = input.failed_outcome === "FAILED" ? fastSwitchQueue : unknownSwitchQueue;
            return queue.enqueue({ input, nextSup });
          }
          return queueSingle(input, nextSup, reqCust);
        })
        .catch((error: unknown) => {
          if (isTransientPgConcurrencyError(error) || postgresState(error) === "57014")
            return holdTemporarilyUnavailable();
          throw error;
        });
      pendingSwitches.add(run);
      const cleanup = () => {
        pendingSwitches.delete(run);
      };
      void run.then(cleanup, cleanup);
      return run;
    },
    async drain(): Promise<void> {
      await Promise.all([
        singles.drain(),
        fastSwitchQueue.drain(),
        unknownSwitchQueue.drain(),
        Promise.allSettled(pendingSwitches),
      ]);
    },

    async releaseHold(
      requestId: string,
      scope: "ALL" | "CUSTOMER" = "ALL",
      providerRequestIds?: ReadonlyMap<string, string>,
      diagnostics?: InferenceAttemptWrite,
    ): Promise<boolean> {
      for (;;) {
        const pendingMat = fast.hasPendingMaterialization(requestId);
        const commitDone = leases.holdById(requestId)?.fastCommitDone;
        if (!pendingMat && !commitDone) break;
        if (pendingMat) await fast.awaitMaterialization(requestId);
        if (commitDone) await commitDone.catch(() => undefined);
      }
      const meta = leases.holdById(requestId);
      if (meta?.materialized === false) {
        if (meta.fastState === "closed") return false;
        if (
          scope === "ALL" &&
          (!providerRequestIds || providerRequestIds.size === 0) &&
          (!diagnostics || compactSettlementEvidence)
        ) {
          return leases.releaseUnmaterializedHold(requestId, { markReleased: true });
        }
        const mat = await fast.ensureMaterialized(requestId);
        if (!mat.ok) {
          if (
            scope === "ALL" &&
            (mat.reason === "risk_budget_exhausted" || mat.reason === "failed")
          ) {
            leases.releaseUnmaterializedHold(requestId, { markReleased: true });
            if (diagnostics) await writeInferenceAttempts(db, [diagnostics]);
            return true;
          }
          return false;
        }
      } else if (!meta && scope === "ALL" && leases.wasUnmaterializedReleased(requestId)) {
        const mat = await fast.ensureMaterialized(requestId);
        if (!mat.ok) {
          if (mat.reason !== "failed") return false;
          if (diagnostics && !compactSettlementEvidence)
            await writeInferenceAttempts(db, [diagnostics]);
          return true;
        }
      }
      const result = await runHoldTransition(requestId, () =>
        retryOutsideCustomerLocks(
          db,
          () =>
            withPgConcurrencyRetry(() =>
              db.begin(async (tx) => {
                const res = await releaseHoldInTx(
                  tx,
                  requestId,
                  scope,
                  providerRequestIds,
                  "defer",
                );
                if (diagnostics) await writeInferenceAttempts(tx, [diagnostics]);
                return res;
              }),
            ),
          performance.now() + 12_000,
        ),
      );
      return result.released;
    },

    async rememberProviderRequestId(
      requestId: string,
      attemptId: string,
      providerId: string,
    ): Promise<void> {
      const mat = await fast.ensureMaterialized(requestId);
      if (!mat.ok) throw new Error(mat.message);
      await recordProviderRequestId(db, requestId, attemptId, providerId);
    },

    async markUnknown(
      requestId: string,
      providerRequestIds?: ReadonlyMap<string, string>,
      reason?: ReconciliationReason,
      diagnostics?: InferenceAttemptWrite,
      rejectedAttemptId?: string,
      delivery?: { reason: DeliveryReview["reason"]; measured?: CommitTerminalInput },
      pending?: PendingDelivery,
    ): Promise<boolean> {
      const mat = await fast.ensureMaterialized(requestId);
      if (!mat.ok && !(delivery && mat.reason === "already_settled")) return false;
      const result = await runHoldTransition(requestId, () =>
        withPgConcurrencyRetry(() =>
          db.begin(async (tx) => {
            const rows = await tx`
            SELECT request_id,billing_account_id,api_key_id, wallet_id, held_atoms::text, credit_atoms::text, lot_allocations, supplier_holds::text, wallet_lease_id, supplier_lease_id, state
            FROM public.billing_holds WHERE request_id = ${requestId} FOR NO KEY UPDATE
          `;
            if (delivery && (!rows.length || rows[0]?.state === "SETTLED")) {
              return markSettledHoldDeliveryReview(tx, requestId, delivery.reason, rows.length > 0);
            }
            if (
              !rows.length ||
              (rows[0]!.state !== "HELD" &&
                (rows[0]!.state !== "UNKNOWN" ||
                  !(providerRequestIds?.size || reason || diagnostics || delivery)))
            )
              return { marked: false };
            const h = rows[0]!;
            const heldAtoms = BigInt(String(h.held_atoms));
            const creditAtoms = BigInt(String(h.credit_atoms));
            const supHolds = decodeSupplierHolds(h.supplier_holds);
            const { detachment } = await detachHoldRow(tx, h, heldAtoms, creditAtoms, supHolds);
            const rejected =
              rejectedAttemptId &&
              supHolds.find(
                (attempt) => attempt.attempt_id === rejectedAttemptId && attempt.state === "HELD",
              );
            if (rejected) {
              const funding = readSupplierAttemptFunding(rejected);
              if (!funding || !allSupplierAttemptsKnown(supHolds))
                throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
              const cells = await lockExactCells(tx, [funding]);
              const backed = backedSupplierCells(cells, await readSupplierReserves(tx, [funding]));
              const byKey = new Map(
                cells.map((cell) => [cellKey(cell.account_id, cell.currency, cell.cell), cell]),
              );
              const debit = readSupplierDebits([rejected], byKey, backed)?.get(rejected);
              if (!debit)
                throw new LeaseFundingMismatch(`Supplier funding does not cover hold ${requestId}`);
              debit.cell.reserved_atoms -= debit.atoms;
              debit.cell.revision += 1n;
              debit.cell.dirty = true;
              await flushDirtyCells(tx, cells);
              rejected.state = "RELEASED";
            }
            const measured = delivery?.measured;
            const last = supHolds.at(-1);
            const confirmed =
              measured &&
              last &&
              h.state === "HELD" &&
              last.state === "HELD" &&
              measured.request_id === requestId &&
              measured.selected_attempt_id === last.attempt_id &&
              measured.channel_id === last.channel_id &&
              measured.supplier_currency === last.currency &&
              matchesSettlementAuthorization(
                measured,
                last,
                String(h.billing_account_id),
                h.api_key_id ? String(h.api_key_id) : null,
              );
            if (measured && !confirmed)
              throw new HoldFundingError("Delivery review does not match the authorized attempt");
            if (last?.price_digests?.tiers && measured?.supplier_pricing_snapshot) {
              last.cost_version_id = measured.cost_version_id;
              last.supplier_pricing_snapshot = measured.supplier_pricing_snapshot;
            }
            const unknown = supHolds.map((attempt) => {
              if (!attempt || (attempt.state !== "HELD" && attempt.state !== "UNKNOWN"))
                return attempt;
              const providerRequestId = providerRequestIds?.get(attempt.attempt_id);
              return {
                ...attempt,
                ...(providerRequestId && !attempt.provider_request_id
                  ? { provider_request_id: providerRequestId }
                  : {}),
                state: "UNKNOWN",
              };
            });
            const review = delivery
              ? {
                  reason: delivery.reason,
                  ...(measured && {
                    usage:
                      (measured.customer_pricing_snapshot?.basis ?? measured.billing_basis) ===
                        "INPUT_CHARACTERS" && measured.input_characters !== undefined
                        ? { ...measured.usage, characters: measured.input_characters }
                        : measured.usage,
                  }),
                }
              : undefined;
            const reasonUpdate = reason
              ? tx`reconciliation_reason = COALESCE(reconciliation_reason, ${reason}),`
              : tx``;
            await tx`
            UPDATE public.billing_holds SET state = 'UNKNOWN', supplier_holds = ${unknown}::jsonb,
              ${reasonUpdate}
              ${review ? tx`delivery_review=COALESCE(delivery_review,${review}::jsonb),` : tx``}
              reconciliation_started_at = COALESCE(reconciliation_started_at, now())
            WHERE request_id = ${requestId} AND state IN ('HELD','UNKNOWN')
          `;
            if (pending)
              await registerDelivery(tx, requestId, {
                ...pending,
                ...(h.state === "HELD" && {
                  leased: Boolean(h.wallet_lease_id || h.supplier_lease_id),
                }),
              });
            if (diagnostics) await writeInferenceAttempts(tx, [diagnostics]);
            if (measured) {
              const result = await resolveSupplierAttemptInTx(tx, {
                request_id: requestId,
                attempt_id: measured.selected_attempt_id,
                action: "SETTLE",
                supplier_cost_atoms: priceSettlement(measured).supplierAtoms.toString(),
                evidence_ref: "usage:" + measured.selected_attempt_id,
                actor: "gateway",
                reason: "Measured supplier usage before delivery",
              });
              if (!result.ok) throw new HoldFundingError(result.code);
            }
            return { marked: true, detachment };
          }),
        ),
      );
      return result.marked;
    },

    async sweepTimedOutHolds(limit = 100): Promise<number> {
      const deliveryReview = (
        sql: SQL,
      ) => sql`CASE WHEN h.operation<>'videos' AND h.delivery_review IS NULL AND EXISTS (
        SELECT 1 FROM public.inference_request_logs l WHERE l.request_id=h.request_id AND (l.status IS NULL OR l.status>=400) AND (l.diagnostics->>'business_output') IS DISTINCT FROM 'true'
      ) THEN '{"reason":"UNCONFIRMED"}'::jsonb ELSE h.delivery_review END`;
      const unleasedRows = await db<{ request_id: string }[]>`
        WITH expired AS MATERIALIZED (
          SELECT request_id
          FROM public.billing_holds
          WHERE state = 'HELD'
            AND expires_at <= now()
            AND wallet_lease_id IS NULL
            AND supplier_lease_id IS NULL
          ORDER BY expires_at
          LIMIT ${limit}
          FOR NO KEY UPDATE SKIP LOCKED
        )
        UPDATE public.billing_holds AS h
        SET state = 'UNKNOWN', reconciliation_started_at = now(), reconciliation_reason = 'hold_expired',
            delivery_review=${deliveryReview(db)}
        FROM expired
        WHERE h.request_id = expired.request_id AND h.state = 'HELD'
        RETURNING h.request_id
      `;
      let swept = unleasedRows.length;
      if (swept >= limit) return swept;

      const deadline = performance.now() + 750;
      const scanCap = Math.min(Math.max((limit - swept) * 4, 200), 2000);
      let scanned = 0;
      const load = (pageSize: number, after?: HoldSweepCursor) => db<HoldSweepCursor[]>`
        SELECT h.request_id, h.expires_at::text FROM public.billing_holds h
        WHERE h.state = 'HELD' AND h.expires_at <= now()
          AND (h.wallet_lease_id IS NOT NULL OR h.supplier_lease_id IS NOT NULL)
          ${after ? db`AND (h.expires_at, h.request_id) > (${after.expires_at}::timestamptz, ${after.request_id}::uuid)` : db``}
        ORDER BY h.expires_at, h.request_id
        LIMIT ${pageSize}
      `;
      let after = timeoutSweepAfter;
      while (swept < limit && scanned < scanCap && performance.now() < deadline) {
        const pageSize = Math.min(100, scanCap - scanned);
        let page = await load(pageSize, after);
        if (page.length === 0) {
          if (!after || scanned > 0) {
            after = undefined;
            break;
          }
          after = undefined;
          page = await load(pageSize);
          if (page.length === 0) break;
        }
        for (const row of page) {
          if (swept >= limit || performance.now() >= deadline) break;
          scanned++;
          after = row;
          const requestId = row.request_id;
          const result = await runHoldTransition(requestId, () =>
            db
              .begin(async (tx) => {
                const rows = await tx`
                SELECT request_id, wallet_id, held_atoms::text, credit_atoms::text, lot_allocations, supplier_holds::text,
                  wallet_lease_id, supplier_lease_id, state
                FROM public.billing_holds
                WHERE request_id = ${requestId}
                  AND state = 'HELD'
                  AND expires_at <= now()
                FOR NO KEY UPDATE SKIP LOCKED
              `;
                if (!rows.length) return { marked: false, resync: false };
                const h = rows[0]!;
                const heldAtoms = BigInt(String(h.held_atoms));
                const creditAtoms = BigInt(String(h.credit_atoms));
                const supHolds = decodeSupplierHolds(h.supplier_holds);
                const { detachment } = await detachHoldRow(
                  tx,
                  h,
                  heldAtoms,
                  creditAtoms,
                  supHolds,
                  { nowait: true },
                );
                await tx`
                UPDATE public.billing_holds AS h
                SET state = 'UNKNOWN', reconciliation_started_at = now(), reconciliation_reason = 'hold_expired',
                    delivery_review=${deliveryReview(tx)}
                WHERE request_id = ${requestId} AND state = 'HELD'
              `;
                return { marked: true, detachment };
              })
              .catch((error: unknown) => {
                if (error instanceof LeaseFundingMismatch || isTransientPgConcurrencyError(error))
                  return { marked: false, resync: false };
                throw error;
              }),
          );
          if (result.marked) swept++;
        }
        if (page.length < pageSize) break;
      }
      timeoutSweepAfter = after;
      return swept;
    },
  };
}
