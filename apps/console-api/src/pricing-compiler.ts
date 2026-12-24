import type { Dimension, Operation } from "@gateway/ai/values";
import {
  atomRationalToDisplayRateString,
  backfillCardCeilings,
  compileRatingPlan,
  convertLegacyRatesToPriceVersionPayload,
  convertSignedAtomsByActiveFx as kernelConvertSignedAtomsByActiveFx,
  DEFAULT_CURRENCY_DECIMALS,
  extractLegacyRatesFromPriceVersion,
  hydrateModifierMatch,
  hydrateRateCard,
  orgOverridePriority,
  parseJsonField,
  type CompiledRatingPlan,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type FxRateVersion,
  type ModifierKind,
  type ModifierLayer,
  type ModifierMatch,
  type PriceModifier,
  type PricingModelSpec,
  type PricingSide,
  type PricingSpec,
  type RateCard,
  type Rational,
  type StackingPolicy,
  type TimeWindow,
} from "@gateway/kernel";
import type { SQL } from "bun";

export {
  atomRationalToDisplayRateString,
  backfillCardCeilings,
  convertLegacyRatesToPriceVersionPayload,
  extractLegacyRatesFromPriceVersion,
  hydrateRateCard as hydrateRateCardFromRow,
};

export type PricingModelRef = PricingModelSpec;

type CurrencyRow = {
  code: string;
  decimals: number;
};

export type ActiveFxRow = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
  effective_to: string | null;
};

export type PriceVersionDbRow = {
  id: string;
  model_id: string | null;
  operation: string;
  side: PricingSide;
  currency: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  rates: Partial<Record<Dimension, Rational>> | string;
  ceilings: Partial<Record<Dimension, string>> | string;
  pricing_spec: PricingSpec | string;
  version: number;
  source_digest: string;
};

type RawModifierMatch = Record<string, unknown>;

type PricingModifierDbRow = {
  id: string;
  name: string;
  layer: ModifierLayer;
  kind: ModifierKind;
  stacking: StackingPolicy;
  priority: number;
  enabled: boolean;
  effective_from: string | null;
  effective_to: string | null;
  time_windows: readonly TimeWindow[] | string;
  match: RawModifierMatch | string;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  rate_card_price_version_id: string | null;
};

type OrgPricingOverrideDbRow = {
  id: string;
  organization_id: string;
  model_id: string | null;
  operation: string;
  override_kind: "EXACT_PRICE" | "MULTIPLIER";
  price_version_id: string | null;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  enabled: boolean;
};

export type CompiledConsolePricing = {
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly modelsById: ReadonlyMap<string, PricingModelRef>;
  readonly modelsByPublicId: ReadonlyMap<string, PricingModelRef>;
  readonly modifierNamesById: ReadonlyMap<string, string>;
};

const ISO_US_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

export async function loadCurrencyDecimalsMap(db: SQL): Promise<CurrencyDecimalsMap> {
  const rows = await db<CurrencyRow[]>`SELECT code, decimals FROM public.currencies`;
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of rows) map[row.code] = Number(row.decimals);
  return map;
}

