import type { AttrValue, Dimension, Operation, Usage } from "@gateway/ai/values";
import { calibrateAsyncTaskCharge, type QuotaGuard } from "@gateway/billing";
import type { AsyncTaskOperation, ChannelRoutingPolicy } from "@gateway/db";
import {
  DEFAULT_CURRENCY_DECIMALS,
  DomainError,
  compileRatingPlan,
  compileSnapshot,
  convertAtomsWithFx,
  currencyDecimals as resolveCurrencyDecimals,
  evaluateCompiledSnapshotInternal,
  findActiveFx,
  hasRequiredSnapshotTokenUsage,
  hydrateModifierMatch,
  hydrateRateCard,
  orgOverridePriority,
  parseJsonField,
  resolveNativeSupplierCurrency,
  resolvePricingSnapshot,
  type CompiledRatingPlan,
  type CompiledSnapshot,
  type CurrencyDecimalsMap,
  type FormulaCustomExtractor,
  type FxRateVersion,
  type ModifierKind,
  type ModifierLayer,
  type ModifierMatch,
  type PriceModifier,
  type PricingModelSpec,
  type PricingSide,
  type PricingSpec,
  type RateCard,
  type Rational,
  type SettlementCurrency,
  type StackingPolicy,
  type TimeWindow,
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
  created_at: string;
  settlement_currency?: SettlementCurrency | null;
  customer_group_id?: string | null;
  cost_multiplier_bps?: number | null;
  routing_policy?: ChannelRoutingPolicy | string | null;
};

type ModelPricingRow = {
  id: string;
  public_id: string;
  context_window: number;
  max_output_tokens: number;
};

type PriceVersionRow = {
  id: string;
  model_id: string | null;
  operation: string;
  side: PricingSide;
  currency: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  rates: Partial<Record<Dimension, Rational>> | string;
  ceilings: Partial<Record<Dimension, string>> | string;
  pricing_spec: PricingSpec | string;
};

type PricingModifierRow = {
  id: string;
  layer: ModifierLayer;
  kind: ModifierKind;
  stacking: StackingPolicy;
  priority: number;
  enabled: boolean;
  effective_from: string | null;
  effective_to: string | null;
  time_windows: readonly TimeWindow[] | string;
  match: Record<string, unknown> | string;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
  rate_card_price_version_id: string | null;
};

