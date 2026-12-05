import type { KeySpendRow } from "./key-spend.ts";
import {
  lotEligible,
  MAX_ATOMS,
  parseAtoms,
  type LotRow,
  type WalletRow,
  type walletAdmissionError,
} from "./funds.ts";

export type BudgetClampResult =
  | {
      clamped: true;
      output_bound: number;
      customer_atoms: string;
      supplier_atoms: string;
    }
  | {
      clamped: false;
      affordable_output_tokens: number;
      requested_output_tokens: number;
      minimum_output_tokens: number;
      covers_input: boolean;
    };

type CustomerSpendCapacity = {
  eligibleLotsAtoms: bigint;
  creditHeadroom: bigint;
  walletCapacity: bigint;
  keyHeadroom: bigint | null;
  maxCustomerAtoms: bigint;
};

const walletReservationOverflow = {
  code: "invalid_amount",
  message: "Wallet funding after reservation exceeds NUMERIC(38,0)",
} as const;

function creditCapacity(wallet: WalletRow, eligibleFunds: bigint, ownedCredit = 0n): bigint {
  if (
    eligibleFunds <= 0n ||
    wallet.debt_atoms !== 0n ||
    wallet.credit_reserved_atoms !== ownedCredit
  ) {
    return 0n;
  }
  const remainder = wallet.credit_limit_atoms - wallet.credit_reserved_atoms;
  return remainder > 0n ? remainder : 0n;
}

function creditReservationMessage(
  wallet: WalletRow,
  additionalCredit: bigint,
  fundedAtoms: bigint,
  limitMessage: string,
  ownedCredit = 0n,
): string | null {
  if (additionalCredit === 0n) return null;
  if (fundedAtoms === 0n && wallet.credit_limit_atoms > 0n) {
    return "Insufficient eligible balance for this model; credit limit requires positive eligible balance";
  }
  return additionalCredit <= creditCapacity(wallet, fundedAtoms, ownedCredit) ? null : limitMessage;
}

function walletReservationFits(wallet: WalletRow, funded: bigint, credit: bigint): boolean {
  return (
    wallet.available_atoms - funded <= MAX_ATOMS &&
    wallet.reserved_atoms + funded <= MAX_ATOMS &&
    wallet.credit_reserved_atoms + credit <= MAX_ATOMS
  );
}

function tracksKeySpend(key: KeySpendRow | null, ownedReservation: bigint): key is KeySpendRow {
  return key !== null && (key.spend_limit_atoms !== null || ownedReservation > 0n);
}

function hasAvailableEnterpriseFunds(lots: readonly LotRow[]): boolean {
  return lots.some((lot) => lot.available_atoms > 0n);
}

function planLotAllocation(
  lots: readonly LotRow[],
  model: string,
  operation: string,
  requiredAtoms: bigint,
): { plan: { lot: LotRow; take: bigint }[]; creditPart: bigint; fundedPart: bigint } {
  let remaining = requiredAtoms;
  const plan: { lot: LotRow; take: bigint }[] = [];
  for (const lot of lots) {
    if (remaining === 0n) break;
    if (!lotEligible(lot, model, operation)) continue;
    const take = remaining < lot.available_atoms ? remaining : lot.available_atoms;
    if (take <= 0n) continue;
    remaining -= take;
    plan.push({ lot, take });
  }
  return { plan, creditPart: remaining, fundedPart: requiredAtoms - remaining };
}

