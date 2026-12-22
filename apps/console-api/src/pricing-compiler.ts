import type { AttrValue, Dimension, Operation } from "@gateway/ai/values";
import type { ModelPricingRates } from "@gateway/contracts";
import {
  compileRatingPlan,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  DEFAULT_CURRENCY_DECIMALS,
  formatDecimalRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  reduceRational,
  type CompiledRatingPlan,
  type CurrencyCode,
  type CurrencyDecimalsMap,
  type ExecutionMode,
  type FxRateVersion,
  type ModifierKind,
  type ModifierLayer,
  type ModifierMatch,
  type PriceModifier,
  type PricingSide,
  type PricingSpec,
  type RateCard,
  type Rational,
  type StackingPolicy,
  type TimeWindow,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { parseJsonField } from "./http.ts";

export type PricingModelRef = {
  readonly id: string;
  readonly publicId: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
};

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

function defaultCeilingForDimension(
  dim: Dimension,
  model?: { contextWindow: number; maxOutputTokens: number },
): string {
  switch (dim) {
    case "output_tokens":
      return String(Math.max(1, model?.maxOutputTokens ?? 16_384));
    case "images":
      return "10";
    case "video_seconds":
      return "600";
    case "audio_seconds":
      return "3600";
    case "audio_ms":
    case "video_ms":
    case "music_ms":
      return "3600000";
    case "characters":
      return "1000000";
    case "requests":
      return "1";
    case "pages":
      return "1000";
    case "search_units":
    case "web_search_calls":
    case "code_interpreter_sessions":
    case "file_search_calls":
      return "100";
    default:
      return String(Math.max(1, model?.contextWindow ?? 128_000));
  }
}

const CONTEXT_CEILING_DIMS: ReadonlySet<Dimension> = new Set<Dimension>([
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
]);

function parsePositiveCeiling(raw: string | undefined): bigint | null {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  return BigInt(raw);
}

function modelTokenFloorForDimension(
  dim: Dimension,
  model?: { contextWindow: number; maxOutputTokens: number },
): bigint | null {
  if (!model) return null;
  if (dim === "output_tokens") return BigInt(Math.max(1, model.maxOutputTokens));
  if (CONTEXT_CEILING_DIMS.has(dim)) return BigInt(Math.max(1, model.contextWindow));
  return null;
}

export function backfillCardCeilings(
  card: RateCard,
  model?: { contextWindow: number; maxOutputTokens: number },
): RateCard {
  const needed = new Set<Dimension>();
  for (const dim of Object.keys(card.rates)) needed.add(dim as Dimension);
  if (card.progressive) {
    for (const dim of Object.keys(card.progressive)) needed.add(dim as Dimension);
  }
  if (card.cliff) {
    for (const dim of card.cliff.driver) needed.add(dim);
    for (const tier of card.cliff.tiers) {
      for (const dim of Object.keys(tier.rates)) needed.add(dim as Dimension);
      if (tier.reasoning_rate) needed.add("output_tokens");
    }
  }
  if (card.matrix) {
    for (const entry of card.matrix) {
      for (const dim of Object.keys(entry.rates)) needed.add(dim as Dimension);
      if (entry.reasoning_rate) needed.add("output_tokens");
    }
  }
  if (card.reasoning_rate) needed.add("output_tokens");
  if (card.formula) {
    needed.add("input_tokens");
    needed.add("output_tokens");
    needed.add("cached_input_tokens");
  }
  if (card.basis === "REQUEST_COMPLETION") needed.add("requests");
  if (card.basis === "INPUT_CHARACTERS") needed.add("characters");

  let ceilings = card.ceilings;
  let changed = false;
  for (const dim of needed) {
    const existingRaw = ceilings[dim];
    if (existingRaw === undefined) {
      if (!changed) {
        ceilings = { ...ceilings };
        changed = true;
      }
      ceilings[dim] = defaultCeilingForDimension(dim, model);
      continue;
    }
    const floor = modelTokenFloorForDimension(dim, model);
    if (floor !== null) {
      const existing = parsePositiveCeiling(existingRaw);
      if (existing !== null && existing < floor) {
        if (!changed) {
          ceilings = { ...ceilings };
          changed = true;
        }
        ceilings[dim] = floor.toString();
      }
    }
  }
  return changed ? { ...card, ceilings } : card;
}

export function hydrateRateCardFromRow(
  row: PriceVersionDbRow,
  modelsById: ReadonlyMap<string, PricingModelRef>,
): RateCard | null {
  const model = row.model_id ? modelsById.get(row.model_id) : undefined;
  if (row.model_id !== null && !model) return null;
  const rates = parseJsonField<Partial<Record<Dimension, Rational>>>(row.rates, {});
  const ceilings = parseJsonField<Partial<Record<Dimension, string>>>(row.ceilings, {});
  const spec = parseJsonField<PricingSpec>(row.pricing_spec, {});
  const card: RateCard = {
    id: row.id,
    side: row.side,
    currency: row.currency,
    basis: row.basis,
    model: model ? model.publicId : "*",
    operation: row.operation as Operation | "*",
    rates,
    ceilings,
    ...(spec.media_pricing !== undefined ? { media_pricing: spec.media_pricing } : {}),
    ...(spec.quantizers !== undefined ? { quantizers: spec.quantizers } : {}),
    ...(spec.cliff !== undefined ? { cliff: spec.cliff } : {}),
    ...(spec.progressive !== undefined ? { progressive: spec.progressive } : {}),
    ...(spec.matrix !== undefined ? { matrix: spec.matrix } : {}),
    ...(spec.reasoning_rate !== undefined ? { reasoning_rate: spec.reasoning_rate } : {}),
    ...(spec.min_charge_atoms !== undefined ? { min_charge_atoms: spec.min_charge_atoms } : {}),
    ...(spec.max_charge_atoms !== undefined ? { max_charge_atoms: spec.max_charge_atoms } : {}),
    ...(spec.formula !== undefined ? { formula: spec.formula } : {}),
  };
  return backfillCardCeilings(card, model);
}

function hydrateModifierMatch(
  raw: RawModifierMatch,
  modelsById: ReadonlyMap<string, PricingModelRef>,
): ModifierMatch | null {
  const match: ModifierMatch = {};
  if (raw.side === "CUSTOMER" || raw.side === "SUPPLIER") match.side = raw.side;
  if (typeof raw.currency === "string" && raw.currency.length > 0) match.currency = raw.currency;
  if (typeof raw.model === "string" && raw.model.length > 0) {
    match.model = raw.model;
  } else if (typeof raw.model_id === "string" && raw.model_id.length > 0) {
    const resolved = modelsById.get(raw.model_id);
    if (!resolved) return null;
    match.model = resolved.publicId;
  }
  if (typeof raw.operation === "string" && raw.operation.length > 0) {
    match.operation = raw.operation as Operation | "*";
  }
  if (raw.execution_mode === "SYNC" || raw.execution_mode === "BATCH") {
    match.execution_mode = raw.execution_mode as ExecutionMode;
  }
  if (typeof raw.service_tier === "string" && raw.service_tier.length > 0) {
    match.service_tier = raw.service_tier;
  }
  if (typeof raw.region === "string" && raw.region.length > 0) match.region = raw.region;
  if (typeof raw.billing_account_id === "string" && raw.billing_account_id.length > 0) {
    match.billing_account_id = raw.billing_account_id;
  } else if (typeof raw.organization_id === "string" && raw.organization_id.length > 0) {
    match.billing_account_id = raw.organization_id;
  }
  if (typeof raw.customer_group_id === "string" && raw.customer_group_id.length > 0) {
    match.customer_group_id = raw.customer_group_id;
  }
  if (typeof raw.channel_id === "string" && raw.channel_id.length > 0) {
    match.channel_id = raw.channel_id;
  }
  if (typeof raw.upstream_account_id === "string" && raw.upstream_account_id.length > 0) {
    match.upstream_account_id = raw.upstream_account_id;
  }
  if (raw.attrs && typeof raw.attrs === "object" && !Array.isArray(raw.attrs)) {
    const attrs: Record<string, AttrValue> = {};
    for (const [k, v] of Object.entries(raw.attrs as Record<string, unknown>)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        attrs[k] = v;
      }
    }
    if (Object.keys(attrs).length > 0) match.attrs = attrs;
  }
  return match;
}