type OrgOverrideRow = {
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

type FxRateRow = {
  id: string;
  base_currency: string;
  quote_currency: string;
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
  effective_to: string | null;
};

export const ISO_US_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const NON_NEG_DECIMAL_RE = /^(0|[1-9][0-9]{0,20})(\.[0-9]{1,18})?$/;
const SIZE_PAIR_RE = /^([1-9][0-9]{0,5})[xX*]([1-9][0-9]{0,5})$/;
const FIVE_POW_20 = 5n ** 20n;
const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export function parseAsyncRoutingPolicy(
  raw: ChannelRoutingPolicy | string | null | undefined,
): ChannelRoutingPolicy {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as ChannelRoutingPolicy)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

function parseJsonObject(
  raw: Record<string, unknown> | string | null | undefined,
): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

function toNonNegDecimalString(raw: unknown): string | undefined {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return undefined;
    if (Number.isInteger(raw)) return String(raw);
    const fixed = raw.toFixed(12).replace(/\.?0+$/, "");
    return NON_NEG_DECIMAL_RE.test(fixed) ? fixed : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (NON_NEG_DECIMAL_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}

function toPosIntBigInt(raw: unknown, max: bigint): bigint | null {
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
  const scaled = pixels * FIVE_POW_20;
  const digits = scaled.toString().padStart(21, "0");
  const intPart = digits.slice(0, digits.length - 20);
  const fracPart = digits.slice(digits.length - 20).replace(/0+$/, "");
  const trimmedInt = intPart.replace(/^0+(?=\d)/, "");
  return fracPart.length > 0 ? `${trimmedInt}.${fracPart}` : trimmedInt;
}

function extractAsyncRequestMetrics(body: Record<string, unknown>): Record<string, string> {
  const rawN = toPosIntBigInt(body.n, 1_000n) ?? 1n;
  let width = toPosIntBigInt(body.width, 65_536n) ?? 0n;
  let height = toPosIntBigInt(body.height, 65_536n) ?? 0n;
  if ((width === 0n || height === 0n) && typeof body.size === "string") {
    const match = SIZE_PAIR_RE.exec(body.size.trim());
    if (match) {
      width = BigInt(match[1]!);
      height = BigInt(match[2]!);
    }
  }
  const megapixels = width > 0n && height > 0n ? computeExactMegapixels(width, height) : "0";
  const steps = toPosIntBigInt(body.steps ?? body.num_inference_steps, 10_000n)?.toString() ?? "0";
  const fps = toPosIntBigInt(body.fps, 240n)?.toString() ?? "0";
  const seconds = toNonNegDecimalString(body.seconds ?? body.duration) ?? "0";
  return {
    n: rawN.toString(),
    width: width.toString(),
    height: height.toString(),
    megapixels,
    steps,
    documents: "0",
    fps,
    seconds,
  };
}

function extractAsyncCustomMetrics(
  payload: Record<string, unknown>,
  extractors: readonly FormulaCustomExtractor[] | undefined,
): Record<string, string> {
  if (!extractors || extractors.length === 0) return {};
  const out: Record<string, string> = {};
  for (const ext of extractors) {
    const segments = ext.path.split(".");
    if (segments.length === 0 || segments.length > 6) {
      out[ext.name] = ext.default_value ?? "0";
      continue;
    }
    let cur: unknown = payload;
    let valid = true;
    for (const seg of segments) {
      if (!seg || FORBIDDEN_SEGMENTS.has(seg)) {
        valid = false;
        break;
      }
      if (cur === null || typeof cur !== "object" || Array.isArray(cur)) {
        valid = false;
        break;
      }
      const rec = cur as Record<string, unknown>;
      if (!Object.hasOwn(rec, seg)) {
        valid = false;
        break;
      }
      cur = rec[seg];
    }
    const parsed = valid ? toNonNegDecimalString(cur) : undefined;
    out[ext.name] = parsed ?? ext.default_value ?? "0";
  }
  return out;
}

function extractUsageAndAttrs(rawBody: Record<string, unknown>): {
  readonly usage: Usage;
  readonly reportedNonRequestDims: ReadonlySet<Dimension>;
  readonly attrs: Record<string, AttrValue>;
} {
  const attrs: Record<string, AttrValue> = {};
  for (const key of ["resolution", "size", "quality", "mode", "aspect_ratio", "has_audio"]) {
    const val = rawBody[key];
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      attrs[key] = val;
    }
  }

  const usage: Usage = { requests: "1" };
  const reportedNonRequestDims = new Set<Dimension>();
  const rawUsage = parseJsonObject(rawBody.usage as Record<string, unknown> | null | undefined);

  const videoSec = toNonNegDecimalString(
    rawBody.seconds ?? rawBody.duration ?? rawUsage?.video_seconds,
  );
  if (videoSec !== undefined) {
    usage.video_seconds = videoSec;
    reportedNonRequestDims.add("video_seconds");
  }

  if (rawUsage) {
    const dims = [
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
    for (const dim of dims) {
      const parsed = toNonNegDecimalString(rawUsage[dim]);
      if (parsed !== undefined) {
        usage[dim] = parsed;
        if (dim !== "reasoning_tokens") reportedNonRequestDims.add(dim);
      }
    }
    if (usage.input_tokens === undefined) {
      const promptTok = toNonNegDecimalString(rawUsage.prompt_tokens);
      if (promptTok !== undefined) {
        usage.input_tokens = promptTok;
        reportedNonRequestDims.add("input_tokens");
      }
    }
    if (usage.output_tokens === undefined) {
      const compTok = toNonNegDecimalString(rawUsage.completion_tokens);
      if (compTok !== undefined) {
        usage.output_tokens = compTok;
        reportedNonRequestDims.add("output_tokens");
      }
    }
  }

  return { usage, reportedNonRequestDims, attrs };
}

function normalizeUsageForCompiled(compiled: CompiledSnapshot, usage: Usage): Usage {
  const dims = new Set(compiled.card.activeDimensions);
  const hasSplit = dims.has("cache_write_5m_tokens") || dims.has("cache_write_1h_tokens");
  const hasAgg = dims.has("cache_write_tokens");
  const hasReasoning =
    compiled.card.reasoningRate !== null ||
    (compiled.card.cliff?.tiers.some((t) => t.reasoningRate !== null) ?? false);

  let normalized = usage;
  if (
    hasSplit &&
    !hasAgg &&
    normalized.cache_write_tokens !== undefined &&
    normalized.cache_write_5m_tokens === undefined &&
    normalized.cache_write_1h_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      cache_write_5m_tokens: normalized.cache_write_tokens,
      cache_write_1h_tokens: "0",
    };
  } else if (
    !hasSplit &&
    hasAgg &&
    normalized.cache_write_tokens === undefined &&
    (normalized.cache_write_5m_tokens !== undefined ||
      normalized.cache_write_1h_tokens !== undefined)
  ) {
    const total =
      BigInt(normalized.cache_write_5m_tokens ?? "0") +
      BigInt(normalized.cache_write_1h_tokens ?? "0");
    normalized = {
      ...normalized,
      cache_write_tokens: total.toString(),
    };
  }
  if (
    hasReasoning &&
    normalized.output_tokens !== undefined &&
    normalized.reasoning_tokens === undefined
  ) {
    normalized = {
      ...normalized,
      reasoning_tokens: "0",
    };
  }
  return normalized;
}

function applyCostMultiplierBps(atoms: bigint, costMultiplierBps: number): bigint {
  if (atoms <= 0n || costMultiplierBps === 10_000) return atoms;
  if (costMultiplierBps <= 0) return 0n;
  return (atoms * BigInt(costMultiplierBps) + 9_999n) / 10_000n;
}

async function loadPricingPlanForTask(
  db: SQL,
  task: CalibrationCandidateRow,
  ratedAtIso: string,
): Promise<{
  readonly plan: CompiledRatingPlan;
  readonly currencyDecimals: CurrencyDecimalsMap;
} | null> {
  const [modelRow] = await db<ModelPricingRow[]>`
    SELECT id, public_id, context_window, max_output_tokens
    FROM public.models
    WHERE public_id = ${task.model_public_id}
    LIMIT 1
  `;
  if (!modelRow) return null;

  const [currencyRows, fxRows, activePriceRows, referencedPriceRows, modifierRows, overrideRows] =
    await Promise.all([
      db<{ code: string; decimals: number }[]>`SELECT code, decimals FROM public.currencies`,
      db<FxRateRow[]>`
      SELECT id, base_currency, quote_currency,
        rate_numerator::text, rate_denominator::text,
        to_char(effective_from AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_to
      FROM public.fx_rate_versions
      WHERE cancelled_at IS NULL
      ORDER BY effective_from DESC, id ASC
    `,
      db<PriceVersionRow[]>`
      SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec
      FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency)
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, effective_to
        FROM public.price_versions
        WHERE cancelled_at IS NULL
          AND (model_id = ${modelRow.id}::uuid OR model_id IS NULL)
          AND effective_from <= ${ratedAtIso}::timestamptz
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
      ) latest
      WHERE latest.effective_to IS NULL OR latest.effective_to > ${ratedAtIso}::timestamptz
    `,
      db<PriceVersionRow[]>`
      SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec
      FROM public.price_versions
      WHERE cancelled_at IS NULL
        AND effective_from <= ${ratedAtIso}::timestamptz
        AND (effective_to IS NULL OR effective_to > ${ratedAtIso}::timestamptz)
        AND id IN (
          SELECT rate_card_price_version_id
          FROM public.pricing_modifiers
          WHERE enabled = true AND rate_card_price_version_id IS NOT NULL
          UNION
          SELECT price_version_id
          FROM public.org_pricing_overrides
          WHERE enabled = true
            AND organization_id = ${task.organization_id}::uuid
            AND price_version_id IS NOT NULL
        )
      ORDER BY id ASC
    `,
      db<PricingModifierRow[]>`
      SELECT id, layer, kind, stacking, priority, enabled,
        to_char(effective_from AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_from,
        to_char(effective_to AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS effective_to,
        time_windows, match,
        multiplier_numerator::text, multiplier_denominator::text,
        rate_card_price_version_id
      FROM public.pricing_modifiers
      WHERE enabled = true
      ORDER BY priority ASC, id ASC
    `,
      db<OrgOverrideRow[]>`
      SELECT id, organization_id, model_id, operation, override_kind,
        price_version_id, multiplier_numerator::text, multiplier_denominator::text, enabled
      FROM public.org_pricing_overrides
      WHERE enabled = true
        AND organization_id = ${task.organization_id}::uuid
        AND (model_id = ${modelRow.id}::uuid OR model_id IS NULL)
      ORDER BY id ASC
    `,
    ]);

  const modelsById = new Map<string, PricingModelSpec>([
    [
      modelRow.id,
      {
        id: modelRow.id,
        publicId: modelRow.public_id,
        contextWindow: modelRow.context_window,
        maxOutputTokens: modelRow.max_output_tokens,
      },
    ],
  ]);

  const decimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of currencyRows) {
    decimalsMutable[row.code] = Number(row.decimals);
  }
  const currencyDecimals: CurrencyDecimalsMap = decimalsMutable;

  const rateCards: RateCard[] = [];
  const referencedCardsById = new Map<string, RateCard>();
  for (const row of activePriceRows) {
    const card = hydrateRateCard(row, modelsById);
    if (!card) continue;
    rateCards.push(card);
    referencedCardsById.set(card.id, card);
  }
  for (const row of referencedPriceRows) {
    if (referencedCardsById.has(row.id)) continue;
    const card = hydrateRateCard(row, modelsById);
    if (card) referencedCardsById.set(card.id, card);
  }

  const modifiers: PriceModifier[] = [];
  for (const row of modifierRows) {
    const rawMatch = parseJsonField<Record<string, unknown>>(row.match, {});
    const match = hydrateModifierMatch(rawMatch, modelsById);
    if (!match) continue;
    const timeWindows = parseJsonField<readonly TimeWindow[]>(row.time_windows, []);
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
    const match: ModifierMatch = {
      side: "CUSTOMER",
      billing_account_id: row.organization_id,
      ...(model ? { model: model.publicId } : {}),
      ...(row.operation && row.operation !== "*" ? { operation: row.operation as Operation } : {}),
    };
    const priority = orgOverridePriority(row.model_id, row.operation);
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

  return {
    plan: compileRatingPlan({ rateCards, modifiers, fxRates, currencyDecimals }),
    currencyDecimals,
  };
}

async function markTaskCalibrationNotApplicable(
  db: SQL,
  taskId: string,
  rawBody: Record<string, unknown>,
  nowIso: string,
): Promise<void> {
  const nextResult = {
    ...rawBody,
    billing_calibration: {
      status: "NOT_APPLICABLE",
      calibrated_at: nowIso,
    },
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
): Promise<boolean> {
  if (!task.charge_id) return false;
  const rawBody = parseJsonObject(task.result_json);
  if (!rawBody || "billing_calibration" in rawBody) return false;

  let settlementCurrency = task.settlement_currency ?? null;
  let customerGroupId = task.customer_group_id ?? null;
  if (!settlementCurrency) {
    const [orgRow] = await db<
      { settlement_currency: SettlementCurrency; customer_group_id: string | null }[]
    >`
      SELECT settlement_currency, customer_group_id
      FROM public.organizations
      WHERE id = ${task.organization_id}::uuid
      LIMIT 1
    `;
    if (!orgRow) return false;
    settlementCurrency = orgRow.settlement_currency;
    customerGroupId = orgRow.customer_group_id;
  }

  const nowIso = new Date(nowMs).toISOString();
  const parsedCreatedAtMs = Date.parse(task.created_at);
  const ratedAtMs = Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : nowMs;
  const ratedAtIso = Number.isFinite(parsedCreatedAtMs) ? task.created_at : nowIso;

  const loaded = await loadPricingPlanForTask(db, task, ratedAtIso);
  if (!loaded) return false;

  const policy = parseAsyncRoutingPolicy(task.routing_policy);
  const region =
    typeof policy.region === "string" && policy.region.length > 0 ? policy.region : undefined;
  const executionMode = task.operation === "batches" ? "BATCH" : "SYNC";
  const upstreamAccountId = task.channel_key_id ?? undefined;
  const { usage, reportedNonRequestDims, attrs } = extractUsageAndAttrs(rawBody);

  let customerCompiled: CompiledSnapshot;
  try {
    const customerSnapshot = resolvePricingSnapshot(loaded.plan, {
      side: "CUSTOMER",
      model: task.model_public_id,
      operation: task.operation,
      currency: settlementCurrency,
      rated_at: ratedAtIso,
      billing_account_id: task.organization_id,
      ...(customerGroupId ? { customer_group_id: customerGroupId } : {}),
      ...(task.channel_id ? { channel_id: task.channel_id } : {}),
      execution_mode: executionMode,
      ...(region ? { region } : {}),
      ...(upstreamAccountId ? { upstream_account_id: upstreamAccountId } : {}),
      ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    });
    customerCompiled = compileSnapshot(customerSnapshot);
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

  const requestMetrics = extractAsyncRequestMetrics(rawBody);
  const customMetrics = extractAsyncCustomMetrics(
    rawBody,
    customerCompiled.card.formula?.customExtractors,
  );
  const evalExtras = { requestMetrics, customMetrics, attrs };
  const normalizedCustomerUsage = normalizeUsageForCompiled(customerCompiled, usage);
  const actualCustomerCostAtoms = evaluateCompiledSnapshotInternal(
    customerCompiled,
    normalizedCustomerUsage,
    {
      ...evalExtras,
      collectBreakdown: false,
      requireRatedDimensions: false,
    },
  ).total_atoms;

  let actualSupplierCostAtoms: bigint | undefined;
  let actualSupplierCostUsdAtoms: bigint | undefined;
  try {
    const nativeSupCurrency = resolveNativeSupplierCurrency(
      loaded.plan,
      task.model_public_id,
      task.operation,
      task.channel_id ?? undefined,
    );
    const supSnapshot = resolvePricingSnapshot(loaded.plan, {
      side: "SUPPLIER",
      model: task.model_public_id,
      operation: task.operation,
      currency: nativeSupCurrency,
      rated_at: ratedAtIso,
      execution_mode: executionMode,
      ...(task.channel_id ? { channel_id: task.channel_id } : {}),
      ...(region ? { region } : {}),
      ...(upstreamAccountId ? { upstream_account_id: upstreamAccountId } : {}),
      ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    });
    const supCompiled = compileSnapshot(supSnapshot);
    const normalizedSupUsage = normalizeUsageForCompiled(supCompiled, usage);
    const rawSupAtoms = evaluateCompiledSnapshotInternal(supCompiled, normalizedSupUsage, {
      ...evalExtras,
      collectBreakdown: false,
      requireRatedDimensions: false,
    }).total_atoms;
    const multBps = task.cost_multiplier_bps ?? 10_000;
    actualSupplierCostAtoms = applyCostMultiplierBps(rawSupAtoms, multBps);
    const supCurrency = supCompiled.snapshot.currency;
    if (supCurrency === "USD") {
      actualSupplierCostUsdAtoms = actualSupplierCostAtoms;
    } else {
      const fx = findActiveFx(loaded.plan, supCurrency, "USD", ratedAtMs);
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
    if (!(error instanceof DomainError && error.code === "tariff_unavailable")) {
      throw error;
    }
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
