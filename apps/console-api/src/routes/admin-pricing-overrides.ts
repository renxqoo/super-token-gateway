import {
  createOrgPricingOverrideInputSchema,
  GatewayError,
  orgPricingOverridesQuerySchema,
  updateOrgPricingOverrideInputSchema,
  type OrgPricingOverrideView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  extractPgCode,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware } from "../security.ts";
import {
  loadAndClaimDedicatedRateCardInTx,
  type ReferencedRateCard,
} from "./admin-pricing-rules.ts";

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

export function registerAdminPricingOverrideRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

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
          await loadAndClaimDedicatedRateCardInTx(tx, input.price_version_id!, (ref) => {
            assertOverrideRateCardCompatible(ref, input.model_id ?? null, input.operation);
          });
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
          await loadAndClaimDedicatedRateCardInTx(tx, nextPriceVersionId, (ref) => {
            assertOverrideRateCardCompatible(ref, existing.model_id, existing.operation);
          });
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
