import type { AttrValue, Operation, Usage } from "@gateway/ai/values";
import { currencyDecimals, type CurrencyDecimalsMap } from "../money.ts";
import { evaluateMargin } from "./margin.ts";
import {
  ceilRational,
  compareRational,
  formatDecimalRational,
  multiplyRational,
  parseDecimalToRational,
  reduceRational,
  ZERO_RATIONAL,
} from "./rational.ts";
import { compileFormulaSpec, type CompiledFormulaSpec } from "./formula-ast.ts";
import {
  evaluateCompiledFormula,
  formatSignedDecimalRational,
  scaleMajorRationalToAtoms,
  subRational,
} from "./formula-eval.ts";
import { evaluateFormulaReservationMajor } from "./formula-interval.ts";
import type {
  ExactRational,
  FormulaGuardrailCheck,
  FormulaPreviewResult,
  FormulaPreviewSample,
  FormulaRuntimeContext,
  FormulaSpec,
  PricingSide,
  RateCard,
  SnapshotReservationMeasurement,
} from "./types.ts";

export type FormulaProbeCase = {
  readonly label: string;
  readonly usage: Usage;
  readonly measurement: SnapshotReservationMeasurement;
  readonly outputBound: number | "zero";
  readonly attrs?: Readonly<Record<string, AttrValue>> | undefined;
  readonly requestMetrics?: Readonly<Record<string, string>> | undefined;
  readonly customMetrics?: Readonly<Record<string, string>> | undefined;
};

export type EvaluateBaselineSupplierFn = (input: {
  readonly usage: Usage;
  readonly measurement: SnapshotReservationMeasurement;
  readonly outputBound: number | "zero";
  readonly attrs?: Readonly<Record<string, AttrValue>> | undefined;
}) => {
  readonly actualMajor: ExactRational;
  readonly reserveMajor: ExactRational;
  readonly actualAtomsInCustomerCurrency: bigint;
} | null;

