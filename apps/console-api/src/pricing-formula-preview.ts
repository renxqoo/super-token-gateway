import type { Usage } from "@gateway/ai/values";
import type { PreviewFormulaInput } from "@gateway/contracts";
import {
  compileFormulaSpec,
  compileSnapshot,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  DomainError,
  evaluateCompiledSnapshotInternal,
  findActiveFx,
  multiplyRational,
  normalizeUsageForSnapshot,
  previewAndValidateFormula,
  quoteCompiledSnapshotReservation,
  resolveNativeSupplierCurrency,
  resolvePricingSnapshot,
  scaleAtomsToMajorRational,
  type CompiledFxRate,
  type CompiledSnapshot,
  type EvaluateBaselineSupplierFn,
  type ExactRational,
  type FormulaPreviewResult,
  type FormulaProbeCase,
  type FormulaSpec,
  type SnapshotReservationMeasurement,
} from "@gateway/kernel";
import type { SQL } from "bun";
import { loadCompiledConsolePricing } from "./pricing-compiler.ts";
import { inferProbeOperationFromDimensions } from "./pricing-simulator.ts";

function collectFormulaDimensions(input: PreviewFormulaInput): Set<string> {
  const dims = new Set<string>(Object.keys(input.ceilings ?? {}));
  try {
    const compiled = compileFormulaSpec(input.formula as FormulaSpec, input.side);
    for (const dim of compiled.expr.referencedDimensions) dims.add(dim);
  } catch {
    void 0;
  }
  if (input.probes) {
    for (const probe of input.probes) {
      for (const dim of Object.keys(probe.usage)) dims.add(dim);
      if (probe.images !== undefined) dims.add("images");
      if (probe.video_seconds !== undefined) dims.add("video_seconds");
      if (probe.audio_seconds !== undefined) dims.add("audio_seconds");
      if (probe.input_characters !== undefined) dims.add("characters");
    }
  }
  return dims;
}

