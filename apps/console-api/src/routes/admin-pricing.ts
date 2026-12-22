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

const PRICE_VERSION_COLUMNS = `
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
  to_char(effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
  source,
  source_digest,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

type RawPriceVersionRow = Omit<PriceVersionView, "rates" | "ceilings" | "pricing_spec"> & {
  rates: PriceVersionView["rates"] | string;
  ceilings: PriceVersionView["ceilings"] | string;
  pricing_spec: PriceVersionView["pricing_spec"] | string;
};

function mapPriceVersionRow(row: RawPriceVersionRow): PriceVersionView {
  return {
    ...row,
    rates: parseJsonField(row.rates, {}),
    ceilings: parseJsonField(row.ceilings, {}),
    pricing_spec: parseJsonField(row.pricing_spec, {}),
  };
}

function buildKernelRateCard(input: {
  readonly id: string;
  readonly side: "CUSTOMER" | "SUPPLIER";
  readonly currency: string;
  readonly basis: "PROVIDER_USAGE" | "INPUT_CHARACTERS" | "REQUEST_COMPLETION";
  readonly modelPublicId: string;
  readonly operation: Operation | "*";
  readonly rates: Partial<Record<Dimension, Rational>>;
  readonly ceilings: Partial<Record<Dimension, string>>;
  readonly pricingSpec: PricingSpecContract;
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
    const overrideExclusionClause = excludeOverrideCards
      ? `AND id NOT IN (
           SELECT rate_card_price_version_id
           FROM public.pricing_modifiers
           WHERE rate_card_price_version_id IS NOT NULL
           UNION
           SELECT price_version_id
           FROM public.org_pricing_overrides
           WHERE price_version_id IS NOT NULL
         )`
      : "";

    const params: unknown[] = [
      query.model_id ?? null,
      query.operation ?? null,
      query.side ?? null,
      query.currency ?? null,
      query.limit,
    ];
    const rows = query.latest_only
      ? await deps.db.unsafe<RawPriceVersionRow[]>(
          `SELECT * FROM (
             SELECT DISTINCT ON (model_id, operation, side, currency)
               ${PRICE_VERSION_COLUMNS}
             FROM public.price_versions
             WHERE effective_from <= now()
               AND ($1::uuid IS NULL OR model_id = $1::uuid)
               AND ($2::text IS NULL OR operation = $2)
               AND ($3::text IS NULL OR side = $3)
               AND ($4::text IS NULL OR currency = $4)
               ${overrideExclusionClause}
             ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
           ) latest
           ORDER BY model_id NULLS FIRST, operation ASC, side ASC, currency ASC
           LIMIT $5`,
          params,
        )
      : await deps.db.unsafe<RawPriceVersionRow[]>(
          `SELECT ${PRICE_VERSION_COLUMNS}
           FROM public.price_versions
           WHERE ($1::uuid IS NULL OR model_id = $1::uuid)
             AND ($2::text IS NULL OR operation = $2)
             AND ($3::text IS NULL OR side = $3)
             AND ($4::text IS NULL OR currency = $4)
             ${overrideExclusionClause}
           ORDER BY model_id NULLS FIRST, operation ASC, side ASC, currency ASC, version DESC, effective_from DESC
           LIMIT $5`,
          params,
        );
    return c.json({ items: rows.map(mapPriceVersionRow) });
  });

  app.post("/admin/v1/pricing/versions", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPriceVersionInputSchema);
    const effectiveFrom = input.effective_from ?? new Date().toISOString();
    const allowNegativeMargin =
      input.allow_negative_margin === true || input.confirm_negative_margin === true;
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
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

      const [row] = await tx<RawPriceVersionRow[]>`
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
          source,
          source_digest,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;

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

      return { ok: true as const, priceVersion: mapPriceVersionRow(row!) };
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
          FROM public.price_versions pv
          WHERE pv.model_id = m.id
            AND pv.operation = '*'
            AND pv.side = 'SUPPLIER'
            AND pv.currency = 'USD'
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
    const effectiveFrom = input.effective_from ?? new Date().toISOString();
    const ip = getClientIp(c);

    const synced = await deps.db.begin("isolation level read committed", async (tx) => {
      const decimalsMap = await loadCurrencyDecimalsMap(tx);
      const modelIds = [...new Set(input.entries.map((entry) => entry.model_id))].sort();
      const lockedModels = await tx<{ id: string }[]>`
        SELECT id
        FROM public.models
        WHERE id = ANY(${tx.array(modelIds, "UUID")})
        ORDER BY id ASC
        FOR UPDATE
      `;
      const lockedModelIds = new Set(lockedModels.map((m) => m.id));
      for (const id of modelIds) {
        if (!lockedModelIds.has(id)) {
          throw new GatewayError(404, "model_not_found", `Model not found: ${id}`);
        }
      }

      const primaryEntries: PriceVersionView[] = [];
      const allCreated: PriceVersionView[] = [];

      for (const item of input.entries) {
        const bundles: readonly (readonly ["SUPPLIER" | "CUSTOMER", string, ModelPricingRates])[] =
          [
            ["SUPPLIER", "USD", item.supplier_rates_usd],
            ["CUSTOMER", "USD", item.customer_rates_usd],
            ...(item.customer_rates_points !== undefined && item.customer_rates_points !== null
              ? ([["CUSTOMER", "POINTS", item.customer_rates_points]] as const)
              : []),
          ];

        for (const [side, currency, rawRates] of bundles) {
          const [ver] = await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id = ${item.model_id}::uuid
              AND operation = '*'
              AND side = ${side}
              AND currency = ${currency}
          `;
          const nextVersion = ver?.next_version ?? 1;
          const payload = convertLegacyRatesToPriceVersionPayload(rawRates, currency, decimalsMap);
          const id = fastUuidV7();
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
          const [row] = await tx<RawPriceVersionRow[]>`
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
              source,
              source_digest,
              to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
          `;
          const mapped = mapPriceVersionRow(row!);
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
