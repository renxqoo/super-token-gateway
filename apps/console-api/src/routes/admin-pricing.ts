import type { Dimension, Operation } from "@gateway/ai/values";
import {
  createPriceVersionInputSchema,
  GatewayError,
  previewFormulaInputSchema,
  priceVersionsQuerySchema,
  pricingSyncApplyInputSchema,
  pricingSyncPreviewInputSchema,
  simulatePricingSchema,
  type ModelPricingRates,
  type PriceVersionLifecycleStatus,
  type PriceVersionView,
  type PricingSpecContract,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  currencyDecimals as resolveCurrencyDecimals,
  validateRateCard,
  type FormulaSpec,
  type PricingSpec,
  type RateCard,
  type Rational,
} from "@gateway/kernel";
import {
  computePricingSyncDiff,
  fetchCommunityPricingCatalog,
  type CurrentPricingCatalogModel,
} from "@gateway/providers";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  errorJson,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  backfillCardCeilings,
  computePriceVersionDigest,
  convertLegacyRatesToPriceVersionPayload,
  extractLegacyRatesFromPriceVersion,
  loadCurrencyDecimalsMap,
} from "../pricing-compiler.ts";
import { previewFormulaPricing } from "../pricing-formula-preview.ts";
import { evaluateCandidateCustomerMargin, simulatePricing } from "../pricing-simulator.ts";
import { createSessionMiddleware } from "../security.ts";

export type RawPriceVersionRow = Omit<PriceVersionView, "rates" | "ceilings" | "pricing_spec"> & {
  rates: PriceVersionView["rates"] | string;
  ceilings: PriceVersionView["ceilings"] | string;
  pricing_spec: PriceVersionView["pricing_spec"] | string;
};

export type RawPriceVersionDbRow = Omit<RawPriceVersionRow, "lifecycle_status">;

export function mapPriceVersionRow(row: RawPriceVersionRow): PriceVersionView {
  return {
    id: row.id,
    model_id: row.model_id,
    operation: row.operation,
    side: row.side,
    currency: row.currency,
    basis: row.basis,
    rates: parseJsonField(row.rates, {}),
    ceilings: parseJsonField(row.ceilings, {}),
    pricing_spec: parseJsonField(row.pricing_spec, {}),
    version: row.version,
    effective_from: row.effective_from,
    effective_to: row.effective_to ?? null,
    cancelled_at: row.cancelled_at ?? null,
    lifecycle_status: row.lifecycle_status,
    source: row.source,
    source_digest: row.source_digest,
    created_at: row.created_at,
  };
}

export async function resolvePriceVersionLifecycleStatus(
  sql: SQL,
  row: {
    readonly id: string;
    readonly model_id: string | null;
    readonly operation: string;
    readonly side: string;
    readonly currency: string;
    readonly effective_from: string;
    readonly effective_to: string | null;
    readonly cancelled_at: string | null;
  },
): Promise<PriceVersionLifecycleStatus> {
  if (row.cancelled_at !== null) return "CANCELLED";
  const [statusRow] = await sql<{ lifecycle_status: PriceVersionLifecycleStatus }[]>`
    WITH clock AS (
      SELECT now() AS ref_time
    ),
    dedicated_ids AS (
      SELECT rate_card_price_version_id AS id
      FROM public.pricing_modifiers
      WHERE rate_card_price_version_id IS NOT NULL
      UNION
      SELECT price_version_id AS id
      FROM public.org_pricing_overrides
      WHERE price_version_id IS NOT NULL
    ),
    winner AS (
      SELECT pv.id
      FROM public.price_versions pv
      CROSS JOIN clock
      WHERE pv.cancelled_at IS NULL
        AND pv.effective_from <= clock.ref_time
        AND ((pv.model_id IS NULL AND ${row.model_id}::uuid IS NULL) OR pv.model_id = ${row.model_id}::uuid)
        AND pv.operation = ${row.operation}
        AND pv.side = ${row.side}
        AND pv.currency = ${row.currency}
        AND pv.id NOT IN (SELECT id FROM dedicated_ids)
      ORDER BY pv.effective_from DESC, pv.version DESC, pv.id DESC
      LIMIT 1
    )
    SELECT
      CASE
        WHEN pv.cancelled_at IS NOT NULL THEN 'CANCELLED'
        WHEN pv.effective_from > clock.ref_time THEN 'SCHEDULED'
        WHEN EXISTS (SELECT 1 FROM dedicated_ids d WHERE d.id = pv.id) THEN
          CASE
            WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
            ELSE 'ACTIVE'
          END
        WHEN NOT EXISTS (SELECT 1 FROM winner w WHERE w.id = pv.id) THEN 'SUPERSEDED'
        WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
        ELSE 'ACTIVE'
      END AS lifecycle_status
    FROM public.price_versions pv
    CROSS JOIN clock
    WHERE pv.id = ${row.id}::uuid
  `;
  if (statusRow?.lifecycle_status) return statusRow.lifecycle_status;
  const nowMs = Date.now();
  if (Date.parse(row.effective_from) > nowMs) return "SCHEDULED";
  if (row.effective_to !== null && Date.parse(row.effective_to) <= nowMs) return "RETIRED";
  return "ACTIVE";
}

