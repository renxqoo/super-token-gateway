import type { SQL } from "bun";
import type { CommitTerminalInput, CommitTerminalResult } from "./types.ts";
import type { LeaseManager } from "./lease-manager.ts";
import {
  cellProbeDelay,
  lockExactCells,
  waitForCell,
  type CellTarget,
} from "./supplier-cell-locks.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import { createWalletBatches } from "./wallet-batches.ts";
import { commitLeasedBatch, type FastCommitCandidate } from "./settlement-leased.ts";
import { applyDirectSettlements, SupplierAccountLocksRequired } from "./settlement-direct.ts";
import type { DirectSettlementEntry } from "./settlement-direct-state.ts";
import {
  cellKey,
  classifyLedgerStatementCancellation,
  isRetryableLedgerTransactionError,
  isTransientPgConcurrencyError,
  LedgerStatementCancelled,
  postgresState,
  SETTLEMENT_LANES,
  walletLane,
  withPgConcurrencyRetry,
} from "./funds.ts";
import { matchesSettlementAuthorization, priceSettlement } from "./settlement-pricing.ts";

export async function applyReviewedSettlement(
  tx: Bun.TransactionSQL,
  item: CommitTerminalInput,
  source: "manual" | "receipt",
  results: CommitTerminalResult[],
) {
  const entries = [{ index: 0, item, source }];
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
        return applyDirectSettlements(tx, entries, staged, lockAccounts, skipped);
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
    notifyDetachedLocal(d.requestId, d.wlId, d.heldCust, d.slId, d.supAtoms);
  }
}

const SETTLEMENT_WAIT_MS = 12_000;
const PRIORITY_AFTER_MS = 250;

export function createSettlementQueue(
  db: SQL,
  leases: LeaseManager,
  batchWindowMs: number,
  maxBatchSize: number,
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
    "collect-bursts",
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
    const fastCandidates: FastCommitCandidate[] = [];
    const directEntries: { index: number; item: CommitTerminalInput }[] = [];
    const taskEntries: typeof directEntries = [];
    const seenFastReqIds = new Set<string>();
    const nowMs = Date.now();

    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (retries?.[i] && performance.now() >= retries[i]!.deadline) continue;
      if (item.async_task) {
        taskEntries.push({ index: i, item });
        continue;
      }
      const meta = retries?.[i] ? undefined : leases.holdById(item.request_id);
      if (
        meta &&
        !seenFastReqIds.has(item.request_id) &&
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
        const lotValid =
          wl && (wl.earliestLotExpiresAtMs === null || wl.earliestLotExpiresAtMs > nowMs + 500);
        if (wl && sl && lotValid) {
          try {
            const { customerAtoms: custAtoms, supplierAtoms: supAtoms } = priceSettlement(item);
            if (custAtoms <= meta.heldCustomerAtoms && supAtoms <= meta.heldSupplierAtoms) {
              seenFastReqIds.add(item.request_id);
              fastCandidates.push({
                index: i,
                item,
                meta,
                customerAtoms: custAtoms,
                supplierAtoms: supAtoms,
              });
              continue;
            }
          } catch {
            void 0;
          }
        }
      }
      directEntries.push({ index: i, item });
    }

    const failures = new Map<number, unknown>();
    if (fastCandidates.length > 0) {
      try {
        const settle = () => commitLeasedBatch(db, leases, fastCandidates, results);
        const fallback = await settle().catch((error: unknown) => {
          if (!isTransientPgConcurrencyError(error)) throw error;
          return settle();
        });
        for (const entry of fallback) directEntries.push(entry);
      } catch (error) {
        const code = postgresState(error);
        const retryViaDirect =
          code?.startsWith("23") || code === "57014" || isTransientPgConcurrencyError(error);
        for (const candidate of fastCandidates) {
          const wl = leases.walletById(candidate.meta.walletLeaseId);
          if (wl) leases.retireWalletLease(wl);
          const sl = leases.supplierById(candidate.meta.supplierLeaseId);
          if (sl) leases.retireSupplierLease(sl);
          if (retryViaDirect) directEntries.push(candidate);
          else failures.set(candidate.index, error);
        }
      }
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

    if (directEntries.length > 0) await commitDirect(directEntries);
    for (const entry of taskEntries) await commitDirect([entry]);
    return results.map((result, index) => {
      if (failures.has(index)) return Promise.reject(failures.get(index));
      const target = deferred.get(index);
      if (!target && !result) return Promise.reject(new Error("Supplier settlement wait expired"));
      if (!target) return result;
      const deadline = retries?.[index]?.deadline ?? bisectDeadline;
      return defer({ item: items[index]!, target, deadline, probes: 0 });
    });
  }

  const queues = Array.from(
    { length: SETTLEMENT_LANES },
    () => new MicroBatchQueue(runCommitBatch, maxBatchSize, batchWindowMs, 1, "collect-bursts"),
  );
  function dispatchDirect(jobs: ScheduledSettlement[]) {
    return runCommitBatch(
      jobs.map((job) => job.item),
      jobs.map((job) => job.retry),
    );
  }
  const directQueues = createWalletBatches(dispatchDirect, maxBatchSize, batchWindowMs);
  const directFallback = new MicroBatchQueue(
    dispatchDirect,
    maxBatchSize,
    batchWindowMs,
    2,
    "collect-bursts",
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
      const accountId = leases.holdAccountById(input.request_id);
      if (accountId) {
        return leases.trackHoldDetachment(input.request_id, () =>
          queues[walletLane(accountId)]!.enqueue(input),
        );
      }
      return scheduleDirect(input);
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
