import type { Dimension } from "@gateway/ai/values";
import type { ModelPricingRates } from "@gateway/contracts";
import {
  parseJsonField,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  reduceRational,
  type PricingSpec,
  type Rational,
} from "@gateway/kernel";
import {
  computePricingSyncDiff,
  fetchCommunityPricingCatalog,
  type CurrentPricingCatalogModel,
  type PricingSyncSource,
} from "@gateway/providers";
import type { SQL } from "bun";
import type { ConfigInvalidator } from "./channel-health-job.ts";

export type PricingSyncJobOptions = {
  readonly source: PricingSyncSource;
  readonly catalogUrl?: string | undefined;
  readonly markupBps?: number | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly invalidateConfig?: ConfigInvalidator | undefined;
  readonly signal?: AbortSignal | undefined;
};

export type PricingSyncJobSummary = {
  readonly source: PricingSyncSource;
  readonly checkedModels: number;
  readonly updatedModels: number;
};

type ExistingModelPriceRow = {
  model_id: string;
  public_id: string;
  context_window?: number;
  max_output_tokens?: number;
  rates: Partial<Record<Dimension, Rational>> | string | null;
  pricing_spec: PricingSpec | string | null;
};

function atomRationalToUsdPerMillionString(rate: Rational | undefined): string | undefined {
  if (!rate) return undefined;
  const reduced = reduceRational(BigInt(rate.numerator), BigInt(rate.denominator) * 1_000n);
  if (reduced.numerator === 0n) return "0";
  if (reduced.denominator === 1n) return reduced.numerator.toString();
  return `${reduced.numerator.toString()}/${reduced.denominator.toString()}`;
}

function extractCurrentSupplierRatesUsd(
  rawRates: Partial<Record<Dimension, Rational>> | string | null,
  rawSpec: PricingSpec | string | null,
): ModelPricingRates | null {
  const rates = parseJsonField<Partial<Record<Dimension, Rational>> | null>(rawRates, null);
  const spec = parseJsonField<PricingSpec | null>(rawSpec, null);
  if (!rates && !spec) return null;
  const out: {
    input?: string;
    output?: string;
    cache_read?: string;
    cache_write_5m?: string;
    cache_write_1h?: string;
    reasoning?: string;
  } = {};
  const input = atomRationalToUsdPerMillionString(rates?.input_tokens);
  const output = atomRationalToUsdPerMillionString(rates?.output_tokens);
  const cacheRead = atomRationalToUsdPerMillionString(rates?.cached_input_tokens);
  const cacheWrite5m = atomRationalToUsdPerMillionString(rates?.cache_write_5m_tokens);
  const cacheWrite1h = atomRationalToUsdPerMillionString(rates?.cache_write_1h_tokens);
  const reasoning = atomRationalToUsdPerMillionString(spec?.reasoning_rate);
  if (input !== undefined) out.input = input;
  if (output !== undefined) out.output = output;
  if (cacheRead !== undefined) out.cache_read = cacheRead;
  if (cacheWrite5m !== undefined) out.cache_write_5m = cacheWrite5m;
  if (cacheWrite1h !== undefined) out.cache_write_1h = cacheWrite1h;
  if (reasoning !== undefined) out.reasoning = reasoning;
  return Object.keys(out).length > 0 ? out : null;
}

function convertUsdRatesToPriceVersionPayload(
  rates: ModelPricingRates,
  contextWindow: number,
  maxOutputTokens: number,
): {
  rates: Partial<Record<Dimension, Rational>>;
  ceilings: Partial<Record<Dimension, string>>;
  pricingSpec: PricingSpec;
} {
  const dimRates: Partial<Record<Dimension, Rational>> = {};
  const ceilings: Partial<Record<Dimension, string>> = {};
  const pricingSpec: PricingSpec = {};
  const ctxCeil = String(Math.max(1, contextWindow));
  const outCeil = String(Math.max(1, maxOutputTokens));

  if (rates.input !== undefined) {
    dimRates.input_tokens = perMillionRateToAtomRational(rates.input, "USD");
    ceilings.input_tokens = ctxCeil;
  }
  if (rates.output !== undefined) {
    dimRates.output_tokens = perMillionRateToAtomRational(rates.output, "USD");
    ceilings.output_tokens = outCeil;
  }
  if (rates.cache_read !== undefined) {
    dimRates.cached_input_tokens = perMillionRateToAtomRational(rates.cache_read, "USD");
    ceilings.cached_input_tokens = ctxCeil;
  }
  if (rates.cache_write_5m !== undefined) {
    dimRates.cache_write_5m_tokens = perMillionRateToAtomRational(rates.cache_write_5m, "USD");
    ceilings.cache_write_5m_tokens = ctxCeil;
  }
  if (rates.cache_write_1h !== undefined) {
    dimRates.cache_write_1h_tokens = perMillionRateToAtomRational(rates.cache_write_1h, "USD");
    ceilings.cache_write_1h_tokens = ctxCeil;
  }
  if (rates.image !== undefined) {
    dimRates.images = perUnitRateToAtomRational(rates.image, "USD");
    ceilings.images = "10";
  }
  if (rates.reasoning !== undefined) {
    pricingSpec.reasoning_rate = perMillionRateToAtomRational(rates.reasoning, "USD");
    ceilings.output_tokens = outCeil;
  }
  return { rates: dimRates, ceilings, pricingSpec };
}

