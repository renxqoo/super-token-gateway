import {
  capabilitiesForOperations,
  modelCapabilities,
  operations as allOperations,
  type Dimension,
  type Operation,
} from "@gateway/ai/values";
import { hydrateOrgBalance } from "@gateway/billing";
import {
  currencySchema,
  GatewayError,
  usageChargesQuerySchema,
  walletTransactionsQuerySchema,
  type CurrencyView,
  type PricingModifierMatchContract,
  type PricingSpecContract,
  type TimeWindowContract,
  type UsageChargeView,
  type UsageDailyRollupView,
  type WalletGrantView,
  type WalletTransactionView,
} from "@gateway/contracts";
import {
  compileTimeWindow,
  currencyDecimals as resolveCurrencyDecimals,
  DEFAULT_CURRENCY_DECIMALS,
  matchesCompiledTimeWindow,
  perUnitRateToAtomRational,
  scaleRationalByDecimalsDiff,
  type CurrencyDecimalsMap,
  type Rational,
} from "@gateway/kernel";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { parseJsonField, parseQuery, requireUuid, TS_ISO_FMT } from "../http.ts";
import { atomRationalToDisplayRateString, type ActiveFxRow } from "../pricing-compiler.ts";
import { createSessionMiddleware } from "../security.ts";
import { requireOrgMember } from "./client-orgs.ts";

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

const usageSummaryQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    model_id: z.uuid().optional(),
    api_key_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    path: ["to"],
    message: "to date must be on or after from date",
  });

