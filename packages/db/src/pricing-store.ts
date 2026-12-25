import {
  DEFAULT_CURRENCY_DECIMALS,
  compileRatingPlanFromRows,
  type CompiledRatingPlanFromRows,
  type CurrencyDecimalsMap,
  type HydratableCurrencyRow,
  type HydratableOverrideRow,
  type HydratablePriceVersionRow,
  type ModifierKind,
  type ModifierLayer,
  type PricingModelSpec,
  type PricingSide,
  type StackingPolicy,
  type TimeWindow,
} from "@gateway/kernel";
import type { SQL } from "bun";

export type CurrencyRow = HydratableCurrencyRow;

export type FxRateRow = {
  readonly id: string;
  readonly base_currency: string;
  readonly quote_currency: string;
  readonly rate_numerator: string;
  readonly rate_denominator: string;
  readonly effective_from: string;
  readonly effective_to: string | null;
};

export type PriceVersionRow = HydratablePriceVersionRow & {
  readonly version: number;
  readonly source_digest: string;
};

export type PricingModifierRow = {
  readonly id: string;
  readonly name: string;
  readonly layer: ModifierLayer;
  readonly kind: ModifierKind;
  readonly stacking: StackingPolicy;
  readonly priority: number;
  readonly enabled: boolean;
  readonly effective_from: string | null;
  readonly effective_to: string | null;
  readonly time_windows: readonly TimeWindow[] | string;
  readonly match: Record<string, unknown> | string;
  readonly multiplier_numerator: string | null;
  readonly multiplier_denominator: string | null;
  readonly rate_card_price_version_id: string | null;
};

export type OrgPricingOverrideRow = HydratableOverrideRow;

export type LoadedPricingMetadata = {
  readonly currencyRows: readonly CurrencyRow[];
  readonly fxRows: readonly FxRateRow[];
};

export type LoadedPricingRules = {
  readonly activePriceRows: readonly PriceVersionRow[];
  readonly referencedPriceRows: readonly PriceVersionRow[];
  readonly modifierRows: readonly PricingModifierRow[];
  readonly overrideRows: readonly OrgPricingOverrideRow[];
};

export type LoadedPricingTables = LoadedPricingMetadata & LoadedPricingRules;

export type LoadCompiledPricingPlanOptions = {
  readonly ratedAtIso?: string | undefined;
  readonly requireCeilings?: boolean | undefined;
};

export type LoadedCompiledPricingPlan = CompiledRatingPlanFromRows & {
  readonly tables: LoadedPricingTables;
  readonly modelsById: ReadonlyMap<string, PricingModelSpec>;
  readonly modelsByPublicId: ReadonlyMap<string, PricingModelSpec>;
};

export type PriceVersionDigestInput = {
  readonly modelId: string | null;
  readonly operation: string;
  readonly side: PricingSide;
  readonly currency: string;
  readonly basis: string;
  readonly rates: unknown;
  readonly ceilings: unknown;
  readonly pricingSpec: unknown;
  readonly version: number;
  readonly effectiveFrom: string;
};

type ModelSpecRow = {
  id: string;
  public_id: string;
  context_window: number;
  max_output_tokens: number;
};

type NextTransitionRow = {
  delay_ms?: string | number | null;
};

export async function loadCurrencyDecimalsMap(db: SQL): Promise<CurrencyDecimalsMap> {
  const rows = await db<CurrencyRow[]>`
    SELECT code, decimals
    FROM public.currencies
    ORDER BY code ASC
  `;
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of rows) {
    const decimals = Number(row.decimals);
    if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 18) {
      map[row.code] = decimals;
    }
  }
  return map;
}

export async function queryPricingMetadata(db: SQL): Promise<LoadedPricingMetadata> {
  const [currencyRows, fxRows] = await Promise.all([
    db<CurrencyRow[]>`
      SELECT code, decimals
      FROM public.currencies
      ORDER BY code ASC
    `,
    db<FxRateRow[]>`
      SELECT id, base_currency, quote_currency,
        rate_numerator::text, rate_denominator::text,
        to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to
      FROM public.fx_rate_versions
      WHERE cancelled_at IS NULL
      ORDER BY effective_from DESC, id ASC
    `,
  ]);
  return { currencyRows, fxRows };
}

