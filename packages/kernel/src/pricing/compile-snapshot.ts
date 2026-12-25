import { currencyDecimals, scaleRationalByDecimalsDiff } from "../money.ts";
import { compileRateCard, type CompiledRateCard } from "./compiler.ts";
import { ceilRational, multiplyRational, parseDerivedPositiveRational } from "./rational.ts";
import { validatePricingSnapshot } from "./validate.ts";
import type { ExactRational, PricingSnapshot } from "./types.ts";

export type CompiledSnapshot = {
  snapshot: PricingSnapshot;
  card: CompiledRateCard;
  combinedMultiplier: ExactRational;
  effectiveMinChargeAtoms: bigint | null;
  effectiveMaxChargeAtoms: bigint | null;
  baseCurrencyDecimals: number;
  baselineSupplier: CompiledSnapshot | null;
};

const snapshotCompileCache = new WeakMap<PricingSnapshot, CompiledSnapshot>();

export function compileSnapshot(snapshot: PricingSnapshot): CompiledSnapshot {
  const cached = snapshotCompileCache.get(snapshot);
  if (cached) return cached;
  validatePricingSnapshot(snapshot);
  const card = compileRateCard(snapshot.effective_card);
  const combinedMultiplier = parseDerivedPositiveRational(snapshot.combined_multiplier);
  const baseCurrencyDecimals =
    snapshot.base_currency_decimals ?? currencyDecimals(snapshot.base_currency);
  let fxRate: ExactRational | null = null;
  if (snapshot.atom_fx_rate) {
    fxRate = parseDerivedPositiveRational(snapshot.atom_fx_rate);
  } else if (snapshot.fx_rate) {
    const nominalFx = parseDerivedPositiveRational(snapshot.fx_rate);
    const quoteCurrencyDecimals = currencyDecimals(snapshot.currency);
    fxRate = scaleRationalByDecimalsDiff(nominalFx, baseCurrencyDecimals, quoteCurrencyDecimals);
  }
  const effectiveMinChargeAtoms =
    card.minChargeAtoms !== null
      ? fxRate
        ? ceilRational(
            multiplyRational({ numerator: card.minChargeAtoms, denominator: 1n }, fxRate),
          )
        : card.minChargeAtoms
      : null;
  const effectiveMaxChargeAtoms =
    card.maxChargeAtoms !== null
      ? fxRate
        ? ceilRational(
            multiplyRational({ numerator: card.maxChargeAtoms, denominator: 1n }, fxRate),
          )
        : card.maxChargeAtoms
      : null;
  const baselineSupplier = snapshot.baseline_supplier_snapshot
    ? compileSnapshot(snapshot.baseline_supplier_snapshot)
    : null;
  const compiled: CompiledSnapshot = {
    snapshot,
    card,
    combinedMultiplier,
    effectiveMinChargeAtoms,
    effectiveMaxChargeAtoms,
    baseCurrencyDecimals,
    baselineSupplier,
  };
  snapshotCompileCache.set(snapshot, compiled);
  return compiled;
}
