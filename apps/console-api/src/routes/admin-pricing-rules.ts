import {
  createOrgPricingOverrideInputSchema,
  createPricingModifierInputSchema,
  GatewayError,
  orgPricingOverridesQuerySchema,
  pricingModifiersQuerySchema,
  updateOrgPricingOverrideInputSchema,
  updatePricingModifierInputSchema,
  type OrgPricingOverrideView,
  type PricingModifierMatchContract,
  type PricingModifierView,
  type TimeWindowContract,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  validatePriceModifier,
  type ModifierMatch,
  type PriceModifier,
  type RateCard,
  type TimeWindow,
} from "@gateway/kernel";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  extractPgCode,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  hydrateRateCardFromRow,
  type PriceVersionDbRow,
  type PricingModelRef,
} from "../pricing-compiler.ts";
import { createSessionMiddleware } from "../security.ts";

const MODIFIER_COLUMNS = `
  id,
  name,
  layer,
  kind,
  stacking,
  priority,
  enabled,
  to_char(effective_from AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_from,
  to_char(effective_to AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS effective_to,
  time_windows,
  match,
  multiplier_numerator::text,
  multiplier_denominator::text,
  rate_card_price_version_id,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS updated_at
`;

const OVERRIDE_COLUMNS = `
  id,
  organization_id,
  model_id,
  operation,
  override_kind,
  price_version_id,
  multiplier_numerator::text,
  multiplier_denominator::text,
  enabled,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS updated_at
`;

type RawModifierRow = Omit<PricingModifierView, "time_windows" | "match"> & {
  time_windows: TimeWindowContract[] | string;
  match: PricingModifierMatchContract | string;
};

function mapModifierRow(row: RawModifierRow): PricingModifierView {
  return {
    ...row,
    time_windows: parseJsonField(row.time_windows, []),
    match: parseJsonField(row.match, {}),
  };
}

function toKernelTimeWindows(windows: readonly TimeWindowContract[]): TimeWindow[] {
  return windows.map((tw) => ({
    timezone: tw.timezone,
    start_minute: tw.start_minute,
    end_minute: tw.end_minute,
    ...(tw.days_of_week !== undefined ? { days_of_week: tw.days_of_week } : {}),
  }));
}

function toKernelModifierMatch(raw: PricingModifierMatchContract): ModifierMatch {
  const match: ModifierMatch = {};
  if (raw.side !== undefined) match.side = raw.side;
  if (raw.currency !== undefined) match.currency = raw.currency;
  if (raw.model !== undefined) match.model = raw.model;
  if (raw.operation !== undefined) match.operation = raw.operation;
  if (raw.execution_mode !== undefined) match.execution_mode = raw.execution_mode;
  if (raw.service_tier !== undefined) match.service_tier = raw.service_tier;
  if (raw.region !== undefined) match.region = raw.region;
  if (raw.billing_account_id !== undefined) match.billing_account_id = raw.billing_account_id;
  else if (raw.organization_id !== undefined) match.billing_account_id = raw.organization_id;
  if (raw.customer_group_id !== undefined) match.customer_group_id = raw.customer_group_id;
  if (raw.channel_id !== undefined) match.channel_id = raw.channel_id;
  if (raw.upstream_account_id !== undefined) match.upstream_account_id = raw.upstream_account_id;
  if (raw.attrs !== undefined) match.attrs = raw.attrs;
  return match;
}

type ReferencedRateCard = {
  readonly card: RateCard;
  readonly modelId: string | null;
  readonly operation: string;
};

