import {
  createPriceVersionInputSchema,
  GatewayError,
  priceVersionsQuerySchema,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { currencyDecimals as resolveCurrencyDecimals } from "@gateway/kernel";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, parseQuery, TS_ISO_FMT, writeAuditLog } from "../http.ts";
import {
  allocateNextPriceVersionInTx,
  assertCustomerMarginInTx,
  assertFormulaGuardrailInTx,
  buildKernelRateCard,
  insertPriceVersionInTx,
  loadDbCurrenciesMap,
  mapPriceVersionRow,
  resolveEffectiveFromInTx,
  resolvePriceVersionLifecycleStatus,
  validateAndPrepareRateCard,
  type ModelLockRow,
  type RawPriceVersionDbRow,
  type RawPriceVersionRow,
} from "../lib/pricing-versions.ts";
import { createSessionMiddleware } from "../security.ts";
import { registerAdminPricingSyncRoutes } from "./admin-pricing-sync.ts";

export {
  buildKernelRateCard,
  mapPriceVersionRow,
  resolvePriceVersionLifecycleStatus,
  type RawPriceVersionDbRow,
  type RawPriceVersionRow,
};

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
    const overrideFilterClause = excludeOverrideCards ? `AND is_dedicated = false` : "";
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
       scope_winners AS (
         SELECT DISTINCT ON (pv.model_id, pv.operation, pv.side, pv.currency)
           pv.id
         FROM public.price_versions pv
         CROSS JOIN clock
         WHERE pv.cancelled_at IS NULL
           AND pv.is_dedicated = false
           AND pv.effective_from <= clock.ref_time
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
             WHEN pv.is_dedicated THEN
               CASE
                 WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
                 ELSE 'ACTIVE'
               END
             WHEN w.id IS NULL THEN 'SUPERSEDED'
             WHEN pv.effective_to IS NOT NULL AND pv.effective_to <= clock.ref_time THEN 'RETIRED'
             ELSE 'ACTIVE'
           END AS lifecycle_status,
           pv.is_dedicated,
           pv.source,
           pv.source_digest,
           to_char(pv.created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
           pv.effective_from AS raw_effective_from
         FROM public.price_versions pv
         CROSS JOIN clock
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
         is_dedicated,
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
    const allowNegativeMargin = input.allow_negative_margin === true;
    const isDedicated = input.is_dedicated === true;
    const ip = getClientIp(c);

    const priceVersion = await deps.db.begin("isolation level read committed", async (tx) => {
      const effectiveFrom = await resolveEffectiveFromInTx(tx, input.effective_from);
      const { existingCodes, decimalsMap } = await loadDbCurrenciesMap(tx);
      if (!existingCodes.has(input.currency)) {
        throw new GatewayError(404, "currency_not_found", `Currency not found: ${input.currency}`);
      }
      resolveCurrencyDecimals(input.currency, decimalsMap);

      let modelRow: ModelLockRow | null = null;
      if (input.model_id) {
        const [found] = await tx<ModelLockRow[]>`
          SELECT id, public_id, context_window, max_output_tokens
          FROM public.models
          WHERE id = ${input.model_id}::uuid
          FOR UPDATE
        `;
        if (!found) throw new GatewayError(404, "model_not_found", "Model not found");
        modelRow = found;
      }

      const id = fastUuidV7();
      const candidateCard = validateAndPrepareRateCard({
        id,
        side: input.side,
        currency: input.currency,
        basis: input.basis,
        modelRow,
        operation: input.operation,
        rates: input.rates,
        ceilings: input.ceilings,
        pricingSpec: input.pricing_spec,
      });

      await assertFormulaGuardrailInTx(tx, {
        modelId: input.model_id ?? null,
        operation: input.operation,
        side: input.side,
        currency: input.currency,
        pricingSpec: input.pricing_spec,
        ceilings: input.ceilings,
        effectiveFrom,
      });

      if (modelRow) {
        await assertCustomerMarginInTx(tx, {
          candidateCard,
          modelPublicId: modelRow.public_id,
          effectiveFromIso: effectiveFrom,
          allowNegativeMargin,
        });
      }

      const modelId = input.model_id ?? null;
      const nextVersion = await allocateNextPriceVersionInTx(tx, {
        modelId,
        operation: input.operation,
        side: input.side,
        currency: input.currency,
        modelAlreadyLocked: modelRow !== null,
      });
      const row = await insertPriceVersionInTx(tx, {
        id,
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
        isDedicated,
        source: input.source,
      });

      const lifecycleStatus = await resolvePriceVersionLifecycleStatus(tx, row);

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
          is_dedicated: isDedicated,
          source: input.source,
          allow_negative_margin: allowNegativeMargin,
        },
        ip,
      });

      return mapPriceVersionRow({ ...row, lifecycle_status: lifecycleStatus });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ price_version: priceVersion }, 201);
  });

  registerAdminPricingSyncRoutes(app, deps);
}