export function buildKernelRateCard(input: {
  readonly id: string;
  readonly side: "CUSTOMER" | "SUPPLIER";
  readonly currency: string;
  readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  readonly modelPublicId: string;
  readonly operation: Operation | "*";
  readonly rates: Partial<Record<Dimension, Rational>>;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly pricingSpec: PricingSpecContract | PricingSpec;
}): RateCard {
  const spec = input.pricingSpec;
  return {
    id: input.id,
    side: input.side,
    currency: input.currency,
    basis: input.basis,
    model: input.modelPublicId,
    operation: input.operation,
    rates: input.rates,
    ceilings: input.ceilings,
    ...(spec.media_pricing !== undefined ? { media_pricing: spec.media_pricing } : {}),
    ...(spec.quantizers !== undefined
      ? { quantizers: spec.quantizers as NonNullable<PricingSpec["quantizers"]> }
      : {}),
    ...(spec.cliff !== undefined ? { cliff: spec.cliff as NonNullable<PricingSpec["cliff"]> } : {}),
    ...(spec.progressive !== undefined ? { progressive: spec.progressive } : {}),
    ...(spec.matrix !== undefined
      ? { matrix: spec.matrix as NonNullable<PricingSpec["matrix"]> }
      : {}),
    ...(spec.reasoning_rate !== undefined ? { reasoning_rate: spec.reasoning_rate } : {}),
    ...(spec.min_charge_atoms !== undefined ? { min_charge_atoms: spec.min_charge_atoms } : {}),
    ...(spec.max_charge_atoms !== undefined ? { max_charge_atoms: spec.max_charge_atoms } : {}),
    ...(spec.formula !== undefined ? { formula: spec.formula as FormulaSpec } : {}),
  };
}

