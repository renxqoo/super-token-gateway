import { dimensions, hostedToolDimensions, type Dimension } from "@gateway/ai/values";
import { compareRational, UNIT_RATIONAL, ZERO_RATIONAL } from "./rational.ts";
import {
  isAffineNonDecreasingInTextDims,
  TEXT_INPUT_DIM_SET,
  TEXT_INPUT_DIMS,
} from "./formula-affine.ts";
import type { CompiledFormulaExpr, CompiledFormulaSpec } from "./formula-ast.ts";
import { parseQtyString } from "./formula-eval.ts";
import {
  evalIntervalExpr,
  pointInterval,
  type IntervalEnv,
  type IntervalValue,
  type NumInterval,
} from "./interval-math.ts";
import type {
  ExactRational,
  FormulaRuntimeContext,
  SnapshotReservationMeasurement,
} from "./types.ts";

export { isAffineNonDecreasingInTextDims };

const HOSTED_TOOL_SET = new Set<string>(hostedToolDimensions);
const DIMENSION_SET = new Set<string>(dimensions);

function defaultReserveCeiling(
  dim: string,
  ceilings: Partial<Record<Dimension, string>>,
): ExactRational {
  if (DIMENSION_SET.has(dim)) {
    const raw = ceilings[dim as Dimension];
    if (raw !== undefined) return parseQtyString(raw);
  }
  switch (dim) {
    case "output_tokens":
    case "reasoning_tokens":
      return { numerator: 16_384n, denominator: 1n };
    case "images":
      return { numerator: 10n, denominator: 1n };
    case "video_seconds":
      return { numerator: 600n, denominator: 1n };
    case "audio_seconds":
      return { numerator: 3_600n, denominator: 1n };
    case "audio_ms":
    case "video_ms":
    case "music_ms":
      return { numerator: 3_600_000n, denominator: 1n };
    case "characters":
      return { numerator: 1_000_000n, denominator: 1n };
    case "requests":
      return UNIT_RATIONAL;
    case "pages":
      return { numerator: 1_000n, denominator: 1n };
    case "search_units":
    case "web_search_calls":
    case "code_interpreter_sessions":
    case "file_search_calls":
      return { numerator: 100n, denominator: 1n };
    default:
      return { numerator: 128_000n, denominator: 1n };
  }
}

function buildTextDimDomains(
  activeExpr: CompiledFormulaExpr,
  baseDims: Map<string, NumInterval>,
  ceilings: Partial<Record<Dimension, string>>,
  estimatedInputTokens: number | undefined,
): Map<string, NumInterval>[] {
  const referencedTextDims = TEXT_INPUT_DIMS.filter((d) =>
    activeExpr.referencedDimensions.includes(d),
  );
  if (referencedTextDims.length === 0) return [baseDims];

  if (estimatedInputTokens === undefined || estimatedInputTokens <= 0) {
    const fallback = new Map(baseDims);
    for (const d of referencedTextDims) {
      fallback.set(d, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(d, ceilings) });
    }
    return [fallback];
  }

  const est: ExactRational = {
    numerator: BigInt(Math.trunc(estimatedInputTokens)),
    denominator: 1n,
  };
  const hasAggCacheWrite = referencedTextDims.includes("cache_write_tokens");
  const hasSubCacheWrite =
    referencedTextDims.includes("cache_write_5m_tokens") ||
    referencedTextDims.includes("cache_write_1h_tokens") ||
    referencedTextDims.includes("cache_write_12h_tokens");
  const textDimsDisjoint = !(hasAggCacheWrite && hasSubCacheWrite);

  if (textDimsDisjoint && isAffineNonDecreasingInTextDims(activeExpr)) {
    const corners: Map<string, NumInterval>[] = [];
    for (const activeDim of referencedTextDims) {
      const corner = new Map(baseDims);
      for (const d of referencedTextDims) {
        corner.set(d, d === activeDim ? pointInterval(est) : pointInterval(ZERO_RATIONAL));
      }
      corners.push(corner);
    }
    return corners;
  }

  const fullBox = new Map(baseDims);
  for (const d of referencedTextDims) {
    fullBox.set(d, { lo: ZERO_RATIONAL, hi: est });
  }
  return [fullBox];
}

