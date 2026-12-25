import type { AttrValue, Dimension, Usage } from "@gateway/ai/values";
import { calibrateAsyncTaskCharge, type QuotaGuard } from "@gateway/billing";
import {
  loadCompiledPricingPlan,
  type AsyncTaskOperation,
  type ChannelRoutingPolicy,
  type LoadedCompiledPricingPlan,
} from "@gateway/db";
import {
  applyCostMultiplierBps,
  compileSnapshot,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  DomainError,
  evaluateCompiledSnapshotInternal,
  findActiveFx,
  hasRequiredSnapshotTokenUsage,
  normalizeUsageForSnapshot,
  parseJsonField,
  resolveNativeSupplierCurrency,
  resolvePricingSnapshot,
  type CompiledSnapshot,
  type FormulaCustomExtractor,
  type SettlementCurrency,
} from "@gateway/kernel";
import type { SQL } from "bun";

export type CalibrationCandidateRow = {
  id: string;
  organization_id: string;
  channel_id: string | null;
  channel_key_id: string | null;
  charge_id: string | null;
  model_public_id: string;
  operation: AsyncTaskOperation;
  result_json: Record<string, unknown> | string | null;
  request_pricing_context?: Record<string, unknown> | string | null | undefined;
  created_at: string;
  settlement_currency?: SettlementCurrency | null;
  customer_group_id?: string | null;
  cost_multiplier_bps?: number | null;
  routing_policy?: ChannelRoutingPolicy | string | null;
};

export const ISO_US_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const NON_NEG_DEC_RE = /^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/;
const SIZE_RE = /^([1-9][0-9]{0,5})[xX*]([1-9][0-9]{0,5})$/;
const MP_SCALE = 10n ** 12n;
const MP_DIVISOR = 1n << 20n;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const ATTR_KEYS = ["resolution", "size", "quality", "mode", "aspect_ratio", "has_audio"] as const;
const USAGE_DIMS = [
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "reasoning_tokens",
  "images",
  "audio_seconds",
  "characters",
] as const;

const asRecord = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;

export function parseAsyncRoutingPolicy(
  raw: ChannelRoutingPolicy | string | null | undefined,
): ChannelRoutingPolicy {
  return (asRecord(parseJsonField<unknown>(raw, null)) as ChannelRoutingPolicy | null) ?? {};
}

function toDec(raw: unknown): string | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    const text = Number.isInteger(raw) ? String(raw) : raw.toFixed(12).replace(/\.?0+$/, "");
    return NON_NEG_DEC_RE.test(text) ? text : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (NON_NEG_DEC_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}

function toPosBigInt(raw: unknown, max: bigint): bigint | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) {
    const b = BigInt(raw);
    return b <= max ? b : null;
  }
  if (typeof raw === "string" && /^[1-9][0-9]{0,9}$/.test(raw.trim())) {
    const b = BigInt(raw.trim());
    return b <= max ? b : null;
  }
  return null;
}

function computeExactMegapixels(width: bigint, height: bigint): string {
  const pixels = width * height;
  if (pixels <= 0n) return "0";
  const scaled = (pixels * MP_SCALE + MP_DIVISOR - 1n) >> 20n;
  const intPart = scaled / MP_SCALE;
  const fracPart = (scaled % MP_SCALE).toString().padStart(12, "0").replace(/0+$/, "");
  return fracPart.length > 0 ? `${intPart.toString()}.${fracPart}` : intPart.toString();
}