export async function queryPricingRules(db: SQL, cutoffIso?: string): Promise<LoadedPricingRules> {
  const activePriceQuery =
    cutoffIso === undefined
      ? db<PriceVersionRow[]>`
          SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
          FROM (
            SELECT DISTINCT ON (model_id, operation, side, currency)
              id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest, effective_to
            FROM public.price_versions
            WHERE cancelled_at IS NULL
              AND is_dedicated = false
              AND effective_from <= now()
            ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
          ) latest
          WHERE latest.effective_to IS NULL OR latest.effective_to > now()
        `
      : db<PriceVersionRow[]>`
          SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
          FROM (
            SELECT DISTINCT ON (model_id, operation, side, currency)
              id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest, effective_to
            FROM public.price_versions
            WHERE cancelled_at IS NULL
              AND is_dedicated = false
              AND effective_from <= ${cutoffIso}::timestamptz
            ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
          ) latest
          WHERE latest.effective_to IS NULL OR latest.effective_to > ${cutoffIso}::timestamptz
        `;

  const referencedPriceQuery =
    cutoffIso === undefined
      ? db<PriceVersionRow[]>`
          SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
          FROM public.price_versions
          WHERE cancelled_at IS NULL
            AND effective_from <= now()
            AND (effective_to IS NULL OR effective_to > now())
            AND id IN (
              SELECT rate_card_price_version_id
              FROM public.pricing_modifiers
              WHERE enabled = true AND rate_card_price_version_id IS NOT NULL
              UNION
              SELECT price_version_id
              FROM public.org_pricing_overrides
              WHERE enabled = true AND price_version_id IS NOT NULL
            )
          ORDER BY id ASC
        `
      : db<PriceVersionRow[]>`
          SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
          FROM public.price_versions
          WHERE cancelled_at IS NULL
            AND effective_from <= ${cutoffIso}::timestamptz
            AND (effective_to IS NULL OR effective_to > ${cutoffIso}::timestamptz)
            AND id IN (
              SELECT rate_card_price_version_id
              FROM public.pricing_modifiers
              WHERE enabled = true AND rate_card_price_version_id IS NOT NULL
              UNION
              SELECT price_version_id
              FROM public.org_pricing_overrides
              WHERE enabled = true AND price_version_id IS NOT NULL
            )
          ORDER BY id ASC
        `;

  const [activePriceRows, referencedPriceRows, modifierRows, overrideRows] = await Promise.all([
    activePriceQuery,
    referencedPriceQuery,
    db<PricingModifierRow[]>`
      SELECT id, name, layer, kind, stacking, priority, enabled,
        to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to,
        time_windows, match,
        multiplier_numerator::text, multiplier_denominator::text,
        rate_card_price_version_id
      FROM public.pricing_modifiers
      WHERE enabled = true
      ORDER BY priority ASC, id ASC
    `,
    db<OrgPricingOverrideRow[]>`
      SELECT id, organization_id, model_id, operation, override_kind,
        price_version_id, multiplier_numerator::text, multiplier_denominator::text, enabled
      FROM public.org_pricing_overrides
      WHERE enabled = true
      ORDER BY id ASC
    `,
  ]);

  return {
    activePriceRows,
    referencedPriceRows,
    modifierRows,
    overrideRows,
  };
}

export async function queryPricingTables(
  db: SQL,
  cutoffIso?: string,
): Promise<LoadedPricingTables> {
  const [metadata, rules] = await Promise.all([
    queryPricingMetadata(db),
    queryPricingRules(db, cutoffIso),
  ]);
  return {
    ...metadata,
    ...rules,
  };
}

export async function queryNextPricingTransitionDelayMs(db: SQL): Promise<number | null> {
  const rows = await db<NextTransitionRow[]>`
    SELECT
      GREATEST(
        1,
        CEIL(EXTRACT(EPOCH FROM (min(ts) - now())) * 1000)
      )::bigint::text AS delay_ms
    FROM (
      SELECT effective_from AS ts
      FROM public.price_versions
      WHERE cancelled_at IS NULL
        AND effective_from > now()
      UNION ALL
      SELECT effective_to AS ts
      FROM public.price_versions
      WHERE cancelled_at IS NULL
        AND effective_to IS NOT NULL
        AND effective_to > now()
    ) upcoming
    HAVING min(ts) IS NOT NULL
  `;
  const rawDelay = rows[0]?.delay_ms;
  const parsedDelay =
    typeof rawDelay === "number"
      ? rawDelay
      : typeof rawDelay === "string" && /^\d+$/.test(rawDelay)
        ? Number(rawDelay)
        : null;
  return parsedDelay !== null && Number.isFinite(parsedDelay) && parsedDelay > 0
    ? parsedDelay
    : null;
}

