import {
  type PricingSnapshot,
  calculateCompiledCostAtoms,
  DomainError,
  evaluateSnapshotAtoms,
  getCompiledPricing,
  prepareFlatProviderUsage,
  type Pricing,
} from "@gateway/kernel";
import { cacheWritePartitionMatches, type Usage } from "@gateway/ai/values";
import { parseAtoms, sha256Hex, UUID_PATTERN } from "./funds.ts";
import type { CommitTerminalInput, PriceBasis } from "./types.ts";
import { missingPartitionEvidence, usageAuthorizationViolation } from "@gateway/ai";
import type { StoredSupplierHoldEntry } from "./supplier-reservations.ts";

type FlatTerms = Pricing & { basis: PriceBasis };
export type ReservationTerms = {
  customer: FlatTerms;
  supplier: FlatTerms;
  supplier_tiers?: ReadonlyMap<string | undefined, PricingSnapshot> | undefined;
};
export type FrozenPriceDigests = {
  customer: string;
  supplier: string;
  tiers?: Record<string, string>;
};

const frozenRatesDigestCache = new WeakMap<object, Map<string, string>>();
const frozenSnapshotDigestCache = new WeakMap<object, string>();

function isDeeplyFrozen(value: unknown): boolean {
  if (value === null || typeof value !== "object") return true;
  if (!Object.isFrozen(value)) return false;
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child !== null && typeof child === "object" && !isDeeplyFrozen(child)) {
      return false;
    }
  }
  return true;
}

function snapshotDigest(snapshot: PricingSnapshot): string {
  const cached = frozenSnapshotDigestCache.get(snapshot);
  if (cached !== undefined) return cached;
  const digest = sha256Hex(snapshot);
  if (isDeeplyFrozen(snapshot)) {
    frozenSnapshotDigestCache.set(snapshot, digest);
  }
  return digest;
}

export function priceDigest(
  pricing: Pricing,
  basis: PriceBasis,
  snapshot?: PricingSnapshot,
): string {
  if (snapshot) return snapshotDigest(snapshot);
  const rates = pricing.rates;
  const key = `${pricing.currency}\0${basis}`;
  let byKey = frozenRatesDigestCache.get(rates);
  if (byKey) {
    const cached = byKey.get(key);
    if (cached !== undefined) return cached;
  }
  const digest = sha256Hex({ currency: pricing.currency, basis, rates });
  if (isDeeplyFrozen(rates)) {
    if (!byKey) {
      byKey = new Map<string, string>();
      frozenRatesDigestCache.set(rates, byKey);
    }
    byKey.set(key, digest);
  }
  return digest;
}

export function freezePriceDigests(
  terms: ReservationTerms,
  customer?: PricingSnapshot,
  supplier?: PricingSnapshot,
): FrozenPriceDigests {
  return {
    customer: priceDigest(terms.customer, terms.customer.basis, customer),
    supplier: priceDigest(terms.supplier, terms.supplier.basis, supplier),
    ...(terms.supplier_tiers && {
      tiers: Object.fromEntries(
        [...terms.supplier_tiers].map(([tier, snapshot]) => [tier ?? "", snapshotDigest(snapshot)]),
      ),
    }),
  };
}

export function samePriceVersion(a: string | undefined, b: string | undefined): boolean {
  return (
    typeof a === "string" &&
    typeof b === "string" &&
    (a === b ||
      (UUID_PATTERN.test(a) && UUID_PATTERN.test(b) && a.toLowerCase() === b.toLowerCase()))
  );
}

function matchesFrozenPrices(item: CommitTerminalInput, attempt: StoredSupplierHoldEntry): boolean {
  const digests = attempt.price_digests;
  const suppliedCustomer = item.customer_pricing_snapshot;
  const suppliedSupplier = item.supplier_pricing_snapshot;
  if (
    (suppliedCustomer && !samePriceVersion(suppliedCustomer.rate_card_id, item.billing_price_id)) ||
    (suppliedSupplier && !samePriceVersion(suppliedSupplier.rate_card_id, item.cost_version_id))
  )
    return false;
  const tier = item.diagnostics?.details.upstream_service_tier;
  const tiers = digests?.tiers;
  const selected =
    tier && tiers ? (Object.hasOwn(tiers, tier) ? tiers[tier] : tiers[""]) : undefined;
  if (
    !selected &&
    attempt.cost_version_id &&
    !samePriceVersion(item.cost_version_id, attempt.cost_version_id)
  )
    return false;
  if (!digests) {
    const customer = attempt.customer_pricing_snapshot;
    const supplier = attempt.supplier_pricing_snapshot;
    return (
      (!customer ||
        Boolean(
          suppliedCustomer && snapshotDigest(customer) === snapshotDigest(suppliedCustomer),
        )) &&
      (!supplier ||
        Boolean(suppliedSupplier && snapshotDigest(supplier) === snapshotDigest(suppliedSupplier)))
    );
  }
  return (
    digests.customer === priceDigest(item.billing_pricing, item.billing_basis, suppliedCustomer) &&
    (selected ?? digests.supplier) ===
      priceDigest(item.supplier_pricing, item.supplier_basis ?? "PROVIDER_USAGE", suppliedSupplier)
  );
}

export function matchesSettlementAuthorization(
  item: CommitTerminalInput,
  attempt: StoredSupplierHoldEntry,
  billingAccountId: string,
  apiKeyId: string | null,
): boolean {
  const customer = attempt.customer_pricing_snapshot;
  if (
    (item.billing_account_id !== undefined && item.billing_account_id !== billingAccountId) ||
    (item.api_key_id !== undefined && item.api_key_id !== null && item.api_key_id !== apiKeyId) ||
    (attempt.customer_price_version_id &&
      !samePriceVersion(item.billing_price_id, attempt.customer_price_version_id)) ||
    item.supplier_cost_atoms_override !== undefined ||
    !matchesFrozenPrices(item, attempt)
  )
    return false;
  const authorization = attempt.usage_authorization;
  if (authorization?.cache_evidence === "required" && missingPartitionEvidence(item.usage).length)
    return false;
  if (
    !authorization ||
    ((customer?.basis ?? item.billing_basis) !== "PROVIDER_USAGE" &&
      (item.supplier_pricing_snapshot?.basis ?? item.supplier_basis ?? "PROVIDER_USAGE") !==
        "PROVIDER_USAGE")
  )
    return true;
  try {
    return !usageAuthorizationViolation(item.usage, authorization);
  } catch {
    return false;
  }
}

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
    !cacheWritePartitionMatches(
      cache_write_tokens,
      cache_write_5m_tokens,
      cache_write_1h_tokens,
      item.usage.cache_write_12h_tokens,
    )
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