function extractLegacyMetrics(body: Record<string, unknown>): Record<string, string> {
  let width = toPosBigInt(body.width, 65_536n) ?? 0n;
  let height = toPosBigInt(body.height, 65_536n) ?? 0n;
  if ((width === 0n || height === 0n) && typeof body.size === "string") {
    const match = SIZE_RE.exec(body.size.trim());
    if (match) [width, height] = [BigInt(match[1]!), BigInt(match[2]!)];
  }
  return {
    n: (toPosBigInt(body.n, 1_000n) ?? 1n).toString(),
    width: width.toString(),
    height: height.toString(),
    megapixels: width > 0n && height > 0n ? computeExactMegapixels(width, height) : "0",
    steps: toPosBigInt(body.steps ?? body.num_inference_steps, 10_000n)?.toString() ?? "0",
    documents: "0",
    fps: toPosBigInt(body.fps, 240n)?.toString() ?? "0",
    seconds: toDec(body.seconds ?? body.duration) ?? "0",
  };
}

function readSafeDotPath(payload: Record<string, unknown>, path: string): unknown {
  const segments = path.split(".");
  if (segments.length === 0 || segments.length > 6) return undefined;
  let cur: unknown = payload;
  for (const seg of segments) {
    if (!seg || FORBIDDEN_SEGMENTS.has(seg)) return undefined;
    const rec = asRecord(cur);
    if (!rec || !Object.hasOwn(rec, seg)) return undefined;
    cur = rec[seg];
  }
  return cur;
}

function pickAttrs(src: Record<string, unknown>, standardOnly: boolean): Record<string, AttrValue> {
  const attrs: Record<string, AttrValue> = {};
  for (const key of standardOnly ? ATTR_KEYS : Object.keys(src)) {
    const val = src[key];
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      attrs[key] = val;
    }
  }
  return attrs;
}

function resolvePricingContext(
  storedRaw: Record<string, unknown> | string | null | undefined,
  pollBody: Record<string, unknown>,
  extractors: readonly FormulaCustomExtractor[] | undefined,
): {
  readonly attrs: Record<string, AttrValue>;
  readonly requestMetrics: Record<string, string>;
  readonly customMetrics: Record<string, string>;
} {
  const stored = asRecord(parseJsonField<unknown>(storedRaw, null));
  const nestedAttrs = stored ? asRecord(stored.attrs) : null;
  const attrs = stored
    ? nestedAttrs
      ? pickAttrs(nestedAttrs, false)
      : pickAttrs(stored, true)
    : pickAttrs(pollBody, true);
  const nestedMetrics = stored ? asRecord(stored.requestMetrics ?? stored.request_metrics) : null;
  const requestMetrics: Record<string, string> = nestedMetrics
    ? {
        n: "1",
        width: "0",
        height: "0",
        megapixels: "0",
        steps: "0",
        documents: "0",
        fps: "0",
        seconds: "0",
      }
    : extractLegacyMetrics(stored ?? pollBody);
  if (nestedMetrics) {
    for (const [k, v] of Object.entries(nestedMetrics)) {
      const parsed = toDec(v);
      if (parsed !== undefined) requestMetrics[k] = parsed;
    }
  }
  const customMetrics: Record<string, string> = {};
  if (extractors && extractors.length > 0) {
    const storedCustom = stored ? asRecord(stored.customMetrics ?? stored.custom_metrics) : null;
    for (const ext of extractors) {
      const val =
        ext.source === "request" && stored
          ? ((storedCustom ? toDec(storedCustom[ext.name]) : undefined) ??
            toDec(readSafeDotPath(stored, ext.path)))
          : toDec(readSafeDotPath(pollBody, ext.path));
      customMetrics[ext.name] = val ?? ext.default_value ?? "0";
    }
  }
  return { attrs, requestMetrics, customMetrics };
}