export function evaluateFormulaReservationMajor(input: {
  readonly formula: CompiledFormulaSpec;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly measurement: SnapshotReservationMeasurement;
  readonly outputBound: number | "zero";
  readonly runtimeContext?: FormulaRuntimeContext | undefined;
  readonly supplierReserveMajor?: ExactRational | undefined;
}): ExactRational {
  const { formula, ceilings, measurement, outputBound, runtimeContext, supplierReserveMajor } =
    input;
  const activeExpr = formula.reserveExpr ?? formula.expr;

  const outCap =
    outputBound === "zero"
      ? ZERO_RATIONAL
      : outputBound > 0
        ? { numerator: BigInt(Math.trunc(outputBound)), denominator: 1n }
        : defaultReserveCeiling("output_tokens", ceilings);
  const baseDims = new Map<string, NumInterval>();
  baseDims.set("requests", pointInterval(UNIT_RATIONAL));
  baseDims.set("output_tokens", { lo: ZERO_RATIONAL, hi: outCap });
  baseDims.set("reasoning_tokens", { lo: ZERO_RATIONAL, hi: outCap });

  if (measurement.inputCharacters !== undefined) {
    baseDims.set("characters", pointInterval(parseQtyString(measurement.inputCharacters)));
  } else if (activeExpr.referencedDimensions.includes("characters")) {
    baseDims.set("characters", {
      lo: ZERO_RATIONAL,
      hi: defaultReserveCeiling("characters", ceilings),
    });
  }

  if (measurement.images !== undefined) {
    const imgCount =
      typeof measurement.images === "number" &&
      Number.isSafeInteger(measurement.images) &&
      measurement.images >= 0
        ? { numerator: BigInt(measurement.images), denominator: 1n }
        : typeof measurement.images === "string"
          ? parseQtyString(measurement.images)
          : UNIT_RATIONAL;
    baseDims.set("images", pointInterval(imgCount));
  } else if (activeExpr.referencedDimensions.includes("images")) {
    baseDims.set("images", { lo: ZERO_RATIONAL, hi: defaultReserveCeiling("images", ceilings) });
  }

  if (measurement.pages !== undefined) {
    baseDims.set(
      "pages",
      pointInterval({
        numerator: BigInt(Math.max(0, Math.trunc(measurement.pages))),
        denominator: 1n,
      }),
    );
  } else if (activeExpr.referencedDimensions.includes("pages")) {
    baseDims.set("pages", { lo: ZERO_RATIONAL, hi: defaultReserveCeiling("pages", ceilings) });
  }

  if (measurement.searchUnits !== undefined) {
    baseDims.set(
      "search_units",
      pointInterval({
        numerator: BigInt(Math.max(0, Math.trunc(measurement.searchUnits))),
        denominator: 1n,
      }),
    );
  } else if (activeExpr.referencedDimensions.includes("search_units")) {
    baseDims.set("search_units", {
      lo: ZERO_RATIONAL,
      hi: defaultReserveCeiling("search_units", ceilings),
    });
  }

  for (const dim of ["audio_seconds", "video_seconds"] as const) {
    const explicit = measurement.durationSeconds?.[dim];
    if (explicit !== undefined) {
      baseDims.set(dim, pointInterval(parseQtyString(explicit)));
    } else if (activeExpr.referencedDimensions.includes(dim)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }
  for (const dim of ["audio_ms", "music_ms", "video_ms"] as const) {
    const explicit = measurement.durationMs?.[dim];
    if (explicit !== undefined) {
      baseDims.set(
        dim,
        pointInterval({ numerator: BigInt(Math.max(0, Math.trunc(explicit))), denominator: 1n }),
      );
    } else if (activeExpr.referencedDimensions.includes(dim)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }

  for (const dim of activeExpr.referencedDimensions) {
    if (HOSTED_TOOL_SET.has(dim)) {
      const authorized =
        measurement.authorizedHostedTools === undefined ||
        measurement.authorizedHostedTools === null ||
        measurement.authorizedHostedTools.has(dim as (typeof hostedToolDimensions)[number]);
      if (!authorized) {
        baseDims.set(dim, pointInterval(ZERO_RATIONAL));
      } else {
        const cap = measurement.maxToolCalls?.[dim as (typeof hostedToolDimensions)[number]];
        const hi =
          cap !== undefined
            ? { numerator: BigInt(Math.max(0, Math.trunc(cap))), denominator: 1n }
            : defaultReserveCeiling(dim, ceilings);
        baseDims.set(dim, { lo: ZERO_RATIONAL, hi });
      }
      continue;
    }
    if (!baseDims.has(dim) && !TEXT_INPUT_DIM_SET.has(dim)) {
      baseDims.set(dim, { lo: ZERO_RATIONAL, hi: defaultReserveCeiling(dim, ceilings) });
    }
  }

  const reqValues = new Map<string, ExactRational>();
  reqValues.set(
    "n",
    measurement.requestMetrics?.n !== undefined
      ? parseQtyString(measurement.requestMetrics.n)
      : UNIT_RATIONAL,
  );
  reqValues.set(
    "est_input_tokens",
    measurement.estimatedInputTokens !== undefined && measurement.estimatedInputTokens > 0
      ? { numerator: BigInt(Math.trunc(measurement.estimatedInputTokens)), denominator: 1n }
      : ZERO_RATIONAL,
  );
  reqValues.set("output_bound", outCap);
  if (measurement.requestMetrics) {
    for (const [k, v] of Object.entries(measurement.requestMetrics)) {
      reqValues.set(k, parseQtyString(v));
    }
  }

  const customIntervals = new Map<string, NumInterval>();
  for (const ext of formula.customExtractors) {
    if (ext.source === "request") {
      const v = parseQtyString(measurement.customMetrics?.[ext.name] ?? ext.default_value);
      customIntervals.set(ext.name, pointInterval(v));
    } else {
      const ceilVal = parseQtyString(ext.ceiling);
      customIntervals.set(ext.name, { lo: ZERO_RATIONAL, hi: ceilVal });
    }
  }

  const domains = buildTextDimDomains(
    activeExpr,
    baseDims,
    ceilings,
    measurement.estimatedInputTokens,
  );
  const supplierInterval = supplierReserveMajor
    ? { lo: ZERO_RATIONAL, hi: supplierReserveMajor }
    : undefined;
  const attrs = measurement.attrs ?? runtimeContext?.attrs;

  let bestHi = ZERO_RATIONAL;
  for (const dimIntervals of domains) {
    const locals = new Map<string, IntervalValue>();
    const iEnv: IntervalEnv = {
      dimIntervals,
      reqValues,
      customIntervals,
      attrs,
      runtimeContext,
      supplierInterval,
    };
    for (const stmt of activeExpr.statements) {
      locals.set(stmt.name, evalIntervalExpr(stmt.expr, locals, iEnv));
    }
    const res = evalIntervalExpr(activeExpr.result, locals, iEnv) as {
      kind: "num";
      range: NumInterval;
    };
    if (compareRational(res.range.hi, bestHi) > 0) {
      bestHi = res.range.hi;
    }
  }
  return bestHi;
}