export async function loadCompiledPricingPlan(
  db: SQL,
  options?: LoadCompiledPricingPlanOptions,
): Promise<LoadedCompiledPricingPlan> {
  const [modelRows, tables] = await Promise.all([
    db<ModelSpecRow[]>`
      SELECT id, public_id, context_window, max_output_tokens
      FROM public.models
      ORDER BY id ASC
    `,
    queryPricingTables(db, options?.ratedAtIso),
  ]);

  const modelsById = new Map<string, PricingModelSpec>();
  const modelsByPublicId = new Map<string, PricingModelSpec>();
  for (const row of modelRows) {
    const spec: PricingModelSpec = {
      id: row.id,
      publicId: row.public_id,
      contextWindow: row.context_window,
      maxOutputTokens: row.max_output_tokens,
    };
    modelsById.set(spec.id, spec);
    modelsByPublicId.set(spec.publicId, spec);
  }

  const compiled = compileRatingPlanFromRows({
    currencyRows: tables.currencyRows,
    fxRows: tables.fxRows,
    activePriceRows: tables.activePriceRows,
    referencedPriceRows: tables.referencedPriceRows,
    modifierRows: tables.modifierRows,
    overrideRows: tables.overrideRows,
    modelsById,
    ...(options?.requireCeilings !== undefined ? { requireCeilings: options.requireCeilings } : {}),
  });

  return {
    ...compiled,
    tables,
    modelsById,
    modelsByPublicId,
  };
}

function stableFieldText(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

export function computePricingTablesDigest(
  tables: LoadedPricingTables,
  modelsById: ReadonlyMap<string, PricingModelSpec>,
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update("m:");
  const sortedModels = [...modelsById.values()].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const model of sortedModels) {
    hasher.update(`${model.id}|${model.publicId}|${model.contextWindow}|${model.maxOutputTokens};`);
  }
  hasher.update("\nc:");
  for (const row of tables.currencyRows) {
    hasher.update(`${row.code}|${row.decimals};`);
  }
  hasher.update("\nfx:");
  for (const row of tables.fxRows) {
    hasher.update(
      `${row.id}|${row.base_currency}|${row.quote_currency}|${row.rate_numerator}|${row.rate_denominator}|${row.effective_from}|${row.effective_to ?? ""};`,
    );
  }
  const hashPriceRow = (row: PriceVersionRow) => {
    hasher.update(
      `${row.id}|${row.model_id ?? ""}|${row.operation}|${row.side}|${row.currency}|${row.basis}|${row.version}|${row.source_digest}|${stableFieldText(row.rates)}|${stableFieldText(row.ceilings)}|${stableFieldText(row.pricing_spec)};`,
    );
  };
  hasher.update("\nap:");
  for (const row of tables.activePriceRows) hashPriceRow(row);
  hasher.update("\nrp:");
  for (const row of tables.referencedPriceRows) hashPriceRow(row);
  hasher.update("\nmod:");
  for (const row of tables.modifierRows) {
    hasher.update(
      `${row.id}|${row.name}|${row.layer}|${row.kind}|${row.stacking}|${row.priority}|${row.enabled ? 1 : 0}|${row.effective_from ?? ""}|${row.effective_to ?? ""}|${stableFieldText(row.time_windows)}|${stableFieldText(row.match)}|${row.multiplier_numerator ?? ""}|${row.multiplier_denominator ?? ""}|${row.rate_card_price_version_id ?? ""};`,
    );
  }
  hasher.update("\nov:");
  for (const row of tables.overrideRows) {
    hasher.update(
      `${row.id}|${row.organization_id}|${row.model_id ?? ""}|${row.operation}|${row.override_kind}|${row.price_version_id ?? ""}|${row.multiplier_numerator ?? ""}|${row.multiplier_denominator ?? ""}|${row.enabled ? 1 : 0};`,
    );
  }
  return hasher.digest("hex");
}

export function computePriceVersionDigest(input: PriceVersionDigestInput): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify({
        model_id: input.modelId,
        operation: input.operation,
        side: input.side,
        currency: input.currency,
        basis: input.basis,
        rates: input.rates,
        ceilings: input.ceilings,
        pricing_spec: input.pricingSpec,
        version: input.version,
        effective_from: input.effectiveFrom,
      }),
    )
    .digest("hex");
}
