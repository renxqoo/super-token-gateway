import {
  capabilitiesForOperations,
  modelCapabilities,
  operations as allOperations,
  type Dimension,
  type Operation,
} from "@gateway/ai/values";
import {
  currencySchema,
  type CurrencyView,
  type PricingModifierMatchContract,
  type PricingSpecContract,
  type TimeWindowContract,
} from "@gateway/contracts";
import {
  compareRational,
  compileFormulaSpec,
  compileTimeWindow,
  currencyDecimals as resolveCurrencyDecimals,
  DEFAULT_CURRENCY_DECIMALS,
  evaluateCompiledFormula,
  matchesCompiledTimeWindow,
  multiplyRational,
  perUnitRateToAtomRational,
  scaleMajorRationalToAtoms,
  scaleRationalByDecimalsDiff,
  subRational,
  type CurrencyDecimalsMap,
  type ExactRational,
  type FormulaSpec,
  type Rational,
} from "@gateway/kernel";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { parseJsonField, TS_ISO_FMT } from "../http.ts";
import { atomRationalToDisplayRateString, type ActiveFxRow } from "../pricing-compiler.ts";

const OPERATION_SET = new Set<string>(allOperations);
const CAPABILITY_SET = new Set<string>(modelCapabilities);

export function normalizeModelCapabilities(raw: readonly string[] | null): string[] {
  if (!raw || raw.length === 0) return capabilitiesForOperations(["chat"]);
  const directCaps = raw.filter((item) => CAPABILITY_SET.has(item));
  const ops = raw.filter((item): item is Operation => OPERATION_SET.has(item));
  const derived = ops.length > 0 ? capabilitiesForOperations(ops) : [];
  const combined = new Set([...directCaps, ...derived]);
  return combined.size > 0 ? [...combined] : [...raw];
}

type MarketplaceModelRow = {
  id: string;
  public_id: string;
  display_name: string;
  provider_family: string;
  capabilities: string[] | null;
  context_window: number;
  max_output_tokens: number;
  enabled: boolean;
  created_at: string;
  route_count: string;
};

type MarketplacePriceRow = {
  id: string;
  model_id: string;
  operation: string;
  currency: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  rates: Partial<Record<Dimension, Rational>> | string;
  ceilings: Partial<Record<Dimension, string>> | string;
  pricing_spec: PricingSpecContract | string;
  version: number;
  effective_from: string;
};

type MarketplaceModifierRow = {
  id: string;
  name: string;
  layer: "PRODUCT" | "COMMERCIAL";
  kind: "MULTIPLIER" | "EXACT_RATE_CARD";
  stacking: "MULTIPLY" | "BEST_FOR_CUSTOMER" | "EXCLUSIVE";
  priority: number;
  time_windows: TimeWindowContract[] | string;
  match: PricingModifierMatchContract | string;
  multiplier_numerator: string | null;
  multiplier_denominator: string | null;
};

export type MarketplaceDisplayRates = {
  currency: string;
  source_currency: string;
  fx_applied: boolean;
  operation: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  pricing_mode: "STANDARD" | "FORMULA";
  rate_unit?: "per_1m_tokens";
  unit_label?: string;
  input?: string;
  output?: string;
  cache_read?: string;
  cache_write_5m?: string;
  cache_write_1h?: string;
  reasoning?: string;
  image?: string;
  video_second?: string;
  audio_second?: string;
  character?: string;
  request?: string;
};