export async function loadCurrencyDecimalsMap(db: SQL): Promise<CurrencyDecimalsMap> {
  const rows = await db<CurrencyRow[]>`SELECT code, decimals FROM public.currencies`;
  const map: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of rows) map[row.code] = Number(row.decimals);
  return map;
}

function orgOverridePriority(modelId: string | null, operation: string): number {
  const exactModel = modelId !== null;
  const exactOp = Boolean(operation && operation !== "*");
  if (exactModel && exactOp) return -400;
  if (exactModel) return -300;
  if (exactOp) return -200;
  return -100;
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
      SELECT DISTINCT ON (model_id, operation, side, currency)
        id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
      FROM public.price_versions
      WHERE effective_from <= ${cutoffIso}::timestamptz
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
    `,
    db<PriceVersionDbRow[]>`
      SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest
      FROM public.price_versions
      WHERE id IN (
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
    const card = hydrateRateCardFromRow(row, modelsById);
    if (!card) continue;
    rateCards.push(card);
    referencedCardsById.set(card.id, card);
  }
  for (const row of referencedPriceRows) {
    if (referencedCardsById.has(row.id)) continue;
    const card = hydrateRateCardFromRow(row, modelsById);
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
    modifierNamesById.set(row.id, `Organization Override (${row.override_kind})`);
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

export function convertLegacyRatesToPriceVersionPayload(
  rates: ModelPricingRates,
  currency: CurrencyCode,
  decimalsMap?: CurrencyDecimalsMap,
): {
  rates: Partial<Record<Dimension, Rational>>;
  ceilings: Partial<Record<Dimension, string>>;
  pricingSpec: PricingSpec;
} {
  const dimRates: Partial<Record<Dimension, Rational>> = {};
  const ceilings: Partial<Record<Dimension, string>> = {};
  const pricingSpec: PricingSpec = {};

  if (rates.input !== undefined) {
    dimRates.input_tokens = perMillionRateToAtomRational(rates.input, currency, decimalsMap);
  }
  if (rates.output !== undefined) {
    dimRates.output_tokens = perMillionRateToAtomRational(rates.output, currency, decimalsMap);
  }
  if (rates.cache_read !== undefined) {
    dimRates.cached_input_tokens = perMillionRateToAtomRational(
      rates.cache_read,
      currency,
      decimalsMap,
    );
  }
  if (rates.cache_write_5m !== undefined) {
    dimRates.cache_write_5m_tokens = perMillionRateToAtomRational(
      rates.cache_write_5m,
      currency,
      decimalsMap,
    );
  }
  if (rates.cache_write_1h !== undefined) {
    dimRates.cache_write_1h_tokens = perMillionRateToAtomRational(
      rates.cache_write_1h,
      currency,
      decimalsMap,
    );
  }
  if (rates.image !== undefined) {
    dimRates.images = perUnitRateToAtomRational(rates.image, currency, decimalsMap);
  }
  if (rates.reasoning !== undefined) {
    pricingSpec.reasoning_rate = perMillionRateToAtomRational(
      rates.reasoning,
      currency,
      decimalsMap,
    );
  }
  return { rates: dimRates, ceilings, pricingSpec };
}

export function atomRationalToDisplayRateString(
  rate: Rational | undefined,
  options: {
    readonly currency: CurrencyCode;
    readonly perMillion: boolean;
    readonly decimalsMap?: CurrencyDecimalsMap | undefined;
    readonly fxAtomRate?: { readonly numerator: bigint; readonly denominator: bigint } | undefined;
  },
): string | undefined {
  if (!rate) return undefined;
  const decimals = resolveCurrencyDecimals(options.currency, options.decimalsMap);
  const scale = 10n ** BigInt(decimals);
  let num = BigInt(rate.numerator) * (options.perMillion ? 1_000_000n : 1n);
  let den = BigInt(rate.denominator) * scale;
  if (options.fxAtomRate) {
    num *= options.fxAtomRate.numerator;
    den *= options.fxAtomRate.denominator;
  }
  return formatDecimalRational(reduceRational(num, den));
}

export function extractLegacyRatesFromPriceVersion(
  rawRates: Partial<Record<Dimension, Rational>> | string | null,
  rawSpec: PricingSpec | string | null,
  currency: CurrencyCode,
  decimalsMap?: CurrencyDecimalsMap,
): ModelPricingRates | null {
  const rates = parseJsonField<Partial<Record<Dimension, Rational>> | null>(rawRates, null);
  const spec = parseJsonField<PricingSpec | null>(rawSpec, null);
  if (!rates && !spec) return null;
  const out: {
    input?: string;
    output?: string;
    cache_read?: string;
    cache_write_5m?: string;
    cache_write_1h?: string;
    image?: string;
    reasoning?: string;
  } = {};
  const fmt = (r: Rational | undefined, perMillion: boolean) =>
    atomRationalToDisplayRateString(r, { currency, perMillion, decimalsMap });
  const input = fmt(rates?.input_tokens, true);
  const output = fmt(rates?.output_tokens, true);
  const cacheRead = fmt(rates?.cached_input_tokens, true);
  const cacheWrite5m = fmt(rates?.cache_write_5m_tokens, true);
  const cacheWrite1h = fmt(rates?.cache_write_1h_tokens, true);
  const image = fmt(rates?.images, false);
  const reasoning = fmt(spec?.reasoning_rate, true);
  if (input !== undefined) out.input = input;
  if (output !== undefined) out.output = output;
  if (cacheRead !== undefined) out.cache_read = cacheRead;
  if (cacheWrite5m !== undefined) out.cache_write_5m = cacheWrite5m;
  if (cacheWrite1h !== undefined) out.cache_write_1h = cacheWrite1h;
  if (image !== undefined) out.image = image;
  if (reasoning !== undefined) out.reasoning = reasoning;
  return Object.keys(out).length > 0 ? out : null;
}

export function convertSignedAtomsByActiveFx(input: {
  readonly atoms: bigint;
  readonly fromCurrency: CurrencyCode;
  readonly toCurrency: CurrencyCode;
  readonly activeFxRows: readonly ActiveFxRow[];
  readonly currencyDecimals: CurrencyDecimalsMap;
  readonly pointsPerUsdFallback: bigint;
}): bigint | null {
  const { atoms, fromCurrency, toCurrency, activeFxRows, currencyDecimals, pointsPerUsdFallback } =
    input;
  if (atoms === 0n) return 0n;
  if (fromCurrency === toCurrency) return atoms;

  const sign = atoms < 0n ? -1n : 1n;
  const absAtoms = atoms < 0n ? -atoms : atoms;

  const findPair = (base: string, quote: string): { num: bigint; den: bigint } | null => {
    const direct = activeFxRows.find((r) => r.base_currency === base && r.quote_currency === quote);
    if (direct) return { num: BigInt(direct.rate_numerator), den: BigInt(direct.rate_denominator) };
    const inverse = activeFxRows.find(
      (r) => r.base_currency === quote && r.quote_currency === base,
    );
    if (inverse) {
      return { num: BigInt(inverse.rate_denominator), den: BigInt(inverse.rate_numerator) };
    }
    if (base === "USD" && quote === "POINTS") return { num: pointsPerUsdFallback, den: 1n };
    if (base === "POINTS" && quote === "USD") return { num: 1n, den: pointsPerUsdFallback };
    return null;
  };

  const applyRate = (
    value: bigint,
    base: string,
    quote: string,
    rate: { num: bigint; den: bigint },
  ): bigint =>
    convertAtomsWithFx({
      atoms: value,
      rateNumerator: rate.num,
      rateDenominator: rate.den,
      baseDecimals: resolveCurrencyDecimals(base, currencyDecimals),
      quoteDecimals: resolveCurrencyDecimals(quote, currencyDecimals),
      rounding: "floor",
    });

  const direct = findPair(fromCurrency, toCurrency);
  if (direct) return sign * applyRate(absAtoms, fromCurrency, toCurrency, direct);
  if (fromCurrency !== "USD" && toCurrency !== "USD") {
    const toUsd = findPair(fromCurrency, "USD");
    const fromUsd = findPair("USD", toCurrency);
    if (toUsd && fromUsd) {
      const usdMid = applyRate(absAtoms, fromCurrency, "USD", toUsd);
      return sign * applyRate(usdMid, "USD", toCurrency, fromUsd);
    }
  }
  return null;
}
