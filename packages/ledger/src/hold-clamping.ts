import type { KeySpendRow } from "./key-spend.ts";
import {
  canReserveWalletCredit,
  lotEligible,
  MAX_ATOMS,
  parseAtoms,
  type LotRow,
  type WalletRow,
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

export type CustomerSpendCapacity = {
  eligibleLotsAtoms: bigint;
  creditHeadroom: bigint;
  walletCapacity: bigint;
  keyHeadroom: bigint | null;
  maxCustomerAtoms: bigint;
};

export function planLotAllocation(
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
  let creditHeadroom = 0n;
  if (
    !enterprise &&
    wallet.credit_reserved_atoms === existingCreditAtoms &&
    wallet.credit_limit_atoms > wallet.debt_atoms + wallet.credit_reserved_atoms
  ) {
    creditHeadroom = wallet.credit_limit_atoms - wallet.debt_atoms - wallet.credit_reserved_atoms;
  }
  const baseHeld = switchingModel ? 0n : existingHeldAtoms;
  const walletCapacity = baseHeld + eligibleLotsAtoms + creditHeadroom;
  let keyHeadroom: bigint | null = null;
  if (keySpendRow && keySpendRow.spend_limit_atoms !== null) {
    if (switchingModel) {
      const raw =
        keySpendRow.spend_limit_atoms -
        keySpendRow.current.spent_atoms -
        keySpendRow.reserved_atoms +
        existingKeyReservedAtoms;
      keyHeadroom = raw > 0n ? raw : 0n;
    } else {
      const additional =
        keySpendRow.spend_limit_atoms -
        keySpendRow.current.spent_atoms -
        keySpendRow.reserved_atoms;
      keyHeadroom = baseHeld + (additional > 0n ? additional : 0n);
    }
  }
  const maxCustomerAtoms =
    keyHeadroom !== null && keyHeadroom < walletCapacity ? keyHeadroom : walletCapacity;
  return { eligibleLotsAtoms, creditHeadroom, walletCapacity, keyHeadroom, maxCustomerAtoms };
}

export function formatBudgetRejectionMessage(
  baseMessage: string,
  detail: Extract<BudgetClampResult, { clamped: false }>,
): string {
  if (!detail.covers_input) {
    return `${baseMessage}: current balance cannot cover the request before output`;
  }
  return `${baseMessage}: requested up to ${detail.requested_output_tokens} output tokens, current balance can afford at most ${detail.affordable_output_tokens} output tokens (minimum required: ${detail.minimum_output_tokens})`;
}

export function resolveClampedBudget(options: {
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
    if (enterprise && (alloc.creditPart > 0n || !lots.some((lot) => lot.available_atoms > 0n))) {
      return {
        code: "member_allocation_insufficient",
        message: "Insufficient allocated enterprise balance",
      };
    }
    if (!canReserveWalletCredit(wallet, alloc.creditPart)) {
      return {
        code: "insufficient_balance",
        message: "Insufficient wallet balance and credit limit",
      };
    }
    if (
      wallet.reserved_atoms + alloc.fundedPart > MAX_ATOMS ||
      wallet.credit_reserved_atoms + alloc.creditPart > MAX_ATOMS
    ) {
      return {
        code: "invalid_amount",
        message: "Wallet reservation exceeds NUMERIC(38,0)",
      };
    }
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
      code: "key_spend_limit_exceeded" | "member_allocation_insufficient" | "insufficient_balance";
      message: string;
    } {
  const {
    wallet,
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
  const evaluate = (targetCustomerAtoms: bigint) => {
    const effectiveHeld = switchingModel
      ? targetCustomerAtoms
      : targetCustomerAtoms > heldAtoms
        ? targetCustomerAtoms
        : heldAtoms;
    const delta = switchingModel
      ? effectiveHeld
      : effectiveHeld > heldAtoms
        ? effectiveHeld - heldAtoms
        : 0n;
    const keyReservationDelta = switchingModel ? effectiveHeld - keyReservedAtoms : delta;
    const alloc = planLotAllocation(lots, model, operation, delta);
    if (
      keySpendRow &&
      keySpendRow.spend_limit_atoms !== null &&
      keySpendRow.current.spent_atoms + keySpendRow.reserved_atoms + keyReservationDelta >
        keySpendRow.spend_limit_atoms &&
      (switchingModel || keyReservationDelta > 0n)
    ) {
      return {
        ok: false as const,
        code: "key_spend_limit_exceeded" as const,
        message: "API key spend limit exceeded on fallback route top-up",
      };
    }
    if (enterprise && alloc.creditPart > 0n) {
      return {
        ok: false as const,
        code: "member_allocation_insufficient" as const,
        message: "Insufficient allocation for fallback route top-up",
      };
    }
    if (!canReserveWalletCredit(wallet, alloc.creditPart, creditAtoms)) {
      return {
        ok: false as const,
        code: "insufficient_balance" as const,
        message: "Insufficient balance for fallback route top-up",
      };
    }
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
  const capacity = computeCustomerSpendCapacity({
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
    maxCustomerAtoms: capacity.maxCustomerAtoms,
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