function buildDefaultProbes(input: {
  readonly compiled: CompiledFormulaSpec;
  readonly operation: Operation | "*";
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
}): FormulaProbeCase[] {
  const { compiled, operation, contextWindow, maxOutputTokens } = input;
  const reqCustom: Record<string, string> = {};
  const resCustomMid: Record<string, string> = {};
  const resCustomMax: Record<string, string> = {};
  for (const ext of compiled.customExtractors) {
    if (ext.source === "request") {
      reqCustom[ext.name] = ext.default_value ?? "1";
    } else {
      resCustomMid[ext.name] = ext.default_value ?? "1";
      resCustomMax[ext.name] = ext.ceiling ?? "1";
    }
  }
  const baseCustom = { ...reqCustom, ...resCustomMid };
  const maxCustom = { ...reqCustom, ...resCustomMax };

  if (operation === "images" || operation === "image_edits") {
    return [
      {
        label: "1x 1024x1024 standard (steps=20)",
        usage: { images: "1", requests: "1", image_output_tokens: "1024" },
        measurement: {
          images: 1,
          requestMetrics: { n: "1", width: "1024", height: "1024", megapixels: "1", steps: "20" },
          customMetrics: baseCustom,
          attrs: { size: "1024x1024", quality: "standard" },
        },
        outputBound: "zero",
        attrs: { size: "1024x1024", quality: "standard" },
        requestMetrics: { n: "1", width: "1024", height: "1024", megapixels: "1", steps: "20" },
        customMetrics: baseCustom,
      },
      {
        label: "2x 2048x1024 hd (steps=50)",
        usage: { images: "2", requests: "1", image_output_tokens: "4096" },
        measurement: {
          images: 2,
          requestMetrics: { n: "2", width: "2048", height: "1024", megapixels: "2", steps: "50" },
          customMetrics: maxCustom,
          attrs: { size: "2048x1024", quality: "hd" },
        },
        outputBound: "zero",
        attrs: { size: "2048x1024", quality: "hd" },
        requestMetrics: { n: "2", width: "2048", height: "1024", megapixels: "2", steps: "50" },
        customMetrics: maxCustom,
      },
    ];
  }
  if (operation === "videos") {
    return [
      {
        label: "5s 720p (no audio)",
        usage: { video_seconds: "5", requests: "1" },
        measurement: {
          durationSeconds: { video_seconds: "5" },
          requestMetrics: { n: "1", seconds: "5", fps: "24" },
          customMetrics: baseCustom,
          attrs: { resolution: "720p", has_audio: false },
        },
        outputBound: "zero",
        attrs: { resolution: "720p", has_audio: false },
        requestMetrics: { n: "1", seconds: "5", fps: "24" },
        customMetrics: baseCustom,
      },
      {
        label: "10s 1080p (with audio)",
        usage: { video_seconds: "10", requests: "1" },
        measurement: {
          durationSeconds: { video_seconds: "10" },
          requestMetrics: { n: "1", seconds: "10", fps: "30" },
          customMetrics: maxCustom,
          attrs: { resolution: "1080p", has_audio: true },
        },
        outputBound: "zero",
        attrs: { resolution: "1080p", has_audio: true },
        requestMetrics: { n: "1", seconds: "10", fps: "30" },
        customMetrics: maxCustom,
      },
    ];
  }
  if (
    operation === "speech" ||
    operation === "transcription" ||
    operation === "translation" ||
    operation === "music"
  ) {
    return [
      {
        label: "Short audio / 1K chars",
        usage: { characters: "1000", audio_seconds: "6", music_ms: "30000", requests: "1" },
        measurement: {
          inputCharacters: "1000",
          durationSeconds: { audio_seconds: "6" },
          durationMs: { music_ms: 30_000 },
          customMetrics: baseCustom,
        },
        outputBound: "zero",
        customMetrics: baseCustom,
      },
      {
        label: "Long audio / 10K chars",
        usage: { characters: "10000", audio_seconds: "65", music_ms: "120000", requests: "1" },
        measurement: {
          inputCharacters: "10000",
          durationSeconds: { audio_seconds: "65" },
          durationMs: { music_ms: 120_000 },
          customMetrics: maxCustom,
        },
        outputBound: "zero",
        customMetrics: maxCustom,
      },
    ];
  }

  const smallOut = Math.min(256, maxOutputTokens);
  const medIn = Math.min(10_000, contextWindow);
  const medOut = Math.min(2_000, maxOutputTokens);
  const largeIn = Math.min(Math.max(128_001, Math.floor(contextWindow / 2)), contextWindow);
  const probes: FormulaProbeCase[] = [
    {
      label: "Zero usage",
      usage: { input_tokens: "0", output_tokens: "0", requests: "1" },
      measurement: { estimatedInputTokens: 1, customMetrics: baseCustom },
      outputBound: 1,
      customMetrics: baseCustom,
    },
    {
      label: `Small (1K in / ${smallOut} out)`,
      usage: { input_tokens: "1000", output_tokens: String(smallOut), requests: "1" },
      measurement: { estimatedInputTokens: 1000, customMetrics: baseCustom },
      outputBound: smallOut,
      customMetrics: baseCustom,
    },
    {
      label: `Medium (${medIn} in / ${medOut} out)`,
      usage: { input_tokens: String(medIn), output_tokens: String(medOut), requests: "1" },
      measurement: { estimatedInputTokens: medIn, customMetrics: baseCustom },
      outputBound: medOut,
      customMetrics: baseCustom,
    },
    {
      label: `Max bounds (${contextWindow} in / ${maxOutputTokens} out)`,
      usage: {
        input_tokens: String(contextWindow),
        output_tokens: String(maxOutputTokens),
        requests: "1",
      },
      measurement: { estimatedInputTokens: contextWindow, customMetrics: maxCustom },
      outputBound: maxOutputTokens,
      customMetrics: maxCustom,
    },
  ];
  if (largeIn > medIn && largeIn < contextWindow) {
    probes.splice(3, 0, {
      label: `Large (${largeIn} in / ${medOut} out)`,
      usage: { input_tokens: String(largeIn), output_tokens: String(medOut), requests: "1" },
      measurement: { estimatedInputTokens: largeIn, customMetrics: baseCustom },
      outputBound: medOut,
      customMetrics: baseCustom,
    });
  }
  return probes;
}

