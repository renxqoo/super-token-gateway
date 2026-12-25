import type { Dimension, Operation } from "@gateway/ai/values";
import {
  GatewayError,
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
  type PricingSpecContract,
} from "@gateway/contracts";
import {
  compileFormulaSpec,
  DEFAULT_CURRENCY_DECIMALS,
  validateRateCard,
  type CurrencyDecimalsMap,
  type FormulaSpec,
  type PricingSpec,
  type RateCard,
  type Rational,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { DetailedGatewayError, parseJsonField, TS_ISO_FMT } from "../http.ts";
import { backfillCardCeilings, computePriceVersionDigest } from "../pricing-compiler.ts";
import { previewFormulaPricing } from "../pricing-formula-preview.ts";
import { evaluateCandidateCustomerMargin } from "../pricing-simulator.ts";

export const PRICE_VERSION_COLUMNS = `
  id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version,
  to_char(effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
  to_char(effective_to AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_to,
  to_char(cancelled_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cancelled_at,
  is_dedicated, source, source_digest,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

export type RawPriceVersionRow = Omit<
  PriceVersionView,
  "rates" | "ceilings" | "pricing_spec" | "is_dedicated"
> & {
  rates: PriceVersionView["rates"] | string;
  ceilings: PriceVersionView["ceilings"] | string;
  pricing_spec: PriceVersionView["pricing_spec"] | string;
  is_dedicated?: boolean | undefined;
};

export type RawPriceVersionDbRow = Omit<RawPriceVersionRow, "lifecycle_status">;

export type LockedPriceVersionRow = RawPriceVersionDbRow & {
  is_effective: boolean;
  is_scheduled: boolean;
  is_already_retired: boolean;
};

export type ModelLockRow = {
  readonly id: string;
  readonly public_id: string;
  readonly context_window: number;
  readonly max_output_tokens: number;
};

export function mapPriceVersionRow(row: RawPriceVersionRow): PriceVersionView {
  return {
    id: row.id,
    model_id: row.model_id,
    operation: row.operation,
    side: row.side,
    currency: row.currency,
    basis: row.basis,
    rates: parseJsonField(row.rates, {}),
    ceilings: parseJsonField(row.ceilings, {}),
    pricing_spec: parseJsonField(row.pricing_spec, {}),
    version: row.version,
    effective_from: row.effective_from,
    effective_to: row.effective_to ?? null,
    cancelled_at: row.cancelled_at ?? null,
    lifecycle_status: row.lifecycle_status,
    is_dedicated: row.is_dedicated === true,
    source: row.source,
    source_digest: row.source_digest,
    created_at: row.created_at,
  };
}

export function buildKernelRateCard(input: {
  readonly id: string;
  readonly side: "CUSTOMER" | "SUPPLIER";
  readonly currency: string;
  readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  readonly modelPublicId: string;
  readonly operation: Operation | "*";
  readonly rates: Partial<Record<Dimension, Rational>>;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly pricingSpec: PricingSpecContract | PricingSpec;
}): RateCard {
  const spec = input.pricingSpec;
  return {
    id: input.id,
    side: input.side,
    currency: input.currency,
    basis: input.basis,
    model: input.modelPublicId,
    operation: input.operation,
    rates: input.rates,
    ceilings: input.ceilings,
    ...(spec.media_pricing !== undefined ? { media_pricing: spec.media_pricing } : {}),
    ...(spec.quantizers !== undefined
      ? { quantizers: spec.quantizers as NonNullable<PricingSpec["quantizers"]> }
      : {}),
    ...(spec.cliff !== undefined ? { cliff: spec.cliff as NonNullable<PricingSpec["cliff"]> } : {}),
    ...(spec.progressive !== undefined ? { progressive: spec.progressive } : {}),
    ...(spec.matrix !== undefined
      ? { matrix: spec.matrix as NonNullable<PricingSpec["matrix"]> }
      : {}),
    ...(spec.reasoning_rate !== undefined ? { reasoning_rate: spec.reasoning_rate } : {}),
    ...(spec.min_charge_atoms !== undefined ? { min_charge_atoms: spec.min_charge_atoms } : {}),
    ...(spec.max_charge_atoms !== undefined ? { max_charge_atoms: spec.max_charge_atoms } : {}),
    ...(spec.formula !== undefined ? { formula: spec.formula as FormulaSpec } : {}),
  };
}

export function validateAndPrepareRateCard(input: {
  readonly id: string;
  readonly side: "CUSTOMER" | "SUPPLIER";
  readonly currency: string;
  readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  readonly modelRow: Pick<
    ModelLockRow,
    "public_id" | "context_window" | "max_output_tokens"
  > | null;
  readonly operation: Operation | "*";
  readonly rates: Partial<Record<Dimension, Rational>>;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly pricingSpec: PricingSpecContract | PricingSpec;
  readonly fallbackErrorMessage?: string | undefined;
}): RateCard {
  const rawCard = buildKernelRateCard({
    id: input.id,
    side: input.side,
    currency: input.currency,
    basis: input.basis,
    modelPublicId: input.modelRow?.public_id ?? "*",
    operation: input.operation,
    rates: input.rates,
    ceilings: input.ceilings,
    pricingSpec: input.pricingSpec,
  });
  const candidateCard = backfillCardCeilings(
    rawCard,
    input.modelRow
      ? {
          contextWindow: input.modelRow.context_window,
          maxOutputTokens: input.modelRow.max_output_tokens,
        }
      : undefined,
  );
  try {
    validateRateCard(candidateCard);
  } catch (error) {
    throw new GatewayError(
      400,
      "validation_error",
      error instanceof Error ? error.message : (input.fallbackErrorMessage ?? "Invalid rate card"),
    );
  }
  return candidateCard;
}

export async function loadDbCurrenciesMap(sql: SQL): Promise<{
  readonly existingCodes: ReadonlySet<string>;
  readonly decimalsMap: CurrencyDecimalsMap;
}> {
  const rows = await sql<{ code: string; decimals: number | string }[]>`
    SELECT code, decimals FROM public.currencies ORDER BY code ASC
  `;
  const existingCodes = new Set<string>();
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of rows) {
    existingCodes.add(row.code);
    const decimals = Number(row.decimals);
    if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 18) map[row.code] = decimals;
  }
  return { existingCodes, decimalsMap: map };
}

export async function resolveEffectiveFromInTx(
  tx: SQL,
  requested?: string | undefined,
): Promise<string> {
  if (requested) return requested;
  const [clockRow] = await tx<{ now_iso: string }[]>`
    SELECT to_char(date_trunc('milliseconds', now()) AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS now_iso
  `;
  return clockRow?.now_iso ?? new Date().toISOString();
}

export async function allocateNextPriceVersionInTx(
  tx: SQL,
  input: {
    readonly modelId: string | null;
    readonly operation: string;
    readonly side: string;
    readonly currency: string;
    readonly modelAlreadyLocked?: boolean | undefined;
    readonly fallbackNextVersion?: number | undefined;
  },
): Promise<number> {
  if (!input.modelId) {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('pv:' || ${input.operation} || ':' || ${input.side} || ':' || ${input.currency}, 0))`;
  } else if (!input.modelAlreadyLocked) {
    await tx`SELECT id FROM public.models WHERE id = ${input.modelId}::uuid FOR UPDATE`;
  }
  const [verRow] = input.modelId
    ? await tx<{ next_version: number }[]>`
        SELECT coalesce(max(version), 0) + 1 AS next_version
        FROM public.price_versions
        WHERE model_id = ${input.modelId}::uuid AND operation = ${input.operation}
          AND side = ${input.side} AND currency = ${input.currency}
      `
    : await tx<{ next_version: number }[]>`
        SELECT coalesce(max(version), 0) + 1 AS next_version
        FROM public.price_versions
        WHERE model_id IS NULL AND operation = ${input.operation}
          AND side = ${input.side} AND currency = ${input.currency}
      `;
  return verRow?.next_version ?? input.fallbackNextVersion ?? 1;
}