function extractReportedUsage(rawBody: Record<string, unknown>): {
  readonly usage: Usage;
  readonly reportedNonRequestDims: ReadonlySet<Dimension>;
} {
  const usage: Usage = { requests: "1" };
  const reportedNonRequestDims = new Set<Dimension>();
  const rawUsage = asRecord(parseJsonField<unknown>(rawBody.usage, null));
  const videoSec = toDec(rawBody.seconds ?? rawBody.duration ?? rawUsage?.video_seconds);
  if (videoSec !== undefined) {
    usage.video_seconds = videoSec;
    reportedNonRequestDims.add("video_seconds");
  }
  if (rawUsage) {
    for (const dim of USAGE_DIMS) {
      const parsed = toDec(rawUsage[dim]);
      if (parsed !== undefined) {
        usage[dim] = parsed;
        if (dim !== "reasoning_tokens") reportedNonRequestDims.add(dim);
      }
    }
    const promptTok = usage.input_tokens === undefined ? toDec(rawUsage.prompt_tokens) : undefined;
    if (promptTok !== undefined) {
      usage.input_tokens = promptTok;
      reportedNonRequestDims.add("input_tokens");
    }
    const compTok =
      usage.output_tokens === undefined ? toDec(rawUsage.completion_tokens) : undefined;
    if (compTok !== undefined) {
      usage.output_tokens = compTok;
      reportedNonRequestDims.add("output_tokens");
    }
  }
  return { usage, reportedNonRequestDims };
}

