import type { SQL } from "bun";
import { resolveSnapshotCliffTier, type Pricing, type PricingSnapshot } from "@gateway/kernel";
import { sql } from "drizzle-orm";
import { billingCharges } from "./schema.ts";
import {
  writeInferenceAttempts,
  type InferenceAttemptWrite,
} from "./inference-attempt-diagnostics.ts";
import type {
  ChargeSettlementBasis,
  CommitTerminalInput,
  EstimatedTokenDimension,
  SettlementBasis,
} from "./types.ts";

function ratesEstimatedDimension(
  dimension: EstimatedTokenDimension,
  pricing: Pricing,
  snapshot: PricingSnapshot | undefined,
  usage: CommitTerminalInput["usage"],
): boolean {
  if (!snapshot) return BigInt(pricing.rates[dimension]?.numerator ?? "0") > 0n;
  const card = snapshot.effective_card;
  if (card.cliff?.driver.includes(dimension)) return true;
  const tierIndex = card.cliff ? resolveSnapshotCliffTier(snapshot, usage) : null;
  const tierRate = tierIndex === null ? undefined : card.cliff?.tiers[tierIndex]?.rates[dimension];
  if (tierRate !== undefined) return BigInt(tierRate.numerator) > 0n;
  const bands = card.progressive?.[dimension];
  return bands
    ? bands.some(({ rate }) => BigInt(rate.numerator) > 0n)
    : BigInt(card.rates[dimension]?.numerator ?? "0") > 0n;
}

export function chargeSettlementBasis(
  item: CommitTerminalInput,
  reconciliation?: "receipt" | "manual",
): ChargeSettlementBasis {
  if (reconciliation) {
    return { customer: reconciliation, supplier: reconciliation, estimated_dimensions: [] };
  }
  const diagnostic = item.diagnostics;
  const usageEvidence =
    diagnostic?.attempt_id === item.selected_attempt_id && diagnostic.request_id === item.request_id
      ? diagnostic.details.billing_usage
      : undefined;
  const source = usageEvidence?.status === "complete" ? usageEvidence.source : undefined;
  const dimensions = source === "estimated" ? (usageEvidence?.estimated_dimensions ?? null) : [];
  const classify = (
    basis: CommitTerminalInput["supplier_basis"],
    pricing: Pricing,
    snapshot: PricingSnapshot | undefined,
  ): SettlementBasis => {
    switch (snapshot?.basis ?? basis ?? "PROVIDER_USAGE") {
      case "REQUEST_COMPLETION":
        return "request_completion";
      case "INPUT_CHARACTERS":
        return "input_characters";
    }
    if (source !== "estimated") return source ?? "unrecorded";
    if (dimensions === null) return "unrecorded";
    return dimensions.some((dimension) =>
      ratesEstimatedDimension(dimension, pricing, snapshot, item.usage),
    )
      ? "estimated"
      : usageEvidence?.partial_observation
        ? "observed_partial"
        : "observed";
  };
  return {
    customer: classify(item.billing_basis, item.billing_pricing, item.customer_pricing_snapshot),
    supplier: classify(item.supplier_basis, item.supplier_pricing, item.supplier_pricing_snapshot),
    estimated_dimensions: dimensions,
  };
}

export type ChargeBasisRow = ChargeSettlementBasis & { charge_id: string };

export function isDefaultObservedBasis(basis: ChargeSettlementBasis): boolean {
  return (
    basis.customer === "observed" &&
    basis.supplier === "observed" &&
    basis.estimated_dimensions !== null &&
    basis.estimated_dimensions.length === 0
  );
}

export function shouldPersistCompactDiagnostic(diagnostic: InferenceAttemptWrite): boolean {
  const d = diagnostic.details;
  if (
    d.order > 1 ||
    d.gateway_error !== undefined ||
    d.provider_error !== undefined ||
    d.adapted_provider_error !== undefined ||
    d.legacy_error !== undefined ||
    d.reconciliation_reason !== undefined ||
    d.settlement_estimate !== undefined ||
    d.usage_outside_authorization !== undefined ||
    d.response_body_limit !== undefined ||
    d.upstream_protocol_complete === false ||
    d.response_body_complete === false ||
    (d.upstream_status !== undefined && d.upstream_status >= 400) ||
    (d.reservation_policy !== undefined && d.reservation_policy.clamp_reasons.length > 0)
  ) {
    return true;
  }
  const usage = d.billing_usage;
  if (
    usage !== undefined &&
    (usage.status !== "complete" ||
      usage.source !== "observed" ||
      usage.partial_observation === true ||
      (usage.estimated_dimensions !== undefined && usage.estimated_dimensions.length > 0))
  ) {
    return true;
  }
  return false;
}

export function insertChargeSettlementBases(
  db: SQL,
  rows: readonly ChargeBasisRow[],
  condition = db`TRUE`,
) {
  return db`
    INSERT INTO public.billing_charge_settlement_bases (charge_id, customer, supplier, estimated_dimensions)
    SELECT charge_id, customer, supplier, estimated_dimensions
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
      AS entry(charge_id uuid, customer text, supplier text, estimated_dimensions text[])
    WHERE ${condition}
  `;
}

export function insertFastChargeSettlementBases(db: SQL, rows: readonly ChargeBasisRow[]) {
  return insertChargeSettlementBases(
    db,
    rows,
    db`EXISTS (SELECT 1 FROM settlement WHERE res->>'fast' = 'true')`,
  );
}