async function loadReferencedRateCard(
  sql: SQL,
  priceVersionId: string,
): Promise<ReferencedRateCard> {
  const [pvRow] = await sql<
    (PriceVersionDbRow & { cancelled_at: string | null; is_expired: boolean })[]
  >`
    SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec, version, source_digest,
      cancelled_at::text,
      (effective_to IS NOT NULL AND effective_to <= now()) AS is_expired
    FROM public.price_versions
    WHERE id = ${priceVersionId}::uuid
  `;
  if (!pvRow) {
    throw new GatewayError(404, "price_version_not_found", "Referenced price version not found");
  }
  if (pvRow.cancelled_at !== null || pvRow.is_expired) {
    throw new GatewayError(
      409,
      "price_version_inactive",
      "Referenced price version is cancelled or retired",
    );
  }
  const modelsById = new Map<string, PricingModelRef>();
  if (pvRow.model_id) {
    const [m] = await sql<
      { id: string; public_id: string; context_window: number; max_output_tokens: number }[]
    >`
      SELECT id, public_id, context_window, max_output_tokens
      FROM public.models
      WHERE id = ${pvRow.model_id}::uuid
    `;
    if (m) {
      modelsById.set(m.id, {
        id: m.id,
        publicId: m.public_id,
        contextWindow: m.context_window,
        maxOutputTokens: m.max_output_tokens,
      });
    }
  }
  const card = hydrateRateCardFromRow(pvRow, modelsById);
  if (!card) {
    throw new GatewayError(404, "model_not_found", "Referenced price version model not found");
  }
  return { card, modelId: pvRow.model_id, operation: pvRow.operation };
}

function assertOverrideRateCardCompatible(
  ref: ReferencedRateCard,
  targetModelId: string | null,
  targetOperation: string,
): void {
  if (ref.card.side !== "CUSTOMER") {
    throw new GatewayError(
      400,
      "validation_error",
      "EXACT_PRICE override must reference a CUSTOMER price version",
    );
  }
  if (ref.modelId !== null && ref.modelId !== targetModelId) {
    throw new GatewayError(
      400,
      "validation_error",
      "EXACT_PRICE override price_version_id must belong to the target model or be a wildcard card",
    );
  }
  if (ref.operation !== "*" && ref.operation !== targetOperation) {
    throw new GatewayError(
      400,
      "validation_error",
      "EXACT_PRICE override price_version_id operation must match the override operation or be '*'",
    );
  }
}

async function assertCurrencyExists(sql: SQL, code: string): Promise<void> {
  const [row] = await sql<{ code: string }[]>`
    SELECT code FROM public.currencies WHERE code = ${code}
  `;
  if (!row) {
    throw new GatewayError(404, "currency_not_found", `Currency not found: ${code}`);
  }
}

