import {
  createPricingModifierInputSchema,
  GatewayError,
  pricingModifiersQuerySchema,
  updatePricingModifierInputSchema,
  type PricingModifierMatchContract,
  type PricingModifierView,
  type TimeWindowContract,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import {
  validatePriceModifier,
  type ModifierMatch,
  type PriceModifier,
  type TimeWindow,
} from "@gateway/kernel";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import { assertCurrencyExists, loadAndClaimDedicatedRateCardInTx } from "./admin-pricing-rules.ts";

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

export function registerAdminPricingModifierRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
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
      const validateModifierCandidate = (rateCard?: PriceModifier["rate_card"]) => {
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
      };
      if (input.kind === "EXACT_RATE_CARD") {
        await loadAndClaimDedicatedRateCardInTx(tx, input.rate_card_price_version_id!, (ref) => {
          validateModifierCandidate(ref.card);
        });
      } else {
        validateModifierCandidate();
      }

      const [row] = await tx.unsafe<RawModifierRow[]>(
        `INSERT INTO public.pricing_modifiers (
           id, name, layer, kind, stacking, priority, enabled,
           effective_from, effective_to, time_windows, match,
           multiplier_numerator, multiplier_denominator, rate_card_price_version_id
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5, $6, $7,
           $8::timestamptz, $9::timestamptz, $10::jsonb, $11::jsonb,
           $12::numeric, $13::numeric, $14::uuid
         )
         RETURNING ${MODIFIER_COLUMNS}`,
        [
          id,
          input.name,
          input.layer,
          input.kind,
          input.stacking,
          input.priority,
          input.enabled,
          input.effective_from ?? null,
          input.effective_to ?? null,
          input.time_windows,
          input.match,
          input.multiplier_numerator ?? null,
          input.multiplier_denominator ?? null,
          input.rate_card_price_version_id ?? null,
        ],
      );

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

      const validatePatchCandidate = (rateCard?: PriceModifier["rate_card"]) => {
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
      };
      if (existing.kind === "EXACT_RATE_CARD" && nextRateCardId) {
        await loadAndClaimDedicatedRateCardInTx(tx, nextRateCardId, (ref) => {
          validatePatchCandidate(ref.card);
        });
      } else {
        validatePatchCandidate();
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
        update.set("time_windows", nextTimeWindows, "::jsonb");
      }
      if (input.match !== undefined) {
        update.set("match", nextMatch, "::jsonb");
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
}
