import {
  calculateCompiledCostAtoms,
  DomainError,
  evaluateSnapshotAtoms,
  getCompiledPricing,
  prepareFlatProviderUsage,
  type Pricing,
} from "@gateway/kernel";
import { cacheWritePartitionMatches, type Usage } from "@gateway/ai/values";
import { parseAtoms } from "./funds.ts";
import type { CommitTerminalInput } from "./types.ts";

function calculateSettlementCost(
  item: CommitTerminalInput,
  basis: CommitTerminalInput["supplier_basis"],
  pricing: Pricing,
): bigint {
  let usage: Usage;
  if (basis === "REQUEST_COMPLETION") {
    usage = { requests: "1" };
  } else if (basis === "INPUT_CHARACTERS") {
    usage = { characters: item.input_characters ?? "0", requests: "1" };
  } else {
    usage = prepareFlatProviderUsage(item.usage, pricing);
  }
  return calculateCompiledCostAtoms(usage, getCompiledPricing(pricing));
}

export function priceSettlement(item: CommitTerminalInput): {
  customerAtoms: bigint;
  supplierAtoms: bigint;
} {
  const { cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens } = item.usage;
  if (
    !cacheWritePartitionMatches(cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens)
  ) {
    throw new DomainError("usage_alias_conflict", "Provider cache write partitions disagree");
  }
  let customerAtoms: bigint;
  if (item.customer_pricing_snapshot) {
    if (
      item.customer_pricing_snapshot.side !== "CUSTOMER" ||
      item.customer_pricing_snapshot.currency !== item.billing_pricing.currency
    ) {
      throw new DomainError("pricing_error", "Customer pricing snapshot side or currency mismatch");
    }
    customerAtoms = evaluateSnapshotAtoms(
      item.customer_pricing_snapshot,
      item.usage,
      item.input_characters,
    );
  } else {
    customerAtoms = calculateSettlementCost(item, item.billing_basis, item.billing_pricing);
  }
  if (item.supplier_cost_atoms_override === undefined) {
    let supplierAtoms: bigint;
    if (item.supplier_pricing_snapshot) {
      if (
        item.supplier_pricing_snapshot.side !== "SUPPLIER" ||
        item.supplier_pricing_snapshot.currency !== item.supplier_currency
      ) {
        throw new DomainError(
          "pricing_error",
          "Supplier pricing snapshot side or currency mismatch",
        );
      }
      supplierAtoms = evaluateSnapshotAtoms(
        item.supplier_pricing_snapshot,
        item.usage,
        item.input_characters,
      );
    } else {
      supplierAtoms = calculateSettlementCost(item, item.supplier_basis, item.supplier_pricing);
    }
    return { customerAtoms, supplierAtoms };
  }

  const supplierAtoms = parseAtoms(item.supplier_cost_atoms_override);
  if (supplierAtoms === null) throw new Error("Invalid supplier_cost_atoms_override");
  return { customerAtoms, supplierAtoms };
}
