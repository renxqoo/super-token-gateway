import {
  cancelPriceVersionInputSchema,
  GatewayError,
  retirePriceVersionInputSchema,
  revisePriceVersionInputSchema,
  type PriceVersionLifecycleStatus,
  type PricingSpecContract,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { currencyDecimals as resolveCurrencyDecimals } from "@gateway/kernel";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  DetailedGatewayError,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseOptionalJsonBody,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  allocateNextPriceVersionInTx,
  assertCustomerMarginInTx,
  assertFormulaGuardrailInTx,
  findActiveRuleReferencesInTx,
  findActiveStandardWinnerIdInTx,
  findDependentCostPlusCustomerVersions,
  insertPriceVersionInTx,
  loadDbCurrenciesMap,
  lockPriceVersionInTx,
  mapPriceVersionRow,
  PRICE_VERSION_COLUMNS,
  resolvePriceVersionLifecycleStatus,
  validateAndPrepareRateCard,
  type ModelLockRow,
  type RawPriceVersionDbRow,
} from "../lib/pricing-versions.ts";
import { createSessionMiddleware } from "../security.ts";

async function assertNoActiveRuleReferences(tx: SQL, versionId: string): Promise<void> {
  const { modifierIds, overrideIds } = await findActiveRuleReferencesInTx(tx, versionId);
  if (modifierIds.length > 0 || overrideIds.length > 0) {
    throw new DetailedGatewayError(
      409,
      "price_version_referenced_by_active_rule",
      "Price version is referenced by active pricing rules or overrides",
      { modifier_ids: modifierIds, override_ids: overrideIds },
    );
  }
}

function buildVersionAuditScope(
  existing: { model_id: string | null; operation: string; side: string; currency: string },
  extra: Record<string, unknown>,
): Record<string, unknown> {
  return {
    model_id: existing.model_id,
    operation: existing.operation,
    side: existing.side,
    currency: existing.currency,
    ...extra,
  };
}