async function markTaskCalibrationNotApplicable(
  db: SQL,
  taskId: string,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<void> {
  const nextResult = {
    ...rawBody,
    billing_calibration: { status: "NOT_APPLICABLE", calibrated_at: nowIso },
  };
  await db`
    UPDATE public.async_tasks
    SET result_json = ${db.json(nextResult)}, updated_at = now()
    WHERE id = ${taskId}::uuid
      AND status = 'SUCCEEDED'
      AND (result_json IS NULL OR NOT (result_json ? 'billing_calibration'))
  `;
}

export async function maybeCalibrateSucceededTask(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  task: CalibrationCandidateRow,
  nowMs: number,
  preloadedPlan?: LoadedCompiledPricingPlan,
): Promise<boolean> {
  if (!task.charge_id) return false;
  const rawBody = asRecord(parseJsonField<unknown>(task.result_json, null));
  if (!rawBody || "billing_calibration" in rawBody) return false;

  let settlementCurrency = task.settlement_currency ?? null;
  let customerGroupId = task.customer_group_id ?? null;
  if (!settlementCurrency) {
    const [orgRow] = await db<
      { settlement_currency: SettlementCurrency; customer_group_id: string | null }[]
    >`
      SELECT settlement_currency, customer_group_id
      FROM public.organizations WHERE id = ${task.organization_id}::uuid LIMIT 1
    `;
    if (!orgRow) return false;
    settlementCurrency = orgRow.settlement_currency;
    customerGroupId = orgRow.customer_group_id;
  }

  const nowIso = new Date(nowMs).toISOString();
  const parsedCreatedAtMs = Date.parse(task.created_at);
  const ratedAtMs = Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : nowMs;
  const ratedAtIso = Number.isFinite(parsedCreatedAtMs) ? task.created_at : nowIso;

  const loaded = preloadedPlan ?? (await loadCompiledPricingPlan(db));
  if (!loaded.modelsByPublicId.has(task.model_public_id)) return false;

  const policy = parseAsyncRoutingPolicy(task.routing_policy);
  const region =
    typeof policy.region === "string" && policy.region.length > 0 ? policy.region : undefined;
  const executionMode = task.operation === "batches" ? "BATCH" : "SYNC";
  const upstreamAccountId = task.channel_key_id ?? undefined;
  const { usage, reportedNonRequestDims } = extractReportedUsage(rawBody);
  const initialCtx = resolvePricingContext(task.request_pricing_context, rawBody, undefined);
  const commonMatch = {
    model: task.model_public_id,
    operation: task.operation,
    rated_at: ratedAtIso,
    execution_mode: executionMode,
    ...(task.channel_id ? { channel_id: task.channel_id } : {}),
    ...(region ? { region } : {}),
    ...(upstreamAccountId ? { upstream_account_id: upstreamAccountId } : {}),
    ...(Object.keys(initialCtx.attrs).length > 0 ? { attrs: initialCtx.attrs } : {}),
  } as const;

  let customerCompiled: CompiledSnapshot;
  try {
    customerCompiled = compileSnapshot(
      resolvePricingSnapshot(loaded.pricingPlan, {
        ...commonMatch,
        side: "CUSTOMER",
        currency: settlementCurrency,
        billing_account_id: task.organization_id,
        ...(customerGroupId ? { customer_group_id: customerGroupId } : {}),
      }),
    );
  } catch (error) {
    if (error instanceof DomainError && error.code === "tariff_unavailable") {
      await markTaskCalibrationNotApplicable(db, task.id, rawBody, nowIso);
      return false;
    }
    throw error;
  }

  const isFormulaCalibrate = customerCompiled.card.formula?.raw.async_calibrate === true;
  const isUsageCalibrate =
    customerCompiled.card.formula === null &&
    customerCompiled.snapshot.basis === "PROVIDER_USAGE" &&
    customerCompiled.card.activeDimensions.some(
      (dim) => dim !== "requests" && reportedNonRequestDims.has(dim),
    ) &&
    hasRequiredSnapshotTokenUsage(customerCompiled.snapshot, usage);
  if (!isFormulaCalibrate && !isUsageCalibrate) {
    await markTaskCalibrationNotApplicable(db, task.id, rawBody, nowIso);
    return false;
  }

  const evalExtras = resolvePricingContext(
    task.request_pricing_context,
    rawBody,
    customerCompiled.card.formula?.customExtractors,
  );
  const evalOpts = { ...evalExtras, collectBreakdown: false, requireRatedDimensions: false };
  const actualCustomerCostAtoms = evaluateCompiledSnapshotInternal(
    customerCompiled,
    normalizeUsageForSnapshot(customerCompiled, usage),
    evalOpts,
  ).total_atoms;

  let actualSupplierCostAtoms: bigint | undefined;
  let actualSupplierCostUsdAtoms: bigint | undefined;
  try {
    const nativeSupCurrency = resolveNativeSupplierCurrency(
      loaded.pricingPlan,
      task.model_public_id,
      task.operation,
      task.channel_id ?? undefined,
      ratedAtMs,
    );
    const supCompiled = compileSnapshot(
      resolvePricingSnapshot(loaded.pricingPlan, {
        ...commonMatch,
        side: "SUPPLIER",
        currency: nativeSupCurrency,
      }),
    );
    const rawSupAtoms = evaluateCompiledSnapshotInternal(
      supCompiled,
      normalizeUsageForSnapshot(supCompiled, usage),
      evalOpts,
    ).total_atoms;
    actualSupplierCostAtoms = applyCostMultiplierBps(
      rawSupAtoms,
      task.cost_multiplier_bps ?? 10_000,
    );
    const supCurrency = supCompiled.snapshot.currency;
    if (supCurrency === "USD") {
      actualSupplierCostUsdAtoms = actualSupplierCostAtoms;
    } else {
      const fx = findActiveFx(loaded.pricingPlan, supCurrency, "USD", ratedAtMs);
      actualSupplierCostUsdAtoms = fx
        ? convertAtomsWithFx({
            atoms: actualSupplierCostAtoms,
            rateNumerator: fx.rate.numerator,
            rateDenominator: fx.rate.denominator,
            baseDecimals: resolveCurrencyDecimals(supCurrency, loaded.currencyDecimals),
            quoteDecimals: resolveCurrencyDecimals("USD", loaded.currencyDecimals),
            rounding: "ceil",
          })
        : 0n;
    }
  } catch (error) {
    if (!(error instanceof DomainError && error.code === "tariff_unavailable")) throw error;
  }

  const calRes = await calibrateAsyncTaskCharge(db, quotaGuard, {
    taskId: task.id,
    actualCustomerCostAtoms,
    actualSupplierCostAtoms,
    actualSupplierCostUsdAtoms,
  });
  return (
    calRes.status === "EXACT" || calRes.status === "REFUNDED" || calRes.status === "SURCHARGED"
  );
}