export async function insertPriceVersionInTx(
  tx: SQL,
  input: {
    readonly id: string;
    readonly modelId: string | null;
    readonly operation: Operation | "*";
    readonly side: "CUSTOMER" | "SUPPLIER";
    readonly currency: string;
    readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
    readonly rates: Partial<Record<Dimension, Rational>>;
    readonly ceilings: Partial<Record<Dimension, string>>;
    readonly pricingSpec: PricingSpecContract | PricingSpec;
    readonly version: number;
    readonly effectiveFrom: string;
    readonly isDedicated: boolean;
    readonly source: "MANUAL" | "SYNC";
  },
): Promise<RawPriceVersionDbRow> {
  const digest = computePriceVersionDigest({
    modelId: input.modelId,
    operation: input.operation,
    side: input.side,
    currency: input.currency,
    basis: input.basis,
    rates: input.rates,
    ceilings: input.ceilings,
    pricingSpec: input.pricingSpec,
    version: input.version,
    effectiveFrom: input.effectiveFrom,
  });
  const [row] = await tx.unsafe<RawPriceVersionDbRow[]>(
    `INSERT INTO public.price_versions (
       id, model_id, operation, side, currency, basis,
       rates, ceilings, pricing_spec, version, effective_from, is_dedicated, source, source_digest
     )
     VALUES (
       $1::uuid, $2::uuid, $3, $4, $5, $6,
       $7::jsonb, $8::jsonb, $9::jsonb, $10, $11::timestamptz, $12, $13, $14
     )
     RETURNING ${PRICE_VERSION_COLUMNS}`,
    [
      input.id,
      input.modelId,
      input.operation,
      input.side,
      input.currency,
      input.basis,
      input.rates,
      input.ceilings,
      input.pricingSpec,
      input.version,
      input.effectiveFrom,
      input.isDedicated,
      input.source,
      digest,
    ],
  );
  return row!;
}

