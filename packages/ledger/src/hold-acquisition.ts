import type { SQL } from "bun";
import type { AcquireHoldInput, AcquireHoldResult } from "./types.ts";
import type { LeaseManager, FastHoldRequest } from "./lease-manager.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import { createTransactionalHoldBatch } from "./transactional-holds.ts";
import {
  holdTemporarilyUnavailable,
  isRetryableLedgerTransactionError,
  jsonNullable,
  jsonQuote,
  LedgerStatementCancelled,
  parseAtoms,
  postgresState,
  SETTLEMENT_LANES,
  walletLane,
} from "./funds.ts";

function serializeSupplierHold(item: FastHoldRequest): string {
  const inp = item.input;
  const supAtoms = item.supplierAtoms.toString();
  const overrideId = jsonNullable(inp.pricing_override_id);
  const discNum = jsonNullable(inp.discount_numerator);
  const discDen = jsonNullable(inp.discount_denominator);
  let sh = `[{"attempt_id":"${inp.attempt_id}"`;
  if (inp.supplier_cost_version_id) sh += `,"cost_version_id":"${inp.supplier_cost_version_id}"`;
  if (inp.customer_price_version_id) {
    sh += `,"customer_price_version_id":"${inp.customer_price_version_id}","customer_price_adjustment":{"override_id":${overrideId},"discount_numerator":${discNum},"discount_denominator":${discDen}}`;
  }
  return `${sh},"account_id":"${inp.supplier_account_id}","channel_id":"${inp.supplier_channel_id}","currency":${jsonQuote(inp.supplier_currency)},"cell":${item.supplierLease.cell},"held_atoms":"${supAtoms}","state":"HELD"}]`;
}

