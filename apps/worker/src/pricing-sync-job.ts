import type { ModelPricingRates } from "@gateway/contracts";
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
  supplier_rates_usd: ModelPricingRates | string | null;
};

function parseRates(raw: ModelPricingRates | string | null): ModelPricingRates | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as ModelPricingRates;
    } catch {
      return null;
    }
  }
  return raw;
}

export async function runPricingSyncJob(
  db: SQL,
  options: PricingSyncJobOptions,
): Promise<PricingSyncJobSummary> {
  const rows = await db<ExistingModelPriceRow[]>`
    SELECT
      m.id AS model_id,
      m.public_id,
      p.supplier_rates_usd
    FROM public.models m
    LEFT JOIN LATERAL (
      SELECT supplier_rates_usd
      FROM public.pricing_catalog pc
      WHERE pc.model_id = m.id
        AND pc.effective_from <= now()
      ORDER BY pc.effective_from DESC, pc.version DESC
      LIMIT 1
    ) p ON true
    WHERE m.enabled = true
    ORDER BY m.public_id ASC
  `;
  if (rows.length === 0) {
    return { source: options.source, checkedModels: 0, updatedModels: 0 };
  }

  const currentCatalog: CurrentPricingCatalogModel[] = rows.map((row) => ({
    model_id: row.model_id,
    public_id: row.public_id,
    supplier_rates_usd: parseRates(row.supplier_rates_usd),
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
      const [verRow] = await tx<{ next_version: number }[]>`
        SELECT coalesce(max(version), 0) + 1 AS next_version
        FROM public.pricing_catalog
        WHERE model_id = ${item.model_id!}::uuid
      `;
      const [prevPointsRow] = await tx<
        { customer_rates_points: ModelPricingRates | string | null }[]
      >`
        SELECT customer_rates_points
        FROM public.pricing_catalog
        WHERE model_id = ${item.model_id!}::uuid
          AND effective_from <= now()
        ORDER BY effective_from DESC, version DESC
        LIMIT 1
      `;
      const existingPoints = parseRates(prevPointsRow?.customer_rates_points ?? null);
      const nextVersion = verRow?.next_version ?? 1;
      await tx`
        INSERT INTO public.pricing_catalog (
          model_id,
          version,
          effective_from,
          supplier_rates_usd,
          customer_rates_usd,
          customer_rates_points,
          source
        )
        VALUES (
          ${item.model_id!}::uuid,
          ${nextVersion},
          now(),
          ${tx.json(item.proposed_supplier_rates_usd!)},
          ${tx.json(item.proposed_customer_rates_usd!)},
          ${existingPoints !== null ? JSON.stringify(existingPoints) : null}::jsonb,
          'SYNC'
        )
      `;
    }
  });

  await options.invalidateConfig?.("pricing_catalog_synced");

  return {
    source: options.source,
    checkedModels: rows.length,
    updatedModels: applicable.length,
  };
}