export async function lockPriceVersionInTx(
  tx: SQL,
  versionId: string,
): Promise<LockedPriceVersionRow | null> {
  const [row] = await tx.unsafe<LockedPriceVersionRow[]>(
    `SELECT ${PRICE_VERSION_COLUMNS},
       (effective_from <= clock_timestamp()) AS is_effective,
       (effective_from > clock_timestamp()) AS is_scheduled,
       (effective_to IS NOT NULL AND effective_to <= clock_timestamp()) AS is_already_retired
     FROM public.price_versions
     WHERE id = $1::uuid
     FOR UPDATE`,
    [versionId],
  );
  return row ?? null;
}

export async function assertCustomerMarginInTx(
  tx: SQL,
  input: {
    readonly candidateCard: RateCard;
    readonly modelPublicId: string;
    readonly effectiveFromIso: string;
    readonly allowNegativeMargin: boolean;
  },
): Promise<void> {
  if (input.candidateCard.side !== "CUSTOMER" || input.allowNegativeMargin) return;
  const marginCheck = await evaluateCandidateCustomerMargin(tx, {
    candidateCard: input.candidateCard,
    modelPublicId: input.modelPublicId,
    effectiveFromIso: input.effectiveFromIso,
  });
  if (marginCheck?.evaluation.comparable && marginCheck.evaluation.is_negative_margin) {
    throw new DetailedGatewayError(
      422,
      "negative_margin_detected",
      "Customer rate card produces a negative gross margin against active supplier pricing; set allow_negative_margin: true to confirm",
      {
        customer_currency: marginCheck.evaluation.customer_currency,
        supplier_currency: marginCheck.evaluation.supplier_currency,
        customer_atoms: marginCheck.evaluation.customer_atoms.toString(),
        supplier_atoms: marginCheck.evaluation.supplier_atoms.toString(),
        normalized_supplier_atoms:
          marginCheck.evaluation.normalized_supplier_atoms?.toString() ?? null,
        supplier_usd_atoms:
          marginCheck.supplierUsdAtoms !== null ? marginCheck.supplierUsdAtoms.toString() : null,
        gross_margin_atoms: marginCheck.evaluation.gross_margin_atoms?.toString() ?? null,
        margin_bps: marginCheck.evaluation.margin_bps?.toString() ?? null,
        is_negative_margin: true,
      },
    );
  }
}

