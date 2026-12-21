import type { SQL } from "bun";
import { createDeliveryConfirmation } from "./conversation-delivery.ts";
import { createDrizzle } from "./schema.ts";
import { createLeaseManager, type LeaseManager, type LeaseOptions } from "./lease-manager.ts";
import {
  createLeasedFastController,
  type LedgerReservationMode,
  type OutboxCoalescingMode,
} from "./leased-fast.ts";
import { createHoldAcquirer } from "./hold-acquisition.ts";
import { createSettlementQueue } from "./settlement-dispatch.ts";
import { createWalletTransfers } from "./wallet-transfers.ts";
import { createWalletOperations } from "./wallet-operations.ts";
import { createSupplierFunds } from "./supplier-funds.ts";
import { createHoldTransitions } from "./hold-transitions.ts";
import { createReconciliation } from "./reconciliation.ts";
import { createEvidenceReconciliation } from "./reconciliation-evidence.ts";
import { createOutbox } from "./outbox.ts";
import { auditConservation } from "./conservation.ts";
import { createEnterpriseAllocationOperations } from "./enterprise-allocations.ts";
import { resolveSettlementLanes } from "./funds.ts";

export type LedgerOptions = LeaseOptions & {
  batchWindowMs?: number;
  maxBatchSize?: number;
  maxBatchConcurrency?: number;
  reservationMode?: LedgerReservationMode;
  leasedFastMinHeadroomMultiplier?: number;
  outboxCoalescingMode?: OutboxCoalescingMode;
  compactSettlementEvidence?: boolean;
  riskLimitsCacheMs?: number;
};

export function createLedgerEngine(db: SQL, options: LedgerOptions = {}) {
  const orm = createDrizzle(db);
  const batchWindowMs = options.batchWindowMs ?? 2;
  const maxBatchSize = options.maxBatchSize ?? 128;
  const reservationMode = options.reservationMode ?? "strict";
  const settlementLanes = resolveSettlementLanes(reservationMode, options.settlementLanes);
  const leasedFastMinHeadroomMultiplier = options.leasedFastMinHeadroomMultiplier ?? 10;
  if (
    !Number.isSafeInteger(leasedFastMinHeadroomMultiplier) ||
    leasedFastMinHeadroomMultiplier < 1 ||
    leasedFastMinHeadroomMultiplier > 1000
  ) {
    throw new RangeError("leasedFastMinHeadroomMultiplier must be an integer between 1 and 1000");
  }
  const outboxCoalescingMode = options.outboxCoalescingMode ?? "per_event";
  const compactSettlementEvidence = options.compactSettlementEvidence ?? false;
  const riskLimitsCacheMs = options.riskLimitsCacheMs ?? 500;
  if (!Number.isFinite(riskLimitsCacheMs) || riskLimitsCacheMs < 0) {
    throw new RangeError("riskLimitsCacheMs must be >= 0");
  }

  const leases = createLeaseManager(db, { ...options, settlementLanes }, maxBatchSize);
  const fast = createLeasedFastController(db, leases, {
    reservationMode,
    minHeadroomMultiplier: leasedFastMinHeadroomMultiplier,
    riskLimitsCacheMs,
  });
  const invalidateWallet: LeaseManager["invalidateWallet"] = (billingAccountId, currency) => {
    leases.invalidateWallet(billingAccountId, currency);
    fast.invalidateAccount(billingAccountId);
  };
  const acquisition = createHoldAcquirer(
    db,
    leases,
    fast,
    batchWindowMs,
    maxBatchSize,
    options.maxBatchConcurrency ?? 4,
    settlementLanes,
  );
  const settlement = createSettlementQueue(
    db,
    leases,
    fast,
    batchWindowMs,
    maxBatchSize,
    {
      coalesceOutbox: outboxCoalescingMode === "batch",
      compactSettlementEvidence,
    },
    settlementLanes,
  );
  const holds = createHoldTransitions(
    db,
    leases,
    fast,
    batchWindowMs,
    maxBatchSize,
    options.maxBatchConcurrency ?? 4,
    compactSettlementEvidence,
  );

  return {
    acquireHold: acquisition.acquireHold,
    findIdempotentHold: acquisition.findIdempotentHold,
    commitTerminal: settlement.commitTerminal,
    switchSupplierAttempt: holds.switchSupplierAttempt,
    releaseHold: holds.releaseHold,
    markUnknown: holds.markUnknown,
    ...createDeliveryConfirmation(db),
    rememberProviderRequestId: holds.rememberProviderRequestId,
    sweepTimedOutHolds: holds.sweepTimedOutHolds,
    ...createWalletTransfers(db, invalidateWallet),
    ...createWalletOperations(db, orm, invalidateWallet),
    ...createEnterpriseAllocationOperations(db, fast.invalidateAccount),
    ...createSupplierFunds(db),
    ...createReconciliation(db, leases.notifyDetachedLocal),
    ...createEvidenceReconciliation(db, leases.notifyDetachedLocal),
    ...createOutbox(orm),
    refreshRiskLimits: fast.refreshRiskLimits,
    invalidateFastCaches() {
      fast.invalidateAll();
      leases.invalidateAllApiKeys();
    },
    invalidateApiKey(apiKeyId: string, billingAccountId?: string) {
      leases.invalidateApiKey(apiKeyId);
      if (billingAccountId) fast.invalidateAccount(billingAccountId);
      else fast.invalidateAll();
    },
    sweepExpiredLeases: leases.sweepExpiredLeases,
    releaseIdleLeases: leases.releaseIdleLeases,
    auditConservation: () => auditConservation(db),
    async drain(): Promise<void> {
      leases.stopAcquiring();
      await acquisition.drain();
      await holds.drain();
      await settlement.drain();
      await fast.drain();
      await leases.releaseIdleLeases();
    },
  };
}