export async function recordLeasedChargeEvidence(
  tx: SQL,
  prepared: readonly { chargeBasis: ChargeBasisRow; cand: { item: CommitTerminalInput } }[],
  compactSettlementEvidence = false,
) {
  const bases = prepared
    .map(({ chargeBasis }) => chargeBasis)
    .filter((row) => !compactSettlementEvidence || !isDefaultObservedBasis(row));
  if (bases.length > 0) await insertChargeSettlementBases(tx, bases);
  const diagnostics = prepared.flatMap(({ cand: { item } }) =>
    item.diagnostics &&
    (!compactSettlementEvidence || shouldPersistCompactDiagnostic(item.diagnostics))
      ? [item.diagnostics]
      : [],
  );
  if (diagnostics.length > 0) await writeInferenceAttempts(tx, diagnostics);
}

function historicalSide(basis: ReturnType<typeof sql>, rates: ReturnType<typeof sql>) {
  return sql`CASE
    WHEN legacy.resolution IS NOT NULL THEN legacy.resolution
    WHEN ${basis} = 'REQUEST_COMPLETION' THEN 'request_completion'
    WHEN ${basis} = 'INPUT_CHARACTERS' THEN 'input_characters'
    WHEN ${basis} = 'PROVIDER_USAGE' AND legacy.source IN ('observed', 'observed_partial')
      THEN legacy.source
    WHEN ${basis} = 'PROVIDER_USAGE' AND legacy.source = 'estimated'
      AND ${billingCharges.outcome} <> 'MODERATION_BLOCKED'
      AND ${rates}->'input_tokens'->>'numerator' ~ '^[1-9][0-9]*$'
      AND ${rates}->'output_tokens'->>'numerator' ~ '^[1-9][0-9]*$'
      THEN 'estimated'
    ELSE 'unrecorded'
  END`;
}

function historicalFlatRates(
  card: ReturnType<typeof sql>,
  rates: ReturnType<typeof sql>,
  spec: ReturnType<typeof sql>,
) {
  return sql`CASE
    WHEN ${card} IS NULL AND coalesce(${spec}, '{}'::jsonb) = '{}'::jsonb THEN ${rates}
    WHEN NOT (${card} ?| ARRAY['cliff', 'progressive', 'media_pricing']) THEN ${card}->'rates'
  END`;
}

export function recordedChargeSettlementBasisSelect() {
  return sql<ChargeSettlementBasis | null>`coalesce(
    (SELECT jsonb_build_object(
      'customer', evidence.customer, 'supplier', evidence.supplier,
      'estimated_dimensions', evidence.estimated_dimensions
    ) FROM public.billing_charge_settlement_bases evidence WHERE evidence.charge_id = ${billingCharges.id}),
    CASE WHEN ${billingCharges.observedBasis}
      THEN '{"customer":"observed","supplier":"observed","estimated_dimensions":[]}'::jsonb
    END
  )`;
}

export function chargeSettlementBasisSelect() {
  const customerBasis = sql`coalesce(${billingCharges.pricingSnapshot}#>>'{customer,basis}', cp.basis)`;
  const supplierBasis = sql`coalesce(${billingCharges.pricingSnapshot}#>>'{supplier,basis}', sp.basis)`;
  const customerRates = historicalFlatRates(
    sql`(${billingCharges.pricingSnapshot}#>'{customer,effective_card}')`,
    sql`cp.rates`,
    sql`cp.pricing_spec`,
  );
  const supplierRates = historicalFlatRates(
    sql`(${billingCharges.pricingSnapshot}#>'{supplier,effective_card}')`,
    sql`sp.rates`,
    sql`sp.pricing_spec`,
  );
  return sql<ChargeSettlementBasis>`coalesce(
    ${recordedChargeSettlementBasisSelect()},
    (SELECT jsonb_build_object(
      'customer', ${historicalSide(customerBasis, customerRates)},
      'supplier', ${historicalSide(supplierBasis, supplierRates)},
      'estimated_dimensions', NULL
    )
    FROM (SELECT
      CASE WHEN a.details#>>'{billing_usage,status}' = 'complete'
        THEN a.details#>>'{billing_usage,source}' END AS source,
      CASE WHEN ${billingCharges.outcome} = 'UNKNOWN_RESOLVED' THEN CASE
        WHEN EXISTS (SELECT 1 FROM public.billing_resolutions r
          WHERE r.request_id = ${billingCharges.requestId} AND r.action = 'SETTLE') THEN 'manual'
        WHEN EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r
          WHERE r.request_id = ${billingCharges.requestId} AND r.attempt_id = ${billingCharges.selectedAttemptId}
            AND r.state = 'APPLIED' AND r.result = 'settled') THEN 'receipt'
        ELSE 'unrecorded' END END AS resolution
      FROM (SELECT 1) seed
      LEFT JOIN public.inference_attempt_diagnostics a ON
        a.attempt_id = ${billingCharges.selectedAttemptId} AND a.request_id = ${billingCharges.requestId}
    ) legacy
    LEFT JOIN public.price_versions cp ON cp.id = ${billingCharges.billingPriceId}
    LEFT JOIN public.price_versions sp ON sp.id = ${billingCharges.costVersionId})
  )`;
}
