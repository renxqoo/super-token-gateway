import type { Dimension, Operation } from "@gateway/ai/values";
import {
  compileRatingPlan,
  DEFAULT_CURRENCY_DECIMALS,
  hydrateModifierMatch,
  hydrateRateCard,
  orgOverridePriority,
  parseJsonField,
  type CompiledRatingPlan,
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
import type { ModelPricingMeta } from "./pricing.ts";

export type PricingModelRef = PricingModelSpec;

type CurrencyRow = {
  code: string;
  decimals: number;
};

type FxRateRow = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
  effective_to: string | null;
};

type PriceVersionRow = {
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

type PricingModifierRow = {
  id: string;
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

type OrgPricingOverrideRow = {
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

export type CompiledGatewayPricing = {
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pricingMetaByModelId: ReadonlyMap<string, ModelPricingMeta>;
};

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

type NextTransitionRow = {
  delay_ms?: string | number | null;
};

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

export async function queryPricingRules(db: SQL): Promise<LoadedPricingRules> {
  const [activePriceRows, referencedPriceRows, modifierRows, overrideRows] = await Promise.all([
    db<PriceVersionRow[]>`
      SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
      FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency)
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest, effective_to
        FROM public.price_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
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
      WHERE latest.effective_to IS NULL OR latest.effective_to > now()
    `,
    db<PriceVersionRow[]>`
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
    `,
    db<PricingModifierRow[]>`
      SELECT id, layer, kind, stacking, priority, enabled,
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

export async function queryPricingTables(db: SQL): Promise<LoadedPricingTables> {
  const metadata = await queryPricingMetadata(db);
  const rules = await queryPricingRules(db);
  return {
    ...metadata,
    ...rules,
  };
}

function stableFieldText(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

export function computePricingTablesDigest(
  tables: LoadedPricingTables,
  modelsById: ReadonlyMap<string, PricingModelRef>,
): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update("m:");
  for (const model of modelsById.values()) {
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
      `${row.id}|${row.layer}|${row.kind}|${row.stacking}|${row.priority}|${row.enabled ? 1 : 0}|${row.effective_from ?? ""}|${row.effective_to ?? ""}|${stableFieldText(row.time_windows)}|${stableFieldText(row.match)}|${row.multiplier_numerator ?? ""}|${row.multiplier_denominator ?? ""}|${row.rate_card_price_version_id ?? ""};`,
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

export function compileGatewayPricing(
  tables: LoadedPricingTables,
  modelsById: ReadonlyMap<string, PricingModelRef>,
): CompiledGatewayPricing {
  const currencyDecimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of tables.currencyRows) {
    currencyDecimalsMutable[row.code] = Number(row.decimals);
  }
  const currencyDecimals: CurrencyDecimalsMap = currencyDecimalsMutable;

  const rateCards: RateCard[] = [];
  const referencedCardsById = new Map<string, RateCard>();
  const metaAccum = new Map<string, { ids: string[]; digests: string[] }>();

  for (const row of tables.activePriceRows) {
    const card = hydrateRateCard(row, modelsById);
    if (!card) continue;
    rateCards.push(card);
    referencedCardsById.set(card.id, card);
    if (row.model_id) {
      let acc = metaAccum.get(row.model_id);
      if (!acc) {
        acc = { ids: [], digests: [] };
        metaAccum.set(row.model_id, acc);
      }
      acc.ids.push(row.id);
      acc.digests.push(row.source_digest);
    }
  }

  for (const row of tables.referencedPriceRows) {
    if (referencedCardsById.has(row.id)) continue;
    const card = hydrateRateCard(row, modelsById);
    if (card) referencedCardsById.set(card.id, card);
  }

  const pricingMetaByModelId = new Map<string, ModelPricingMeta>();
  for (const [modelId, acc] of metaAccum) {
    pricingMetaByModelId.set(modelId, {
      modelId,
      rateCardIds: acc.ids,
      sourceDigests: acc.digests,
    });
  }

  const modifiers: PriceModifier[] = [];
  for (const row of tables.modifierRows) {
    const rawMatch = parseJsonField<RawModifierMatch>(row.match, {});
    const match = hydrateModifierMatch(rawMatch, modelsById);
    if (!match) continue;
    const timeWindows = parseJsonField<readonly TimeWindow[]>(row.time_windows, []);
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

  for (const row of tables.overrideRows) {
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

  const fxRates: FxRateVersion[] = tables.fxRows.map((row) => ({
    id: row.id,
    base_currency: row.base_currency,
    quote_currency: row.quote_currency,
    rate: {
      numerator: row.rate_numerator,
      denominator: row.rate_denominator,
    },
    effective_from: row.effective_from,
    ...(row.effective_to ? { effective_to: row.effective_to } : {}),
  }));

  const pricingPlan = compileRatingPlan({
    rateCards,
    modifiers,
    fxRates,
    currencyDecimals,
  });

  return { pricingPlan, currencyDecimals, pricingMetaByModelId };
}