export function registerAdminPricingRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/pricing/versions", requireAdmin, async (c) => {
    const query = parseQuery(c, priceVersionsQuerySchema);
    const excludeOverrideCards =
      query.include_override_cards !== undefined
        ? !query.include_override_cards
        : query.latest_only;
    const latestFilterClause = query.latest_only
      ? query.include_scheduled
        ? `AND lifecycle_status IN ('ACTIVE', 'SCHEDULED')`
        : `AND lifecycle_status = 'ACTIVE'`
      : "";
    const overrideFilterClause = excludeOverrideCards ? `AND NOT is_dedicated` : "";
    const orderByClause = query.latest_only
      ? `ORDER BY model_id NULLS FIRST, operation ASC, side ASC, currency ASC,
           CASE lifecycle_status WHEN 'ACTIVE' THEN 0 WHEN 'SCHEDULED' THEN 1 ELSE 2 END ASC,
           raw_effective_from ASC, version DESC`
      : `ORDER BY model_id NULLS FIRST, operation ASC, side ASC, currency ASC,
           version DESC, raw_effective_from DESC`;

    const rows = await deps.db.unsafe<RawPriceVersionRow[]>(
      `WITH clock AS (
         SELECT now() AS ref_time
       ),
       dedicated_ids AS (
         SELECT rate_card_price_version_id AS id
         FROM public.pricing_modifiers
         WHERE rate_card_price_version_id IS NOT NULL
         UNION
         SELECT price_version_id AS id
         FROM public.org_pricing_overrides
         WHERE price_version_id IS NOT NULL
       ),
       scope_winners AS (
         SELECT DISTINCT ON (pv.model_id, pv.operation, pv.side, pv.currency)
           pv.id
         FROM public.price_versions pv
         CROSS JOIN clock
         WHERE pv.cancelled_at IS NULL
           AND pv.effective_from <= clock.ref_time
           AND pv.id NOT IN (SELECT id FROM dedicated_ids)
         ORDER BY pv.model_id NULLS FIRST, pv.operation, pv.side, pv.currency, pv.effective_from DESC, pv.version DESC, pv.id DESC
       ),
       annotated AS (
         SELECT
           pv.id,
           pv.model_id,
           pv.operation,
           pv.side,
           pv.currency,
           pv.basis,
           pv.rates,
           pv.ceilings,
           pv.pricing_spec,
           pv.version,
           to_char(pv.effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
           to_char(pv.effective_to AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_to,
           to_char(pv.cancelled_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cancelled_at,
           CASE
             WHEN pv.cancelled_at IS NOT NULL THEN 'CANCELLED'
             WHEN pv.effective_from > clock.ref_time THEN 'SCHEDULED'
             WHEN d.id IS NOT NULL THEN
               CASE
                 WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
                 ELSE 'ACTIVE'
               END
             WHEN w.id IS NULL THEN 'SUPERSEDED'
             WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
             ELSE 'ACTIVE'
           END AS lifecycle_status,
           pv.source,
           pv.source_digest,
           to_char(pv.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
           pv.effective_from AS raw_effective_from,
           (d.id IS NOT NULL) AS is_dedicated
         FROM public.price_versions pv
         CROSS JOIN clock
         LEFT JOIN dedicated_ids d ON d.id = pv.id
         LEFT JOIN scope_winners w ON w.id = pv.id
       )
       SELECT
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
         effective_to,
         cancelled_at,
         lifecycle_status,
         source,
         source_digest,
         created_at
       FROM annotated
       WHERE ($1::uuid IS NULL OR model_id = $1::uuid)
         AND ($2::text IS NULL OR operation = $2)
         AND ($3::text IS NULL OR side = $3)
         AND ($4::text IS NULL OR currency = $4)
         AND ($5::text IS NULL OR lifecycle_status = $5)
         ${overrideFilterClause}
         ${latestFilterClause}
       ${orderByClause}
       LIMIT $6`,
      [
        query.model_id ?? null,
        query.operation ?? null,
        query.side ?? null,
        query.currency ?? null,
        query.lifecycle_status ?? null,
        query.limit,
      ],
    );
    return c.json({ items: rows.map(mapPriceVersionRow) });
  });

  app.post("/admin/v1/pricing/versions", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPriceVersionInputSchema);
    const allowNegativeMargin =
      input.allow_negative_margin === true || input.confirm_negative_margin === true;
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      let effectiveFrom = input.effective_from;
      if (!effectiveFrom) {
        const [clockRow] = await tx<{ now_iso: string }[]>`
          SELECT to_char(date_trunc('milliseconds', now()) AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS now_iso
        `;
        effectiveFrom = clockRow?.now_iso ?? new Date().toISOString();
      }
      const decimalsMap = await loadCurrencyDecimalsMap(tx);
      if (!Object.hasOwn(decimalsMap, input.currency)) {
        throw new GatewayError(404, "currency_not_found", `Currency not found: ${input.currency}`);
      }
      resolveCurrencyDecimals(input.currency, decimalsMap);

      let modelRow: {
        id: string;
        public_id: string;
        context_window: number;
        max_output_tokens: number;
      } | null = null;
      if (input.model_id) {
        const [found] = await tx<
          { id: string; public_id: string; context_window: number; max_output_tokens: number }[]
        >`
          SELECT id, public_id, context_window, max_output_tokens
          FROM public.models
          WHERE id = ${input.model_id}::uuid
          FOR UPDATE
        `;
        if (!found) throw new GatewayError(404, "model_not_found", "Model not found");
        modelRow = found;
      }

      const id = fastUuidV7();
      const rawCard = buildKernelRateCard({
        id,
        side: input.side,
        currency: input.currency,
        basis: input.basis,
        modelPublicId: modelRow?.public_id ?? "*",
        operation: input.operation,
        rates: input.rates,
        ceilings: input.ceilings,
        pricingSpec: input.pricing_spec,
      });
      const candidateCard = backfillCardCeilings(
        rawCard,
        modelRow
          ? { contextWindow: modelRow.context_window, maxOutputTokens: modelRow.max_output_tokens }
          : undefined,
      );
      try {
        validateRateCard(candidateCard);
      } catch (error) {
        throw new GatewayError(
          400,
          "validation_error",
          error instanceof Error ? error.message : "Invalid rate card",
        );
      }

      if (input.pricing_spec.formula) {
        const preview = await previewFormulaPricing(
          tx,
          {
            model_id: input.model_id ?? null,
            operation: input.operation,
            side: input.side,
            currency: input.currency,
            formula: input.pricing_spec.formula,
            ceilings: input.ceilings,
          },
          effectiveFrom,
        );
        if (!preview.valid) {
          throw new GatewayError(
            400,
            "validation_error",
            preview.errors.join("; ") || "Formula failed guardrail validation",
          );
        }
      }

      if (input.side === "CUSTOMER" && modelRow && !allowNegativeMargin) {
        const marginCheck = await evaluateCandidateCustomerMargin(tx, {
          candidateCard,
          modelPublicId: modelRow.public_id,
          effectiveFromIso: effectiveFrom,
        });
        if (marginCheck?.evaluation.comparable && marginCheck.evaluation.is_negative_margin) {
          return {
            ok: false as const,
            marginDetails: {
              customer_currency: marginCheck.evaluation.customer_currency,
              supplier_currency: marginCheck.evaluation.supplier_currency,
              customer_atoms: marginCheck.evaluation.customer_atoms.toString(),
              supplier_atoms: marginCheck.evaluation.supplier_atoms.toString(),
              normalized_supplier_atoms:
                marginCheck.evaluation.normalized_supplier_atoms?.toString() ?? null,
              supplier_usd_atoms:
                marginCheck.supplierUsdAtoms !== null
                  ? marginCheck.supplierUsdAtoms.toString()
                  : null,
              gross_margin_atoms: marginCheck.evaluation.gross_margin_atoms?.toString() ?? null,
              margin_bps: marginCheck.evaluation.margin_bps?.toString() ?? null,
              is_negative_margin: true,
            },
          };
        }
      }

      const modelId = input.model_id ?? null;
      if (!modelId) {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended('pv:' || ${input.operation} || ':' || ${input.side} || ':' || ${input.currency}, 0))`;
      }
      const [verRow] = modelId
        ? await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id = ${modelId}::uuid
              AND operation = ${input.operation}
              AND side = ${input.side}
              AND currency = ${input.currency}
          `
        : await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id IS NULL
              AND operation = ${input.operation}
              AND side = ${input.side}
              AND currency = ${input.currency}
          `;
      const nextVersion = verRow?.next_version ?? 1;
      const digest = computePriceVersionDigest({
        modelId,
        operation: input.operation,
        side: input.side,
        currency: input.currency,
        basis: input.basis,
        rates: input.rates,
        ceilings: input.ceilings,
        pricingSpec: input.pricing_spec,
        version: nextVersion,
        effectiveFrom,
      });

      const [row] = await tx<RawPriceVersionDbRow[]>`
        INSERT INTO public.price_versions (
          id, model_id, operation, side, currency, basis,
          rates, ceilings, pricing_spec, version, effective_from, source, source_digest
        )
        VALUES (
          ${id}::uuid,
          ${modelId}::uuid,
          ${input.operation},
          ${input.side},
          ${input.currency},
          ${input.basis},
          ${tx.json(input.rates)},
          ${tx.json(input.ceilings)},
          ${tx.json(input.pricing_spec)},
          ${nextVersion},
          ${effectiveFrom}::timestamptz,
          ${input.source},
          ${digest}
        )
        RETURNING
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
          to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_to,
          to_char(cancelled_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS cancelled_at,
          source,
          source_digest,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;

      const lifecycleStatus = await resolvePriceVersionLifecycleStatus(tx, row!);

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.create",
        targetType: "price_version",
        targetId: id,
        payload: {
          model_id: modelId,
          operation: input.operation,
          side: input.side,
          currency: input.currency,
          version: nextVersion,
          source: input.source,
          allow_negative_margin: allowNegativeMargin,
        },
        ip,
      });

      return {
        ok: true as const,
        priceVersion: mapPriceVersionRow({ ...row!, lifecycle_status: lifecycleStatus }),
      };
    });

    if (!outcome.ok) {
      return errorJson(
        c,
        422,
        "negative_margin_detected",
        "Customer rate card produces a negative gross margin against active supplier pricing; set allow_negative_margin: true to confirm",
        outcome.marginDetails,
      );
    }

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ price_version: outcome.priceVersion }, 201);
  });

  app.post("/admin/v1/pricing/simulate", requireAdmin, async (c) => {
    const input = await parseJsonBody(c, simulatePricingSchema);
    const result = await simulatePricing(deps.db, input);
    return c.json(result);
  });

  app.post("/admin/v1/pricing/formula/preview", requireAdmin, async (c) => {
    const input = await parseJsonBody(c, previewFormulaInputSchema);
    const result = await previewFormulaPricing(deps.db, input);
    return c.json(result);
  });

  app.post("/admin/v1/pricing/sync/preview", requireAdmin, async (c) => {
    const input = await parseJsonBody(c, pricingSyncPreviewInputSchema);
    const [parsed, decimalsMap, currentRows] = await Promise.all([
      fetchCommunityPricingCatalog(input.source, {
        catalogUrl: input.catalog_url,
        allowPrivate: deps.config.allowPrivateUpstream,
        privateCidrs: deps.config.privateUpstreamCidrs,
      }),
      loadCurrencyDecimalsMap(deps.db),
      deps.db<
        {
          model_id: string;
          public_id: string;
          rates: Partial<Record<Dimension, Rational>> | string | null;
          pricing_spec: PricingSpec | string | null;
        }[]
      >`
        SELECT
          m.id AS model_id,
          m.public_id,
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
      `,
    ]);

    const currentCatalog: CurrentPricingCatalogModel[] = currentRows.map((row) => ({
      model_id: row.model_id,
      public_id: row.public_id,
      supplier_rates_usd: extractLegacyRatesFromPriceVersion(
        row.rates,
        row.pricing_spec,
        "USD",
        decimalsMap,
      ),
    }));
    const preview = computePricingSyncDiff(parsed, currentCatalog, {
      markupBps: input.markup_bps,
      modelIds: input.model_ids,
    });
    return c.json(preview);
  });

  app.post("/admin/v1/pricing/sync/apply", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, pricingSyncApplyInputSchema);
    const ip = getClientIp(c);

    const synced = await deps.db.begin("isolation level read committed", async (tx) => {
      let effectiveFrom = input.effective_from;
      if (!effectiveFrom) {
        const [clockRow] = await tx<{ now_iso: string }[]>`
          SELECT to_char(date_trunc('milliseconds', now()) AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS now_iso
        `;
        effectiveFrom = clockRow?.now_iso ?? new Date().toISOString();
      }
      const decimalsMap = await loadCurrencyDecimalsMap(tx);
      const modelIds = [...new Set(input.entries.map((entry) => entry.model_id))].sort();
      const lockedModels = await tx<
        { id: string; public_id: string; context_window: number; max_output_tokens: number }[]
      >`
        SELECT id, public_id, context_window, max_output_tokens
        FROM public.models
        WHERE id = ANY(${tx.array(modelIds, "UUID")})
        ORDER BY id ASC
        FOR UPDATE
      `;
      const lockedModelsById = new Map(lockedModels.map((m) => [m.id, m]));
      for (const id of modelIds) {
        if (!lockedModelsById.has(id)) {
          throw new GatewayError(404, "model_not_found", `Model not found: ${id}`);
        }
      }

      const primaryEntries: PriceVersionView[] = [];
      const allCreated: PriceVersionView[] = [];

      for (const item of input.entries) {
        const modelRow = lockedModelsById.get(item.model_id)!;
        const bundles: readonly (readonly ["SUPPLIER" | "CUSTOMER", string, ModelPricingRates])[] =
          [
            ["SUPPLIER", "USD", item.supplier_rates_usd],
            ["CUSTOMER", "USD", item.customer_rates_usd],
            ...(item.customer_rates_points !== undefined && item.customer_rates_points !== null
              ? ([["CUSTOMER", "POINTS", item.customer_rates_points]] as const)
              : []),
          ];

        for (const [side, currency, rawRates] of bundles) {
          const payload = convertLegacyRatesToPriceVersionPayload(rawRates, currency, decimalsMap);
          if (
            Object.keys(payload.rates).length === 0 &&
            payload.pricingSpec.reasoning_rate === undefined
          ) {
            throw new GatewayError(
              400,
              "validation_error",
              `Synced ${side} ${currency} rate card for ${modelRow.public_id} must specify at least one rate`,
            );
          }
          const id = fastUuidV7();
          const candidateCard = backfillCardCeilings(
            buildKernelRateCard({
              id,
              side,
              currency,
              basis: "PROVIDER_USAGE",
              modelPublicId: modelRow.public_id,
              operation: "*",
              rates: payload.rates,
              ceilings: payload.ceilings,
              pricingSpec: payload.pricingSpec,
            }),
            { contextWindow: modelRow.context_window, maxOutputTokens: modelRow.max_output_tokens },
          );
          try {
            validateRateCard(candidateCard);
          } catch (error) {
            throw new GatewayError(
              400,
              "validation_error",
              error instanceof Error ? error.message : "Invalid synced rate card",
            );
          }
          const [ver] = await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id = ${item.model_id}::uuid
              AND operation = '*'
              AND side = ${side}
              AND currency = ${currency}
          `;
          const nextVersion = ver?.next_version ?? 1;
          const digest = computePriceVersionDigest({
            modelId: item.model_id,
            operation: "*",
            side,
            currency,
            basis: "PROVIDER_USAGE",
            rates: payload.rates,
            ceilings: payload.ceilings,
            pricingSpec: payload.pricingSpec,
            version: nextVersion,
            effectiveFrom,
          });
          const [row] = await tx<RawPriceVersionDbRow[]>`
            INSERT INTO public.price_versions (
              id, model_id, operation, side, currency, basis,
              rates, ceilings, pricing_spec, version, effective_from, source, source_digest
            )
            VALUES (
              ${id}::uuid,
              ${item.model_id}::uuid,
              '*',
              ${side},
              ${currency},
              'PROVIDER_USAGE',
              ${tx.json(payload.rates)},
              ${tx.json(payload.ceilings)},
              ${tx.json(payload.pricingSpec)},
              ${nextVersion},
              ${effectiveFrom}::timestamptz,
              'SYNC',
              ${digest}
            )
            RETURNING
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
              to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
              to_char(effective_to AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_to,
              to_char(cancelled_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS cancelled_at,
              source,
              source_digest,
              to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          `;
          const lifecycleStatus = await resolvePriceVersionLifecycleStatus(tx, row!);
          const mapped = mapPriceVersionRow({ ...row!, lifecycle_status: lifecycleStatus });
          allCreated.push(mapped);
          if (side === "CUSTOMER" && currency === "USD") {
            primaryEntries.push(mapped);
          }
        }
      }

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.sync_apply",
        targetType: "price_version",
        targetId: input.source,
        payload: {
          source: input.source,
          markup_bps: input.markup_bps,
          applied_count: primaryEntries.length,
          price_versions_created: allCreated.length,
          model_ids: modelIds,
        },
        ip,
      });
      return { primaryEntries, allCreated };
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({
      applied_count: synced.primaryEntries.length,
      entries: synced.primaryEntries,
      price_versions: synced.allCreated,
    });
  });
}
