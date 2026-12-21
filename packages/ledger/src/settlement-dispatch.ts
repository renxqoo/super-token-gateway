import type { SQL } from "bun";
import type { CommitTerminalInput, CommitTerminalResult } from "./types.ts";
import type { LeasedHoldMeta } from "./leases.ts";
import type { LeaseManager } from "./lease-manager.ts";
import {
  cellProbeDelay,
  lockExactCells,
  waitForCell,
  type CellTarget,
} from "./supplier-cell-locks.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import { createWalletBatches } from "./wallet-batches.ts";
import {
  commitLeasedBatch,
  type FastCommitCandidate,
  type LeasedSettlementOptions,
} from "./settlement-leased.ts";
import { commitLeasedFastBatch } from "./settlement-leased-fast.ts";
import type { LeasedFastController } from "./leased-fast.ts";
import { applyDirectSettlements, SupplierAccountLocksRequired } from "./settlement-direct.ts";
import type { DirectSettlementEntry } from "./settlement-direct-state.ts";
import {
  cellKey,
  classifyLedgerStatementCancellation,
  isRetryableLedgerTransactionError,
  isTransientPgConcurrencyError,
  LedgerStatementCancelled,
  postgresState,
  walletLane,
  withPgConcurrencyRetry,
  type SettlementLanes,
} from "./funds.ts";
import { matchesSettlementAuthorization, priceSettlement } from "./settlement-pricing.ts";

function normalizeCommitInput(item: CommitTerminalInput): CommitTerminalInput {
  const requestId = item.request_id.toLowerCase();
  return requestId === item.request_id ? item : { ...item, request_id: requestId };
}

export async function applyReviewedSettlement(
  tx: Bun.TransactionSQL,
  item: CommitTerminalInput,
  source: "manual" | "receipt",
  results: CommitTerminalResult[],
) {
  const entries = [{ index: 0, item: normalizeCommitInput(item), source }];
  return tx
    .savepoint((sp) => applyDirectSettlements(sp, entries, results, false))
    .catch((error: unknown) => {
      if (!(error instanceof SupplierAccountLocksRequired)) throw error;
      results.length = 0;
      return applyDirectSettlements(tx, entries, results, true);
    });
}

async function commitDirectBatch(
  db: SQL,
  notifyDetachedLocal: LeaseManager["notifyDetachedLocal"],
  entries: DirectSettlementEntry[],
  results: CommitTerminalResult[],
  deferred: Map<number, CellTarget>,
): Promise<void> {
  const skipped = new Map<number, CellTarget>();
  const staged: CommitTerminalResult[] = [];
  const settle = (lockAccounts: boolean) =>
    db.begin(
      classifyLedgerStatementCancellation(async (tx) => {
        staged.length = 0;
        skipped.clear();
        return applyDirectSettlements(tx, entries, staged, lockAccounts, skipped, db);
      }),
    );
  const detached = await settle(false).catch((error: unknown) => {
    if (!(error instanceof SupplierAccountLocksRequired) || entries.length > 1) throw error;
    return settle(true);
  });
  for (const [index, target] of skipped) deferred.set(index, target);
  for (const { index } of entries) {
    if (staged[index] !== undefined) results[index] = staged[index]!;
  }
  for (const d of detached) {
    notifyDetachedLocal(d.requestId, d.wlId, d.heldCust, d.slId, d.supAtoms, d.klId);
  }
}

const SETTLEMENT_WAIT_MS = 12_000;
const PRIORITY_AFTER_MS = 250;