export function computeCustomerSpendCapacity(options: {
  wallet: WalletRow;
  lots: readonly LotRow[];
  model: string;
  operation: string;
  enterprise: boolean;
  existingHeldAtoms?: bigint;
  existingCreditAtoms?: bigint;
  keySpendRow?: KeySpendRow | null;
  existingKeyReservedAtoms?: bigint;
  switchingModel?: boolean;
}): CustomerSpendCapacity {
  const {
    wallet,
    lots,
    model,
    operation,
    enterprise,
    existingHeldAtoms = 0n,
    existingCreditAtoms = 0n,
    keySpendRow = null,
    existingKeyReservedAtoms = 0n,
    switchingModel = false,
  } = options;
  let eligibleLotsAtoms = 0n;
  for (const lot of lots) {
    if (!lotEligible(lot, model, operation)) continue;
    eligibleLotsAtoms += lot.available_atoms;
  }
  const baseHeld = switchingModel ? 0n : existingHeldAtoms;
  const ownedCredit = switchingModel ? 0n : existingCreditAtoms;
  const fundedHeadroom = MAX_ATOMS - wallet.reserved_atoms;
  const fundedCapacity = eligibleLotsAtoms < fundedHeadroom ? eligibleLotsAtoms : fundedHeadroom;
  const creditHeadroom =
    enterprise || fundedCapacity < eligibleLotsAtoms
      ? 0n
      : creditCapacity(wallet, eligibleLotsAtoms + baseHeld - ownedCredit, ownedCredit);
  const walletCapacity = baseHeld + fundedCapacity + creditHeadroom;
  let keyHeadroom: bigint | null = null;
  if (tracksKeySpend(keySpendRow, existingKeyReservedAtoms)) {
    const reserved = keySpendRow.reserved_atoms - (switchingModel ? existingKeyReservedAtoms : 0n);
    const storageHeadroom = MAX_ATOMS - reserved;
    const limitHeadroom =
      keySpendRow.spend_limit_atoms === null
        ? storageHeadroom
        : keySpendRow.spend_limit_atoms - keySpendRow.current.spent_atoms - reserved;
    const additional = limitHeadroom < storageHeadroom ? limitHeadroom : storageHeadroom;
    keyHeadroom = baseHeld + (additional > 0n ? additional : 0n);
  }
  const maxCustomerAtoms =
    keyHeadroom !== null && keyHeadroom < walletCapacity ? keyHeadroom : walletCapacity;
  return { eligibleLotsAtoms, creditHeadroom, walletCapacity, keyHeadroom, maxCustomerAtoms };
}

function formatBudgetRejectionMessage(
  baseMessage: string,
  detail: Extract<BudgetClampResult, { clamped: false }>,
): string {
  if (!detail.covers_input) {
    return `${baseMessage}: current balance cannot cover the request before output`;
  }
  return `${baseMessage}: requested up to ${detail.requested_output_tokens} output tokens, current balance can afford at most ${detail.affordable_output_tokens} output tokens (minimum required: ${detail.minimum_output_tokens})`;
}

function resolveClampedBudget(options: {
  clamp: ((maxCustomerAtoms: bigint) => BudgetClampResult | null) | undefined;
  maxCustomerAtoms: bigint;
  originalCustomerAtoms: bigint;
  originalSupplierAtoms: bigint;
}):
  | {
      ok: true;
      outputBound: number;
      customerAtoms: bigint;
      supplierAtoms: bigint;
    }
  | {
      ok: false;
      rejectionDetail?: Extract<BudgetClampResult, { clamped: false }>;
    } {
  const { clamp, maxCustomerAtoms, originalCustomerAtoms, originalSupplierAtoms } = options;
  if (!clamp) return { ok: false };
  const result = clamp(maxCustomerAtoms);
  if (!result) return { ok: false };
  if (!result.clamped) return { ok: false, rejectionDetail: result };
  const clampedCust = parseAtoms(result.customer_atoms);
  const clampedSup = parseAtoms(result.supplier_atoms);
  if (
    !Number.isSafeInteger(result.output_bound) ||
    result.output_bound <= 0 ||
    clampedCust === null ||
    clampedSup === null ||
    clampedCust > maxCustomerAtoms ||
    clampedCust > originalCustomerAtoms ||
    clampedSup > originalSupplierAtoms
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    outputBound: result.output_bound,
    customerAtoms: clampedCust,
    supplierAtoms: clampedSup,
  };
}