function assertEditableScheduledVersion(
  existing: Awaited<ReturnType<typeof lockPriceVersionInTx>>,
  effectiveMessage: string,
): NonNullable<Awaited<ReturnType<typeof lockPriceVersionInTx>>> {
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
    throw new GatewayError(409, "price_version_already_effective", effectiveMessage);
  }
  return existing;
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
      const existing = assertEditableScheduledVersion(
        await lockPriceVersionInTx(tx, versionId),
        "Price version is already effective; retire it or publish a new version instead",
      );
      await assertNoActiveRuleReferences(tx, versionId);

      const [updated] = await tx.unsafe<RawPriceVersionDbRow[]>(
        `UPDATE public.price_versions SET cancelled_at = clock_timestamp()
         WHERE id = $1::uuid RETURNING ${PRICE_VERSION_COLUMNS}`,
        [versionId],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.cancel",
        targetType: "price_version",
        targetId: versionId,
        payload: buildVersionAuditScope(existing, {
          version: existing.version,
          reason: input.reason?.trim() || null,
        }),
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
    const allowNegativeMargin = input.allow_negative_margin === true;
    const ip = getClientIp(c);

    const outcome = await deps.db.begin("isolation level read committed", async (tx) => {
      const existing = assertEditableScheduledVersion(
        await lockPriceVersionInTx(tx, versionId),
        "Price version is already effective; publish a new version instead",
      );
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

      const { existingCodes, decimalsMap } = await loadDbCurrenciesMap(tx);
      if (!existingCodes.has(existing.currency)) {
        throw new GatewayError(
          404,
          "currency_not_found",
          `Currency not found: ${existing.currency}`,
        );
      }
      resolveCurrencyDecimals(existing.currency, decimalsMap);

      const [existingModel] = existing.model_id
        ? await tx<ModelLockRow[]>`
            SELECT id, public_id, context_window, max_output_tokens
            FROM public.models WHERE id = ${existing.model_id}::uuid FOR UPDATE
          `
        : [];
      if (existing.model_id && !existingModel) {
        throw new GatewayError(404, "model_not_found", "Model not found");
      }
      const modelRow: ModelLockRow | null = existingModel ?? null;

      const nextBasis = input.basis ?? existing.basis;
      const nextSource = input.source ?? existing.source;
      const nextCeilings = input.ceilings ?? parseJsonField(existing.ceilings, {});
      const existingSpec = parseJsonField<PricingSpecContract>(existing.pricing_spec, {});
      let nextRates = input.rates ?? parseJsonField(existing.rates, {});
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
      const candidateCard = validateAndPrepareRateCard({
        id: newId,
        side: existing.side,
        currency: existing.currency,
        basis: nextBasis,
        modelRow,
        operation: existing.operation,
        rates: nextRates,
        ceilings: nextCeilings,
        pricingSpec: nextSpec,
      });

      await assertFormulaGuardrailInTx(tx, {
        modelId: existing.model_id,
        operation: existing.operation,
        side: existing.side,
        currency: existing.currency,
        pricingSpec: nextSpec,
        ceilings: nextCeilings,
        effectiveFrom: nextEffectiveFrom,
      });

      if (modelRow) {
        await assertCustomerMarginInTx(tx, {
          candidateCard,
          modelPublicId: modelRow.public_id,
          effectiveFromIso: nextEffectiveFrom,
          allowNegativeMargin,
        });
      }

      const [cancelledRow] = await tx.unsafe<RawPriceVersionDbRow[]>(
        `UPDATE public.price_versions SET cancelled_at = clock_timestamp()
         WHERE id = $1::uuid RETURNING ${PRICE_VERSION_COLUMNS}`,
        [versionId],
      );
      const nextVersion = await allocateNextPriceVersionInTx(tx, {
        modelId: existing.model_id,
        operation: existing.operation,
        side: existing.side,
        currency: existing.currency,
        modelAlreadyLocked: modelRow !== null,
        fallbackNextVersion: existing.version + 1,
      });
      const isDedicated = existing.is_dedicated === true;
      const insertedRow = await insertPriceVersionInTx(tx, {
        id: newId,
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
        isDedicated,
        source: nextSource,
      });
      const newStatus = await resolvePriceVersionLifecycleStatus(tx, insertedRow);

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.revise",
        targetType: "price_version",
        targetId: newId,
        payload: buildVersionAuditScope(existing, {
          replaced_version_id: versionId,
          replaced_version: existing.version,
          new_version: nextVersion,
          is_dedicated: isDedicated,
          effective_from: nextEffectiveFrom,
          allow_negative_margin: allowNegativeMargin,
          reason: input.reason?.trim() || null,
        }),
        ip,
      });
      return {
        cancelledVersion: mapPriceVersionRow({ ...cancelledRow!, lifecycle_status: "CANCELLED" }),
        priceVersion: mapPriceVersionRow({ ...insertedRow, lifecycle_status: newStatus }),
      };
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json(
      { cancelled_version: outcome.cancelledVersion, price_version: outcome.priceVersion },
      201,
    );
  });

  app.post("/admin/v1/pricing/versions/:versionId/retire", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const versionId = requireUuid(c.req.param("versionId"), "versionId");
    const input = await parseOptionalJsonBody(c, retirePriceVersionInputSchema);
    const ip = getClientIp(c);

    const priceVersion = await deps.db.begin("isolation level read committed", async (tx) => {
      const existing = await lockPriceVersionInTx(tx, versionId);
      if (!existing)
        throw new GatewayError(404, "price_version_not_found", "Price version not found");
      if (existing.cancelled_at !== null)
        throw new GatewayError(
          409,
          "price_version_already_cancelled",
          "Price version is already cancelled",
        );
      if (existing.is_scheduled)
        throw new GatewayError(
          409,
          "price_version_not_yet_effective",
          "Price version is not yet effective; cancel the scheduled version instead",
        );
      if (existing.is_already_retired)
        throw new GatewayError(
          409,
          "price_version_already_retired",
          "Price version is already retired",
        );

      const dedicated = existing.is_dedicated === true;
      if (!dedicated && (await findActiveStandardWinnerIdInTx(tx, existing)) !== versionId) {
        throw new GatewayError(
          409,
          "price_version_superseded",
          "Price version has already been superseded by a newer effective version",
        );
      }
      await assertNoActiveRuleReferences(tx, versionId);

      const immediate = input.effective_to === undefined || input.effective_to === null;
      const checkCutoffIso = immediate
        ? ((
            await tx<{ now_iso: string }[]>`
              SELECT to_char(GREATEST(clock_timestamp(), effective_from) AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS now_iso
              FROM public.price_versions WHERE id = ${versionId}::uuid
            `
          )[0]?.now_iso ?? new Date().toISOString())
        : await (async () => {
            const [validWindow] = await tx<{ valid: boolean }[]>`
              SELECT (${input.effective_to!}::timestamptz > clock_timestamp() AND ${input.effective_to!}::timestamptz > effective_from) AS valid
              FROM public.price_versions WHERE id = ${versionId}::uuid
            `;
            if (!validWindow?.valid) {
              throw new GatewayError(
                400,
                "invalid_effective_to",
                "Scheduled effective_to must be strictly later than both now and effective_from",
              );
            }
            return input.effective_to!;
          })();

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
            `UPDATE public.price_versions SET effective_to = GREATEST(clock_timestamp(), effective_from)
             WHERE id = $1::uuid RETURNING ${PRICE_VERSION_COLUMNS}`,
            [versionId],
          )
        : await tx.unsafe<RawPriceVersionDbRow[]>(
            `UPDATE public.price_versions SET effective_to = $2::timestamptz
             WHERE id = $1::uuid RETURNING ${PRICE_VERSION_COLUMNS}`,
            [versionId, input.effective_to!],
          );

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.version.retire",
        targetType: "price_version",
        targetId: versionId,
        payload: buildVersionAuditScope(existing, {
          version: existing.version,
          effective_to: updated!.effective_to,
          immediate,
          reason: input.reason?.trim() || null,
        }),
        ip,
      });

      const lifecycleStatus: PriceVersionLifecycleStatus = immediate ? "RETIRED" : "ACTIVE";
      return mapPriceVersionRow({ ...updated!, lifecycle_status: lifecycleStatus });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ price_version: priceVersion });
  });
}
