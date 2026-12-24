import {
  cancelPriceVersionInputSchema,
  GatewayError,
  retirePriceVersionInputSchema,
  revisePriceVersionInputSchema,
  type PriceVersionLifecycleStatus,
  type PricingSpecContract,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  compileFormulaSpec,
  currencyDecimals as resolveCurrencyDecimals,
  validateRateCard,
  type FormulaSpec,
} from "@gateway/kernel";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  DetailedGatewayError,
  errorJson,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseOptionalJsonBody,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  backfillCardCeilings,
  computePriceVersionDigest,
  loadCurrencyDecimalsMap,
} from "../pricing-compiler.ts";
import { previewFormulaPricing } from "../pricing-formula-preview.ts";
import { evaluateCandidateCustomerMargin } from "../pricing-simulator.ts";
import { createSessionMiddleware } from "../security.ts";
import {
  buildKernelRateCard,
  mapPriceVersionRow,
  resolvePriceVersionLifecycleStatus,
  type RawPriceVersionDbRow,
} from "./admin-pricing.ts";

const RETURNING_PRICE_VERSION_SQL = `
  id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version,
  to_char(effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
  to_char(effective_to AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_to,
  to_char(cancelled_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cancelled_at,
  source, source_digest,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

type LockedPriceVersionRow = RawPriceVersionDbRow & {
  is_effective: boolean;
  is_scheduled: boolean;
  is_already_retired: boolean;
};

async function lockPriceVersion(tx: SQL, versionId: string): Promise<LockedPriceVersionRow | null> {
  const [row] = await tx.unsafe<LockedPriceVersionRow[]>(
    `SELECT ${RETURNING_PRICE_VERSION_SQL},
       (effective_from <= clock_timestamp()) AS is_effective,
       (effective_from > clock_timestamp()) AS is_scheduled,
       (effective_to IS NOT NULL AND effective_to <= clock_timestamp()) AS is_already_retired
     FROM public.price_versions
     WHERE id = $1::uuid
     FOR UPDATE`,
    [versionId],
  );
  return row ?? null;
}

async function assertNoActiveRuleReferences(tx: SQL, versionId: string): Promise<void> {
  const [mods, ovs] = await Promise.all([
    tx<{ id: string }[]>`
      SELECT id FROM public.pricing_modifiers
      WHERE enabled = true AND rate_card_price_version_id = ${versionId}::uuid
      ORDER BY id ASC
    `,
    tx<{ id: string }[]>`
      SELECT id FROM public.org_pricing_overrides
      WHERE enabled = true AND price_version_id = ${versionId}::uuid
      ORDER BY id ASC
    `,
  ]);
  if (mods.length > 0 || ovs.length > 0) {
    throw new DetailedGatewayError(
      409,
      "price_version_referenced_by_active_rule",
      "Price version is referenced by active pricing rules or overrides",
      {
        modifier_ids: mods.map((row) => row.id),
        override_ids: ovs.map((row) => row.id),
      },
    );
  }
}

async function isDedicatedRuleCard(tx: SQL, versionId: string): Promise<boolean> {
  const [row] = await tx<{ is_dedicated: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM public.pricing_modifiers WHERE rate_card_price_version_id = ${versionId}::uuid
      UNION ALL
      SELECT 1 FROM public.org_pricing_overrides WHERE price_version_id = ${versionId}::uuid
    ) AS is_dedicated
  `;
  return row?.is_dedicated === true;
}