export function createSettlementQueue(
  db: SQL,
  leases: LeaseManager,
  fast: LeasedFastController,
  batchWindowMs: number,
  maxBatchSize: number,
  settlementOptions: LeasedSettlementOptions,
  settlementLanes: SettlementLanes = leases.settlementLanes,
) {
  type DelayedSettlement = {
    item: CommitTerminalInput;
    target: CellTarget;
    deadline: number;
    probes: number;
  };
  type ScheduledSettlement = {
    request_id: string;
    billing_account_id?: string | null | undefined;
    item: CommitTerminalInput;
    retry?: DelayedSettlement;
  };
  const rescheduled = new Set<Promise<CommitTerminalResult>>();
  const delayed = new MicroBatchQueue<DelayedSettlement, CommitTerminalResult>(
    retryDelayed,
    maxBatchSize,
    Math.min(batchWindowMs, 4),
    2,
    "adaptive",
  );
  function cellId(cell: CellTarget) {
    return cellKey(cell.account_id, cell.currency, cell.cell);
  }
  async function retryDelayed(
    jobs: DelayedSettlement[],
  ): Promise<(CommitTerminalResult | Promise<CommitTerminalResult>)[]> {
    const targets = new Map<string, CellTarget>();
    const now = performance.now();
    for (const job of jobs) if (job.deadline > now) targets.set(cellId(job.target), job.target);
    const available = new Set<string>();
    let missing: string | undefined;
    let backedOff = false;
    if (targets.size) {
      const cells = await lockExactCells(db, [...targets.values()], "skip");
      for (const cell of cells) available.add(cellId(cell));
      if (!available.size) {
        const oldest = jobs.reduce((a, b) => (a.deadline <= b.deadline ? a : b));
        const remaining = oldest.deadline - performance.now();
        const delay = cellProbeDelay(oldest.probes);
        if (remaining > 0 && delay) {
          await Bun.sleep(Math.min(remaining, delay));
          backedOff = true;
        } else if (remaining > 0) {
          const result = await waitForCell(db, oldest.target);
          const key = cellId(oldest.target);
          if (result === "missing") missing = key;
          if (result === "available") available.add(key);
        }
      }
    }
    let first: DelayedSettlement | undefined;
    const threshold = performance.now() + SETTLEMENT_WAIT_MS - PRIORITY_AFTER_MS;
    for (const job of jobs) {
      if (
        job.deadline <= threshold &&
        (!first || job.deadline < first.deadline) &&
        available.has(cellId(job.target))
      )
        first = job;
    }
    const priority = new Map<
      DelayedSettlement,
      CommitTerminalResult | Promise<CommitTerminalResult>
    >();
    if (first) {
      const target = cellId(first.target);
      const queue = queueFor(first.item);
      const group = jobs.filter(
        (job) => cellId(job.target) === target && queueFor(job.item) === queue,
      );
      const settled = await runCommitBatch(
        group.map((job) => job.item),
        group,
      );
      group.forEach((job, i) => priority.set(job, settled[i]!));
    }
    return jobs.map((job) => {
      const result = priority.get(job);
      if (result) return result;
      const key = cellId(job.target);
      if (available.has(key)) {
        const attempt = scheduleDirect(job.item, job);
        rescheduled.add(attempt);
        const done = () => {
          rescheduled.delete(attempt);
        };
        void attempt.then(done, done);
        return attempt;
      }
      if (key === missing)
        return {
          ok: false,
          code: "invalid_state",
          message: "Supplier funding does not cover the hold",
        } as const;
      return defer(backedOff ? { ...job, probes: job.probes + 1 } : job);
    });
  }
  function defer(job: DelayedSettlement): Promise<CommitTerminalResult> {
    if (performance.now() >= job.deadline)
      return Promise.reject(new Error("Supplier settlement wait expired"));
    return delayed.enqueue(job);
  }
  async function runCommitBatch(
    items: CommitTerminalInput[],
    retries?: (DelayedSettlement | undefined)[],
  ): Promise<(CommitTerminalResult | Promise<CommitTerminalResult>)[]> {
    const deferred = new Map<number, CellTarget>();
    const results = Array.from<CommitTerminalResult>({ length: items.length });
    const materializedCandidates: FastCommitCandidate[] = [];
    const unmaterializedCandidates: FastCommitCandidate[] = [];
    const directEntries: { index: number; item: CommitTerminalInput }[] = [];
    const taskEntries: typeof directEntries = [];
    const unmaterializedDirect: typeof directEntries = [];
    const unmaterializedTasks: typeof directEntries = [];
    const seenFastReqIds = new Set<string>();
    const seenUnmaterialized = new Set<string>();
    const unmaterializedClaims = new Map<string, { meta: LeasedHoldMeta; resolve: () => void }>();

    for (;;) {
      const waits: Promise<unknown>[] = [];
      for (const item of items) {
        if (fast.hasPendingMaterialization(item.request_id)) {
          waits.push(fast.awaitMaterialization(item.request_id));
        }
        const commitDone = leases.holdById(item.request_id)?.fastCommitDone;
        if (commitDone) waits.push(commitDone);
      }
      if (waits.length === 0) break;
      await Promise.allSettled(waits);
    }

    const nowMs = Date.now();

    for (let i = 0; i < items.length; i++) {
      const item = normalizeCommitInput(items[i]!);
      const reqKey = item.request_id.toLowerCase();
      if (retries?.[i] && performance.now() >= retries[i]!.deadline) continue;
      const meta = retries?.[i] ? undefined : leases.holdById(reqKey);
      if (seenUnmaterialized.has(reqKey)) {
        if (item.async_task) taskEntries.push({ index: i, item });
        else directEntries.push({ index: i, item });
        continue;
      }
      if (item.async_task) {
        if (meta?.materialized === false && meta.fastState !== "closed") {
          seenUnmaterialized.add(reqKey);
          unmaterializedTasks.push({ index: i, item });
        } else {
          taskEntries.push({ index: i, item });
        }
        continue;
      }
      if (meta?.materialized === false && meta.fastState === "closed") {
        directEntries.push({ index: i, item });
        continue;
      }
      if (
        meta?.materialized === false &&
        (meta.fastState === "materializing" || meta.fastState === "committing_fast")
      ) {
        seenUnmaterialized.add(reqKey);
        unmaterializedDirect.push({ index: i, item });
        continue;
      }
      if (
        meta &&
        !seenFastReqIds.has(reqKey) &&
        !item.confirm_delivery &&
        !item.moderation_blocked &&
        item.provider_request_id === undefined &&
        !item.customer_pricing_snapshot &&
        !item.supplier_pricing_snapshot &&
        item.selected_attempt_id === meta.attempt.attempt_id &&
        item.channel_id === meta.attempt.channel_id &&
        item.billing_pricing.currency === meta.currency &&
        item.supplier_currency === meta.attempt.currency &&
        matchesSettlementAuthorization(item, meta.attempt, meta.billingAccountId, meta.apiKeyId)
      ) {
        const wl = leases.walletById(meta.walletLeaseId);
        const sl = leases.supplierById(meta.supplierLeaseId);
        const kl = meta.apiKeyLeaseId ? leases.apiKeyById(meta.apiKeyLeaseId) : undefined;
        const lotValid =
          wl && (wl.earliestLotExpiresAtMs === null || wl.earliestLotExpiresAtMs > nowMs + 500);
        const keyLeaseValid =
          meta.apiKeyLeaseId === null ||
          (kl !== undefined &&
            (kl.windowExpiresAtMs === null || kl.windowExpiresAtMs > nowMs + 500));
        if (wl && sl && lotValid && keyLeaseValid) {
          try {
            const { customerAtoms: custAtoms, supplierAtoms: supAtoms } = priceSettlement(item);
            if (custAtoms <= meta.heldCustomerAtoms && supAtoms <= meta.heldSupplierAtoms) {
              seenFastReqIds.add(reqKey);
              const candidate: FastCommitCandidate = {
                index: i,
                item,
                meta,
                customerAtoms: custAtoms,
                supplierAtoms: supAtoms,
              };
              if (meta.materialized === false) {
                seenUnmaterialized.add(reqKey);
                const gate = Promise.withResolvers<void>();
                meta.fastState = "committing_fast";
                meta.fastCommitDone = gate.promise;
                unmaterializedClaims.set(reqKey, { meta, resolve: gate.resolve });
                unmaterializedCandidates.push(candidate);
              } else {
                materializedCandidates.push(candidate);
              }
              continue;
            }
          } catch {
            void 0;
          }
        }
      }
      if (meta?.materialized === false && !seenFastReqIds.has(reqKey)) {
        seenUnmaterialized.add(reqKey);
        unmaterializedDirect.push({ index: i, item });
      } else {
        directEntries.push({ index: i, item });
      }
    }

    const finishClaim = (requestId: string) => {
      const key = requestId.toLowerCase();
      const claim = unmaterializedClaims.get(key);
      if (!claim) return;
      unmaterializedClaims.delete(key);
      if (claim.meta.fastState === "committing_fast") claim.meta.fastState = "closed";
      delete claim.meta.fastCommitDone;
      claim.resolve();
    };

    const handoffClaimToMaterialize = (requestId: string) => {
      const key = requestId.toLowerCase();
      const claim = unmaterializedClaims.get(key);
      if (!claim) return fast.ensureMaterialized(key);
      unmaterializedClaims.delete(key);
      if (claim.meta.fastState === "committing_fast") claim.meta.fastState = "active";
      delete claim.meta.fastCommitDone;
      const matPromise = fast.ensureMaterialized(key);
      claim.resolve();
      return matPromise;
    };

    const failures = new Map<number, unknown>();
    const materializeEntry = async (
      entry: { index: number; item: CommitTerminalInput },
      target: { index: number; item: CommitTerminalInput }[],
    ) => {
      try {
        const mat = await fast.ensureMaterialized(entry.item.request_id);
        if (mat.ok || mat.reason === "already_settled") target.push(entry);
        else results[entry.index] = { ok: false, code: "invalid_state", message: mat.message };
      } catch (err) {
        failures.set(entry.index, err);
      }
    };
    const handoffCandidateToDirect = async (cand: FastCommitCandidate) => {
      try {
        const mat = await handoffClaimToMaterialize(cand.item.request_id);
        if (mat.ok || mat.reason === "already_settled") {
          directEntries.push({ index: cand.index, item: cand.item });
        } else {
          results[cand.index] = {
            ok: false,
            code: "invalid_state",
            message: mat.message,
          };
        }
      } catch (err) {
        leases.releaseUnmaterializedHold(cand.item.request_id, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        finishClaim(cand.item.request_id);
        failures.set(cand.index, err);
      }
    };
    try {
      for (const entry of unmaterializedDirect) {
        await materializeEntry(entry, directEntries);
      }
      for (const entry of unmaterializedTasks) {
        await materializeEntry(entry, taskEntries);
      }

      if (materializedCandidates.length > 0) {
        try {
          const settle = () =>
            commitLeasedBatch(db, leases, materializedCandidates, results, settlementOptions);
          const fallback = await settle().catch((error: unknown) => {
            if (!isTransientPgConcurrencyError(error)) throw error;
            return settle();
          });
          if (fallback.length > 0) {
            const fallbackIndices = new Set(fallback.map((entry) => entry.index));
            for (const cand of materializedCandidates) {
              if (fallbackIndices.has(cand.index) && cand.meta.apiKeyLeaseId) {
                const kl = leases.apiKeyById(cand.meta.apiKeyLeaseId);
                if (kl) leases.retireApiKeyLease(kl);
              }
            }
          }
          for (const entry of fallback) directEntries.push(entry);
        } catch (error) {
          const code = postgresState(error);
          const retryViaDirect =
            code?.startsWith("23") || code === "57014" || isTransientPgConcurrencyError(error);
          for (const candidate of materializedCandidates) {
            const wl = leases.walletById(candidate.meta.walletLeaseId);
            if (wl) leases.retireWalletLease(wl);
            const sl = leases.supplierById(candidate.meta.supplierLeaseId);
            if (sl) leases.retireSupplierLease(sl);
            if (candidate.meta.apiKeyLeaseId) {
              const kl = leases.apiKeyById(candidate.meta.apiKeyLeaseId);
              if (kl) leases.retireApiKeyLease(kl);
            }
            if (retryViaDirect) directEntries.push(candidate);
            else failures.set(candidate.index, error);
          }
        }
      }

      if (unmaterializedCandidates.length > 0) {
        let fastRpc: { failed: false; ok: boolean } | { failed: true; error: unknown };
        try {
          const settleFast = () =>
            commitLeasedFastBatch(
              db,
              leases,
              fast,
              unmaterializedCandidates,
              results,
              settlementOptions,
            );
          const fastOk = await settleFast().catch((error: unknown) => {
            if (!isTransientPgConcurrencyError(error)) throw error;
            return settleFast();
          });
          fastRpc = { failed: false, ok: fastOk };
        } catch (error) {
          fastRpc = { failed: true, error };
        }

        if (!fastRpc.failed) {
          if (fastRpc.ok) {
            for (const cand of unmaterializedCandidates) finishClaim(cand.item.request_id);
          } else {
            for (const cand of unmaterializedCandidates) {
              if (cand.meta.apiKeyLeaseId) {
                const kl = leases.apiKeyById(cand.meta.apiKeyLeaseId);
                if (kl) leases.retireApiKeyLease(kl);
              }
            }
            await Promise.all(
              unmaterializedCandidates.map((cand) => handoffCandidateToDirect(cand)),
            );
          }
        } else {
          const error = fastRpc.error;
          const code = postgresState(error);
          const retryViaDirect =
            code?.startsWith("23") || code === "57014" || isTransientPgConcurrencyError(error);
          fast.invalidateRiskLimits();
          for (const candidate of unmaterializedCandidates) {
            fast.invalidateAccount(candidate.meta.billingAccountId);
            const wl = leases.walletById(candidate.meta.walletLeaseId);
            if (wl) leases.retireWalletLease(wl);
            const sl = leases.supplierById(candidate.meta.supplierLeaseId);
            if (sl) leases.retireSupplierLease(sl);
            if (candidate.meta.apiKeyLeaseId) {
              const kl = leases.apiKeyById(candidate.meta.apiKeyLeaseId);
              if (kl) leases.retireApiKeyLease(kl);
            }
            if (retryViaDirect) {
              await handoffCandidateToDirect(candidate);
            } else {
              leases.releaseUnmaterializedHold(candidate.item.request_id, {
                retireLeases: true,
                restoreMemory: false,
                markReleased: true,
              });
              finishClaim(candidate.item.request_id);
              failures.set(candidate.index, error);
            }
          }
        }
      }
    } finally {
      for (const [reqKey, claim] of unmaterializedClaims) {
        leases.releaseUnmaterializedHold(reqKey, {
          retireLeases: true,
          restoreMemory: false,
          markReleased: true,
        });
        delete claim.meta.fastCommitDone;
        claim.resolve();
      }
      unmaterializedClaims.clear();
    }

    const bisectDeadline = performance.now() + SETTLEMENT_WAIT_MS;
    async function commitDirect(
      entries: typeof directEntries,
      parallelTimeoutSplit = true,
    ): Promise<void> {
      try {
        const run = () =>
          commitDirectBatch(db, leases.notifyDetachedLocal, entries, results, deferred);
        if (entries.length === 1) {
          await withPgConcurrencyRetry(
            run,
            3,
            (error) =>
              isTransientPgConcurrencyError(error) ||
              (error instanceof LedgerStatementCancelled && performance.now() < bisectDeadline),
          );
        } else {
          await run().catch((error: unknown) => {
            const code = postgresState(error);
            if (code === "40P01" || code === "40001") return run();
            throw error;
          });
        }
        for (const { index, item } of entries) {
          if (results[index]?.ok) leases.notifyDetachedLocal(item.request_id, null, 0n, null, 0n);
        }
      } catch (error) {
        const code = postgresState(error);
        const canBisect =
          entries.length > 1 &&
          (code?.startsWith("23") ||
            error instanceof SupplierAccountLocksRequired ||
            (isRetryableLedgerTransactionError(error) && performance.now() < bisectDeadline));
        if (canBisect) {
          const half = Math.floor(entries.length / 2);
          const first = entries.slice(0, half);
          const second = entries.slice(half);
          if (
            parallelTimeoutSplit &&
            (error instanceof LedgerStatementCancelled ||
              error instanceof SupplierAccountLocksRequired)
          ) {
            await Promise.all([commitDirect(first, false), commitDirect(second, false)]);
          } else {
            await commitDirect(first, parallelTimeoutSplit);
            await commitDirect(second, parallelTimeoutSplit);
          }
        } else {
          for (const { index } of entries) failures.set(index, error);
        }
      }
    }

    if (directEntries.length > 1) directEntries.sort((a, b) => a.index - b.index);
    if (taskEntries.length > 1) taskEntries.sort((a, b) => a.index - b.index);
    if (directEntries.length > 0) await commitDirect(directEntries);
    for (const entry of taskEntries) await commitDirect([entry]);
    return results.map((result, index) => {
      if (failures.has(index)) return Promise.reject(failures.get(index));
      const target = deferred.get(index);
      if (!target && !result) return Promise.reject(new Error("Supplier settlement wait expired"));
      if (!target) return result;
      const deadline = retries?.[index]?.deadline ?? bisectDeadline;
      return defer({ item: normalizeCommitInput(items[index]!), target, deadline, probes: 0 });
    });
  }

  const coalesceWaitMs =
    fast.enabled && batchWindowMs > 0 ? Math.min(Math.max(batchWindowMs, 2) * 2, 4) : batchWindowMs;
  const coalesceThreshold = fast.enabled && batchWindowMs > 0 ? 40 : undefined;
  const queues = Array.from(
    { length: settlementLanes },
    () =>
      new MicroBatchQueue(
        runCommitBatch,
        maxBatchSize,
        coalesceWaitMs,
        1,
        "adaptive",
        coalesceThreshold,
      ),
  );
  function dispatchDirect(jobs: ScheduledSettlement[]) {
    return runCommitBatch(
      jobs.map((job) => job.item),
      jobs.map((job) => job.retry),
    );
  }
  const directQueues = createWalletBatches(
    dispatchDirect,
    maxBatchSize,
    batchWindowMs,
    settlementLanes,
  );
  const directFallback = new MicroBatchQueue(
    dispatchDirect,
    maxBatchSize,
    batchWindowMs,
    2,
    "adaptive",
  );
  function queueFor(item: CommitTerminalInput) {
    const account = item.billing_account_id;
    return account ? directQueues.forAccount(account) : directFallback;
  }
  function scheduleDirect(
    item: CommitTerminalInput,
    retry?: DelayedSettlement,
  ): Promise<CommitTerminalResult> {
    const account = item.billing_account_id;
    return queueFor(item).enqueue({
      item,
      request_id: item.request_id,
      billing_account_id: retry ? undefined : account,
      ...(retry && { retry }),
    });
  }
  return {
    commitTerminal(input: CommitTerminalInput): Promise<CommitTerminalResult> {
      const normalized = normalizeCommitInput(input);
      const accountId = leases.holdAccountById(normalized.request_id);
      if (accountId) {
        return leases.trackHoldDetachment(normalized.request_id, () =>
          queues[walletLane(accountId, settlementLanes)]!.enqueue(normalized),
        );
      }
      return scheduleDirect(normalized);
    },
    async drain(): Promise<void> {
      await Promise.all([
        ...queues.map((queue) => queue.drain()),
        directQueues.drain(),
        directFallback.drain(),
      ]);
      await delayed.drain();
      await Promise.allSettled(rescheduled);
    },
  };
}
