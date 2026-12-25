import type { Operation } from "@gateway/ai/values";
import { DEFAULT_CURRENCY_DECIMALS, type CurrencyDecimalsMap } from "../money.ts";
import { compileRatingPlan, type CompiledRatingPlan } from "./compiler.ts";
import {
  hydrateModifierMatch,
  hydrateRateCard,
  orgOverridePriority,
  parseJsonField,
  type HydratablePriceVersionRow,
  type PricingModelSpec,
} from "./hydration.ts";
import type {
  FxRateVersion,
  ModifierKind,
  ModifierLayer,
  ModifierMatch,
  PriceModifier,
  RateCard,
  StackingPolicy,
  TimeWindow,
} from "./types.ts";

export type HydratableCurrencyRow = {
  readonly code: string;
  readonly decimals: number;
};

export type HydratableFxRateRow = {
  readonly id: string;
  readonly base_currency: string;
  readonly quote_currency: string;
  readonly rate_numerator: string;
  readonly rate_denominator: string;
  readonly effective_from: string;
  readonly effective_to?: string | null | undefined;
};

export type HydratableModifierRow = {
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly layer: ModifierLayer;
  readonly kind: ModifierKind;
  readonly stacking: StackingPolicy;
  readonly priority: number;
  readonly enabled: boolean;
  readonly effective_from?: string | null | undefined;
  readonly effective_to?: string | null | undefined;
  readonly time_windows?: readonly TimeWindow[] | string | null | undefined;
  readonly match: Record<string, unknown> | string;
  readonly multiplier_numerator?: string | null | undefined;
  readonly multiplier_denominator?: string | null | undefined;
  readonly rate_card_price_version_id?: string | null | undefined;
};

export type HydratableOverrideRow = {
  readonly id: string;
  readonly organization_id: string;
  readonly model_id: string | null;
  readonly operation: string;
  readonly override_kind: "EXACT_PRICE" | "MULTIPLIER";
  readonly price_version_id: string | null;
  readonly multiplier_numerator: string | null;
  readonly multiplier_denominator: string | null;
  readonly enabled: boolean;
};

export type ModelRateCardMeta = {
  readonly modelId: string;
  readonly rateCardIds: readonly string[];
  readonly sourceDigests: readonly string[];
};

export type CompileRatingPlanFromRowsInput = {
  readonly currencyRows?: readonly HydratableCurrencyRow[] | undefined;
  readonly fxRows?: readonly HydratableFxRateRow[] | undefined;
  readonly activePriceRows: readonly HydratablePriceVersionRow[];
  readonly referencedPriceRows?: readonly HydratablePriceVersionRow[] | undefined;
  readonly modifierRows?: readonly HydratableModifierRow[] | undefined;
  readonly overrideRows?: readonly HydratableOverrideRow[] | undefined;
  readonly modelsById: ReadonlyMap<string, PricingModelSpec>;
  readonly requireCeilings?: boolean | undefined;
};

export type CompiledRatingPlanFromRows = {
  readonly pricingPlan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly referencedCardsById: ReadonlyMap<string, RateCard>;
  readonly modifierNamesById: ReadonlyMap<string, string>;
  readonly rateCardMetaByModelId: ReadonlyMap<string, ModelRateCardMeta>;
};

export function compileRatingPlanFromRows(
  input: CompileRatingPlanFromRowsInput,
): CompiledRatingPlanFromRows {
  const decimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of input.currencyRows ?? []) {
    decimalsMutable[row.code] = Number(row.decimals);
  }
  const currencyDecimals: CurrencyDecimalsMap = decimalsMutable;

  const rateCards: RateCard[] = [];
  const referencedCardsById = new Map<string, RateCard>();
  const metaAccum = new Map<string, { ids: string[]; digests: string[] }>();

  for (const row of input.activePriceRows) {
    const card = hydrateRateCard(row, input.modelsById);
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
      if (row.source_digest !== undefined && row.source_digest !== null) {
        acc.digests.push(row.source_digest);
      }
    }
  }
  for (const row of input.referencedPriceRows ?? []) {
    if (referencedCardsById.has(row.id)) continue;
    const card = hydrateRateCard(row, input.modelsById);
    if (card) referencedCardsById.set(card.id, card);
  }

  const rateCardMetaByModelId = new Map<string, ModelRateCardMeta>();
  for (const [modelId, acc] of metaAccum) {
    rateCardMetaByModelId.set(modelId, {
      modelId,
      rateCardIds: acc.ids,
      sourceDigests: acc.digests,
    });
  }

  const modifiers: PriceModifier[] = [];
  const modifierNamesById = new Map<string, string>();
  for (const row of input.modifierRows ?? []) {
    const rawMatch = parseJsonField<Record<string, unknown>>(row.match, {});
    const match = hydrateModifierMatch(rawMatch, input.modelsById);
    if (!match) continue;
    if (typeof row.name === "string") modifierNamesById.set(row.id, row.name);
    const timeWindows = parseJsonField<readonly TimeWindow[]>(row.time_windows, []);
    const base = {
      id: row.id,
      layer: row.layer,
      stacking: row.stacking,
      priority: row.priority,
      enabled: row.enabled,
      ...(row.effective_from ? { effective_from: row.effective_from } : {}),
      ...(row.effective_to ? { effective_to: row.effective_to } : {}),
      ...(timeWindows.length > 0 ? { time_windows: timeWindows } : {}),
      match,
    };
    if (row.kind === "MULTIPLIER") {
      if (!row.multiplier_numerator || !row.multiplier_denominator) continue;
      modifiers.push({
        ...base,
        kind: "MULTIPLIER",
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
      modifiers.push({ ...base, kind: "EXACT_RATE_CARD", rate_card: rateCard });
    }
  }

  for (const row of input.overrideRows ?? []) {
    const model = row.model_id ? input.modelsById.get(row.model_id) : undefined;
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

  const fxRates: FxRateVersion[] = (input.fxRows ?? []).map((row) => ({
    id: row.id,
    base_currency: row.base_currency,
    quote_currency: row.quote_currency,
    rate: { numerator: row.rate_numerator, denominator: row.rate_denominator },
    effective_from: row.effective_from,
    ...(row.effective_to ? { effective_to: row.effective_to } : {}),
  }));

  const pricingPlan = compileRatingPlan({
    rateCards,
    modifiers,
    fxRates,
    currencyDecimals,
    ...(input.requireCeilings !== undefined ? { requireCeilings: input.requireCeilings } : {}),
  });
  return {
    pricingPlan,
    currencyDecimals,
    referencedCardsById,
    modifierNamesById,
    rateCardMetaByModelId,
  };
}