async function findDependentCostPlusCustomerVersions(
  tx: SQL,
  target: { readonly id: string; readonly model_id: string | null; readonly operation: string },
  cutoffIso: string,
): Promise<string[]> {
  const [otherSupplier] = await tx<{ id: string }[]>`
    WITH dedicated_ids AS (
      SELECT rate_card_price_version_id AS id FROM public.pricing_modifiers WHERE rate_card_price_version_id IS NOT NULL
      UNION
      SELECT price_version_id AS id FROM public.org_pricing_overrides WHERE price_version_id IS NOT NULL
    ),
    active_suppliers AS (
      SELECT * FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency)
          id, model_id, operation,
          CASE WHEN id = ${target.id}::uuid THEN ${cutoffIso}::timestamptz ELSE effective_to END AS simulated_effective_to
        FROM public.price_versions
        WHERE side = 'SUPPLIER'
          AND cancelled_at IS NULL
          AND effective_from <= ${cutoffIso}::timestamptz
          AND id NOT IN (SELECT id FROM dedicated_ids)
        ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
      ) latest
      WHERE latest.simulated_effective_to IS NULL OR latest.simulated_effective_to > ${cutoffIso}::timestamptz
    )
    SELECT id FROM active_suppliers
    WHERE (
      (${target.model_id}::uuid IS NULL AND model_id IS NULL)
      OR (${target.model_id}::uuid IS NOT NULL AND (model_id = ${target.model_id}::uuid OR model_id IS NULL))
    )
    AND (
      (${target.operation}::text = '*' AND operation = '*')
      OR (${target.operation}::text <> '*' AND operation IN (${target.operation}::text, '*'))
    )
    LIMIT 1
  `;
  if (otherSupplier) return [];

  const candidateRows = await tx<{ id: string; pricing_spec: PricingSpecContract | string }[]>`
    WITH dedicated_ids AS (
      SELECT rate_card_price_version_id AS id FROM public.pricing_modifiers WHERE rate_card_price_version_id IS NOT NULL
      UNION
      SELECT price_version_id AS id FROM public.org_pricing_overrides WHERE price_version_id IS NOT NULL
    ),
    enabled_dedicated_ids AS (
      SELECT rate_card_price_version_id AS id FROM public.pricing_modifiers WHERE enabled = true AND rate_card_price_version_id IS NOT NULL
      UNION
      SELECT price_version_id AS id FROM public.org_pricing_overrides WHERE enabled = true AND price_version_id IS NOT NULL
    ),
    active_standard_customer AS (
      SELECT * FROM (
        SELECT DISTINCT ON (model_id, operation, side, currency)
          id, model_id, operation, pricing_spec, effective_to
        FROM public.price_versions
        WHERE side = 'CUSTOMER'
          AND cancelled_at IS NULL
          AND effective_from <= ${cutoffIso}::timestamptz
          AND id NOT IN (SELECT id FROM dedicated_ids)
        ORDER BY model_id NULLS FIRST, operation, side, currency, effective_from DESC, version DESC, id DESC
      ) latest
      WHERE latest.effective_to IS NULL OR latest.effective_to > ${cutoffIso}::timestamptz
    ),
    candidate_customer AS (
      SELECT id, model_id, operation, pricing_spec FROM active_standard_customer
      UNION
      SELECT id, model_id, operation, pricing_spec
      FROM public.price_versions
      WHERE side = 'CUSTOMER'
        AND cancelled_at IS NULL
        AND effective_from > ${cutoffIso}::timestamptz
        AND (effective_to IS NULL OR effective_to > ${cutoffIso}::timestamptz)
        AND id NOT IN (SELECT id FROM dedicated_ids)
      UNION
      SELECT id, model_id, operation, pricing_spec
      FROM public.price_versions
      WHERE side = 'CUSTOMER'
        AND cancelled_at IS NULL
        AND (effective_to IS NULL OR effective_to > ${cutoffIso}::timestamptz)
        AND id IN (SELECT id FROM enabled_dedicated_ids)
    )
    SELECT id, pricing_spec FROM candidate_customer
    WHERE pricing_spec ? 'formula'
      AND (${target.model_id}::uuid IS NULL OR model_id = ${target.model_id}::uuid OR model_id IS NULL)
      AND (${target.operation}::text = '*' OR operation = '*' OR operation = ${target.operation}::text)
    ORDER BY id ASC
  `;

  const dependentIds: string[] = [];
  for (const row of candidateRows) {
    const spec = parseJsonField<PricingSpecContract>(row.pricing_spec, {});
    const formula = spec.formula;
    if (!formula) continue;
    if (formula.mode === "cost_plus") {
      dependentIds.push(row.id);
      continue;
    }
    try {
      if (compileFormulaSpec(formula as FormulaSpec, "CUSTOMER").usesSupplierCost) {
        dependentIds.push(row.id);
      }
    } catch {
      continue;
    }
  }
  return dependentIds;
}