export function registerAdminPricingRuleRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/pricing/modifiers", requireAdmin, async (c) => {
    const query = parseQuery(c, pricingModifiersQuerySchema);
    const rows = await deps.db.unsafe<RawModifierRow[]>(
      `SELECT ${MODIFIER_COLUMNS}
       FROM public.pricing_modifiers
       WHERE ($1::text IS NULL OR layer = $1)
         AND ($2::text IS NULL OR kind = $2)
         AND ($3::boolean IS NULL OR enabled = $3)
       ORDER BY priority ASC, created_at DESC, id ASC
       LIMIT $4`,
      [query.layer ?? null, query.kind ?? null, query.enabled ?? null, query.limit],
    );
    return c.json({ items: rows.map(mapModifierRow) });
  });

  app.post("/admin/v1/pricing/modifiers", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPricingModifierInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);

    const modifier = await deps.db.begin("isolation level read committed", async (tx) => {
      if (input.match.currency) await assertCurrencyExists(tx, input.match.currency);
      const rateCard =
        input.kind === "EXACT_RATE_CARD"
          ? (await loadReferencedRateCard(tx, input.rate_card_price_version_id!)).card
          : undefined;
      const candidate: PriceModifier = {
        id,
        layer: input.layer,
        kind: input.kind,
        stacking: input.stacking,
        priority: input.priority,
        enabled: input.enabled,
        ...(input.effective_from ? { effective_from: input.effective_from } : {}),
        ...(input.effective_to ? { effective_to: input.effective_to } : {}),
        ...(input.time_windows.length > 0
          ? { time_windows: toKernelTimeWindows(input.time_windows) }
          : {}),
        match: toKernelModifierMatch(input.match),
        ...(input.kind === "MULTIPLIER"
          ? {
              multiplier: {
                numerator: input.multiplier_numerator!,
                denominator: input.multiplier_denominator!,
              },
            }
          : { rate_card: rateCard! }),
      };
      try {
        validatePriceModifier(candidate);
      } catch (error) {
        throw new GatewayError(
          400,
          "validation_error",
          error instanceof Error ? error.message : "Invalid pricing modifier",
        );
      }

      const [row] = await tx<RawModifierRow[]>`
        INSERT INTO public.pricing_modifiers (
          id, name, layer, kind, stacking, priority, enabled,
          effective_from, effective_to, time_windows, match,
          multiplier_numerator, multiplier_denominator, rate_card_price_version_id
        )
        VALUES (
          ${id}::uuid,
          ${input.name},
          ${input.layer},
          ${input.kind},
          ${input.stacking},
          ${input.priority},
          ${input.enabled},
          ${input.effective_from ?? null}::timestamptz,
          ${input.effective_to ?? null}::timestamptz,
          ${tx.json(input.time_windows)},
          ${tx.json(input.match)},
          ${input.multiplier_numerator ?? null}::numeric,
          ${input.multiplier_denominator ?? null}::numeric,
          ${input.rate_card_price_version_id ?? null}::uuid
        )
        RETURNING
          id,
          name,
          layer,
          kind,
          stacking,
          priority,
          enabled,
          to_char(effective_from AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_from,
          to_char(effective_to AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS effective_to,
          time_windows,
          match,
          multiplier_numerator::text,
          multiplier_denominator::text,
          rate_card_price_version_id,
          to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.modifier.create",
        targetType: "pricing_modifier",
        targetId: id,
        payload: {
          name: input.name,
          layer: input.layer,
          kind: input.kind,
          stacking: input.stacking,
          priority: input.priority,
        },
        ip,
      });
      return mapModifierRow(row!);
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ modifier }, 201);
  });

  app.patch("/admin/v1/pricing/modifiers/:modifierId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const modifierId = requireUuid(c.req.param("modifierId"), "modifierId");
    const input = await parseJsonBody(c, updatePricingModifierInputSchema);
    if (Object.keys(input).length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const ip = getClientIp(c);

    const modifier = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existingRaw] = await tx.unsafe<RawModifierRow[]>(
        `SELECT ${MODIFIER_COLUMNS} FROM public.pricing_modifiers WHERE id = $1::uuid FOR UPDATE`,
        [modifierId],
      );
      if (!existingRaw) {
        throw new GatewayError(404, "pricing_modifier_not_found", "Pricing modifier not found");
      }
      const existing = mapModifierRow(existingRaw);

      const nextName = input.name ?? existing.name;
      const nextPriority = input.priority ?? existing.priority;
      const nextEnabled = input.enabled ?? existing.enabled;
      const nextStacking = input.stacking ?? existing.stacking;
      const nextEffectiveFrom =
        input.effective_from !== undefined ? input.effective_from : existing.effective_from;
      const nextEffectiveTo =
        input.effective_to !== undefined ? input.effective_to : existing.effective_to;
      const nextTimeWindows = input.time_windows ?? existing.time_windows;
      const nextMatch = input.match ?? existing.match;
      const nextMultNum =
        input.multiplier_numerator !== undefined
          ? input.multiplier_numerator
          : existing.multiplier_numerator;
      const nextMultDen =
        input.multiplier_denominator !== undefined
          ? input.multiplier_denominator
          : existing.multiplier_denominator;
      const nextRateCardId =
        input.rate_card_price_version_id !== undefined
          ? input.rate_card_price_version_id
          : existing.rate_card_price_version_id;

      if (existing.kind === "MULTIPLIER") {
        if (input.rate_card_price_version_id !== undefined) {
          throw new GatewayError(
            400,
            "validation_error",
            "MULTIPLIER modifier cannot set rate_card_price_version_id",
          );
        }
        if (!nextMultNum || !nextMultDen) {
          throw new GatewayError(
            400,
            "validation_error",
            "MULTIPLIER modifier requires multiplier_numerator and multiplier_denominator",
          );
        }
      } else {
        if (
          input.multiplier_numerator !== undefined ||
          input.multiplier_denominator !== undefined
        ) {
          throw new GatewayError(
            400,
            "validation_error",
            "EXACT_RATE_CARD modifier cannot set multiplier fields",
          );
        }
        if (!nextRateCardId) {
          throw new GatewayError(
            400,
            "validation_error",
            "EXACT_RATE_CARD modifier requires rate_card_price_version_id",
          );
        }
      }

      if (nextMatch.currency) await assertCurrencyExists(tx, nextMatch.currency);

      const rateCard =
        existing.kind === "EXACT_RATE_CARD" && nextRateCardId
          ? (await loadReferencedRateCard(tx, nextRateCardId)).card
          : undefined;
      const candidate: PriceModifier = {
        id: existing.id,
        layer: existing.layer,
        kind: existing.kind,
        stacking: nextStacking,
        priority: nextPriority,
        enabled: nextEnabled,
        ...(nextEffectiveFrom ? { effective_from: nextEffectiveFrom } : {}),
        ...(nextEffectiveTo ? { effective_to: nextEffectiveTo } : {}),
        ...(nextTimeWindows.length > 0
          ? { time_windows: toKernelTimeWindows(nextTimeWindows) }
          : {}),
        match: toKernelModifierMatch(nextMatch),
        ...(existing.kind === "MULTIPLIER" && nextMultNum && nextMultDen
          ? { multiplier: { numerator: nextMultNum, denominator: nextMultDen } }
          : {}),
        ...(existing.kind === "EXACT_RATE_CARD" && rateCard ? { rate_card: rateCard } : {}),
      };
      try {
        validatePriceModifier(candidate);
      } catch (error) {
        throw new GatewayError(
          400,
          "validation_error",
          error instanceof Error ? error.message : "Invalid pricing modifier",
        );
      }

      const update = createSqlUpdateBuilder();
      if (input.name !== undefined) update.set("name", nextName);
      if (input.priority !== undefined) update.set("priority", nextPriority);
      if (input.enabled !== undefined) update.set("enabled", nextEnabled);
      if (input.stacking !== undefined) update.set("stacking", nextStacking);
      if (input.effective_from !== undefined) {
        update.set("effective_from", nextEffectiveFrom, "::timestamptz");
      }
      if (input.effective_to !== undefined) {
        update.set("effective_to", nextEffectiveTo, "::timestamptz");
      }
      if (input.time_windows !== undefined) {
        update.set("time_windows", JSON.stringify(nextTimeWindows), "::jsonb");
      }
      if (input.match !== undefined) {
        update.set("match", JSON.stringify(nextMatch), "::jsonb");
      }
      if (input.multiplier_numerator !== undefined) {
        update.set("multiplier_numerator", nextMultNum, "::numeric");
      }
      if (input.multiplier_denominator !== undefined) {
        update.set("multiplier_denominator", nextMultDen, "::numeric");
      }
      if (input.rate_card_price_version_id !== undefined) {
        update.set("rate_card_price_version_id", nextRateCardId, "::uuid");
      }
      update.setRaw("updated_at = now()");
      const idParam = update.addParam(modifierId);
      const [updated] = await tx.unsafe<RawModifierRow[]>(
        `UPDATE public.pricing_modifiers
         SET ${update.toSetClause()}
         WHERE id = ${idParam}::uuid
         RETURNING ${MODIFIER_COLUMNS}`,
        update.params,
      );

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.modifier.update",
        targetType: "pricing_modifier",
        targetId: modifierId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return mapModifierRow(updated!);
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ modifier });
  });

  app.delete("/admin/v1/pricing/modifiers/:modifierId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const modifierId = requireUuid(c.req.param("modifierId"), "modifierId");
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string; name: string }[]>`
        DELETE FROM public.pricing_modifiers
        WHERE id = ${modifierId}::uuid
        RETURNING id, name
      `;
      if (!deleted) {
        throw new GatewayError(404, "pricing_modifier_not_found", "Pricing modifier not found");
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.modifier.delete",
        targetType: "pricing_modifier",
        targetId: modifierId,
        payload: { name: deleted.name },
        ip,
      });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });

  app.get("/admin/v1/pricing/overrides", requireAdmin, async (c) => {
    const query = parseQuery(c, orgPricingOverridesQuerySchema);
    const rows = await deps.db.unsafe<OrgPricingOverrideView[]>(
      `SELECT ${OVERRIDE_COLUMNS}
       FROM public.org_pricing_overrides
       WHERE ($1::uuid IS NULL OR organization_id = $1::uuid)
         AND ($2::uuid IS NULL OR model_id = $2::uuid)
         AND ($3::boolean IS NULL OR enabled = $3)
       ORDER BY created_at DESC, id ASC
       LIMIT $4`,
      [query.organization_id ?? null, query.model_id ?? null, query.enabled ?? null, query.limit],
    );
    return c.json({ items: rows });
  });

  app.post("/admin/v1/pricing/overrides", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createOrgPricingOverrideInputSchema);
    const id = fastUuidV7();
    const ip = getClientIp(c);

    let override: OrgPricingOverrideView;
    try {
      override = await deps.db.begin("isolation level read committed", async (tx) => {
        const [orgRow] = await tx<{ id: string }[]>`
          SELECT id FROM public.organizations WHERE id = ${input.organization_id}::uuid
        `;
        if (!orgRow) {
          throw new GatewayError(404, "organization_not_found", "Organization not found");
        }
        if (input.model_id) {
          const [modelRow] = await tx<{ id: string }[]>`
            SELECT id FROM public.models WHERE id = ${input.model_id}::uuid
          `;
          if (!modelRow) {
            throw new GatewayError(404, "model_not_found", "Model not found");
          }
        }
        if (input.override_kind === "EXACT_PRICE") {
          const ref = await loadReferencedRateCard(tx, input.price_version_id!);
          assertOverrideRateCardCompatible(ref, input.model_id ?? null, input.operation);
        }

        const [row] = await tx.unsafe<OrgPricingOverrideView[]>(
          `INSERT INTO public.org_pricing_overrides (
             id, organization_id, model_id, operation, override_kind,
             price_version_id, multiplier_numerator, multiplier_denominator, enabled
           )
           VALUES (
             $1::uuid, $2::uuid, $3::uuid, $4, $5,
             $6::uuid, $7::numeric, $8::numeric, $9
           )
           RETURNING ${OVERRIDE_COLUMNS}`,
          [
            id,
            input.organization_id,
            input.model_id ?? null,
            input.operation,
            input.override_kind,
            input.price_version_id ?? null,
            input.multiplier_numerator ?? null,
            input.multiplier_denominator ?? null,
            input.enabled,
          ],
        );

        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "pricing.override.create",
          targetType: "org_pricing_override",
          targetId: id,
          payload: {
            organization_id: input.organization_id,
            model_id: input.model_id ?? null,
            operation: input.operation,
            override_kind: input.override_kind,
          },
          ip,
        });
        return row!;
      });
    } catch (error) {
      if (extractPgCode(error) === "23505") {
        throw new GatewayError(
          409,
          "pricing_override_conflict",
          "An active pricing override already exists for this organization, model, and operation",
        );
      }
      throw error;
    }

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ override }, 201);
  });

  app.patch("/admin/v1/pricing/overrides/:overrideId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const overrideId = requireUuid(c.req.param("overrideId"), "overrideId");
    const input = await parseJsonBody(c, updateOrgPricingOverrideInputSchema);
    if (Object.keys(input).length === 0) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }
    const ip = getClientIp(c);

    let override: OrgPricingOverrideView;
    try {
      override = await deps.db.begin("isolation level read committed", async (tx) => {
        const [existing] = await tx.unsafe<OrgPricingOverrideView[]>(
          `SELECT ${OVERRIDE_COLUMNS} FROM public.org_pricing_overrides WHERE id = $1::uuid FOR UPDATE`,
          [overrideId],
        );
        if (!existing) {
          throw new GatewayError(
            404,
            "pricing_override_not_found",
            "Organization pricing override not found",
          );
        }
        const nextPriceVersionId =
          input.price_version_id !== undefined ? input.price_version_id : existing.price_version_id;
        const nextMultNum =
          input.multiplier_numerator !== undefined
            ? input.multiplier_numerator
            : existing.multiplier_numerator;
        const nextMultDen =
          input.multiplier_denominator !== undefined
            ? input.multiplier_denominator
            : existing.multiplier_denominator;
        const nextEnabled = input.enabled ?? existing.enabled;

        if (existing.override_kind === "EXACT_PRICE") {
          if (!nextPriceVersionId || nextMultNum !== null || nextMultDen !== null) {
            throw new GatewayError(
              400,
              "validation_error",
              "EXACT_PRICE override requires price_version_id and cannot set multiplier fields",
            );
          }
          const ref = await loadReferencedRateCard(tx, nextPriceVersionId);
          assertOverrideRateCardCompatible(ref, existing.model_id, existing.operation);
        } else if (!nextMultNum || !nextMultDen || nextPriceVersionId !== null) {
          throw new GatewayError(
            400,
            "validation_error",
            "MULTIPLIER override requires multiplier_numerator/denominator and cannot set price_version_id",
          );
        }

        const update = createSqlUpdateBuilder();
        if (input.price_version_id !== undefined) {
          update.set("price_version_id", nextPriceVersionId, "::uuid");
        }
        if (input.multiplier_numerator !== undefined) {
          update.set("multiplier_numerator", nextMultNum, "::numeric");
        }
        if (input.multiplier_denominator !== undefined) {
          update.set("multiplier_denominator", nextMultDen, "::numeric");
        }
        if (input.enabled !== undefined) update.set("enabled", nextEnabled);
        update.setRaw("updated_at = now()");
        const idParam = update.addParam(overrideId);
        const [updated] = await tx.unsafe<OrgPricingOverrideView[]>(
          `UPDATE public.org_pricing_overrides
           SET ${update.toSetClause()}
           WHERE id = ${idParam}::uuid
           RETURNING ${OVERRIDE_COLUMNS}`,
          update.params,
        );

        await writeAuditLog(tx, {
          actorUserId: auth.user.id,
          action: "pricing.override.update",
          targetType: "org_pricing_override",
          targetId: overrideId,
          payload: { updated_fields: Object.keys(input) },
          ip,
        });
        return updated!;
      });
    } catch (error) {
      if (extractPgCode(error) === "23505") {
        throw new GatewayError(
          409,
          "pricing_override_conflict",
          "An active pricing override already exists for this organization, model, and operation",
        );
      }
      throw error;
    }

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ override });
  });

  app.delete("/admin/v1/pricing/overrides/:overrideId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const overrideId = requireUuid(c.req.param("overrideId"), "overrideId");
    const ip = getClientIp(c);

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string; organization_id: string }[]>`
        DELETE FROM public.org_pricing_overrides
        WHERE id = ${overrideId}::uuid
        RETURNING id, organization_id
      `;
      if (!deleted) {
        throw new GatewayError(
          404,
          "pricing_override_not_found",
          "Organization pricing override not found",
        );
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "pricing.override.delete",
        targetType: "org_pricing_override",
        targetId: overrideId,
        payload: { organization_id: deleted.organization_id },
        ip,
      });
    });

    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });
}
