import { DomainError } from "../errors.ts";
import { compareRational, multiplyRational, UNIT_RATIONAL } from "./rational.ts";
import { matchesCompiledTimeWindow, matchesEffectiveRange } from "./time.ts";
import type { CompiledModifier } from "./compiler.ts";
import type {
  AppliedModifier,
  ExactRational,
  MatrixEntry,
  ModifierMatch,
  PricingContext,
  RateCard,
} from "./types.ts";

export function cardSpecificity(card: RateCard, model: string, operation: string): number {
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

export function imageSizeTier(size: unknown): string {
  if (typeof size !== "string") return "1K";
  if (/^[24]k$/i.test(size)) return size.toUpperCase();
  const dimensions = /^(\d{1,6})[xX](\d{1,6})$/.exec(size);
  if (!dimensions) return "1K";
  const longest = Math.max(Number(dimensions[1]), Number(dimensions[2]));
  return longest > 3072 ? "4K" : longest > 1536 ? "2K" : "1K";
}

export function applyMatrix(
  card: RateCard,
  attrs: Record<string, string | number | boolean> | undefined,
): { card: RateCard; matchedIndex: number | null } {
  const matrix = card.matrix;
  if (!matrix || matrix.length === 0) {
    return { card, matchedIndex: null };
  }
  let bestSpec = -1;
  let bestIndex = -1;
  let tie = false;
  for (let i = 0; i < matrix.length; i++) {
    const row: MatrixEntry = matrix[i]!;
    const keys = Object.keys(row.match);
    let matched = true;
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j]!;
      const value =
        k === "image_size_tier"
          ? imageSizeTier(attrs?.size)
          : attrs && Object.hasOwn(attrs, k)
            ? attrs[k]
            : undefined;
      if (value !== row.match[k]) {
        matched = false;
        break;
      }
    }
    if (!matched) continue;
    if (keys.length > bestSpec) {
      bestSpec = keys.length;
      bestIndex = i;
      tie = false;
    } else if (keys.length === bestSpec) {
      tie = true;
    }
  }
  if (bestIndex < 0) {
    const hasBaseRates =
      Object.keys(card.rates).length > 0 ||
      card.reasoning_rate !== undefined ||
      card.cliff !== undefined ||
      card.formula !== undefined ||
      (card.progressive !== undefined && Object.keys(card.progressive).length > 0);
    if (!hasBaseRates) {
      throw new DomainError(
        "tariff_unavailable",
        `No pricing matrix entry matched request attributes on ${card.id}`,
      );
    }
    const stripped: RateCard = { ...card };
    delete stripped.matrix;
    return { card: stripped, matchedIndex: null };
  }
  if (tie) {
    throw new DomainError(
      "ambiguous_pricing",
      `Multiple equally specific matrix entries matched on ${card.id}`,
    );
  }
  const winner = matrix[bestIndex]!;
  let nextProgressive = card.progressive;
  if (card.progressive) {
    const filtered: NonNullable<RateCard["progressive"]> = { ...card.progressive };
    for (const dim of Object.keys(winner.rates)) {
      delete filtered[dim as keyof typeof filtered];
    }
    nextProgressive = Object.keys(filtered).length > 0 ? filtered : undefined;
  }
  const merged: RateCard = {
    ...card,
    rates: { ...card.rates, ...winner.rates },
    ...(winner.quantizers ? { quantizers: { ...card.quantizers, ...winner.quantizers } } : {}),
    ...(winner.reasoning_rate ? { reasoning_rate: winner.reasoning_rate } : {}),
    ...(winner.min_charge_atoms !== undefined ? { min_charge_atoms: winner.min_charge_atoms } : {}),
    ...(winner.max_charge_atoms !== undefined ? { max_charge_atoms: winner.max_charge_atoms } : {}),
  };
  delete merged.matrix;
  if (nextProgressive) merged.progressive = nextProgressive;
  else delete merged.progressive;
  return { card: merged, matchedIndex: bestIndex };
}

export function isModifierActiveAt(mod: CompiledModifier, ratedAtMs: number): boolean {
  if (!matchesEffectiveRange(ratedAtMs, mod.fromMs, mod.toMs)) return false;
  if (mod.timeWindows.length === 0) return true;
  for (let i = 0; i < mod.timeWindows.length; i++) {
    if (matchesCompiledTimeWindow(ratedAtMs, mod.timeWindows[i]!)) {
      return true;
    }
  }
  return false;
}

export function matchesPricingRoute(
  match: ModifierMatch,
  context: Pick<
    PricingContext,
    "model" | "operation" | "execution_mode" | "channel_id" | "upstream_account_id"
  >,
): boolean {
  return (
    (match.model === undefined || match.model === "*" || match.model === context.model) &&
    (match.operation === undefined ||
      match.operation === "*" ||
      match.operation === context.operation) &&
    (match.execution_mode === undefined ||
      match.execution_mode === (context.execution_mode ?? "SYNC")) &&
    (match.channel_id === undefined ||
      match.channel_id.toLowerCase() === context.channel_id?.toLowerCase()) &&
    (match.upstream_account_id === undefined ||
      match.upstream_account_id.toLowerCase() === context.upstream_account_id?.toLowerCase())
  );
}