export function registerAdminPricingLifecycleRoutes(
  app: Hono<ConsoleEnv>,
  deps: ConsoleDeps,
): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.post("/admin/v1/pricing/versions/:versionId/cancel", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const versionId = requireUuid(c.req.param("versionId"), "versionId");
    const input = await parseOptionalJsonBody(c, cancelPriceVersionInputSchema);
    const ip = getClientIp(c);

    const priceVersion = await deps.db.begin("isolation level read committed", async (tx) => {
      const existing = await lockPriceVersion(tx, versionId);
      if (!existing) {
        throw new GatewayError(404, "price_version_not_found", "Price version not found");
      }
      if (existing.cancelled_at !== null) {
        throw new GatewayError(
          409,
          "price_version_already_cancelled",
          "Price version is already cancelled",
        );
      }
      if (existing.is_effective) {
        throw new GatewayError(
          409,
          "price_version_already_effective",
          "Price version is already effective; retire it or publish a new version instead",
        );
      }

      await assertNoActiveRuleReferences(tx, versionId);

      const [updated] = await tx.unsafe<RawPriceVersionDbRow[]>(
        `UPDATE public.price_versions
         SET cancelled_at = clock_timestamp()
         WHERE id = $1::uuid
         RETURNING ${RETURNING_PRICE_VERSION_SQL}`,
        [versionId],
      );

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.cancel",
        targetType: "price_version",
        targetId: versionId,
        payload: {
          model_id: existing.model_id,
          operation: existing.operation,
          side: existing.side,
          currency: existing.currency,
          version: existing.version,
          reason: input.reason?.trim() || null,
        },
        ip,
      });

      return mapPriceVersionRow({ ...updated!, lifecycle_status: "CANCELLED" });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ price_version: priceVersion });
  });

  app.post("/admin/v1/pricing/versions/:versionId/revise", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const versionId = requireUuid(c.req.param("versionId"), "versionId");
    const input = await parseJsonBody(c, revisePriceVersionInputSchema);
    const allowNegativeMargin =
      input.allow_negative_margin === true || input.confirm_negative_margin === true;
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const existing = await lockPriceVersion(tx, versionId);
      if (!existing) {
        throw new GatewayError(404, "price_version_not_found", "Price version not found");
      }
      if (existing.cancelled_at !== null) {
        throw new GatewayError(
          409,
          "price_version_already_cancelled",
          "Price version is already cancelled",
        );
      }
      if (existing.is_effective) {
        throw new GatewayError(
          409,
          "price_version_already_effective",
          "Price version is already effective; publish a new version instead",
        );
      }

      if (
        (input.model_id !== undefined && input.model_id !== existing.model_id) ||
        (input.operation !== undefined && input.operation !== existing.operation) ||
        (input.side !== undefined && input.side !== existing.side) ||
        (input.currency !== undefined && input.currency !== existing.currency)
      ) {
        throw new GatewayError(
          400,
          "immutable_pricing_scope",
          "Cannot change model_id, operation, side, or currency when revising a scheduled price version",
        );
      }

      await assertNoActiveRuleReferences(tx, versionId);

      const nextEffectiveFrom = input.effective_from ?? existing.effective_from;
      if (input.effective_from !== undefined) {
        const [futureCheck] = await tx<{ is_future: boolean }[]>`
          SELECT (${input.effective_from}::timestamptz > clock_timestamp()) AS is_future
        `;
        if (!futureCheck?.is_future) {
          throw new GatewayError(
            400,
            "invalid_effective_from",
            "Revised effective_from must be strictly in the future",
          );
        }
      }

      const decimalsMap = await loadCurrencyDecimalsMap(tx);
      if (!Object.hasOwn(decimalsMap, existing.currency)) {
        throw new GatewayError(
          404,
          "currency_not_found",
          `Currency not found: ${existing.currency}`,
        );
      }
      resolveCurrencyDecimals(existing.currency, decimalsMap);

      let modelRow: {
        id: string;
        public_id: string;
        context_window: number;
        max_output_tokens: number;
      } | null = null;
      if (existing.model_id) {
        const [found] = await tx<
          { id: string; public_id: string; context_window: number; max_output_tokens: number }[]
        >`
          SELECT id, public_id, context_window, max_output_tokens
          FROM public.models
          WHERE id = ${existing.model_id}::uuid
          FOR UPDATE
        `;
        if (!found) throw new GatewayError(404, "model_not_found", "Model not found");
        modelRow = found;
      }

      const existingRates = parseJsonField(existing.rates, {});
      const existingCeilings = parseJsonField(existing.ceilings, {});
      const existingSpec = parseJsonField<PricingSpecContract>(existing.pricing_spec, {});

      const nextBasis = input.basis ?? existing.basis;
      const nextSource = input.source ?? existing.source;
      const nextCeilings = input.ceilings ?? existingCeilings;
      let nextRates = input.rates ?? existingRates;
      let nextSpec = input.pricing_spec ?? existingSpec;
      if (input.pricing_spec?.formula !== undefined && input.rates === undefined) {
        nextRates = {};
      } else if (
        input.rates !== undefined &&
        input.pricing_spec === undefined &&
        existingSpec.formula !== undefined
      ) {
        const { formula: _droppedFormula, ...restSpec } = existingSpec;
        nextSpec = restSpec;
      }

      const newId = fastUuidV7();
      const rawCard = buildKernelRateCard({
        id: newId,
        side: existing.side,
        currency: existing.currency,
        basis: nextBasis,
        modelPublicId: modelRow?.public_id ?? "*",
        operation: existing.operation,
        rates: nextRates,
        ceilings: nextCeilings,
        pricingSpec: nextSpec,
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

      if (nextSpec.formula) {
        const preview = await previewFormulaPricing(
          tx,
          {
            model_id: existing.model_id,
            operation: existing.operation,
            side: existing.side,
            currency: existing.currency,
            formula: nextSpec.formula,
            ceilings: nextCeilings,
          },
          nextEffectiveFrom,
        );
        if (!preview.valid) {
          throw new GatewayError(
            400,
            "validation_error",
            preview.errors.join("; ") || "Formula failed guardrail validation",
          );
        }
      }

      if (existing.side === "CUSTOMER" && modelRow && !allowNegativeMargin) {
        const marginCheck = await evaluateCandidateCustomerMargin(tx, {
          candidateCard,
          modelPublicId: modelRow.public_id,
          effectiveFromIso: nextEffectiveFrom,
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

      const [cancelledRow] = await tx.unsafe<RawPriceVersionDbRow[]>(
        `UPDATE public.price_versions
         SET cancelled_at = clock_timestamp()
         WHERE id = $1::uuid
         RETURNING ${RETURNING_PRICE_VERSION_SQL}`,
        [versionId],
      );

      const [verRow] = existing.model_id
        ? await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id = ${existing.model_id}::uuid
              AND operation = ${existing.operation}
              AND side = ${existing.side}
              AND currency = ${existing.currency}
          `
        : await tx<{ next_version: number }[]>`
            SELECT coalesce(max(version), 0) + 1 AS next_version
            FROM public.price_versions
            WHERE model_id IS NULL
              AND operation = ${existing.operation}
              AND side = ${existing.side}
              AND currency = ${existing.currency}
          `;
      const nextVersion = verRow?.next_version ?? existing.version + 1;
      const digest = computePriceVersionDigest({
        modelId: existing.model_id,
        operation: existing.operation,
        side: existing.side,
        currency: existing.currency,
        basis: nextBasis,
        rates: nextRates,
        ceilings: nextCeilings,
        pricingSpec: nextSpec,
        version: nextVersion,
        effectiveFrom: nextEffectiveFrom,
      });

      const [insertedRow] = await tx<RawPriceVersionDbRow[]>`
        INSERT INTO public.price_versions (
          id, model_id, operation, side, currency, basis,
          rates, ceilings, pricing_spec, version, effective_from, source, source_digest
        )
        VALUES (
          ${newId}::uuid, ${existing.model_id}::uuid, ${existing.operation}, ${existing.side},
          ${existing.currency}, ${nextBasis}, ${tx.json(nextRates)}, ${tx.json(nextCeilings)},
          ${tx.json(nextSpec)}, ${nextVersion}, ${nextEffectiveFrom}::timestamptz, ${nextSource}, ${digest}
        )
        RETURNING
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version,
          to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_to,
          to_char(cancelled_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS cancelled_at,
          source, source_digest,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
      `;

      const newStatus = await resolvePriceVersionLifecycleStatus(tx, insertedRow!);

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.revise",
        targetType: "price_version",
        targetId: newId,
        payload: {
          replaced_version_id: versionId,
          replaced_version: existing.version,
          new_version: nextVersion,
          model_id: existing.model_id,
          operation: existing.operation,
          side: existing.side,
          currency: existing.currency,
          effective_from: nextEffectiveFrom,
          allow_negative_margin: allowNegativeMargin,
          reason: input.reason?.trim() || null,
        },
        ip,
      });

      return {
        ok: true as const,
        cancelledVersion: mapPriceVersionRow({ ...cancelledRow!, lifecycle_status: "CANCELLED" }),
        priceVersion: mapPriceVersionRow({ ...insertedRow!, lifecycle_status: newStatus }),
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
    return c.json(
      {
        cancelled_version: outcome.cancelledVersion,
        price_version: outcome.priceVersion,
      },
      201,
    );
  });

  app.post("/admin/v1/pricing/versions/:versionId/retire", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const versionId = requireUuid(c.req.param("versionId"), "versionId");
    const input = await parseOptionalJsonBody(c, retirePriceVersionInputSchema);
    const ip = getClientIp(c);

    const priceVersion = await deps.db.begin("isolation level read committed", async (tx) => {
      const existing = await lockPriceVersion(tx, versionId);
      if (!existing) {
        throw new GatewayError(404, "price_version_not_found", "Price version not found");
      }
      if (existing.cancelled_at !== null) {
        throw new GatewayError(
          409,
          "price_version_already_cancelled",
          "Price version is already cancelled",
        );
      }
      if (existing.is_scheduled) {
        throw new GatewayError(
          409,
          "price_version_not_yet_effective",
          "Price version is not yet effective; cancel the scheduled version instead",
        );
      }
      if (existing.is_already_retired) {
        throw new GatewayError(
          409,
          "price_version_already_retired",
          "Price version is already retired",
        );
      }

      const dedicated = await isDedicatedRuleCard(tx, versionId);
      if (!dedicated) {
        const [winner] = await tx<{ id: string }[]>`
          SELECT id FROM public.price_versions
          WHERE cancelled_at IS NULL
            AND effective_from <= clock_timestamp()
            AND ((model_id IS NULL AND ${existing.model_id}::uuid IS NULL) OR model_id = ${existing.model_id}::uuid)
            AND operation = ${existing.operation}
            AND side = ${existing.side}
            AND currency = ${existing.currency}
            AND id NOT IN (
              SELECT rate_card_price_version_id FROM public.pricing_modifiers WHERE rate_card_price_version_id IS NOT NULL
              UNION
              SELECT price_version_id FROM public.org_pricing_overrides WHERE price_version_id IS NOT NULL
            )
          ORDER BY effective_from DESC, version DESC, id DESC
          LIMIT 1
        `;
        if (winner?.id !== versionId) {
          throw new GatewayError(
            409,
            "price_version_superseded",
            "Price version has already been superseded by a newer effective version",
          );
        }
      }

      await assertNoActiveRuleReferences(tx, versionId);

      const immediate = input.effective_to === undefined || input.effective_to === null;
      let checkCutoffIso: string;
      if (!immediate) {
        const [validWindow] = await tx<{ valid: boolean }[]>`
          SELECT (${input.effective_to!}::timestamptz > clock_timestamp() AND ${input.effective_to!}::timestamptz > effective_from) AS valid
          FROM public.price_versions
          WHERE id = ${versionId}::uuid
        `;
        if (!validWindow?.valid) {
          throw new GatewayError(
            400,
            "invalid_effective_to",
            "Scheduled effective_to must be strictly later than both now and effective_from",
          );
        }
        checkCutoffIso = input.effective_to!;
      } else {
        const [clockRow] = await tx<{ now_iso: string }[]>`
          SELECT to_char(GREATEST(clock_timestamp(), effective_from) AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS now_iso
          FROM public.price_versions
          WHERE id = ${versionId}::uuid
        `;
        checkCutoffIso = clockRow?.now_iso ?? new Date().toISOString();
      }

      if (existing.side === "SUPPLIER" && !dedicated) {
        const dependentIds = await findDependentCostPlusCustomerVersions(
          tx,
          { id: existing.id, model_id: existing.model_id, operation: existing.operation },
          checkCutoffIso,
        );
        if (dependentIds.length > 0) {
          throw new DetailedGatewayError(
            409,
            "supplier_price_required_by_cost_plus",
            "Cannot retire supplier price version while active or scheduled cost-plus customer rate cards depend on supplier_cost",
            { dependent_customer_version_ids: dependentIds },
          );
        }
      }

      const [updated] = immediate
        ? await tx.unsafe<RawPriceVersionDbRow[]>(
            `UPDATE public.price_versions
             SET effective_to = GREATEST(clock_timestamp(), effective_from)
             WHERE id = $1::uuid
             RETURNING ${RETURNING_PRICE_VERSION_SQL}`,
            [versionId],
          )
        : await tx.unsafe<RawPriceVersionDbRow[]>(
            `UPDATE public.price_versions
             SET effective_to = $2::timestamptz
             WHERE id = $1::uuid
             RETURNING ${RETURNING_PRICE_VERSION_SQL}`,
            [versionId, input.effective_to!],
          );

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.retire",
        targetType: "price_version",
        targetId: versionId,
        payload: {
          model_id: existing.model_id,
          operation: existing.operation,
          side: existing.side,
          currency: existing.currency,
          version: existing.version,
          effective_to: updated!.effective_to,
          immediate,
          reason: input.reason?.trim() || null,
        },
        ip,
      });

      const lifecycleStatus: PriceVersionLifecycleStatus = immediate ? "RETIRED" : "ACTIVE";
      return mapPriceVersionRow({ ...updated!, lifecycle_status: lifecycleStatus });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ price_version: priceVersion });
  });
}