function deriveLinearFormulaPerMillionPreview(input: {
  readonly formula: FormulaSpec;
  readonly operation: string;
  readonly sourceCurrency: string;
  readonly resolvedCurrency: string;
  readonly decimalsMap: CurrencyDecimalsMap;
  readonly fxAtomRate?: { readonly numerator: bigint; readonly denominator: bigint } | undefined;
}): { readonly input?: string; readonly output?: string } | null {
  try {
    const compiled = compileFormulaSpec(input.formula, "CUSTOMER");
    if (compiled.usesSupplierCost) return null;
    const refs = compiled.expr.referencedDimensions;
    if (!refs.includes("input_tokens") && !refs.includes("output_tokens")) return null;
    const runtimeContext = {
      model: "*",
      operation: (input.operation === "*" ? "chat" : input.operation) as Operation,
      service_tier: "standard",
      execution_mode: "SYNC" as const,
    };
    const evalAt = (inTok: number, outTok: number): ExactRational | null => {
      try {
        return evaluateCompiledFormula(compiled.expr, {
          usage: {
            input_tokens: String(inTok),
            output_tokens: String(outTok),
            requests: "1",
          },
          runtimeContext,
          estimatedInputTokens: Math.max(1, inTok),
          outputBound: Math.max(1, outTok),
        }).totalMajor;
      } catch {
        return null;
      }
    };
    const base = evalAt(0, 0);
    const p1k = evalAt(1_000, 0);
    const p1m = evalAt(1_000_000, 0);
    const c1k = evalAt(0, 1_000);
    const c1m = evalAt(0, 1_000_000);
    if (!base || !p1k || !p1m || !c1k || !c1m) return null;

    const toDisplay = (majorPer1M: ExactRational): string | undefined => {
      const atomRat = scaleMajorRationalToAtoms(
        majorPer1M,
        input.sourceCurrency,
        undefined,
        input.decimalsMap,
      );
      return atomRationalToDisplayRateString(
        {
          numerator: atomRat.numerator.toString(),
          denominator: atomRat.denominator.toString(),
        },
        {
          currency: input.resolvedCurrency,
          perMillion: false,
          decimalsMap: input.decimalsMap,
          fxAtomRate: input.fxAtomRate,
        },
      );
    };

    const thousand: ExactRational = { numerator: 1_000n, denominator: 1n };
    const pDelta1k = subRational(p1k, base);
    const pDelta1m = subRational(p1m, base);
    const cDelta1k = subRational(c1k, base);
    const cDelta1m = subRational(c1m, base);

    const out: { input?: string; output?: string } = {};
    if (
      pDelta1m.numerator > 0n &&
      compareRational(multiplyRational(pDelta1k, thousand), pDelta1m) === 0
    ) {
      const formatted = toDisplay(pDelta1m);
      if (formatted !== undefined) out.input = formatted;
    }
    if (
      cDelta1m.numerator > 0n &&
      compareRational(multiplyRational(cDelta1k, thousand), cDelta1m) === 0
    ) {
      const formatted = toDisplay(cDelta1m);
      if (formatted !== undefined) out.output = formatted;
    }
    return out.input !== undefined || out.output !== undefined ? out : null;
  } catch {
    return null;
  }
}

function findMarketplaceAtomFx(
  sourceCurrency: string,
  targetCurrency: string,
  activeFxRows: readonly ActiveFxRow[],
  decimalsMap: CurrencyDecimalsMap,
): { numerator: bigint; denominator: bigint } | null {
  if (sourceCurrency === targetCurrency) return { numerator: 1n, denominator: 1n };
  const direct = activeFxRows.find(
    (fx) => fx.base_currency === sourceCurrency && fx.quote_currency === targetCurrency,
  );
  if (!direct) return null;
  return scaleRationalByDecimalsDiff(
    { numerator: BigInt(direct.rate_numerator), denominator: BigInt(direct.rate_denominator) },
    resolveCurrencyDecimals(sourceCurrency, decimalsMap),
    resolveCurrencyDecimals(targetCurrency, decimalsMap),
  );
}