export async function previewFormulaPricing(
  db: SQL,
  input: PreviewFormulaInput,
  effectiveFromIso?: string,
): Promise<FormulaPreviewResult> {
  const ratedAtIso = effectiveFromIso ?? new Date().toISOString();
  const parsedRatedAtMs = Date.parse(ratedAtIso);
  const ratedAtMs = Number.isFinite(parsedRatedAtMs) ? parsedRatedAtMs : Date.now();
  const compiled = await loadCompiledConsolePricing(db, ratedAtIso);
  const modelRef = input.model_id ? compiled.modelsById.get(input.model_id) : undefined;
  const probeOp = inferProbeOperationFromDimensions(
    input.operation,
    collectFormulaDimensions(input),
  );

  let baselineSupplier: CompiledSnapshot | null = null;
  let baselineSupplierFx: CompiledFxRate | null = null;
  if (modelRef && input.side === "CUSTOMER") {
    const nativeSupplierCurrency = resolveNativeSupplierCurrency(
      compiled.pricingPlan,
      modelRef.publicId,
      probeOp,
      undefined,
      ratedAtMs,
    );
    try {
      const supSnap = resolvePricingSnapshot(compiled.pricingPlan, {
        side: "SUPPLIER",
        model: modelRef.publicId,
        operation: probeOp,
        currency: nativeSupplierCurrency,
        rated_at: ratedAtIso,
      });
      if (supSnap.currency === input.currency) {
        baselineSupplier = compileSnapshot(supSnap);
      } else {
        const fx = findActiveFx(compiled.pricingPlan, supSnap.currency, input.currency, ratedAtMs);
        if (fx) {
          baselineSupplier = compileSnapshot(supSnap);
          baselineSupplierFx = fx;
        }
      }
    } catch (error) {
      if (!(error instanceof DomainError && error.code === "tariff_unavailable")) {
        throw error;
      }
    }
  }

  const evaluateBaselineSupplier: EvaluateBaselineSupplierFn | undefined = baselineSupplier
    ? ({ usage, measurement, outputBound, attrs }) => {
        const supSnap = baselineSupplier!;
        const normalizedUsage = normalizeUsageForSnapshot(supSnap, usage);
        const b = evaluateCompiledSnapshotInternal(supSnap, normalizedUsage, {
          inputCharacters: measurement.inputCharacters,
          requestMetrics: measurement.requestMetrics,
          customMetrics: measurement.customMetrics,
          attrs,
          collectBreakdown: false,
          requireRatedDimensions: false,
          skipRequiredTokenCheck: true,
        });
        const supPre: ExactRational = {
          numerator: BigInt(b.pre_modifier_numerator),
          denominator: BigInt(b.pre_modifier_denominator),
        };
        const supExactAtoms =
          b.clamped_by !== null
            ? { numerator: b.total_atoms, denominator: 1n }
            : multiplyRational(supPre, supSnap.combinedMultiplier);
        const outCeilRaw = supSnap.card.raw.ceilings.output_tokens;
        const clampedOutBound: number | "zero" =
          outputBound === "zero"
            ? "zero"
            : outCeilRaw !== undefined
              ? Math.min(outputBound, Number(outCeilRaw))
              : outputBound;
        const inCeilRaw = supSnap.card.raw.ceilings.input_tokens;
        const clampedMeasurement: SnapshotReservationMeasurement =
          measurement.estimatedInputTokens !== undefined && inCeilRaw !== undefined
            ? {
                ...measurement,
                estimatedInputTokens: Math.min(measurement.estimatedInputTokens, Number(inCeilRaw)),
              }
            : measurement;
        const q = quoteCompiledSnapshotReservation(supSnap, clampedMeasurement, clampedOutBound);
        const rawReserveAtoms = BigInt(q.amount_atoms);

        if (!baselineSupplierFx) {
          return {
            actualMajor: scaleAtomsToMajorRational(
              supExactAtoms,
              input.currency,
              undefined,
              compiled.currencyDecimals,
            ),
            reserveMajor: scaleAtomsToMajorRational(
              { numerator: rawReserveAtoms, denominator: 1n },
              input.currency,
              undefined,
              compiled.currencyDecimals,
            ),
            actualAtomsInCustomerCurrency: b.total_atoms,
          };
        }

        const baseDecimals = resolveCurrencyDecimals(
          supSnap.snapshot.currency,
          compiled.currencyDecimals,
        );
        const quoteDecimals = resolveCurrencyDecimals(input.currency, compiled.currencyDecimals);
        const convertedExactAtoms = multiplyRational(supExactAtoms, baselineSupplierFx.atomRate);
        const reserveAtomsInCustomerCurrency = convertAtomsWithFx({
          atoms: rawReserveAtoms,
          rateNumerator: baselineSupplierFx.rate.numerator,
          rateDenominator: baselineSupplierFx.rate.denominator,
          baseDecimals,
          quoteDecimals,
          rounding: "ceil",
        });
        const actualAtomsInCustomerCurrency = convertAtomsWithFx({
          atoms: b.total_atoms,
          rateNumerator: baselineSupplierFx.rate.numerator,
          rateDenominator: baselineSupplierFx.rate.denominator,
          baseDecimals,
          quoteDecimals,
          rounding: "ceil",
        });
        return {
          actualMajor: scaleAtomsToMajorRational(
            convertedExactAtoms,
            input.currency,
            undefined,
            compiled.currencyDecimals,
          ),
          reserveMajor: scaleAtomsToMajorRational(
            { numerator: reserveAtomsInCustomerCurrency, denominator: 1n },
            input.currency,
            undefined,
            compiled.currencyDecimals,
          ),
          actualAtomsInCustomerCurrency,
        };
      }
    : undefined;

  const customProbes: FormulaProbeCase[] | undefined = input.probes?.map((p) => {
    const usage: Usage = { ...p.usage };
    if (p.video_seconds !== undefined && usage.video_seconds === undefined) {
      usage.video_seconds = p.video_seconds;
    }
    if (p.audio_seconds !== undefined && usage.audio_seconds === undefined) {
      usage.audio_seconds = p.audio_seconds;
    }
    if (p.images !== undefined && usage.images === undefined) {
      usage.images = String(p.images);
    }
    if (p.input_characters !== undefined && usage.characters === undefined) {
      usage.characters = p.input_characters;
    }
    const durationSeconds: Partial<Record<"audio_seconds" | "video_seconds", string>> = {};
    if (p.video_seconds !== undefined) durationSeconds.video_seconds = p.video_seconds;
    if (p.audio_seconds !== undefined) durationSeconds.audio_seconds = p.audio_seconds;
    const measurement: SnapshotReservationMeasurement = {
      ...(p.input_characters !== undefined ? { inputCharacters: p.input_characters } : {}),
      ...(p.estimated_input_tokens !== undefined
        ? { estimatedInputTokens: p.estimated_input_tokens }
        : usage.input_tokens !== undefined
          ? { estimatedInputTokens: Math.max(1, Number(usage.input_tokens)) }
          : {}),
      ...(p.images !== undefined ? { images: p.images } : {}),
      ...(Object.keys(durationSeconds).length > 0 ? { durationSeconds } : {}),
      ...(p.request_metrics !== undefined ? { requestMetrics: p.request_metrics } : {}),
      ...(p.custom_metrics !== undefined ? { customMetrics: p.custom_metrics } : {}),
      ...(p.attrs !== undefined ? { attrs: p.attrs } : {}),
    };
    const rawOut =
      p.output_bound ?? (usage.output_tokens !== undefined ? Number(usage.output_tokens) : 0);
    return {
      label: p.label,
      usage,
      measurement,
      outputBound: rawOut <= 0 ? ("zero" as const) : rawOut,
      attrs: p.attrs,
      requestMetrics: p.request_metrics,
      customMetrics: p.custom_metrics,
    };
  });

  return previewAndValidateFormula({
    spec: input.formula as FormulaSpec,
    side: input.side,
    currency: input.currency,
    operation: input.operation === "*" ? probeOp : input.operation,
    modelPublicId: modelRef?.publicId,
    contextWindow: modelRef?.contextWindow,
    maxOutputTokens: modelRef?.maxOutputTokens,
    ceilings: input.ceilings,
    currencyDecimalsMap: compiled.currencyDecimals,
    evaluateBaselineSupplier,
    customProbes,
  });
}