export async function resolvePriceVersionLifecycleStatus(
  sql: SQL,
  row: {
    readonly id: string;
    readonly model_id: string | null;
    readonly operation: string;
    readonly side: string;
    readonly currency: string;
    readonly effective_from: string;
    readonly effective_to: string | null;
    readonly cancelled_at: string | null;
  },
): Promise<PriceVersionLifecycleStatus> {
  if (row.cancelled_at !== null) return "CANCELLED";
  const [statusRow] = await sql<{ lifecycle_status: PriceVersionLifecycleStatus }[]>`
    WITH clock AS (SELECT now() AS ref_time),
    winner AS (
      SELECT pv.id FROM public.price_versions pv CROSS JOIN clock
      WHERE pv.cancelled_at IS NULL AND pv.is_dedicated = false AND pv.effective_from <= clock.ref_time
        AND ((pv.model_id IS NULL AND ${row.model_id}::uuid IS NULL) OR pv.model_id = ${row.model_id}::uuid)
        AND pv.operation = ${row.operation} AND pv.side = ${row.side} AND pv.currency = ${row.currency}
      ORDER BY pv.effective_from DESC, pv.version DESC, pv.id DESC LIMIT 1
    )
    SELECT CASE
      WHEN pv.cancelled_at IS NOT NULL THEN 'CANCELLED'
      WHEN pv.effective_from > clock.ref_time THEN 'SCHEDULED'
      WHEN pv.is_dedicated THEN CASE WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED' ELSE 'ACTIVE' END
      WHEN NOT EXISTS (SELECT 1 FROM winner w WHERE w.id = pv.id) THEN 'SUPERSEDED'
      WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
      ELSE 'ACTIVE'
    END AS lifecycle_status
    FROM public.price_versions pv CROSS JOIN clock WHERE pv.id = ${row.id}::uuid
  `;
  if (statusRow?.lifecycle_status) return statusRow.lifecycle_status;
  const nowMs = Date.now();
  if (Date.parse(row.effective_from) > nowMs) return "SCHEDULED";
  if (row.effective_to !== null && Date.parse(row.effective_to) <= nowMs) return "RETIRED";
  return "ACTIVE";
}

export async function findDependentCostPlusCustomerVersions(
  tx: SQL,
  target: { readonly id: string; readonly model_id: string | null; readonly operation: string },
  cutoffIso: string,
): Promise<string[]> {
  const [otherSupplier] = await tx<{ id: string }[]>`
    WITH active_suppliers AS (
      SELECT * FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency) id, model_id, operation,
          CASE WHEN id = ${target.id}::uuid THEN ${cutoffIso}::timestamptz ELSE effective_to END AS simulated_effective_to
        FROM public.price_versions
        WHERE side = 'SUPPLIER' AND cancelled_at IS NULL AND is_dedicated = false AND effective_from <= ${cutoffIso}::timestamptz
        ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
      ) latest
      WHERE latest.simulated_effective_to IS NULL OR latest.simulated_effective_to > ${cutoffIso}::timestamptz
    )
    SELECT id FROM active_suppliers
    WHERE ((${target.model_id}::uuid IS NULL AND model_id IS NULL) OR (${target.model_id}::uuid IS NOT NULL AND (model_id = ${target.model_id}::uuid OR model_id IS NULL)))
      AND ((${target.operation}::text = '*' AND operation = '*') OR (${target.operation}::text <> '*' AND operation IN (${target.operation}::text, '*')))
    LIMIT 1
  `;
  if (otherSupplier) return [];

  const candidateRows = await tx<{ id: string; pricing_spec: PricingSpecContract | string }[]>`
    WITH enabled_dedicated_ids AS (
      SELECT rate_card_price_version_id AS id FROM public.pricing_modifiers WHERE enabled = true AND rate_card_price_version_id IS NOT NULL
      UNION
      SELECT price_version_id AS id FROM public.org_pricing_overrides WHERE enabled = true AND price_version_id IS NOT NULL
    ),
    active_standard_customer AS (
      SELECT * FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency) id, model_id, operation, pricing_spec, effective_to
        FROM public.price_versions
        WHERE side = 'CUSTOMER' AND cancelled_at IS NULL AND is_dedicated = false AND effective_from <= ${cutoffIso}::timestamptz
        ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
      ) latest
      WHERE latest.effective_to IS NULL OR latest.effective_to > ${cutoffIso}::timestamptz
    ),
    candidate_customer AS (
      SELECT id, model_id, operation, pricing_spec FROM active_standard_customer
      UNION
      SELECT id, model_id, operation, pricing_spec FROM public.price_versions
      WHERE side = 'CUSTOMER' AND cancelled_at IS NULL AND is_dedicated = false
        AND effective_from > ${cutoffIso}::timestamptz AND (effective_to IS NULL OR effective_to > ${cutoffIso}::timestamptz)
      UNION
      SELECT id, model_id, operation, pricing_spec FROM public.price_versions
      WHERE side = 'CUSTOMER' AND cancelled_at IS NULL
        AND (effective_to IS NULL OR effective_to > ${cutoffIso}::timestamptz) AND id IN (SELECT id FROM enabled_dedicated_ids)
    )
    SELECT id, pricing_spec FROM candidate_customer
    WHERE pricing_spec ? 'formula'
      AND (${target.model_id}::uuid IS NULL OR model_id = ${target.model_id}::uuid OR model_id IS NULL)
      AND (${target.operation}::text = '*' OR operation = '*' OR operation = ${target.operation}::text)
    ORDER BY id ASC
  `;

  const dependentIds: string[] = [];
  for (const row of candidateRows) {
    const formula = parseJsonField<PricingSpecContract>(row.pricing_spec, {}).formula;
    if (!formula) continue;
    if (formula.mode === "cost_plus") {
      dependentIds.push(row.id);
      continue;
    }
    try {
      if (compileFormulaSpec(formula as FormulaSpec, "CUSTOMER").usesSupplierCost) {
        dependentIds.push(row.id);
      }
    } catch {
      continue;
    }
  }
  return dependentIds;
}