export function buildMarketplaceDisplayRates(
  cards: readonly {
    operation: string;
    currency: string;
    basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
    rates: Partial<Record<Dimension, Rational>>;
    pricing_spec: PricingSpecContract;
  }[],
  targetCurrency: string,
  activeFxRows: readonly ActiveFxRow[],
  decimalsMap: CurrencyDecimalsMap,
): MarketplaceDisplayRates | null {
  if (cards.length === 0) return null;
  const opRank = (op: string) => (op === "*" ? 0 : op === "chat" ? 1 : 2);
  const sorted = [...cards].sort((a, b) => opRank(a.operation) - opRank(b.operation));

  let selected = sorted.find((card) => card.currency === targetCurrency);
  let resolvedCurrency = targetCurrency;
  let fxAtomRate: { numerator: bigint; denominator: bigint } | undefined;

  if (!selected) {
    for (const card of sorted) {
      const fx = findMarketplaceAtomFx(card.currency, targetCurrency, activeFxRows, decimalsMap);
      if (fx) {
        selected = card;
        fxAtomRate = fx;
        break;
      }
    }
  }
  if (!selected) {
    selected = sorted.find((card) => card.currency === "USD") ?? sorted[0]!;
    resolvedCurrency = selected.currency;
  }

  const fmt = (rate: Rational | undefined, perMillion: boolean) =>
    atomRationalToDisplayRateString(rate, {
      currency: resolvedCurrency,
      perMillion,
      decimalsMap,
      fxAtomRate,
    });

  const rates = selected.rates;
  const spec = selected.pricing_spec;
  const firstMatrix = spec.matrix?.[0];
  const imgRate = rates.images ?? firstMatrix?.rates.images;
  const vidSecRate = rates.video_seconds ?? firstMatrix?.rates.video_seconds;
  const audSecRate = rates.audio_seconds ?? firstMatrix?.rates.audio_seconds;
  const isFormula = Boolean(spec.formula);
  const out: MarketplaceDisplayRates = {
    currency: resolvedCurrency,
    source_currency: selected.currency,
    fx_applied: resolvedCurrency !== selected.currency,
    operation: selected.operation,
    basis: selected.basis,
    pricing_mode: isFormula ? "FORMULA" : "STANDARD",
  };
  if (isFormula && spec.formula) {
    const summary = spec.formula.display_summary;
    const convertSummaryAmount = (raw: string | undefined): string | undefined => {
      if (!raw) return undefined;
      if (!fxAtomRate) return raw;
      try {
        const unitRational = perUnitRateToAtomRational(raw, selected.currency, decimalsMap);
        return atomRationalToDisplayRateString(unitRational, {
          currency: resolvedCurrency,
          perMillion: false,
          decimalsMap,
          fxAtomRate,
        });
      } catch {
        return raw;
      }
    };
    const formulaInput = convertSummaryAmount(summary?.prompt);
    const formulaOutput = convertSummaryAmount(summary?.completion);
    if (summary?.unit_label) out.unit_label = summary.unit_label;
    if (formulaInput !== undefined || formulaOutput !== undefined) {
      if (formulaInput !== undefined) out.input = formulaInput;
      if (formulaOutput !== undefined) out.output = formulaOutput;
      if (!summary?.unit_label || /1m\s*token/i.test(summary.unit_label)) {
        out.rate_unit = "per_1m_tokens";
      }
      return out;
    }
    const derived = deriveLinearFormulaPerMillionPreview({
      formula: spec.formula as FormulaSpec,
      operation: selected.operation,
      sourceCurrency: selected.currency,
      resolvedCurrency,
      decimalsMap,
      fxAtomRate,
    });
    if (derived) {
      out.rate_unit = "per_1m_tokens";
      if (derived.input !== undefined) out.input = derived.input;
      if (derived.output !== undefined) out.output = derived.output;
    }
    return out;
  }
  const input = fmt(rates.input_tokens, true);
  const output = fmt(rates.output_tokens, true);
  const cacheRead = fmt(rates.cached_input_tokens, true);
  const cacheWrite5m = fmt(rates.cache_write_5m_tokens, true);
  const cacheWrite1h = fmt(rates.cache_write_1h_tokens, true);
  const reasoning = fmt(spec.reasoning_rate, true);
  const image = fmt(imgRate, false);
  const videoSecond = fmt(vidSecRate, false);
  const audioSecond = fmt(audSecRate, false);
  const character = fmt(rates.characters, true);
  const request = fmt(rates.requests, false);
  if (
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheWrite5m !== undefined ||
    cacheWrite1h !== undefined ||
    reasoning !== undefined
  ) {
    out.rate_unit = "per_1m_tokens";
  }
  if (input !== undefined) out.input = input;
  if (output !== undefined) out.output = output;
  if (cacheRead !== undefined) out.cache_read = cacheRead;
  if (cacheWrite5m !== undefined) out.cache_write_5m = cacheWrite5m;
  if (cacheWrite1h !== undefined) out.cache_write_1h = cacheWrite1h;
  if (reasoning !== undefined) out.reasoning = reasoning;
  if (image !== undefined) out.image = image;
  if (videoSecond !== undefined) out.video_second = videoSecond;
  if (audioSecond !== undefined) out.audio_second = audioSecond;
  if (character !== undefined) out.character = character;
  if (request !== undefined) out.request = request;
  return out;
}