export function deriveFormulaDisplayRates(input: {
  readonly formula: CompiledFormulaSpec;
  readonly runtimeContext?: FormulaRuntimeContext | undefined;
  readonly evaluateBaselineSupplier?: EvaluateBaselineSupplierFn | undefined;
}): { readonly prompt: string | null; readonly completion: string | null } {
  const summary = input.formula.raw.display_summary;
  const parseDisplay = (raw: string | undefined): string | null => {
    if (!raw || !/^(0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(raw.trim())) return null;
    const perM = parseDecimalToRational(raw.trim());
    const perTok = reduceRational(perM.numerator, perM.denominator * 1_000_000n);
    return formatDecimalRational(perTok);
  };
  if (summary && (summary.prompt !== undefined || summary.completion !== undefined)) {
    return {
      prompt: parseDisplay(summary.prompt),
      completion: parseDisplay(summary.completion),
    };
  }
  const refs = input.formula.expr.referencedDimensions;
  const usesText =
    input.formula.usesSupplierCost ||
    refs.includes("input_tokens") ||
    refs.includes("output_tokens");
  if (!usesText) return { prompt: null, completion: null };

  const evalAt = (inTok: number, outTok: number): ExactRational | null => {
    const usage: Usage = {
      input_tokens: String(inTok),
      output_tokens: String(outTok),
      requests: "1",
    };
    const sup = input.formula.usesSupplierCost
      ? input.evaluateBaselineSupplier?.({
          usage,
          measurement: { estimatedInputTokens: 1 },
          outputBound: "zero",
        })
      : null;
    if (input.formula.usesSupplierCost && !sup) return null;
    try {
      return evaluateCompiledFormula(input.formula.expr, {
        usage,
        runtimeContext: input.runtimeContext,
        supplierCostMajor: sup?.actualMajor,
        estimatedInputTokens: Math.max(1, inTok),
        outputBound: Math.max(1, outTok),
      }).totalMajor;
    } catch {
      return null;
    }
  };
  const base = evalAt(0, 0);
  const p1m = evalAt(1_000_000, 0);
  const c1m = evalAt(0, 1_000_000);
  if (!base || !p1m || !c1m) return { prompt: null, completion: null };
  const pDelta = subRational(p1m, base);
  const cDelta = subRational(c1m, base);
  const pPerTok =
    pDelta.numerator > 0n
      ? formatDecimalRational(reduceRational(pDelta.numerator, pDelta.denominator * 1_000_000n))
      : null;
  const cPerTok =
    cDelta.numerator > 0n
      ? formatDecimalRational(reduceRational(cDelta.numerator, cDelta.denominator * 1_000_000n))
      : null;
  return { prompt: pPerTok, completion: cPerTok };
}

export function previewAndValidateFormula(input: {
  readonly spec: FormulaSpec;
  readonly side: PricingSide;
  readonly currency: string;
  readonly operation: Operation | "*";
  readonly modelPublicId?: string | undefined;
  readonly contextWindow?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
  readonly ceilings?: RateCard["ceilings"] | undefined;
  readonly currencyDecimalsMap?: CurrencyDecimalsMap | undefined;
  readonly evaluateBaselineSupplier?: EvaluateBaselineSupplierFn | undefined;
  readonly customProbes?: readonly FormulaProbeCase[] | undefined;
}): FormulaPreviewResult {
  const errors: string[] = [];
  let compiled: CompiledFormulaSpec;
  try {
    compiled = compileFormulaSpec(input.spec, input.side);
  } catch (error) {
    return {
      valid: false,
      errors: [error instanceof Error ? error.message : String(error)],
      uses_supplier_cost: false,
      referenced_dimensions: [],
      referenced_request_metrics: [],
      referenced_attrs: [],
      referenced_custom: [],
      checks: [
        {
          id: "compile",
          ok: false,
          message: error instanceof Error ? error.message : "Formula compilation failed",
        },
      ],
      samples: [],
      display_rates: { prompt: null, completion: null },
    };
  }

  const ctxWindow = Math.max(1, input.contextWindow ?? 128_000);
  const maxOut = Math.max(1, input.maxOutputTokens ?? 16_384);
  const decimals = currencyDecimals(input.currency, input.currencyDecimalsMap);
  const ceilings: RateCard["ceilings"] = {
    input_tokens: String(ctxWindow),
    output_tokens: String(maxOut),
    cached_input_tokens: String(ctxWindow),
    ...input.ceilings,
  };
  const runtimeContext: FormulaRuntimeContext = {
    model: input.modelPublicId ?? "*",
    operation: input.operation === "*" ? "chat" : input.operation,
    service_tier: "standard",
    execution_mode: "SYNC",
  };
  const probes =
    input.customProbes && input.customProbes.length > 0
      ? input.customProbes
      : buildDefaultProbes({
          compiled,
          operation: input.operation,
          contextWindow: ctxWindow,
          maxOutputTokens: maxOut,
        });

  const checks: FormulaGuardrailCheck[] = [
    { id: "compile", ok: true, message: "Formula compiled and passed static type checks" },
  ];
  const samples: FormulaPreviewSample[] = [];
  let nonNegOk = true;
  let reserveSoundOk = true;
  let marginOk = true;
  let missingSupplier = false;

  for (const probe of probes) {
    const probeCtx: FormulaRuntimeContext = probe.attrs
      ? { ...runtimeContext, attrs: { ...probe.attrs } }
      : runtimeContext;
    const sup = input.evaluateBaselineSupplier?.({
      usage: probe.usage,
      measurement: probe.measurement,
      outputBound: probe.outputBound,
      attrs: probe.attrs,
    });
    if (compiled.usesSupplierCost && !sup) {
      missingSupplier = true;
      continue;
    }
    try {
      const actualEval = evaluateCompiledFormula(
        compiled.expr,
        {
          usage: probe.usage,
          inputCharacters: probe.measurement.inputCharacters,
          requestMetrics: probe.requestMetrics ?? probe.measurement.requestMetrics,
          customMetrics: probe.customMetrics ?? probe.measurement.customMetrics,
          attrs: probe.attrs ?? probe.measurement.attrs,
          runtimeContext: probeCtx,
          supplierCostMajor: sup?.actualMajor,
          estimatedInputTokens: probe.measurement.estimatedInputTokens,
          outputBound: probe.outputBound === "zero" ? 0 : probe.outputBound,
        },
        true,
      );
      const actualAtoms = ceilRational(
        scaleMajorRationalToAtoms(actualEval.totalMajor, input.currency, decimals),
      );
      const reserveMajor = evaluateFormulaReservationMajor({
        formula: compiled,
        ceilings,
        measurement: probe.measurement,
        outputBound: probe.outputBound,
        runtimeContext: probeCtx,
        supplierReserveMajor: sup?.reserveMajor,
      });
      if (reserveMajor.numerator < 0n) {
        nonNegOk = false;
        errors.push(`Probe '${probe.label}' produced negative reservation`);
      }
      const reserveAtoms = ceilRational(
        scaleMajorRationalToAtoms(
          reserveMajor.numerator < 0n ? ZERO_RATIONAL : reserveMajor,
          input.currency,
          decimals,
        ),
      );
      if (reserveAtoms < actualAtoms) {
        reserveSoundOk = false;
        errors.push(
          `Probe '${probe.label}' under-reserved (${reserveAtoms} < actual ${actualAtoms})`,
        );
      }
      let marginAtoms: string | null = null;
      let marginBps: string | null = null;
      if (sup && input.side === "CUSTOMER") {
        const m = evaluateMargin({
          customerCurrency: input.currency,
          customerAtoms: actualAtoms,
          supplierCurrency: input.currency,
          supplierAtoms: sup.actualAtomsInCustomerCurrency,
          ...(input.currencyDecimalsMap !== undefined
            ? { decimalsMap: input.currencyDecimalsMap }
            : {}),
          policy: { allow_negative_margin: false },
        });
        marginAtoms = m.gross_margin_atoms !== null ? m.gross_margin_atoms.toString() : null;
        marginBps = m.margin_bps !== null ? m.margin_bps.toString() : null;
        if (m.comparable && m.is_negative_margin) {
          marginOk = false;
        }
      }
      samples.push({
        label: probe.label,
        actual_atoms: actualAtoms.toString(),
        reserve_atoms: reserveAtoms.toString(),
        supplier_atoms: sup ? sup.actualAtomsInCustomerCurrency.toString() : null,
        gross_margin_atoms: marginAtoms,
        margin_bps: marginBps,
        terms: actualEval.terms.map((t) => ({
          name: t.name,
          amount_major: formatSignedDecimalRational(t.value),
        })),
      });
    } catch (error) {
      nonNegOk = false;
      errors.push(
        `Probe '${probe.label}' failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (missingSupplier) {
    errors.push("Baseline SUPPLIER price is required when formula references supplier_cost");
    checks.push({
      id: "baseline_supplier",
      ok: false,
      message:
        "Formula references supplier_cost, but no baseline supplier rate card is configured for this model",
    });
  }

  let monotoneOk = true;
  if (!missingSupplier) {
    const outPoints = [0, 128, 1024, Math.min(8192, maxOut), maxOut].filter(
      (v, i, arr) => v >= 0 && arr.indexOf(v) === i,
    );
    outPoints.sort((a, b) => a - b);
    let prevRes = ZERO_RATIONAL;
    for (let i = 0; i < outPoints.length; i++) {
      const bound = outPoints[i]!;
      const ob = bound === 0 ? ("zero" as const) : bound;
      const sup = compiled.usesSupplierCost
        ? input.evaluateBaselineSupplier?.({
            usage: { input_tokens: "1000", output_tokens: String(bound) },
            measurement: { estimatedInputTokens: 1000 },
            outputBound: ob,
          })
        : null;
      try {
        const resMajor = evaluateFormulaReservationMajor({
          formula: compiled,
          ceilings,
          measurement: { estimatedInputTokens: 1000 },
          outputBound: ob,
          runtimeContext,
          supplierReserveMajor: sup?.reserveMajor,
        });
        if (i > 0 && compareRational(resMajor, prevRes) < 0) {
          monotoneOk = false;
          errors.push(`Reservation decreased between outputBound ${outPoints[i - 1]} and ${bound}`);
          break;
        }
        prevRes = resMajor;
      } catch (error) {
        monotoneOk = false;
        errors.push(
          `Monotonicity check failed at outputBound ${bound}: ${error instanceof Error ? error.message : String(error)}`,
        );
        break;
      }
    }
  }

  checks.push({
    id: "non_negative",
    ok: nonNegOk,
    message: nonNegOk
      ? "All probe evaluations are non-negative"
      : "One or more probes failed or produced a negative cost",
  });
  checks.push({
    id: "reserve_soundness",
    ok: reserveSoundOk,
    message: reserveSoundOk
      ? "Reservation upper bound covers actual cost on all probes"
      : "One or more probes under-reserved relative to actual cost",
  });
  checks.push({
    id: "output_monotonicity",
    ok: monotoneOk,
    message: monotoneOk
      ? "Reservation is monotonically non-decreasing with outputBound"
      : "Reservation decreased as outputBound increased",
  });
  if (input.side === "CUSTOMER" && samples.some((s) => s.supplier_atoms !== null)) {
    checks.push({
      id: "margin_positive",
      ok: marginOk,
      message: marginOk
        ? "Gross margin is non-negative on all probes"
        : "One or more probes have negative gross margin (explicit override required to publish)",
    });
  }

  const displayRates = missingSupplier
    ? { prompt: null, completion: null }
    : deriveFormulaDisplayRates({
        formula: compiled,
        runtimeContext,
        evaluateBaselineSupplier: input.evaluateBaselineSupplier,
      });

  return {
    valid: errors.length === 0,
    errors,
    uses_supplier_cost: compiled.usesSupplierCost,
    referenced_dimensions: compiled.expr.referencedDimensions,
    referenced_request_metrics: compiled.expr.referencedRequestMetrics,
    referenced_attrs: compiled.expr.referencedAttrs,
    referenced_custom: compiled.expr.referencedCustom,
    checks,
    samples,
    display_rates: displayRates,
  };
}

export function scaleAtomsToMajorRational(
  atoms: ExactRational,
  currency: string,
  decimalsOverride?: number,
  decimalsMap?: CurrencyDecimalsMap,
): ExactRational {
  const decimals = decimalsOverride ?? currencyDecimals(currency, decimalsMap);
  const scale = 10n ** BigInt(decimals);
  return multiplyRational(atoms, { numerator: 1n, denominator: scale });
}
