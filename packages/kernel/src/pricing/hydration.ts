import type { AttrValue, Dimension, Operation } from "@gateway/ai/values";
import type { CurrencyCode } from "../money.ts";
import type { CompiledRatingPlan } from "./compiler.ts";
import type {
  ExecutionMode,
  ModifierMatch,
  PricingSide,
  PricingSpec,
  RateCard,
  Rational,
} from "./types.ts";

export type PricingModelSpec = {
  readonly id: string;
  readonly publicId: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
};

export type HydratablePriceVersionRow = {
  readonly id: string;
  readonly model_id: string | null;
  readonly operation: string;
  readonly side: PricingSide;
  readonly currency: string;
  readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  readonly rates: Partial<Record<Dimension, Rational>> | string;
  readonly ceilings: Partial<Record<Dimension, string>> | string;
  readonly pricing_spec: PricingSpec | string;
};

const CONTEXT_CEILING_DIMS: ReadonlySet<Dimension> = new Set<Dimension>([
  "input_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
]);

export function parseJsonField<T>(raw: T | string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }
  return raw;
}

function defaultCeilingForDimension(
  dim: Dimension,
  model?: { readonly contextWindow: number; readonly maxOutputTokens: number },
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

function parsePositiveCeiling(raw: string | undefined): bigint | null {
  if (!raw || !/^[1-9][0-9]*$/.test(raw)) return null;
  return BigInt(raw);
}

function modelTokenFloorForDimension(
  dim: Dimension,
  model?: { readonly contextWindow: number; readonly maxOutputTokens: number },
): bigint | null {
  if (!model) return null;
  if (dim === "output_tokens") return BigInt(Math.max(1, model.maxOutputTokens));
  if (CONTEXT_CEILING_DIMS.has(dim)) return BigInt(Math.max(1, model.contextWindow));
  return null;
}

export function backfillCardCeilings(
  card: RateCard,
  model?: { readonly contextWindow: number; readonly maxOutputTokens: number },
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

export function hydrateRateCard(
  row: HydratablePriceVersionRow,
  modelsById: ReadonlyMap<string, PricingModelSpec>,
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

export function hydrateModifierMatch(
  raw: Record<string, unknown>,
  modelsById: ReadonlyMap<string, PricingModelSpec>,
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

export function orgOverridePriority(modelId: string | null, operation: string): number {
  const exactModel = modelId !== null;
  const exactOp = Boolean(operation && operation !== "*");
  if (exactModel && exactOp) return -400;
  if (exactModel) return -300;
  if (exactOp) return -200;
  return -100;
}

function rateCardSpecificity(card: RateCard, model: string, operation: Operation): number {
  const exactModel = card.model === model;
  const wildModel = !card.model || card.model === "*";
  if (!exactModel && !wildModel) return 99;
  const exactOp = card.operation === operation;
  const wildOp = !card.operation || card.operation === "*";
  if (!exactOp && !wildOp) return 99;
  if (exactModel && exactOp) return 1;
  if (exactModel && wildOp) return 2;
  if (wildModel && exactOp) return 3;
  return 4;
}

export function resolveNativeSupplierCurrency(
  plan: CompiledRatingPlan,
  modelPublicId: string,
  operation: Operation,
  channelId?: string,
): CurrencyCode {
  if (channelId) {
    const channelLower = channelId.toLowerCase();
    const modLists = [
      plan.modifiersBySideModel.SUPPLIER.get(modelPublicId),
      plan.wildcardModifiersBySide.SUPPLIER,
    ];
    let bestModPriority = Number.POSITIVE_INFINITY;
    let bestModCurrency: CurrencyCode | null = null;
    for (const list of modLists) {
      if (!list) continue;
      for (const mod of list) {
        if (mod.raw.kind !== "EXACT_RATE_CARD" || !mod.raw.rate_card) continue;
        const m = mod.raw.match;
        if (m.channel_id?.toLowerCase() !== channelLower) continue;
        if (m.operation !== undefined && m.operation !== "*" && m.operation !== operation) continue;
        if (mod.raw.priority < bestModPriority) {
          bestModPriority = mod.raw.priority;
          bestModCurrency = mod.raw.rate_card.currency;
        }
      }
    }
    if (bestModCurrency) return bestModCurrency;
  }

  let bestSpec = 99;
  let bestCurrency: CurrencyCode | null = null;
  const inspect = (cards: readonly RateCard[] | undefined) => {
    if (!cards) return;
    for (const card of cards) {
      const spec = rateCardSpecificity(card, modelPublicId, operation);
      if (spec === 99) continue;
      if (spec < bestSpec) {
        bestSpec = spec;
        bestCurrency = card.currency;
      } else if (spec === bestSpec && card.currency === "USD") {
        bestCurrency = "USD";
      }
    }
  };
  inspect(plan.cardsBySideModel.SUPPLIER.get(modelPublicId));
  inspect(plan.wildcardCardsBySide.SUPPLIER);
  return bestCurrency ?? "USD";
}