export function allocateOrClampCustomerHold(options: {
  wallet: WalletRow;
  lots: readonly LotRow[];
  model: string;
  operation: string;
  enterprise: boolean;
  keySpendRow: KeySpendRow | null;
  customerAtoms: bigint;
  supplierAtoms: bigint;
  clamp: ((maxCustomerAtoms: bigint) => BudgetClampResult | null) | undefined;
}):
  | {
      ok: true;
      plan: { lot: LotRow; take: bigint }[];
      creditPart: bigint;
      fundedPart: bigint;
      customerAtoms: bigint;
      supplierAtoms: bigint;
      effectiveOutputBound?: number;
    }
  | {
      ok: false;
      code:
        | "member_allocation_insufficient"
        | "insufficient_balance"
        | "key_spend_limit_exceeded"
        | "invalid_amount";
      message: string;
    } {
  const {
    wallet,
    lots,
    model,
    operation,
    enterprise,
    keySpendRow,
    customerAtoms,
    supplierAtoms,
    clamp,
  } = options;
  const check = (
    custAtoms: bigint,
    alloc: { creditPart: bigint; fundedPart: bigint },
  ): {
    code:
      | "member_allocation_insufficient"
      | "insufficient_balance"
      | "key_spend_limit_exceeded"
      | "invalid_amount";
    message: string;
  } | null => {
    if (enterprise && (alloc.creditPart > 0n || !hasAvailableEnterpriseFunds(lots))) {
      return {
        code: "member_allocation_insufficient",
        message: "Insufficient allocated enterprise balance",
      };
    }
    const creditError = creditReservationMessage(
      wallet,
      alloc.creditPart,
      alloc.fundedPart,
      "Insufficient wallet balance and credit limit",
    );
    if (creditError) return { code: "insufficient_balance", message: creditError };
    if (!walletReservationFits(wallet, alloc.fundedPart, alloc.creditPart))
      return walletReservationOverflow;
    if (
      keySpendRow &&
      keySpendRow.spend_limit_atoms !== null &&
      keySpendRow.current.spent_atoms + keySpendRow.reserved_atoms + custAtoms >
        keySpendRow.spend_limit_atoms
    ) {
      return {
        code: "key_spend_limit_exceeded",
        message: "API key spend limit exceeded",
      };
    }
    return null;
  };

  const initial = planLotAllocation(lots, model, operation, customerAtoms);
  const failure = check(customerAtoms, initial);
  if (!failure) {
    return { ok: true, ...initial, customerAtoms, supplierAtoms };
  }
  if (failure.code === "invalid_amount") {
    return { ok: false, ...failure };
  }
  const capacity = computeCustomerSpendCapacity({
    wallet,
    lots,
    model,
    operation,
    enterprise,
    keySpendRow,
  });
  const clamped = resolveClampedBudget({
    clamp,
    maxCustomerAtoms: capacity.maxCustomerAtoms,
    originalCustomerAtoms: customerAtoms,
    originalSupplierAtoms: supplierAtoms,
  });
  if (clamped.ok) {
    const nextAlloc = planLotAllocation(lots, model, operation, clamped.customerAtoms);
    const nextFailure = check(clamped.customerAtoms, nextAlloc);
    if (!nextFailure) {
      return {
        ok: true,
        ...nextAlloc,
        customerAtoms: clamped.customerAtoms,
        supplierAtoms: clamped.supplierAtoms,
        effectiveOutputBound: clamped.outputBound,
      };
    }
    return { ok: false, ...nextFailure };
  }
  const keyTighter =
    clamped.rejectionDetail !== undefined &&
    capacity.keyHeadroom !== null &&
    capacity.keyHeadroom < capacity.walletCapacity;
  const finalCode = keyTighter ? "key_spend_limit_exceeded" : failure.code;
  const finalBaseMessage = keyTighter ? "API key spend limit exceeded" : failure.message;
  return {
    ok: false,
    code: finalCode,
    message: clamped.rejectionDetail
      ? formatBudgetRejectionMessage(finalBaseMessage, clamped.rejectionDetail)
      : finalBaseMessage,
  };
}

