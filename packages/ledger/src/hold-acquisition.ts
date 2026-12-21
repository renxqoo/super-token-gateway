import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { AcquireHoldInput, AcquireHoldResult } from "./types.ts";
import type { LeaseManager, FastHoldRequest } from "./lease-manager.ts";
import type { LeasedFastController } from "./leased-fast.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import { createWalletBatches } from "./wallet-batches.ts";
import { createTransactionalHoldBatch } from "./transactional-holds.ts";
import {
  holdTemporarilyUnavailable,
  isRetryableLedgerTransactionError,
  LedgerStatementCancelled,
  parseAtoms,
  postgresState,
  riskBudgetRefusal,
  walletLane,
  type SettlementLanes,
} from "./funds.ts";

export function createHoldAcquirer(
  db: SQL,
  leases: LeaseManager,
  fast: LeasedFastController,
  batchWindowMs: number,
  maxBatchSize: number,
  maxBatchConcurrency: number,
  settlementLanes: SettlementLanes = leases.settlementLanes,
) {
  const restoreWalletReservation = (item: FastHoldRequest) => {
    if (item.walletLease.inFlightHolds > 0) item.walletLease.inFlightHolds--;
    item.walletLease.freeInMemory += item.customerAtoms;
    item.walletLease.burnedAtoms =
      item.walletLease.burnedAtoms >= item.customerAtoms
        ? item.walletLease.burnedAtoms - item.customerAtoms
        : 0n;
  };
  const restoreSupplierReservation = (item: FastHoldRequest) => {
    if (item.supplierLease.inFlightHolds > 0) item.supplierLease.inFlightHolds--;
    item.supplierLease.freeInMemory += item.supplierAtoms;
    item.supplierLease.burnedAtoms =
      item.supplierLease.burnedAtoms >= item.supplierAtoms
        ? item.supplierLease.burnedAtoms - item.supplierAtoms
        : 0n;
  };
  const restoreApiKeyReservation = (item: FastHoldRequest) => {
    if (!item.apiKeyLease) return;
    if (item.apiKeyLease.inFlightHolds > 0) item.apiKeyLease.inFlightHolds--;
    item.apiKeyLease.freeInMemory += item.customerAtoms;
    item.apiKeyLease.burnedAtoms =
      item.apiKeyLease.burnedAtoms >= item.customerAtoms
        ? item.apiKeyLease.burnedAtoms - item.customerAtoms
        : 0n;
  };
  const restorePendingReservation = (item: FastHoldRequest) => {
    restoreWalletReservation(item);
    restoreSupplierReservation(item);
    restoreApiKeyReservation(item);
  };
  function admission(input: AcquireHoldInput, reserved?: FastHoldRequest) {
    if (!input.admission) return undefined;
    return {
      ...input.admission,
      capacity: maxBatchSize * maxBatchConcurrency,
      onDrop(): AcquireHoldResult {
        if (reserved) restorePendingReservation(reserved);
        return {
          ok: false,
          code: "ledger_busy",
          message: "Reservation queue is full or request expired",
        };
      },
    };
  }

  async function runFastHoldBatch(
    items: FastHoldRequest[],
    retry = false,
  ): Promise<(AcquireHoldResult | Promise<AcquireHoldResult>)[]> {
    const retireLeases = (item: FastHoldRequest) => {
      if (item.walletLease.inFlightHolds > 0) item.walletLease.inFlightHolds--;
      if (item.supplierLease.inFlightHolds > 0) item.supplierLease.inFlightHolds--;
      if (item.apiKeyLease && item.apiKeyLease.inFlightHolds > 0) item.apiKeyLease.inFlightHolds--;
      leases.retireWalletLease(item.walletLease);
      leases.retireSupplierLease(item.supplierLease);
      if (item.apiKeyLease) leases.retireApiKeyLease(item.apiKeyLease);
    };
    let admitted: Set<string>;
    const requiresTransactional = new Set<string>();
    const spendLimitedTransactional = new Set<string>();
    const acquire = async (eligible: FastHoldRequest[]) => {
      const n = eligible.length;
      const wlSet = new Set<string>();
      const slSet = new Set<string>();
      const klSet = new Set<string>();
      const keySet = new Set<string>();
      const requestIds: string[] = [];
      const conversationIds: string[] = [];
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
      const itemApiKeyLeaseIds: (string | null)[] = [];
      const expiresAts: string[] = [];
      const idempotencyKeys: (string | null)[] = [];
      for (let i = 0; i < n; i++) {
        const x = eligible[i]!;
        const inp = x.input;
        const wlId = x.walletLease.leaseId;
        const slId = x.supplierLease.leaseId;
        const klId = x.apiKeyLease?.leaseId ?? null;
        wlSet.add(wlId);
        slSet.add(slId);
        if (klId) klSet.add(klId);
        if (inp.api_key_id && klId === null) keySet.add(inp.api_key_id.toLowerCase());
        requestIds.push(inp.request_id);
        if (x.attempt.usage_authorization?.conversation_v1) conversationIds.push(inp.request_id);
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
        supplierHolds.push(JSON.stringify([x.attempt]));
        itemWalletLeaseIds.push(wlId);
        itemSupplierLeaseIds.push(slId);
        itemApiKeyLeaseIds.push(klId);
        expiresAts.push(inp.expires_at);
        idempotencyKeys.push(inp.idempotency_key);
      }
      const uniqueWalletLeaseIds = [...wlSet];
      const uniqueSupplierLeaseIds = [...slSet];
      const uniqueApiKeyLeaseIds = [...klSet];
      const insert = db`public.acquire_leased_holds(
          ${leases.nodeId},
          ${uniqueWalletLeaseIds}::uuid[],
          ${uniqueSupplierLeaseIds}::uuid[],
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
          ${expiresAts}::timestamptz[],
          ${idempotencyKeys}::text[],
          ${uniqueApiKeyLeaseIds}::uuid[],
          ${itemApiKeyLeaseIds}::uuid[]
        )`;
      type BatchAdmission = {
        admitted: string[] | null;
        transactional?: string[];
        spend_limited?: string[];
      };
      const sortedKeys = [...keySet].sort();
      const lockedKeys = sortedKeys.length
        ? db`
            SELECT k.id, k.billing_account_id, k.spend_limit_atoms
            FROM unnest(${sortedKeys}::uuid[]) AS req(id)
            CROSS JOIN LATERAL (
              SELECT ak.id, ak.billing_account_id, ak.spend_limit_atoms
              FROM public.api_keys ak
              WHERE ak.id = req.id
              LIMIT 1
              FOR SHARE
            ) k
          `
        : db`SELECT NULL::uuid AS id, NULL::uuid AS billing_account_id, NULL::numeric AS spend_limit_atoms WHERE false`;
      const [row] = await db<BatchAdmission[]>`
            WITH locked_keys AS MATERIALIZED (
              ${lockedKeys}
            ), inspected AS MATERIALIZED (
              SELECT
                item.request_id,
                (
                  e.billing_account_id IS NOT NULL
                  ${
                    conversationIds.length
                      ? db`OR (item.request_id = ANY(${conversationIds}::uuid[])
                    AND EXISTS (SELECT FROM public.wallets w WHERE w.id=item.wallet_id AND w.credit_limit_atoms>0))`
                      : db``
                  }
                  OR (
                    item.key_id IS NOT NULL
                    AND item.api_key_lease_id IS NULL
                    AND (k.billing_account_id IS DISTINCT FROM item.billing_account_id OR k.spend_limit_atoms IS NOT NULL)
                  )
                ) AS needs_tx,
                (
                  e.billing_account_id IS NULL
                  AND item.key_id IS NOT NULL
                  AND item.api_key_lease_id IS NULL
                  AND k.billing_account_id = item.billing_account_id
                  AND k.spend_limit_atoms IS NOT NULL
                ) AS spend_limited
              FROM unnest(
                ${requestIds}::uuid[],
                ${apiKeyIds}::uuid[],
                ${billingAccountIds}::uuid[],
                ${walletIds}::uuid[],
                ${itemApiKeyLeaseIds}::uuid[]
              ) AS item(request_id, key_id, billing_account_id, wallet_id, api_key_lease_id)
              LEFT JOIN locked_keys k ON k.id = item.key_id AND item.api_key_lease_id IS NULL
              LEFT JOIN LATERAL (
                SELECT e0.billing_account_id
                FROM public.enterprise_accounts e0
                WHERE e0.billing_account_id = item.billing_account_id
                LIMIT 1
              ) e ON true
            ), checked AS MATERIALIZED (
              SELECT
                COALESCE(array_agg(request_id) FILTER (WHERE needs_tx), '{}'::uuid[]) AS transactional,
                COALESCE(array_agg(request_id) FILTER (WHERE spend_limited), '{}'::uuid[]) AS spend_limited
              FROM inspected
            )
            SELECT transactional, spend_limited, CASE WHEN cardinality(transactional) = 0 THEN ${insert} END AS admitted
            FROM checked
          `;
      return {
        admitted: new Set(row?.admitted ?? []),
        transactional: row?.transactional ?? [],
        spendLimited: row?.spend_limited ?? [],
      };
    };
    const seenReqIds = new Set<string>();
    const duplicateReqIndices = new Set<number>();
    const uniqueItems: FastHoldRequest[] = [];
    for (let i = 0; i < items.length; i++) {
      const x = items[i]!;
      const reqKey = x.input.request_id.toLowerCase();
      if (seenReqIds.has(reqKey) || leases.holdAccountById(x.input.request_id) !== undefined) {
        duplicateReqIndices.add(i);
      } else {
        seenReqIds.add(reqKey);
        uniqueItems.push(x);
      }
    }
    if (uniqueItems.length === 0) {
      return items.map((x) => {
        restorePendingReservation(x);
        return routeTrackedDuplicate(x.input);
      });
    }
    try {
      const result = await acquire(uniqueItems);
      admitted = new Set([...result.admitted].map((id) => id.toLowerCase()));
      for (const id of result.transactional) requiresTransactional.add(id.toLowerCase());
      for (const id of result.spendLimited) spendLimitedTransactional.add(id.toLowerCase());
      if (requiresTransactional.size > 0 && requiresTransactional.size < uniqueItems.length) {
        const eligible = uniqueItems.filter(
          ({ input }) => !requiresTransactional.has(input.request_id.toLowerCase()),
        );
        const retryResult = await acquire(eligible);
        admitted = new Set([...retryResult.admitted].map((id) => id.toLowerCase()));
        for (const id of retryResult.spendLimited) spendLimitedTransactional.add(id.toLowerCase());
        if (retryResult.transactional.length > 0) {
          for (const { input } of eligible)
            requiresTransactional.add(input.request_id.toLowerCase());
        }
      }
    } catch (err) {
      const error = postgresState(err) === "57014" ? new LedgerStatementCancelled(err) : err;
      const refusal = riskBudgetRefusal(error);
      if (refusal) fast.markRiskLimitsActive();
      if (refusal || isRetryableLedgerTransactionError(error)) {
        if (!retry && (!refusal || uniqueItems.length > 1)) {
          return items.map((item, i) => {
            if (duplicateReqIndices.has(i)) {
              restorePendingReservation(item);
              return routeTrackedDuplicate(item.input);
            }
            return contendedFastQueue.enqueue(item, admission(item.input, item));
          });
        }
        return items.map((item, i) => {
          restorePendingReservation(item);
          if (duplicateReqIndices.has(i)) return routeTrackedDuplicate(item.input);
          return refusal ?? holdTemporarilyUnavailable();
        });
      }
      for (let i = 0; i < items.length; i++) {
        const item = items[i]!;
        if (duplicateReqIndices.has(i)) restorePendingReservation(item);
        else retireLeases(item);
      }
      throw error;
    }

    const admittedWalletLeases = new Set<string>();
    const admittedSupplierLeases = new Set<string>();
    const admittedApiKeyLeases = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      if (duplicateReqIndices.has(i)) continue;
      const x = items[i]!;
      if (admitted.has(x.input.request_id.toLowerCase())) {
        admittedWalletLeases.add(x.walletLease.leaseId);
        admittedSupplierLeases.add(x.supplierLease.leaseId);
        if (x.apiKeyLease) admittedApiKeyLeases.add(x.apiKeyLease.leaseId);
      }
    }

    const out: (AcquireHoldResult | Promise<AcquireHoldResult>)[] = Array.from({
      length: items.length,
    });
    for (let i = 0; i < items.length; i++) {
      const x = items[i]!;
      if (duplicateReqIndices.has(i)) {
        restorePendingReservation(x);
        out[i] = routeTrackedDuplicate(x.input);
        continue;
      }
      const reqKey = x.input.request_id.toLowerCase();
      if (!admitted.delete(reqKey)) {
        if (requiresTransactional.has(reqKey)) {
          if (!x.attempt.usage_authorization?.conversation_v1) {
            const isSpendLimited = spendLimitedTransactional.has(reqKey);
            fast.recordAccountEligibility(
              x.input.billing_account_id,
              x.input.api_key_id ?? null,
              isSpendLimited,
              isSpendLimited,
            );
          }
          restorePendingReservation(x);
          out[i] = enqueueTransactional(x.input);
        } else {
          restorePendingReservation(x);
          const wlAdmitted = admittedWalletLeases.has(x.walletLease.leaseId);
          const slAdmitted = admittedSupplierLeases.has(x.supplierLease.leaseId);
          const klAdmitted = !x.apiKeyLease || admittedApiKeyLeases.has(x.apiKeyLease.leaseId);
          const fallback = enqueueTransactional(x.input);
          out[i] =
            !wlAdmitted || !slAdmitted || !klAdmitted
              ? trackPending(
                  fallback.then(
                    (res) => {
                      const isIdemHit =
                        (res.ok && res.replayed) ||
                        (!res.ok && res.code === "idempotency_conflict");
                      if (!isIdemHit) {
                        if (!wlAdmitted) leases.retireWalletLease(x.walletLease);
                        if (!slAdmitted) leases.retireSupplierLease(x.supplierLease);
                        if (!klAdmitted && x.apiKeyLease) leases.retireApiKeyLease(x.apiKeyLease);
                      }
                      return res;
                    },
                    (err) => {
                      if (!wlAdmitted) leases.retireWalletLease(x.walletLease);
                      if (!slAdmitted) leases.retireSupplierLease(x.supplierLease);
                      if (!klAdmitted && x.apiKeyLease) leases.retireApiKeyLease(x.apiKeyLease);
                      throw err;
                    },
                  ),
                )
              : fallback;
        }
        continue;
      }
      fast.recordAccountEligibility(
        x.input.billing_account_id,
        x.input.api_key_id ?? null,
        true,
        Boolean(x.apiKeyLease),
      );
      if (leases.holdAccountById(x.input.request_id) !== undefined) {
        restorePendingReservation(x);
        out[i] = routeTrackedDuplicate(x.input);
        continue;
      }
      leases.trackHold({
        requestId: x.input.request_id,
        walletLeaseId: x.walletLease.leaseId,
        supplierLeaseId: x.supplierLease.leaseId,
        apiKeyLeaseId: x.apiKeyLease?.leaseId ?? null,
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
        attempt: x.attempt,
      });
      out[i] = {
        ok: true,
        replayed: false,
        request_id: x.input.request_id,
        wallet_id: x.walletLease.walletId,
        held_atoms: x.customerAtoms.toString(),
        credit_atoms: "0",
        supplier_cell: x.supplierLease.cell,
        ...(x.attempt.usage_authorization?.conversation_v1 && { conversation_settlement: true }),
      };
    }
    return out;
  }

  const contendedQueue = new MicroBatchQueue(
    createTransactionalHoldBatch(db, leases, undefined, fast.enabled, settlementLanes),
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
  const retryBatches = new MicroBatchQueue(
    createTransactionalHoldBatch(
      db,
      leases,
      (input) => contendedQueue.enqueue(input, admission(input)),
      fast.enabled,
      settlementLanes,
    ),
    maxBatchSize,
    batchWindowMs,
    1,
    "adaptive",
  );
  const acquireQueues = createWalletBatches(
    createTransactionalHoldBatch(
      db,
      leases,
      (input) => retryBatches.enqueue(input, admission(input)),
      fast.enabled,
      settlementLanes,
    ),
    maxBatchSize,
    batchWindowMs,
    settlementLanes,
  );
  const fastHoldQueues = Array.from(
    { length: settlementLanes },
    () =>
      new MicroBatchQueue(
        (items: FastHoldRequest[]) => runFastHoldBatch(items),
        maxBatchSize,
        batchWindowMs,
        1,
        "adaptive",
      ),
  );

  const pendingReclaims = new Set<Promise<unknown>>();
  const inFlightFastAcquire = new Map<string, Promise<AcquireHoldResult>>();

  function trackInFlightFast(
    reqKey: string,
    promise: Promise<AcquireHoldResult>,
  ): Promise<AcquireHoldResult> {
    inFlightFastAcquire.set(reqKey, promise);
    const cleanup = () => {
      if (inFlightFastAcquire.get(reqKey) === promise) inFlightFastAcquire.delete(reqKey);
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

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
    const queue = acquireQueues.forAccount(input.billing_account_id);
    const apiKeyId = input.api_key_id ?? null;
    const closingWalletReclaim = leases.reclaimIdleWalletLease(
      input.billing_account_id,
      input.currency,
      false,
    );
    const closingKeyReclaim = apiKeyId ? leases.reclaimIdleApiKeyLease(apiKeyId, false) : null;
    const hasIdleActiveWallet = leases.hasIdleActiveWalletLease(
      input.billing_account_id,
      input.currency,
    );
    const hasIdleActiveKey = apiKeyId ? leases.hasIdleApiKeyLease(apiKeyId) : false;
    if (!closingWalletReclaim && !closingKeyReclaim && !hasIdleActiveWallet && !hasIdleActiveKey) {
      return queue.enqueue(input, admission(input));
    }
    return trackPending(
      (async () => {
        if (closingWalletReclaim || closingKeyReclaim) {
          await Promise.all([closingWalletReclaim, closingKeyReclaim]);
        }
        if (
          !leases.hasIdleActiveWalletLease(input.billing_account_id, input.currency) &&
          !(apiKeyId && leases.hasIdleApiKeyLease(apiKeyId))
        ) {
          return queue.enqueue(input, admission(input));
        }
        const strippedClamp = input.clamp_to_budget !== undefined;
        const firstInput: AcquireHoldInput = strippedClamp
          ? (() => {
              const { clamp_to_budget: _, ...rest } = input;
              return rest;
            })()
          : input;
        const first = await queue.enqueue(firstInput, admission(firstInput));
        if (!isBudgetShortfall(first)) return first;
        const reclaimedWallet = leases.reclaimIdleWalletLease(
          input.billing_account_id,
          input.currency,
          true,
        );
        const reclaimedKey = apiKeyId
          ? leases.reclaimIdleApiKeyLease(apiKeyId, true, undefined, true)
          : null;
        if (reclaimedWallet || reclaimedKey) {
          await Promise.all([reclaimedWallet, reclaimedKey]);
        }
        if (reclaimedWallet || reclaimedKey || strippedClamp) {
          return queue.enqueue(input, admission(input));
        }
        return first;
      })(),
    );
  }

  function routeTrackedDuplicate(input: AcquireHoldInput): Promise<AcquireHoldResult> {
    const existing = leases.holdById(input.request_id);
    if (existing?.materialized === false) {
      if (input.idempotency_key === null) {
        return Promise.resolve({
          ok: false,
          code: "idempotency_conflict",
          message: "Request ID is already held",
        });
      }
      return trackPending(
        (async () => {
          await fast.ensureMaterialized(input.request_id);
          return enqueueTransactional(input);
        })(),
      );
    }
    return enqueueTransactional(input);
  }

  fast.bindTransactionalFallback(enqueueTransactional);

  function admitUnmaterialized(x: FastHoldRequest): AcquireHoldResult {
    leases.trackHold({
      requestId: x.input.request_id,
      walletLeaseId: x.walletLease.leaseId,
      supplierLeaseId: x.supplierLease.leaseId,
      apiKeyLeaseId: x.apiKeyLease?.leaseId ?? null,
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
      attempt: x.attempt,
      materialized: false,
      fastState: "active",
      fastInput: x.input,
    });
    return {
      ok: true,
      replayed: false,
      request_id: x.input.request_id,
      wallet_id: x.walletLease.walletId,
      held_atoms: x.customerAtoms.toString(),
      credit_atoms: "0",
      supplier_cell: x.supplierLease.cell,
    };
  }

  async function admitAfterEligibilityCheck(reserved: FastHoldRequest): Promise<AcquireHoldResult> {
    const { input } = reserved;
    let eligible = false;
    try {
      eligible = await fast.verifyEligibility(
        input.billing_account_id,
        input.api_key_id ?? null,
        Boolean(reserved.apiKeyLease),
      );
    } catch {
      eligible = false;
    }
    if (
      input.admission?.signal.aborted ||
      (input.admission?.deadline !== undefined && performance.now() >= input.admission.deadline)
    ) {
      restorePendingReservation(reserved);
      return {
        ok: false,
        code: "ledger_busy",
        message: "Reservation queue is full or request expired",
      };
    }
    if (leases.holdAccountById(input.request_id) !== undefined) {
      restorePendingReservation(reserved);
      return routeTrackedDuplicate(input);
    }
    const nowMs = Date.now();
    if (
      eligible &&
      leases.canAcquire() &&
      !reserved.walletLease.closing &&
      !reserved.supplierLease.closing &&
      nowMs + 1000 < reserved.walletLease.expiresAtMs &&
      nowMs + 1000 < reserved.supplierLease.expiresAtMs &&
      (reserved.walletLease.earliestLotExpiresAtMs === null ||
        nowMs + 1000 < reserved.walletLease.earliestLotExpiresAtMs) &&
      (!reserved.apiKeyLease ||
        (!reserved.apiKeyLease.closing &&
          nowMs + 1000 < reserved.apiKeyLease.expiresAtMs &&
          (reserved.apiKeyLease.windowExpiresAtMs === null ||
            nowMs + 1000 < reserved.apiKeyLease.windowExpiresAtMs)))
    ) {
      return admitUnmaterialized(reserved);
    }
    return fastHoldQueues[walletLane(input.billing_account_id, settlementLanes)]!.enqueue(
      reserved,
      admission(input, reserved),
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
      const reqKey = input.request_id.toLowerCase();
      if (leases.holdAccountById(input.request_id) !== undefined) {
        return routeTrackedDuplicate(input);
      }
      const inFlight = inFlightFastAcquire.get(reqKey);
      if (inFlight) {
        return trackPending(
          inFlight
            .catch(() => undefined)
            .then(() =>
              leases.holdAccountById(input.request_id) !== undefined
                ? routeTrackedDuplicate(input)
                : enqueueTransactional(input),
            ),
        );
      }
      if (
        input.currency !== SERVICE_POINTS &&
        leases.canAcquire() &&
        input.customer_pricing_snapshot === undefined &&
        input.supplier_pricing_snapshot === undefined
      ) {
        const customerAtoms = parseAtoms(input.customer_atoms);
        const supplierAtoms = parseAtoms(input.supplier_atoms);
        if (customerAtoms !== null && supplierAtoms !== null) {
          const reserved = leases.reserveHold(
            input,
            customerAtoms,
            supplierAtoms,
            fast.isKeySpendLimited(input.billing_account_id, input.api_key_id ?? null),
          );
          if (reserved) {
            if (fast.isRequestShapeEligible(input, reserved)) {
              const cached = fast.checkCachedEligibilitySync(
                input.billing_account_id,
                input.api_key_id ?? null,
                Boolean(reserved.apiKeyLease),
              );
              if (cached === true) return Promise.resolve(admitUnmaterialized(reserved));
              if (cached === null) {
                return trackPending(
                  trackInFlightFast(reqKey, admitAfterEligibilityCheck(reserved)),
                );
              }
            }
            return trackInFlightFast(
              reqKey,
              fastHoldQueues[walletLane(input.billing_account_id, settlementLanes)]!.enqueue(
                reserved,
                admission(input, reserved),
              ),
            );
          }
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
        await acquireQueues.drain();
        await retryBatches.drain();
        await contendedQueue.drain();
        if (pendingReclaims.size === 0) break;
      }
    },
  };
}
