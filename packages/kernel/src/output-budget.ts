import { ModelError } from "@gateway/ai/values";
import { DomainError } from "./errors.ts";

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
      minimum_atoms?: string;
    };

type OutputBoundQuote = {
  customerAtoms: string;
  supplierAtoms: string;
};

export function minimumOutputTokens(
  requestedOutputBound: number,
  minClampedOutputTokens: number,
  requiredOutputTokens = 0,
): number {
  const baseMin = Math.min(minClampedOutputTokens, requestedOutputBound);
  return Math.max(baseMin, requiredOutputTokens);
}

export function createOutputBudgetClamper<Q extends OutputBoundQuote>(options: {
  requestedOutputBound: number;
  minClampedOutputTokens: number;
  requiredOutputTokens?: number;
  maxClampedOutputTokens?: number | undefined;
  originalSupplierAtoms: bigint;
  quoteForBound: (outputBound: number) => Q;
  onSelected?: (quote: Q) => void;
}): ((maxCustomerAtoms: bigint) => BudgetClampResult | null) | undefined {
  const {
    requestedOutputBound,
    minClampedOutputTokens,
    requiredOutputTokens = 0,
    originalSupplierAtoms,
    quoteForBound,
  } = options;
  if (minClampedOutputTokens <= 0 || requestedOutputBound <= 0) return undefined;
  const minBound = minimumOutputTokens(
    requestedOutputBound,
    minClampedOutputTokens,
    requiredOutputTokens,
  );

  const safeQuote = (
    bound: number,
  ): { customerAtoms: bigint; supplierAtoms: bigint; raw: Q } | null => {
    try {
      const raw = quoteForBound(bound);
      return {
        customerAtoms: BigInt(raw.customerAtoms),
        supplierAtoms: BigInt(raw.supplierAtoms),
        raw,
      };
    } catch (error) {
      if (error instanceof ModelError || error instanceof DomainError) return null;
      throw error;
    }
  };

  function minimumQuote() {
    if (
      minBound > requestedOutputBound ||
      (options.maxClampedOutputTokens !== undefined && minBound > options.maxClampedOutputTokens)
    )
      return {};
    const quote = safeQuote(minBound);
    return quote && quote.supplierAtoms <= originalSupplierAtoms
      ? { minimum_atoms: quote.raw.customerAtoms }
      : {};
  }

  return (maxCustomerAtoms: bigint): BudgetClampResult | null => {
    const q1 = safeQuote(1);
    if (!q1) return null;

    if (q1.customerAtoms > maxCustomerAtoms) {
      const zero = safeQuote(0);
      return {
        clamped: false,
        affordable_output_tokens: 0,
        requested_output_tokens: requestedOutputBound,
        minimum_output_tokens: minBound,
        ...minimumQuote(),
        covers_input: zero !== null && zero.customerAtoms <= maxCustomerAtoms,
      };
    }

    let low = 1;
    let high = Math.min(requestedOutputBound - 1, options.maxClampedOutputTokens ?? Infinity);
    let bestBound = 0;
    let bestQuote: { customerAtoms: bigint; supplierAtoms: bigint; raw: Q } | null = null;
    while (low <= high) {
      const mid = low + Math.floor((high - low) / 2);
      const candidate = safeQuote(mid);
      if (
        candidate &&
        candidate.customerAtoms <= maxCustomerAtoms &&
        candidate.supplierAtoms <= originalSupplierAtoms
      ) {
        bestBound = mid;
        bestQuote = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (bestBound >= minBound && bestQuote !== null) {
      options.onSelected?.(bestQuote.raw);
      return {
        clamped: true,
        output_bound: bestBound,
        customer_atoms: bestQuote.raw.customerAtoms,
        supplier_atoms: bestQuote.raw.supplierAtoms,
      };
    }
    return {
      clamped: false,
      affordable_output_tokens: bestBound,
      requested_output_tokens: requestedOutputBound,
      minimum_output_tokens: minBound,
      ...minimumQuote(),
      covers_input: true,
    };
  };
}