export async function loadCompiledConsolePricing(
  db: SQL,
  ratedAtIso?: string,
): Promise<CompiledConsolePricing> {
  const cutoffIso = ratedAtIso ?? new Date().toISOString();
  const [
    modelRows,
    currencyRows,
    fxRows,
    activePriceRows,
    referencedPriceRows,
    modifierRows,
    overrideRows,
  ] = await Promise.all([
    db<
      {
        id: string;
        public_id: string;
        context_window: number;
        max_output_tokens: number;
      }[]
    >`SELECT id, public_id, context_window, max_output_tokens FROM public.models`,
    db<CurrencyRow[]>`SELECT code, decimals FROM public.currencies`,
    db<ActiveFxRow[]>`
      SELECT id, base_currency, quote_currency,
        rate_numerator::text, rate_denominator::text,
        to_char(effective_from AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_to
      FROM public.fx_rate_versions
      WHERE cancelled_at IS NULL
      ORDER BY effective_from DESC, id ASC
    `,
    db<PriceVersionDbRow[]>`
      SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
      FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency)
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest, effective_to
        FROM public.price_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= ${cutoffIso}::timestamptz
          AND id NOT IN (
            SELECT rate_card_price_version_id
            FROM public.pricing_modifiers
            WHERE rate_card_price_version_id IS NOT NULL
            UNION
            SELECT price_version_id
            FROM public.org_pricing_overrides
            WHERE price_version_id IS NOT NULL
          )
        ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
      ) latest
      WHERE latest.effective_to IS NULL OR latest.effective_to > ${cutoffIso}::timestamptz
    `,
    db<PriceVersionDbRow[]>`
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
    `,
    db<PricingModifierDbRow[]>`
      SELECT id, name, layer, kind, stacking, priority, enabled,
        to_char(effective_from AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_to,
        time_windows, match,
        multiplier_numerator::text, multiplier_denominator::text,
        rate_card_price_version_id
      FROM public.pricing_modifiers
      WHERE enabled = true
      ORDER BY priority ASC, id ASC
    `,
    db<OrgPricingOverrideDbRow[]>`
      SELECT id, organization_id, model_id, operation, override_kind,
        price_version_id, multiplier_numerator::text, multiplier_denominator::text, enabled
      FROM public.org_pricing_overrides
      WHERE enabled = true
      ORDER BY id ASC
    `,
  ]);

  const modelsById = new Map<string, PricingModelRef>();
  const modelsByPublicId = new Map<string, PricingModelRef>();
  for (const row of modelRows) {
    const ref: PricingModelRef = {
      id: row.id,
      publicId: row.public_id,
      contextWindow: row.context_window,
      maxOutputTokens: row.max_output_tokens,
    };
    modelsById.set(ref.id, ref);
    modelsByPublicId.set(ref.publicId, ref);
  }

  const currencyDecimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of currencyRows) currencyDecimalsMutable[row.code] = Number(row.decimals);
  const currencyDecimals: CurrencyDecimalsMap = currencyDecimalsMutable;

  const rateCards: RateCard[] = [];
  const referencedCardsById = new Map<string, RateCard>();
  for (const row of activePriceRows) {
    const card = hydrateRateCard(row, modelsById);
    if (!card) continue;
    rateCards.push(card);
    referencedCardsById.set(card.id, card);
  }
  for (const row of referencedPriceRows) {
    if (referencedCardsById.has(row.id)) continue;
    const card = hydrateRateCard(row, modelsById);
    if (card) referencedCardsById.set(card.id, card);
  }

  const modifiers: PriceModifier[] = [];
  const modifierNamesById = new Map<string, string>();
  for (const row of modifierRows) {
    const rawMatch = parseJsonField<RawModifierMatch>(row.match, {});
    const match = hydrateModifierMatch(rawMatch, modelsById);
    if (!match) continue;
    const timeWindows = parseJsonField<readonly TimeWindow[]>(row.time_windows, []);
    modifierNamesById.set(row.id, row.name);
    if (row.kind === "MULTIPLIER") {
      if (!row.multiplier_numerator || !row.multiplier_denominator) continue;
      modifiers.push({
        id: row.id,
        layer: row.layer,
        kind: "MULTIPLIER",
        stacking: row.stacking,
        priority: row.priority,
        enabled: row.enabled,
        ...(row.effective_from ? { effective_from: row.effective_from } : {}),
        ...(row.effective_to ? { effective_to: row.effective_to } : {}),
        ...(timeWindows.length > 0 ? { time_windows: timeWindows } : {}),
        match,
        multiplier: {
          numerator: row.multiplier_numerator,
          denominator: row.multiplier_denominator,
        },
      });
    } else {
      const rateCard = row.rate_card_price_version_id
        ? referencedCardsById.get(row.rate_card_price_version_id)
        : undefined;
      if (!rateCard) continue;
      modifiers.push({
        id: row.id,
        layer: row.layer,
        kind: "EXACT_RATE_CARD",
        stacking: row.stacking,
        priority: row.priority,
        enabled: row.enabled,
        ...(row.effective_from ? { effective_from: row.effective_from } : {}),
        ...(row.effective_to ? { effective_to: row.effective_to } : {}),
        ...(timeWindows.length > 0 ? { time_windows: timeWindows } : {}),
        match,
        rate_card: rateCard,
      });
    }
  }

  for (const row of overrideRows) {
    const model = row.model_id ? modelsById.get(row.model_id) : undefined;
    if (row.model_id !== null && !model) continue;
    const priority = orgOverridePriority(row.model_id, row.operation);
    const match: ModifierMatch = {
      side: "CUSTOMER",
      billing_account_id: row.organization_id,
      ...(model ? { model: model.publicId } : {}),
      ...(row.operation && row.operation !== "*" ? { operation: row.operation as Operation } : {}),
    };
    if (row.override_kind === "MULTIPLIER") {
      if (!row.multiplier_numerator || !row.multiplier_denominator) continue;
      modifiers.push({
        id: row.id,
        layer: "COMMERCIAL",
        kind: "MULTIPLIER",
        stacking: "BEST_FOR_CUSTOMER",
        priority,
        enabled: row.enabled,
        match,
        multiplier: {
          numerator: row.multiplier_numerator,
          denominator: row.multiplier_denominator,
        },
      });
    } else {
      const rateCard = row.price_version_id
        ? referencedCardsById.get(row.price_version_id)
        : undefined;
      if (!rateCard) continue;
      modifiers.push({
        id: row.id,
        layer: "COMMERCIAL",
        kind: "EXACT_RATE_CARD",
        stacking: "MULTIPLY",
        priority,
        enabled: row.enabled,
        match,
        rate_card: rateCard,
      });
    }
  }

  const fxRates: FxRateVersion[] = fxRows.map((row) => ({
    id: row.id,
    base_currency: row.base_currency,
    quote_currency: row.quote_currency,
    rate: { numerator: row.rate_numerator, denominator: row.rate_denominator },
    effective_from: row.effective_from,
    ...(row.effective_to ? { effective_to: row.effective_to } : {}),
  }));

  const pricingPlan = compileRatingPlan({ rateCards, modifiers, fxRates, currencyDecimals });
  return { pricingPlan, currencyDecimals, modelsById, modelsByPublicId, modifierNamesById };
}

export function computePriceVersionDigest(input: {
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
}): string {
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

export function convertSignedAtomsByActiveFx(input: {
  readonly atoms: bigint;
  readonly fromCurrency: CurrencyCode;
  readonly toCurrency: CurrencyCode;
  readonly activeFxRows: readonly ActiveFxRow[];
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pointsPerUsdFallback: bigint;
}): bigint | null {
  return kernelConvertSignedAtomsByActiveFx({
    atoms: input.atoms,
    fromCurrency: input.fromCurrency,
    toCurrency: input.toCurrency,
    fxRows: input.activeFxRows,
    decimalsMap: input.currencyDecimals,
    pointsPerUsdFallback: input.pointsPerUsdFallback,
  });
}