const usageExportQuerySchema = z
  .object({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .strict();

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

type MarketplaceDisplayRates = {
  currency: string;
  source_currency: string;
  fx_applied: boolean;
  operation: string;
  basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  pricing_mode: "STANDARD" | "FORMULA";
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
    if (formulaInput !== undefined) out.input = formulaInput;
    if (formulaOutput !== undefined) out.output = formulaOutput;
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

type CustomerUsageChargeView = Omit<
  UsageChargeView,
  "channel_id" | "channel_key_id" | "supplier_cost_usd_atoms"
>;

type CustomerUsageDailyRollupView = Omit<
  UsageDailyRollupView,
  "channel_id" | "supplier_cost_usd_atoms"
>;

function defaultUtcDateRange(days: number): { from: string; to: string } {
  const now = new Date();
  const to = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

export function registerClientBillingRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireClient = createSessionMiddleware(deps.db, deps.config, "client");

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
          to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from
        FROM public.price_versions
        WHERE side = 'CUSTOMER'
          AND model_id IS NOT NULL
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

  app.get("/api/v1/orgs/:orgId/wallet", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);

    const [hydrated, redisState, walletMetaRows, grants] = await Promise.all([
      hydrateOrgBalance(deps.db, orgId),
      deps.quotaGuard.inspectOrgState(orgId).catch(() => null),
      deps.db<{ updated_at: string }[]>`
        SELECT to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
        FROM public.wallets
        WHERE organization_id = ${orgId}::uuid
      `,
      deps.db<WalletGrantView[]>`
        SELECT
          id,
          organization_id,
          currency,
          source,
          initial_atoms::text,
          remaining_atoms::text,
          to_char(expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
          to_char(expired_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expired_at,
          reference_id,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        FROM public.wallet_grants
        WHERE organization_id = ${orgId}::uuid
          AND remaining_atoms > 0
          AND (expires_at IS NULL OR expires_at > now())
        ORDER BY expires_at ASC NULLS LAST, created_at ASC
      `,
    ]);

    const debtAtoms = hydrated.cashAtoms < 0n ? (-hydrated.cashAtoms).toString() : "0";
    const reservedAtoms = redisState ? redisState.reservedAtoms.toString() : "0";
    const updatedAt = walletMetaRows[0]?.updated_at ?? new Date().toISOString();
    return c.json({
      organization_id: hydrated.organizationId,
      currency: hydrated.currency,
      cash_atoms: hydrated.cashAtoms.toString(),
      grant_atoms: hydrated.grantAtoms.toString(),
      grant_remaining_atoms: hydrated.grantAtoms.toString(),
      subscription_atoms: hydrated.subscriptionAtoms.toString(),
      subscription_remaining_atoms: hydrated.subscriptionAtoms.toString(),
      available_atoms: hydrated.exactAvailAtoms.toString(),
      reserved_atoms: reservedAtoms,
      frozen_debt: hydrated.frozenDebt,
      debt_atoms: debtAtoms,
      balance_version: hydrated.balanceVersion.toString(),
      updated_at: updatedAt,
      grants,
    });
  });

  app.get("/api/v1/orgs/:orgId/transactions", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, walletTransactionsQuerySchema);

    const rows = await deps.db<
      (Omit<WalletTransactionView, "grant_breakdown"> & {
        grant_breakdown: WalletTransactionView["grant_breakdown"] | string;
      })[]
    >`
      SELECT
        id,
        organization_id,
        idempotency_key,
        kind,
        currency,
        sub_delta_atoms::text,
        grant_delta_atoms::text,
        cash_delta_atoms::text,
        grant_breakdown,
        subscription_id,
        reference_type,
        reference_id,
        balance_version::text,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      FROM public.wallet_transactions
      WHERE organization_id = ${orgId}::uuid
        AND (${query.kind ?? null}::text IS NULL OR kind = ${query.kind ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const items: WalletTransactionView[] = rows.slice(0, query.limit).map((row) => ({
      ...row,
      grant_breakdown: parseJsonField(row.grant_breakdown, []),
    }));
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.get("/api/v1/orgs/:orgId/usage", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, usageChargesQuerySchema);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;

    const nowMs = Date.now();
    const toIso = query.to ?? new Date(nowMs).toISOString();
    const fromIso = query.from ?? new Date(Date.parse(toIso) - 30 * 86_400_000).toISOString();
    const fromMs = Date.parse(fromIso);
    const toMs = Date.parse(toIso);
    if (fromMs > toMs) {
      throw new GatewayError(400, "invalid_date_range", "from must not exceed to");
    }
    if (toMs - fromMs > 93 * 86_400_000) {
      throw new GatewayError(400, "invalid_date_range", "Usage query range cannot exceed 93 days");
    }

    const rows = await deps.db<CustomerUsageChargeView[]>`
      SELECT
        id,
        request_id,
        to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        organization_id,
        api_key_id,
        model_id,
        operation,
        status,
        input_tokens::text,
        output_tokens::text,
        cache_read_tokens::text,
        cache_write_5m_tokens::text,
        cache_write_1h_tokens::text,
        reasoning_tokens::text,
        media_units::text,
        customer_currency,
        customer_cost_atoms::text,
        sub_deducted_atoms::text,
        grant_deducted_atoms::text,
        cash_deducted_atoms::text,
        refunded_atoms::text,
        fx_rate_snapshot::text,
        latency_ms,
        ttft_ms,
        error_code
      FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
        AND (${memberFilter}::uuid IS NULL OR member_user_id = ${memberFilter}::uuid)
        AND created_at >= ${fromIso}::timestamptz
        AND created_at <= ${toIso}::timestamptz
        AND (${query.model_id ?? null}::uuid IS NULL OR model_id = ${query.model_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null}::text)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (created_at, id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY created_at DESC, id DESC
      LIMIT ${query.limit + 1}
    `;

    const hasMore = rows.length > query.limit;
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return c.json({
      items,
      next_cursor:
        hasMore && last ? { before_created_at: last.created_at, before_id: last.id } : null,
    });
  });

  app.get("/api/v1/orgs/:orgId/usage/summary", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    const actor = await requireOrgMember(deps.db, orgId, auth.user.id);
    const query = parseQuery(c, usageSummaryQuerySchema);
    const memberFilter = actor.role === "MEMBER" ? auth.user.id : null;
    const defaults = defaultUtcDateRange(30);
    const from = query.from ?? defaults.from;
    const to = query.to ?? defaults.to;

    const rows = await deps.db<CustomerUsageDailyRollupView[]>`
      SELECT
        to_char(day, 'YYYY-MM-DD') AS day,
        organization_id,
        api_key_id,
        model_id,
        customer_currency,
        sum(request_count)::text AS request_count,
        sum(error_count)::text AS error_count,
        sum(input_tokens)::text AS input_tokens,
        sum(output_tokens)::text AS output_tokens,
        sum(cache_read_tokens)::text AS cache_read_tokens,
        sum(reasoning_tokens)::text AS reasoning_tokens,
        sum(customer_cost_atoms)::text AS customer_cost_atoms,
        sum(refunded_atoms)::text AS refunded_atoms
      FROM public.usage_daily_rollups
      WHERE organization_id = ${orgId}::uuid
        AND day >= ${from}::date
        AND day <= ${to}::date
        AND (${query.model_id ?? null}::uuid IS NULL OR model_id = ${query.model_id ?? null}::uuid)
        AND (${query.api_key_id ?? null}::uuid IS NULL OR api_key_id = ${query.api_key_id ?? null}::uuid)
        AND (
          ${memberFilter}::uuid IS NULL
          OR api_key_id IN (
            SELECT id
            FROM public.api_keys
            WHERE organization_id = ${orgId}::uuid
              AND (member_user_id = ${memberFilter}::uuid OR created_by_user_id = ${memberFilter}::uuid)
          )
        )
      GROUP BY day, organization_id, api_key_id, model_id, customer_currency
      ORDER BY day DESC, model_id ASC
    `;

    let requestCount = 0n;
    let errorCount = 0n;
    let inputTokens = 0n;
    let outputTokens = 0n;
    let customerCostAtoms = 0n;
    let refundedAtoms = 0n;
    for (const row of rows) {
      requestCount += BigInt(row.request_count);
      errorCount += BigInt(row.error_count);
      inputTokens += BigInt(row.input_tokens);
      outputTokens += BigInt(row.output_tokens);
      customerCostAtoms += BigInt(row.customer_cost_atoms);
      refundedAtoms += BigInt(row.refunded_atoms);
    }
    return c.json({
      from,
      to,
      items: rows,
      totals: {
        request_count: requestCount.toString(),
        error_count: errorCount.toString(),
        input_tokens: inputTokens.toString(),
        output_tokens: outputTokens.toString(),
        customer_cost_atoms: customerCostAtoms.toString(),
        refunded_atoms: refundedAtoms.toString(),
        net_cost_atoms: (customerCostAtoms - refundedAtoms).toString(),
      },
    });
  });

  app.get("/api/v1/orgs/:orgId/usage/export.csv", requireClient, async (c) => {
    const auth = c.get("auth")!;
    const orgId = requireUuid(c.req.param("orgId"), "orgId");
    await requireOrgMember(deps.db, orgId, auth.user.id, ["OWNER", "ADMIN"]);
    const query = parseQuery(c, usageExportQuerySchema);
    const csv = await deps.payments.exportUsageChargesCsv({
      organizationId: orgId,
      from: query.from,
      to: query.to,
    });
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="usage-${orgId}.csv"`,
      },
    });
  });
}
