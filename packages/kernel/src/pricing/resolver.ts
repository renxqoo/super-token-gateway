import { DomainError } from "../errors.ts";
import { currencyDecimals, SERVICE_POINTS } from "../money.ts";
import { compileFormulaSpec } from "./formula-ast.ts";
import {
  applyLayerModifiers,
  applyMatrix,
  cardSpecificity,
  imageSizeTier,
  isModifierActiveAt,
  matchesPricingRoute,
  matchesPricingRouteScope,
  modifierMatches,
} from "./modifier-match.ts";
import { formatRational, multiplyRational } from "./rational.ts";
import { matchesEffectiveRange, parseIsoTimestampMs } from "./time.ts";
import type { CompiledFxRate, CompiledModifier, CompiledRatingPlan } from "./compiler.ts";
import type { PricingContext, PricingSnapshot, RateCard } from "./types.ts";

export { isModifierActiveAt, matchesPricingRoute, matchesPricingRouteScope };

export function findActiveFx(
  plan: CompiledRatingPlan,
  baseCurrency: string,
  quoteCurrency: string,
  ratedAtMs: number,
): CompiledFxRate | null {
  const candidates = plan.fxByQuote.get(quoteCurrency);
  if (!candidates) return null;
  let best: CompiledFxRate | null = null;
  let tie = false;
  for (const fx of candidates) {
    if (fx.raw.base_currency !== baseCurrency) continue;
    if (!matchesEffectiveRange(ratedAtMs, fx.fromMs, fx.toMs)) continue;
    if (!best) {
      best = fx;
      continue;
    }
    const bestFrom = best.fromMs ?? -Infinity;
    const curFrom = fx.fromMs ?? -Infinity;
    if (curFrom > bestFrom) {
      best = fx;
      tie = false;
    } else if (curFrom === bestFrom) {
      tie = true;
    }
  }
  if (tie) {
    throw new DomainError(
      "ambiguous_pricing",
      `Multiple active FX rates match ${baseCurrency}->${quoteCurrency}`,
    );
  }
  return best;
}

function selectBaseCard(
  plan: CompiledRatingPlan,
  context: PricingContext,
  ratedAtMs: number,
): { card: RateCard; fx: CompiledFxRate | null } {
  const exactModelCards = plan.cardsBySideModel[context.side].get(context.model) ?? [];
  const wildcardCards = plan.wildcardCardsBySide[context.side];
  let bestDirectPrio = 99;
  let bestDirect: RateCard | null = null;
  let directTie = false;

  let bestFxPrio = 99;
  let bestFxCard: RateCard | null = null;
  let bestFx: CompiledFxRate | null = null;
  let fxTie = false;

  const inspectDirect = (list: readonly RateCard[]) => {
    for (let i = 0; i < list.length; i++) {
      const card = list[i]!;
      if (card.currency !== context.currency) continue;
      const prio = cardSpecificity(card, context.model, context.operation);
      if (prio === 99) continue;
      if (prio < bestDirectPrio) {
        bestDirectPrio = prio;
        bestDirect = card;
        directTie = false;
      } else if (prio === bestDirectPrio && bestDirect && bestDirect.id !== card.id) {
        directTie = true;
      }
    }
  };

  inspectDirect(exactModelCards);
  inspectDirect(wildcardCards);

  if (bestDirect) {
    if (directTie) {
      throw new DomainError(
        "ambiguous_pricing",
        `Multiple rate cards match ${context.model}/${context.operation} in ${context.currency}`,
      );
    }
    return { card: bestDirect, fx: null };
  }

  const inspectFx = (list: readonly RateCard[]) => {
    for (let i = 0; i < list.length; i++) {
      const card = list[i]!;
      if (card.currency === context.currency) continue;
      const prio = cardSpecificity(card, context.model, context.operation);
      if (prio === 99) continue;
      const fx = findActiveFx(plan, card.currency, context.currency, ratedAtMs);
      if (!fx) continue;
      if (prio < bestFxPrio) {
        bestFxPrio = prio;
        bestFxCard = card;
        bestFx = fx;
        fxTie = false;
      } else if (prio === bestFxPrio && bestFxCard && bestFxCard.id !== card.id) {
        fxTie = true;
      }
    }
  };

  inspectFx(exactModelCards);
  inspectFx(wildcardCards);

  if (bestFxCard && bestFx) {
    if (fxTie) {
      throw new DomainError(
        "ambiguous_pricing",
        `Multiple FX-derived rate cards match ${context.model}/${context.operation} for ${context.currency}`,
      );
    }
    return { card: bestFxCard, fx: bestFx };
  }
  throw new DomainError(
    "tariff_unavailable",
    `No rate card available for ${context.model}/${context.operation} in ${context.currency}`,
  );
}

export type PricingResolutionOptions = { requireUniformRates?: boolean | "per_image_size" };