export function allocateOrClampSwitchCustomerHold(options: {
  wallet: WalletRow;
  admissionError?: ReturnType<typeof walletAdmissionError>;
  lots: readonly LotRow[];
  model: string;
  operation: string;
  enterprise: boolean;
  keySpendRow: KeySpendRow | null;
  switchingModel: boolean;
  heldAtoms: bigint;
  creditAtoms: bigint;
  keyReservedAtoms: bigint;
  nextHeldAtoms: bigint;
  nextSupplierAtoms: bigint;
  clamp: ((maxCustomerAtoms: bigint) => BudgetClampResult | null) | undefined;
}):
  | {
      ok: true;
      addPlan: { lot: LotRow; take: bigint }[];
      addCredit: bigint;
      addFunded: bigint;
      nextHeldAtoms: bigint;
      keyReservationDelta: bigint;
      nextSupplierAtoms: bigint;
      effectiveOutputBound?: number;
    }
  | {
      ok: false;
      code:
        | "key_spend_limit_exceeded"
        | "member_allocation_insufficient"
        | "insufficient_balance"
        | "wallet_frozen"
        | "invalid_amount";
      message: string;
    } {
  const {
    wallet,
    admissionError,
    lots,
    model,
    operation,
    enterprise,
    keySpendRow,
    switchingModel,
    heldAtoms,
    creditAtoms,
    keyReservedAtoms,
    nextHeldAtoms,
    nextSupplierAtoms,
    clamp,
  } = options;
  if (switchingModel && admissionError) return { ok: false, ...admissionError };
  const trackedKey = tracksKeySpend(keySpendRow, keyReservedAtoms) ? keySpendRow : null;
  const evaluate = (targetCustomerAtoms: bigint) => {
    const effectiveHeld = switchingModel
      ? targetCustomerAtoms
      : targetCustomerAtoms > heldAtoms
        ? targetCustomerAtoms
        : heldAtoms;
    const delta = effectiveHeld - (switchingModel ? 0n : heldAtoms);
    if (admissionError && delta > 0n) return { ok: false as const, ...admissionError };
    const keyReservationDelta = trackedKey
      ? switchingModel
        ? effectiveHeld - keyReservedAtoms
        : delta
      : 0n;
    if (
      trackedKey &&
      trackedKey.spend_limit_atoms !== null &&
      trackedKey.current.spent_atoms + trackedKey.reserved_atoms + keyReservationDelta >
        trackedKey.spend_limit_atoms &&
      (switchingModel || keyReservationDelta > 0n)
    ) {
      return {
        ok: false as const,
        code: "key_spend_limit_exceeded" as const,
        message: "API key spend limit exceeded on fallback route top-up",
      };
    }
    if (trackedKey && trackedKey.reserved_atoms + keyReservationDelta > MAX_ATOMS) {
      return {
        ok: false as const,
        code: "invalid_amount" as const,
        message: "API key reservation exceeds NUMERIC(38,0)",
      };
    }
    const alloc = planLotAllocation(lots, model, operation, delta);
    if (
      enterprise &&
      (alloc.creditPart > 0n || (switchingModel && !hasAvailableEnterpriseFunds(lots)))
    ) {
      return {
        ok: false as const,
        code: "member_allocation_insufficient" as const,
        message: "Insufficient allocation for fallback route top-up",
      };
    }
    const priorFunded = switchingModel ? 0n : heldAtoms - creditAtoms;
    const priorCredit = switchingModel ? 0n : creditAtoms;
    const creditError = creditReservationMessage(
      wallet,
      alloc.creditPart,
      priorFunded + alloc.fundedPart,
      "Insufficient balance for fallback route top-up",
      priorCredit,
    );
    if (creditError)
      return { ok: false as const, code: "insufficient_balance" as const, message: creditError };
    if (!walletReservationFits(wallet, alloc.fundedPart, alloc.creditPart))
      return { ok: false as const, ...walletReservationOverflow };
    return {
      ok: true as const,
      addPlan: alloc.plan,
      addCredit: alloc.creditPart,
      addFunded: alloc.fundedPart,
      nextHeldAtoms: effectiveHeld,
      keyReservationDelta,
    };
  };

  const initial = evaluate(nextHeldAtoms);
  if (initial.ok) {
    return { ...initial, nextSupplierAtoms };
  }
  const capacity = admissionError
    ? null
    : computeCustomerSpendCapacity({
        wallet,
        lots,
        model,
        operation,
        enterprise,
        existingHeldAtoms: heldAtoms,
        existingCreditAtoms: creditAtoms,
        keySpendRow,
        existingKeyReservedAtoms: keyReservedAtoms,
        switchingModel,
      });
  const clamped = resolveClampedBudget({
    clamp,
    maxCustomerAtoms: capacity?.maxCustomerAtoms ?? heldAtoms,
    originalCustomerAtoms: nextHeldAtoms,
    originalSupplierAtoms: nextSupplierAtoms,
  });
  if (clamped.ok) {
    const retry = evaluate(clamped.customerAtoms);
    if (retry.ok) {
      return {
        ...retry,
        nextSupplierAtoms: clamped.supplierAtoms,
        effectiveOutputBound: clamped.outputBound,
      };
    }
    return retry;
  }
  if (!capacity || initial.code === "invalid_amount") return initial;
  const walletTighter =
    clamped.rejectionDetail !== undefined &&
    capacity.keyHeadroom !== null &&
    capacity.walletCapacity < capacity.keyHeadroom;
  const finalCode = walletTighter
    ? enterprise
      ? "member_allocation_insufficient"
      : "insufficient_balance"
    : initial.code;
  const finalBaseMessage = walletTighter
    ? enterprise
      ? "Insufficient allocation for fallback route top-up"
      : "Insufficient balance for fallback route top-up"
    : initial.message;
  return {
    ok: false,
    code: finalCode,
    message: clamped.rejectionDetail
      ? formatBudgetRejectionMessage(finalBaseMessage, clamped.rejectionDetail)
      : finalBaseMessage,
  };
}
