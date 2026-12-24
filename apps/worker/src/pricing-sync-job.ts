import type { Dimension } from "@gateway/ai/values";
import type { ModelPricingRates } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  DEFAULT_CURRENCY_DECIMALS,
  convertLegacyRatesToPriceVersionPayload,
  extractLegacyRatesFromPriceVersion,
  type CurrencyDecimalsMap,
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

type CurrencyDecimalRow = {
  code?: string;
  decimals?: number | string;
};

const ISO_US_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

function computeSourceDigest(input: {
  readonly modelId: string | null;
  readonly operation: string;
  readonly side: "SUPPLIER" | "CUSTOMER";
  readonly currency: string;
  readonly basis: string;
  readonly rates: unknown;
  readonly ceilings: unknown;
  readonly pricingSpec: unknown;
  readonly version: number;
  readonly effectiveFrom: string;
}): string {
  return new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify({
        model_id: input.modelId,
        operation: input.operation,
        side: input.side,
        currency: input.currency,
        basis: input.basis,
        rates: input.rates,
        ceilings: input.ceilings,
        pricing_spec: input.pricingSpec,
        version: input.version,
        effective_from: input.effectiveFrom,
      }),
    )
    .digest("hex");
}

function buildDecimalsMap(rows: readonly CurrencyDecimalRow[]): CurrencyDecimalsMap {
  const mutable: Record<string, number> = { ...DEFAULT_CURRENCY_DECIMALS };
  for (const row of rows) {
    if (typeof row.code !== "string" || !row.code) continue;
    const dec = Number(row.decimals);
    if (Number.isInteger(dec) && dec >= 0 && dec <= 18) {
      mutable[row.code] = dec;
    }
  }
  return mutable;
}

export async function runPricingSyncJob(
  db: SQL,
  options: PricingSyncJobOptions,
): Promise<PricingSyncJobSummary> {
  const [rows, currencyRows] = await Promise.all([
    db<ExistingModelPriceRow[]>`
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
    `,
    db<CurrencyDecimalRow[]>`
      SELECT code, decimals
      FROM public.currencies
    `.catch(() => []),
  ]);
  if (rows.length === 0) {
    return { source: options.source, checkedModels: 0, updatedModels: 0 };
  }

  const decimalsMap = buildDecimalsMap(currencyRows);
  const currentCatalog: CurrentPricingCatalogModel[] = rows.map((row) => ({
    model_id: row.model_id,
    public_id: row.public_id,
    supplier_rates_usd: extractLegacyRatesFromPriceVersion(
      row.rates,
      row.pricing_spec,
      "USD",
      decimalsMap,
    ),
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
    const [clockRow] = await tx<{ now_iso?: string }[]>`
      SELECT to_char(date_trunc('milliseconds', now()) AT TIME ZONE 'UTC', ${ISO_US_FMT}) AS now_iso
    `;
    const effectiveFrom =
      typeof clockRow?.now_iso === "string" && clockRow.now_iso.length > 0
        ? clockRow.now_iso
        : new Date().toISOString();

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
    let priceVersionsCreated = 0;
    for (const item of sorted) {
      const modelId = item.model_id!;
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
        const payload = convertLegacyRatesToPriceVersionPayload(sideRates, "USD", decimalsMap);
        const versionId = fastUuidV7();
        const digest = computeSourceDigest({
          modelId,
          operation: "*",
          side,
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: payload.rates,
          ceilings: payload.ceilings,
          pricingSpec: payload.pricingSpec,
          version: nextVersion,
          effectiveFrom,
        });
        await tx`
          INSERT INTO public.price_versions (
            id,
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
            ${versionId}::uuid,
            ${modelId}::uuid,
            '*',
            ${side},
            'USD',
            'PROVIDER_USAGE',
            ${tx.json(payload.rates)},
            ${tx.json(payload.ceilings)},
            ${tx.json(payload.pricingSpec)},
            ${nextVersion},
            ${effectiveFrom}::timestamptz,
            'SYNC',
            ${digest}
          )
        `;
        priceVersionsCreated += 1;
      }
    }

    const auditId = fastUuidV7();
    await tx`
      INSERT INTO public.admin_audit_logs (
        id, actor_user_id, action, target_type, target_id, payload
      )
      VALUES (
        ${auditId}::uuid,
        NULL,
        'pricing.sync_auto',
        'price_version',
        ${options.source},
        ${tx.json({
          source: options.source,
          markup_bps: options.markupBps ?? 0,
          updated_models: sorted.length,
          price_versions_created: priceVersionsCreated,
          model_ids: targetIds,
        })}
      )
    `;
  });

  await options.invalidateConfig?.("price_versions_synced");

  return {
    source: options.source,
    checkedModels: rows.length,
    updatedModels: applicable.length,
  };
}