function resolveFromBaseCard(
  plan: CompiledRatingPlan,
  baseCard: RateCard,
  initialFx: CompiledFxRate | null,
  context: PricingContext,
  ratedAtMs: number,
  requireUniformRates: PricingResolutionOptions["requireUniformRates"] = false,
): PricingSnapshot {
  let activeCard = baseCard;
  let activeFx = initialFx;

  const modelMods = plan.modifiersBySideModel[context.side].get(context.model);
  const wildMods = plan.wildcardModifiersBySide[context.side];
  const productMods: CompiledModifier[] = [];
  const commercialMods: CompiledModifier[] = [];

  const collect = (list: readonly CompiledModifier[] | undefined) => {
    if (!list) return;
    for (let i = 0; i < list.length; i++) {
      const mod = list[i]!;
      if (mod.raw.rate_card?.currency === SERVICE_POINTS && context.currency !== SERVICE_POINTS) {
        continue;
      }
      if (!modifierMatches(mod, context, ratedAtMs, Boolean(requireUniformRates))) continue;
      if (mod.raw.layer === "PRODUCT") productMods.push(mod);
      else commercialMods.push(mod);
    }
  };
  collect(modelMods);
  collect(wildMods);

  const productRes = applyLayerModifiers(productMods, "PRODUCT");
  const commercialRes = applyLayerModifiers(commercialMods, "COMMERCIAL");

  let appliedProduct = productRes.applied;
  if (commercialRes.exactCardMod?.raw.rate_card) {
    activeCard = commercialRes.exactCardMod.raw.rate_card;
    if (productRes.exactCardMod) {
      appliedProduct = productRes.applied.filter((m) => m.id !== productRes.exactCardMod!.raw.id);
    }
  } else if (productRes.exactCardMod?.raw.rate_card) {
    activeCard = productRes.exactCardMod.raw.rate_card;
  }

  if (activeCard.currency === context.currency) {
    activeFx = null;
  } else {
    activeFx = findActiveFx(plan, activeCard.currency, context.currency, ratedAtMs);
    if (!activeFx) {
      throw new DomainError(
        "tariff_unavailable",
        `No active FX rate from ${activeCard.currency} to ${context.currency}`,
      );
    }
  }

  if (requireUniformRates && activeCard.matrix?.length) {
    const bySize =
      requireUniformRates === "per_image_size" &&
      context.attrs?.size !== undefined &&
      activeCard.matrix.every(
        ({ match }) => Object.keys(match).length === 1 && Object.hasOwn(match, "image_size_tier"),
      );
    if (
      !bySize ||
      activeCard.cliff ||
      (Object.keys(activeCard.rates).length === 0 &&
        !activeCard.matrix.some(
          ({ match }) => match.image_size_tier === imageSizeTier(context.attrs?.size),
        ))
    ) {
      throw new DomainError("non_uniform_pricing", "A price matrix depends on request attributes");
    }
  }
  const matrixApplied = applyMatrix(activeCard, context.attrs);
  const effectiveCard = matrixApplied.card;

  let combined = multiplyRational(productRes.multiplier, commercialRes.multiplier);
  if (activeFx) {
    combined = multiplyRational(combined, activeFx.atomRate);
  }

  let baselineSupplierSnapshot: PricingSnapshot | undefined;
  let formulaContext: PricingSnapshot["formula_context"];
  if (effectiveCard.formula) {
    formulaContext = {
      model: context.model,
      operation: context.operation,
      ...(context.service_tier !== undefined ? { service_tier: context.service_tier } : {}),
      ...(context.execution_mode !== undefined ? { execution_mode: context.execution_mode } : {}),
      ...(context.attrs !== undefined ? { attrs: context.attrs } : {}),
    };
    const compiledFormula = compileFormulaSpec(effectiveCard.formula, effectiveCard.side);
    if (compiledFormula.usesSupplierCost && context.side === "CUSTOMER") {
      baselineSupplierSnapshot = resolvePricingSnapshot(plan, {
        side: "SUPPLIER",
        model: context.model,
        operation: context.operation,
        currency: effectiveCard.currency,
        rated_at: context.rated_at,
        ...(context.execution_mode !== undefined ? { execution_mode: context.execution_mode } : {}),
        ...(context.service_tier !== undefined ? { service_tier: context.service_tier } : {}),
        ...(context.region !== undefined ? { region: context.region } : {}),
        ...(context.attrs !== undefined ? { attrs: context.attrs } : {}),
      });
    }
  }

  return {
    version: 1,
    rated_at: context.rated_at,
    side: context.side,
    currency: context.currency,
    base_currency: effectiveCard.currency,
    base_currency_decimals: currencyDecimals(effectiveCard.currency, plan.currencyDecimals),
    rate_card_id: effectiveCard.id,
    basis: effectiveCard.basis,
    effective_card: effectiveCard,
    matched_matrix_index: matrixApplied.matchedIndex,
    applied_modifiers: [...appliedProduct, ...commercialRes.applied],
    fx_version_id: activeFx ? activeFx.raw.id : null,
    fx_rate: activeFx ? activeFx.raw.rate : null,
    atom_fx_rate: activeFx ? formatRational(activeFx.atomRate) : null,
    combined_multiplier: formatRational(combined),
    ...(baselineSupplierSnapshot !== undefined
      ? { baseline_supplier_snapshot: baselineSupplierSnapshot }
      : {}),
    ...(formulaContext !== undefined ? { formula_context: formulaContext } : {}),
  };
}

export function resolvePricingSnapshot(
  plan: CompiledRatingPlan,
  context: PricingContext,
): PricingSnapshot {
  const ratedAtMs = parseIsoTimestampMs(context.rated_at);
  const base = selectBaseCard(plan, context, ratedAtMs);
  return resolveFromBaseCard(plan, base.card, base.fx, context, ratedAtMs);
}

export function resolvePricingSnapshotForCard(
  plan: CompiledRatingPlan,
  baseCard: RateCard,
  context: PricingContext,
  options?: PricingResolutionOptions,
): PricingSnapshot {
  if (baseCard.side !== context.side) {
    throw new DomainError(
      "tariff_unavailable",
      `Rate card side ${baseCard.side} does not match context side ${context.side}`,
    );
  }
  const ratedAtMs = parseIsoTimestampMs(context.rated_at);
  return resolveFromBaseCard(
    plan,
    baseCard,
    null,
    context,
    ratedAtMs,
    options?.requireUniformRates,
  );
}