export async function assertFormulaGuardrailInTx(
  tx: SQL,
  input: {
    readonly modelId: string | null;
    readonly operation: Operation | "*";
    readonly side: "CUSTOMER" | "SUPPLIER";
    readonly currency: string;
    readonly pricingSpec: PricingSpecContract;
    readonly ceilings: Partial<Record<Dimension, string>>;
    readonly effectiveFrom: string;
  },
): Promise<void> {
  if (!input.pricingSpec.formula) return;
  const preview = await previewFormulaPricing(
    tx,
    {
      model_id: input.modelId,
      operation: input.operation,
      side: input.side,
      currency: input.currency,
      formula: input.pricingSpec.formula,
      ceilings: input.ceilings,
    },
    input.effectiveFrom,
  );
  if (!preview.valid) {
    throw new GatewayError(
      400,
      "validation_error",
      preview.errors.join("; ") || "Formula failed guardrail validation",
    );
  }
}

export async function findActiveRuleReferencesInTx(
  tx: SQL,
  versionId: string,
): Promise<{ readonly modifierIds: string[]; readonly overrideIds: string[] }> {
  const [mods, ovs] = await Promise.all([
    tx<{ id: string }[]>`
      SELECT id FROM public.pricing_modifiers
      WHERE enabled = true AND rate_card_price_version_id = ${versionId}::uuid ORDER BY id ASC
    `,
    tx<{ id: string }[]>`
      SELECT id FROM public.org_pricing_overrides
      WHERE enabled = true AND price_version_id = ${versionId}::uuid ORDER BY id ASC
    `,
  ]);
  return { modifierIds: mods.map((row) => row.id), overrideIds: ovs.map((row) => row.id) };
}

export async function findActiveStandardWinnerIdInTx(
  tx: SQL,
  scope: {
    readonly model_id: string | null;
    readonly operation: string;
    readonly side: string;
    readonly currency: string;
  },
): Promise<string | null> {
  const [winner] = await tx<{ id: string }[]>`
    SELECT id FROM public.price_versions
    WHERE cancelled_at IS NULL AND is_dedicated = false AND effective_from <= clock_timestamp()
      AND ((model_id IS NULL AND ${scope.model_id}::uuid IS NULL) OR model_id = ${scope.model_id}::uuid)
      AND operation = ${scope.operation} AND side = ${scope.side} AND currency = ${scope.currency}
    ORDER BY effective_from DESC, version DESC, id DESC LIMIT 1
  `;
  return winner?.id ?? null;
}