function computeSourceDigest(
  modelId: string,
  side: "SUPPLIER" | "CUSTOMER",
  rates: Partial<Record<Dimension, Rational>>,
  pricingSpec: PricingSpec,
): string {
  return new Bun.CryptoHasher("sha256")
    .update(`${modelId}:${side}:USD:${JSON.stringify(rates)}:${JSON.stringify(pricingSpec)}`)
    .digest("hex");
}

export async function runPricingSyncJob(
  db: SQL,
  options: PricingSyncJobOptions,
): Promise<PricingSyncJobSummary> {
  const rows = await db<ExistingModelPriceRow[]>`
    SELECT
      m.id AS model_id,
      m.public_id,
      m.context_window,
      m.max_output_tokens,
      p.rates,
      p.pricing_spec
    FROM public.models m
    LEFT JOIN LATERAL (
      SELECT rates, pricing_spec
      FROM (
        SELECT rates, pricing_spec, effective_to
        FROM public.price_versions pv
        WHERE pv.model_id = m.id
          AND pv.operation = '*'
          AND pv.side = 'SUPPLIER'
          AND pv.currency = 'USD'
          AND pv.cancelled_at IS NULL
          AND pv.effective_from <= now()
          AND pv.id NOT IN (
            SELECT rate_card_price_version_id
            FROM public.pricing_modifiers
            WHERE rate_card_price_version_id IS NOT NULL
            UNION
            SELECT price_version_id
            FROM public.org_pricing_overrides
            WHERE price_version_id IS NOT NULL
          )
        ORDER BY pv.effective_from DESC, pv.version DESC, pv.id DESC
        LIMIT 1
      ) latest
      WHERE latest.effective_to IS NULL OR latest.effective_to > now()
    ) p ON true
    WHERE m.enabled = true
    ORDER BY m.public_id ASC
  `;
  if (rows.length === 0) {
    return { source: options.source, checkedModels: 0, updatedModels: 0 };
  }

  const limitsByModelId = new Map(
    rows.map((row) => [
      row.model_id,
      {
        contextWindow: row.context_window ?? 128_000,
        maxOutputTokens: row.max_output_tokens ?? 16_384,
      },
    ]),
  );

  const currentCatalog: CurrentPricingCatalogModel[] = rows.map((row) => ({
    model_id: row.model_id,
    public_id: row.public_id,
    supplier_rates_usd: extractCurrentSupplierRatesUsd(row.rates, row.pricing_spec),
  }));

  const parsed = await fetchCommunityPricingCatalog(options.source, {
    catalogUrl: options.catalogUrl,
    allowPrivate: options.allowPrivateUpstream,
    privateCidrs: options.privateUpstreamCidrs,
    signal: options.signal,
  });

  const diff = computePricingSyncDiff(parsed, currentCatalog, {
    markupBps: options.markupBps ?? 0,
    modelIds: currentCatalog.map((item) => item.public_id),
  });

  const applicable = diff.items.filter(
    (item) =>
      (item.status === "added" || item.status === "updated") &&
      item.model_id !== null &&
      item.proposed_supplier_rates_usd !== null &&
      item.proposed_customer_rates_usd !== null,
  );

  if (applicable.length === 0) {
    return { source: options.source, checkedModels: rows.length, updatedModels: 0 };
  }

  await db.begin("isolation level read committed", async (tx) => {
    const sorted = [...applicable].sort((a, b) =>
      a.model_id! < b.model_id! ? -1 : a.model_id! > b.model_id! ? 1 : 0,
    );
    const targetIds = sorted.map((item) => item.model_id!);
    await tx`
      SELECT id
      FROM public.models
      WHERE id = ANY(${tx.array(targetIds, "UUID")})
      ORDER BY id ASC
      FOR UPDATE
    `;
    for (const item of sorted) {
      const modelId = item.model_id!;
      const limits = limitsByModelId.get(modelId) ?? {
        contextWindow: 128_000,
        maxOutputTokens: 16_384,
      };
      const sides: readonly (readonly ["SUPPLIER" | "CUSTOMER", ModelPricingRates])[] = [
        ["SUPPLIER", item.proposed_supplier_rates_usd!],
        ["CUSTOMER", item.proposed_customer_rates_usd!],
      ];
      for (const [side, sideRates] of sides) {
        const [verRow] = await tx<{ next_version: number }[]>`
          SELECT coalesce(max(version), 0) + 1 AS next_version
          FROM public.price_versions
          WHERE model_id = ${modelId}::uuid
            AND operation = '*'
            AND side = ${side}
            AND currency = 'USD'
        `;
        const nextVersion = verRow?.next_version ?? 1;
        const payload = convertUsdRatesToPriceVersionPayload(
          sideRates,
          limits.contextWindow,
          limits.maxOutputTokens,
        );
        const digest = computeSourceDigest(modelId, side, payload.rates, payload.pricingSpec);
        await tx`
          INSERT INTO public.price_versions (
            model_id,
            operation,
            side,
            currency,
            basis,
            rates,
            ceilings,
            pricing_spec,
            version,
            effective_from,
            source,
            source_digest
          )
          VALUES (
            ${modelId}::uuid,
            '*',
            ${side},
            'USD',
            'PROVIDER_USAGE',
            ${tx.json(payload.rates)},
            ${tx.json(payload.ceilings)},
            ${tx.json(payload.pricingSpec)},
            ${nextVersion},
            now(),
            'SYNC',
            ${digest}
          )
        `;
      }
    }
  });

  await options.invalidateConfig?.("price_versions_synced");

  return {
    source: options.source,
    checkedModels: rows.length,
    updatedModels: applicable.length,
  };
}