export function createHoldAcquirer(
  db: SQL,
  leases: LeaseManager,
  batchWindowMs: number,
  maxBatchSize: number,
  maxBatchConcurrency: number,
) {
  async function runFastHoldBatch(
    items: FastHoldRequest[],
    retry = false,
    checkDebtGrants = false,
  ): Promise<(AcquireHoldResult | Promise<AcquireHoldResult>)[]> {
    const retireLeases = (item: FastHoldRequest) => {
      if (item.walletLease.inFlightHolds > 0) item.walletLease.inFlightHolds--;
      if (item.supplierLease.inFlightHolds > 0) item.supplierLease.inFlightHolds--;
      leases.retireWalletLease(item.walletLease);
      leases.retireSupplierLease(item.supplierLease);
    };
    const restorePendingReservation = (item: FastHoldRequest) => {
      item.walletLease.inFlightHolds--;
      item.supplierLease.inFlightHolds--;
      item.walletLease.freeInMemory += item.customerAtoms;
      item.supplierLease.freeInMemory += item.supplierAtoms;
    };
    let admitted: Set<string>;
    const requiresTransactional = new Set<string>();
    const acquire = async (eligible: FastHoldRequest[]) => {
      const n = eligible.length;
      const wlSet = new Set<string>();
      const slSet = new Set<string>();
      const keySet = new Set<string>();
      const requestIds: string[] = [];
      const billingAccountIds: string[] = [];
      const walletIds: string[] = [];
      const apiKeyIds: (string | null)[] = [];
      const pricingOverrideIds: (string | null)[] = [];
      const discountNumerators: (string | null)[] = [];
      const discountDenominators: (string | null)[] = [];
      const operations: string[] = [];
      const models: string[] = [];
      const fingerprints: string[] = [];
      const heldAtoms: string[] = [];
      const supplierHolds: string[] = [];
      const itemWalletLeaseIds: string[] = [];
      const itemSupplierLeaseIds: string[] = [];
      const expiresAts: string[] = [];
      for (let i = 0; i < n; i++) {
        const x = eligible[i]!;
        const inp = x.input;
        const wlId = x.walletLease.leaseId;
        const slId = x.supplierLease.leaseId;
        wlSet.add(wlId);
        slSet.add(slId);
        if (inp.api_key_id) keySet.add(inp.api_key_id);
        requestIds.push(inp.request_id);
        billingAccountIds.push(inp.billing_account_id);
        walletIds.push(x.walletLease.walletId);
        apiKeyIds.push(inp.api_key_id ?? null);
        pricingOverrideIds.push(inp.pricing_override_id ?? null);
        discountNumerators.push(inp.discount_numerator ?? null);
        discountDenominators.push(inp.discount_denominator ?? null);
        operations.push(inp.operation);
        models.push(inp.model);
        fingerprints.push(inp.fingerprint);
        heldAtoms.push(x.customerAtoms.toString());
        supplierHolds.push(serializeSupplierHold(x));
        itemWalletLeaseIds.push(wlId);
        itemSupplierLeaseIds.push(slId);
        expiresAts.push(inp.expires_at);
      }
      const uniqueWalletLeaseIds = [...wlSet];
      const uniqueSupplierLeaseIds = [...slSet];
      const insert = db`public.acquire_leased_holds(
          ${leases.nodeId},
          ${uniqueWalletLeaseIds}::uuid[],
          ${uniqueSupplierLeaseIds}::uuid[],
          ${checkDebtGrants}::boolean,
          ${requestIds}::uuid[],
          ${billingAccountIds}::uuid[],
          ${walletIds}::uuid[],
          ${apiKeyIds}::uuid[],
          ${pricingOverrideIds}::uuid[],
          ${discountNumerators}::numeric[],
          ${discountDenominators}::numeric[],
          ${operations}::text[],
          ${models}::text[],
          ${fingerprints}::text[],
          ${heldAtoms}::numeric[],
          ${supplierHolds}::text[],
          ${itemWalletLeaseIds}::uuid[],
          ${itemSupplierLeaseIds}::uuid[],
          ${expiresAts}::timestamptz[]
        )`;
      type BatchAdmission = { admitted: string[] | null; transactional?: string[] };
      const lockedKeys = keySet.size
        ? db`
            SELECT id, billing_account_id, spend_limit_atoms FROM public.api_keys
            WHERE id = ANY(${[...keySet]}::uuid[]) ORDER BY id FOR SHARE
          `
        : db`SELECT NULL::uuid AS id, NULL::uuid AS billing_account_id, NULL::numeric AS spend_limit_atoms WHERE false`;
      const [row] = await db<BatchAdmission[]>`
            WITH locked_keys AS MATERIALIZED (
              ${lockedKeys}
            ), checked AS MATERIALIZED (
              SELECT ARRAY(
                SELECT item.request_id
                FROM unnest(${requestIds}::uuid[], ${apiKeyIds}::uuid[], ${billingAccountIds}::uuid[])
                  AS item(request_id, key_id, billing_account_id)
                LEFT JOIN locked_keys k ON k.id = item.key_id
                LEFT JOIN public.enterprise_accounts e ON e.billing_account_id = item.billing_account_id
                WHERE e.billing_account_id IS NOT NULL OR (
                  item.key_id IS NOT NULL
                  AND (k.billing_account_id IS DISTINCT FROM item.billing_account_id OR k.spend_limit_atoms IS NOT NULL)
                )
              ) AS transactional
            )
            SELECT transactional, CASE WHEN cardinality(transactional) = 0 THEN ${insert} END AS admitted
            FROM checked
          `;
      return {
        admitted: new Set(row?.admitted ?? []),
        transactional: row?.transactional ?? [],
      };
    };
    try {
      const result = await acquire(items);
      admitted = result.admitted;
      for (const id of result.transactional) requiresTransactional.add(id);
      if (requiresTransactional.size > 0 && requiresTransactional.size < items.length) {
        const eligible = items.filter(({ input }) => !requiresTransactional.has(input.request_id));
        const retry = await acquire(eligible);
        admitted = retry.admitted;
        if (retry.transactional.length > 0) {
          for (const { input } of eligible) requiresTransactional.add(input.request_id);
        }
      }
    } catch (err) {
      const error = postgresState(err) === "57014" ? new LedgerStatementCancelled(err) : err;
      if (isRetryableLedgerTransactionError(error)) {
        if (!retry) return items.map((item) => contendedFastQueue.enqueue(item));
        return items.map((item) => {
          restorePendingReservation(item);
          return holdTemporarilyUnavailable();
        });
      }
      for (const item of items) retireLeases(item);
      throw error;
    }

    const out: (AcquireHoldResult | Promise<AcquireHoldResult>)[] = Array.from({
      length: items.length,
    });
    const rejectedIndices: number[] = [];
    const rejectedItems: FastHoldRequest[] = [];
    for (let i = 0; i < items.length; i++) {
      const x = items[i]!;
      if (!admitted.has(x.input.request_id)) {
        if (requiresTransactional.has(x.input.request_id)) {
          restorePendingReservation(x);
          out[i] = enqueueTransactional(x.input);
        } else if (!checkDebtGrants) {
          rejectedIndices.push(i);
          rejectedItems.push(x);
        } else {
          retireLeases(x);
          out[i] = enqueueTransactional(x.input);
        }
        continue;
      }
      leases.trackHold({
        requestId: x.input.request_id,
        walletLeaseId: x.walletLease.leaseId,
        supplierLeaseId: x.supplierLease.leaseId,
        walletId: x.walletLease.walletId,
        billingAccountId: x.input.billing_account_id,
        apiKeyId: x.input.api_key_id ?? null,
        pricingOverrideId: x.input.pricing_override_id ?? null,
        discountNumerator: x.input.discount_numerator ?? null,
        discountDenominator: x.input.discount_denominator ?? null,
        currency: x.input.currency,
        operation: x.input.operation,
        model: x.input.model,
        heldCustomerAtoms: x.customerAtoms,
        heldSupplierAtoms: x.supplierAtoms,
        attemptId: x.input.attempt_id,
        accountId: x.input.supplier_account_id,
        channelId: x.input.supplier_channel_id,
        supplierCurrency: x.input.supplier_currency,
        cell: x.supplierLease.cell,
      });
      out[i] = {
        ok: true,
        replayed: false,
        request_id: x.input.request_id,
        wallet_id: x.walletLease.walletId,
        held_atoms: x.customerAtoms.toString(),
        credit_atoms: "0",
        supplier_cell: x.supplierLease.cell,
      };
    }
    if (rejectedItems.length > 0) {
      const retried = await runFastHoldBatch(rejectedItems, retry, true).catch((err: unknown) =>
        rejectedItems.map(() => Promise.reject<AcquireHoldResult>(err)),
      );
      for (let i = 0; i < rejectedIndices.length; i++) {
        out[rejectedIndices[i]!] = retried[i]!;
      }
    }
    return out;
  }

  const contendedQueue = new MicroBatchQueue(
    createTransactionalHoldBatch(db, leases),
    1,
    batchWindowMs,
    maxBatchConcurrency,
  );
  const contendedFastQueue = new MicroBatchQueue<FastHoldRequest, AcquireHoldResult>(
    (items) => runFastHoldBatch(items, true),
    1,
    batchWindowMs,
    maxBatchConcurrency,
  );
  const acquireQueues = Array.from(
    { length: SETTLEMENT_LANES },
    () =>
      new MicroBatchQueue(
        createTransactionalHoldBatch(db, leases, (input) => contendedQueue.enqueue(input)),
        maxBatchSize,
        batchWindowMs,
        1,
        "collect-bursts",
      ),
  );
  const fastHoldQueues = Array.from(
    { length: SETTLEMENT_LANES },
    () =>
      new MicroBatchQueue(
        (items: FastHoldRequest[]) => runFastHoldBatch(items),
        Math.max(maxBatchSize, 1024),
        batchWindowMs,
        1,
        "collect-bursts",
      ),
  );

  const pendingReclaims = new Set<Promise<unknown>>();

  function trackPending<T>(promise: Promise<T>): Promise<T> {
    pendingReclaims.add(promise);
    const cleanup = () => {
      pendingReclaims.delete(promise);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  function isBudgetShortfall(result: AcquireHoldResult): boolean {
    return (
      !result.ok &&
      (result.code === "insufficient_balance" ||
        result.code === "key_spend_limit_exceeded" ||
        result.code === "member_allocation_insufficient")
    );
  }

  function enqueueTransactional(input: AcquireHoldInput): Promise<AcquireHoldResult> {
    const lane = walletLane(input.billing_account_id);
    const closingReclaim = leases.reclaimIdleWalletLease(
      input.billing_account_id,
      input.currency,
      false,
    );
    const hasIdleActive = leases.hasIdleActiveWalletLease(input.billing_account_id, input.currency);
    if (!closingReclaim && !hasIdleActive) {
      return acquireQueues[lane]!.enqueue(input);
    }
    return trackPending(
      (async () => {
        if (closingReclaim) await closingReclaim;
        if (!leases.hasIdleActiveWalletLease(input.billing_account_id, input.currency)) {
          return acquireQueues[lane]!.enqueue(input);
        }
        const strippedClamp = input.clamp_to_budget !== undefined;
        const firstInput: AcquireHoldInput = strippedClamp
          ? (() => {
              const { clamp_to_budget: _, ...rest } = input;
              return rest;
            })()
          : input;
        const first = await acquireQueues[lane]!.enqueue(firstInput);
        if (!isBudgetShortfall(first)) return first;
        const reclaimed = leases.reclaimIdleWalletLease(
          input.billing_account_id,
          input.currency,
          true,
        );
        if (reclaimed) await reclaimed;
        if (reclaimed || strippedClamp) {
          return acquireQueues[lane]!.enqueue(input);
        }
        return first;
      })(),
    );
  }

  return {
    async findIdempotentHold(
      billingAccountId: string,
      operation: AcquireHoldInput["operation"],
      key: string,
      fingerprint: string,
    ) {
      const [hold] = await db<{ request_id: string; fingerprint: string; state: string }[]>`
        SELECT request_id, fingerprint, state FROM public.billing_holds
        WHERE billing_account_id=${billingAccountId}::uuid AND operation=${operation} AND idempotency_key=${key}
      `;
      return hold
        ? {
            requestId: hold.request_id,
            state: hold.state,
            fingerprint: hold.fingerprint,
            matches: hold.fingerprint === fingerprint,
          }
        : null;
    },
    acquireHold(input: AcquireHoldInput): Promise<AcquireHoldResult> {
      if (
        leases.canAcquire() &&
        input.idempotency_key === null &&
        input.customer_pricing_snapshot === undefined &&
        input.supplier_pricing_snapshot === undefined
      ) {
        const customerAtoms = parseAtoms(input.customer_atoms);
        const supplierAtoms = parseAtoms(input.supplier_atoms);
        if (customerAtoms !== null && supplierAtoms !== null) {
          const reserved = leases.reserveHold(input, customerAtoms, supplierAtoms);
          if (reserved)
            return fastHoldQueues[walletLane(input.billing_account_id)]!.enqueue(reserved);
        }
      }
      return enqueueTransactional(input);
    },
    async drain(): Promise<void> {
      for (;;) {
        await Promise.all(fastHoldQueues.map((queue) => queue.drain()));
        await contendedFastQueue.drain();
        if (pendingReclaims.size > 0) {
          await Promise.allSettled(pendingReclaims);
          continue;
        }
        await Promise.all(acquireQueues.map((queue) => queue.drain()));
        await contendedQueue.drain();
        if (pendingReclaims.size === 0) break;
      }
    },
  };
}