export function matchesPricingRouteScope(
  match: ModifierMatch,
  context: Pick<
    PricingContext,
    | "side"
    | "currency"
    | "model"
    | "operation"
    | "execution_mode"
    | "billing_account_id"
    | "customer_group_id"
    | "channel_id"
    | "upstream_account_id"
  >,
): boolean {
  return (
    (match.side === undefined || match.side === context.side) &&
    (match.currency === undefined || match.currency === context.currency) &&
    matchesPricingRoute(match, context) &&
    (match.billing_account_id === undefined ||
      match.billing_account_id.toLowerCase() === context.billing_account_id?.toLowerCase()) &&
    (match.customer_group_id === undefined || match.customer_group_id === context.customer_group_id)
  );
}

export function modifierMatches(
  mod: CompiledModifier,
  context: PricingContext,
  ratedAtMs: number,
  requireUniformRates: boolean,
): boolean {
  if (!isModifierActiveAt(mod, ratedAtMs)) return false;
  const m = mod.raw.match;
  if (!matchesPricingRouteScope(m, context)) return false;
  if (
    requireUniformRates &&
    (m.service_tier !== undefined || m.region !== undefined || mod.attrEntries.length > 0)
  ) {
    throw new DomainError("non_uniform_pricing", "A price modifier depends on request attributes");
  }
  if (m.service_tier !== undefined && m.service_tier !== (context.service_tier ?? "standard")) {
    return false;
  }
  if (m.region !== undefined && m.region !== context.region) return false;
  if (mod.attrEntries.length > 0) {
    const attrs = context.attrs;
    if (!attrs) return false;
    for (let i = 0; i < mod.attrEntries.length; i++) {
      const [k, v] = mod.attrEntries[i]!;
      if (!Object.hasOwn(attrs, k) || attrs[k] !== v) return false;
    }
  }
  return true;
}

export function applyLayerModifiers(
  mods: readonly CompiledModifier[],
  layer: "PRODUCT" | "COMMERCIAL",
): {
  exactCardMod: CompiledModifier | null;
  multiplier: ExactRational;
  applied: AppliedModifier[];
} {
  let bestExclusive: CompiledModifier | null = null;
  let exclusiveTie = false;
  for (let i = 0; i < mods.length; i++) {
    const mod = mods[i]!;
    if (mod.raw.stacking !== "EXCLUSIVE") continue;
    if (!bestExclusive) {
      bestExclusive = mod;
    } else if (mod.raw.priority < bestExclusive.raw.priority) {
      bestExclusive = mod;
      exclusiveTie = false;
    } else if (mod.raw.priority === bestExclusive.raw.priority) {
      exclusiveTie = true;
    }
  }
  if (bestExclusive) {
    if (exclusiveTie) {
      throw new DomainError(
        "ambiguous_pricing",
        `Multiple exclusive ${layer} modifiers share priority ${bestExclusive.raw.priority}`,
      );
    }
    if (bestExclusive.raw.kind === "EXACT_RATE_CARD") {
      return {
        exactCardMod: bestExclusive,
        multiplier: UNIT_RATIONAL,
        applied: [
          {
            id: bestExclusive.raw.id,
            layer,
            kind: "EXACT_RATE_CARD",
            stacking: "EXCLUSIVE",
            rate_card_id: bestExclusive.raw.rate_card!.id,
          },
        ],
      };
    }
    return {
      exactCardMod: null,
      multiplier: bestExclusive.multiplier!,
      applied: [
        {
          id: bestExclusive.raw.id,
          layer,
          kind: "MULTIPLIER",
          stacking: "EXCLUSIVE",
          multiplier: bestExclusive.raw.multiplier!,
        },
      ],
    };
  }

  let bestExactCard: CompiledModifier | null = null;
  let exactCardTie = false;
  let bestCustomerMult: CompiledModifier | null = null;
  let multFactor = UNIT_RATIONAL;
  const applied: AppliedModifier[] = [];

  for (let i = 0; i < mods.length; i++) {
    const mod = mods[i]!;
    if (mod.raw.kind === "EXACT_RATE_CARD") {
      if (!bestExactCard || mod.raw.priority < bestExactCard.raw.priority) {
        bestExactCard = mod;
        exactCardTie = false;
      } else if (mod.raw.priority === bestExactCard.raw.priority) {
        exactCardTie = true;
      }
      continue;
    }
    if (mod.raw.stacking === "BEST_FOR_CUSTOMER") {
      if (!bestCustomerMult || compareRational(mod.multiplier!, bestCustomerMult.multiplier!) < 0) {
        bestCustomerMult = mod;
      }
    } else {
      multFactor = multiplyRational(multFactor, mod.multiplier!);
      applied.push({
        id: mod.raw.id,
        layer,
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        multiplier: mod.raw.multiplier!,
      });
    }
  }
  if (exactCardTie) {
    throw new DomainError(
      "ambiguous_pricing",
      `Multiple EXACT_RATE_CARD ${layer} modifiers share equal priority`,
    );
  }
  if (bestExactCard) {
    applied.unshift({
      id: bestExactCard.raw.id,
      layer,
      kind: "EXACT_RATE_CARD",
      stacking: bestExactCard.raw.stacking,
      rate_card_id: bestExactCard.raw.rate_card!.id,
    });
  }
  if (bestCustomerMult) {
    multFactor = multiplyRational(multFactor, bestCustomerMult.multiplier!);
    applied.push({
      id: bestCustomerMult.raw.id,
      layer,
      kind: "MULTIPLIER",
      stacking: "BEST_FOR_CUSTOMER",
      multiplier: bestCustomerMult.raw.multiplier!,
    });
  }
  return { exactCardMod: bestExactCard, multiplier: multFactor, applied };
}