export function registerClientMarketplaceRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  app.get("/api/v1/models", async (c) => {
    const capabilityFilter = c.req.query("capability")?.trim();
    const requestedCurrencyRaw = c.req.query("currency")?.trim().toUpperCase();
    const requestedCurrency =
      requestedCurrencyRaw && currencySchema.safeParse(requestedCurrencyRaw).success
        ? requestedCurrencyRaw
        : null;

    const [modelRows, priceRows, modifierRows, currencyRows, activeFxRows] = await Promise.all([
      deps.db<MarketplaceModelRow[]>`
        SELECT
          m.id,
          m.public_id,
          m.display_name,
          m.provider_family,
          m.capabilities,
          m.context_window,
          m.max_output_tokens,
          m.enabled,
          to_char(m.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          coalesce(r.route_count, 0)::text AS route_count
        FROM public.models m
        LEFT JOIN LATERAL (
          SELECT count(*)::bigint AS route_count
          FROM public.model_routes mr
          JOIN public.channels ch ON ch.id = mr.channel_id AND ch.enabled = true
          WHERE mr.model_id = m.id AND mr.enabled = true
        ) r ON true
        WHERE m.enabled = true
        ORDER BY m.public_id ASC
      `,
      deps.db<MarketplacePriceRow[]>`
        SELECT
          id,
          model_id,
          operation,
          currency,
          basis,
          rates,
          ceilings,
          pricing_spec,
          version,
          effective_from
        FROM (
          SELECT DISTINCT ON (model_id, operation, currency)
            id,
            model_id,
            operation,
            currency,
            basis,
            rates,
            ceilings,
            pricing_spec,
            version,
            to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
            effective_to
          FROM public.price_versions
          WHERE side = 'CUSTOMER'
            AND model_id IS NOT NULL
            AND cancelled_at IS NULL
            AND effective_from <= now()
            AND id NOT IN (
              SELECT rate_card_price_version_id
              FROM public.pricing_modifiers
              WHERE rate_card_price_version_id IS NOT NULL
              UNION
              SELECT price_version_id
              FROM public.org_pricing_overrides
              WHERE price_version_id IS NOT NULL
            )
          ORDER BY model_id, operation, currency, effective_from DESC, version DESC, id DESC
        ) latest
        WHERE latest.effective_to IS NULL OR latest.effective_to > now()
      `,
      deps.db<MarketplaceModifierRow[]>`
        SELECT
          id,
          name,
          layer,
          kind,
          stacking,
          priority,
          time_windows,
          match,
          multiplier_numerator::text,
          multiplier_denominator::text
        FROM public.pricing_modifiers
        WHERE enabled = true
          AND jsonb_array_length(time_windows) > 0
          AND (effective_from IS NULL OR effective_from <= now())
          AND (effective_to IS NULL OR effective_to > now())
          AND (match ->> 'organization_id') IS NULL
          AND (match ->> 'billing_account_id') IS NULL
          AND (match ->> 'customer_group_id') IS NULL
          AND ((match ->> 'side') IS NULL OR (match ->> 'side') = 'CUSTOMER')
        ORDER BY priority ASC, id ASC
      `,
      deps.db<CurrencyView[]>`
        SELECT
          code,
          name,
          symbol,
          decimals,
          minor_digits,
          kind,
          settlement_enabled,
          fiat_payment_enabled,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.currencies
        WHERE settlement_enabled = true OR fiat_payment_enabled = true
        ORDER BY code ASC
      `,
      deps.db<ActiveFxRow[]>`
        SELECT
          id, base_currency, quote_currency,
          rate_numerator::text, rate_denominator::text,
          to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_to
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL
          AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
    ]);

    const decimalsMutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
    for (const cur of currencyRows) decimalsMutable[cur.code] = Number(cur.decimals);
    const decimalsMap: CurrencyDecimalsMap = decimalsMutable;
    const displayCurrency =
      requestedCurrency && Object.hasOwn(decimalsMap, requestedCurrency)
        ? requestedCurrency
        : "USD";

    const cardsByModelId = new Map<
      string,
      {
        id: string;
        operation: string;
        currency: string;
        basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
        rates: Partial<Record<Dimension, Rational>>;
        ceilings: Partial<Record<Dimension, string>>;
        pricing_spec: PricingSpecContract;
        version: number;
        effective_from: string;
      }[]
    >();
    for (const row of priceRows) {
      const list = cardsByModelId.get(row.model_id) ?? [];
      list.push({
        id: row.id,
        operation: row.operation,
        currency: row.currency,
        basis: row.basis,
        rates: parseJsonField(row.rates, {}),
        ceilings: parseJsonField(row.ceilings, {}),
        pricing_spec: parseJsonField(row.pricing_spec, {}),
        version: row.version,
        effective_from: row.effective_from,
      });
      cardsByModelId.set(row.model_id, list);
    }

    const nowMs = Date.now();
    const parsedModifiers = modifierRows.map((row) => {
      const timeWindows = parseJsonField<TimeWindowContract[]>(row.time_windows, []);
      const match = parseJsonField<PricingModifierMatchContract>(row.match, {});
      const activeNow = timeWindows.some((tw) =>
        matchesCompiledTimeWindow(
          nowMs,
          compileTimeWindow({
            timezone: tw.timezone,
            start_minute: tw.start_minute,
            end_minute: tw.end_minute,
            ...(tw.days_of_week !== undefined ? { days_of_week: tw.days_of_week } : {}),
          }),
        ),
      );
      return {
        id: row.id,
        name: row.name,
        layer: row.layer,
        kind: row.kind,
        stacking: row.stacking,
        priority: row.priority,
        time_windows: timeWindows,
        match,
        multiplier_numerator: row.multiplier_numerator,
        multiplier_denominator: row.multiplier_denominator,
        active_now: activeNow,
      };
    });

    const items = modelRows
      .map((row) => {
        const rateCards = cardsByModelId.get(row.id) ?? [];
        const timeWindowModifiers = parsedModifiers.filter(
          (mod) => !mod.match.model || mod.match.model === "*" || mod.match.model === row.public_id,
        );
        const customerRates = buildMarketplaceDisplayRates(
          rateCards,
          displayCurrency,
          activeFxRows,
          decimalsMap,
        );
        return {
          id: row.id,
          public_id: row.public_id,
          display_name: row.display_name,
          provider_family: row.provider_family,
          capabilities: normalizeModelCapabilities(row.capabilities),
          context_window: row.context_window,
          max_output_tokens: row.max_output_tokens,
          enabled: row.enabled,
          created_at: row.created_at,
          available_routes: Number(row.route_count),
          pricing:
            rateCards.length > 0
              ? {
                  display_currency: displayCurrency,
                  customer_rates: customerRates,
                  rate_cards: rateCards,
                  time_window_modifiers: timeWindowModifiers,
                }
              : null,
        };
      })
      .filter((item) => !capabilityFilter || item.capabilities.includes(capabilityFilter));

    return c.json({ items, currencies: currencyRows, display_currency: displayCurrency });
  });
}
