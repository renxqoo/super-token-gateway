import { GatewayError } from "@gateway/contracts";
import type { RateCard } from "@gateway/kernel";
import type { SQL } from "bun";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  hydrateRateCardFromRow,
  type PriceVersionDbRow,
  type PricingModelRef,
} from "../pricing-compiler.ts";
import { registerAdminPricingModifierRoutes } from "./admin-pricing-modifiers.ts";
import { registerAdminPricingOverrideRoutes } from "./admin-pricing-overrides.ts";

export type ReferencedRateCard = {
  readonly card: RateCard;
  readonly modelId: string | null;
  readonly operation: string;
};

export async function assertCurrencyExists(sql: SQL, code: string): Promise<void> {
  const [row] = await sql<{ code: string }[]>`
    SELECT code FROM public.currencies WHERE code = ${code}
  `;
  if (!row) {
    throw new GatewayError(404, "currency_not_found", `Currency not found: ${code}`);
  }
}

export async function loadAndClaimDedicatedRateCardInTx(
  tx: SQL,
  priceVersionId: string,
  validateBeforeClaim?: (ref: ReferencedRateCard) => void,
): Promise<ReferencedRateCard> {
  const [pvRow] = await tx<
    (PriceVersionDbRow & {
      is_dedicated?: boolean | undefined;
      cancelled_at: string | null;
      is_expired: boolean;
    })[]
  >`
    SELECT id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, source_digest, is_dedicated,
      cancelled_at::text,
      (effective_to IS NOT NULL AND effective_to <= now()) AS is_expired
    FROM public.price_versions
    WHERE id = ${priceVersionId}::uuid
    FOR UPDATE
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
    const [m] = await tx<
      { id: string; public_id: string; context_window: number; max_output_tokens: number }[]
    >`
      SELECT id, public_id, context_window, max_output_tokens
      FROM public.models
      WHERE id = ${pvRow.model_id}::uuid
      FOR UPDATE
    `;
    if (m) {
      modelsById.set(m.id, {
        id: m.id,
        publicId: m.public_id,
        contextWindow: m.context_window,
        maxOutputTokens: m.max_output_tokens,
      });
    }
  } else {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('pv:' || ${pvRow.operation} || ':' || ${pvRow.side} || ':' || ${pvRow.currency}, 0))`;
  }

  const card = hydrateRateCardFromRow(pvRow, modelsById);
  if (!card) {
    throw new GatewayError(404, "model_not_found", "Referenced price version model not found");
  }
  const ref: ReferencedRateCard = { card, modelId: pvRow.model_id, operation: pvRow.operation };
  validateBeforeClaim?.(ref);

  if (pvRow.is_dedicated !== true) {
    const [otherActiveStandard] = await tx<{ id: string }[]>`
      SELECT id
      FROM public.price_versions
      WHERE cancelled_at IS NULL
        AND is_dedicated = false
        AND effective_from <= now()
        AND (effective_to IS NULL OR effective_to > now())
        AND id <> ${pvRow.id}::uuid
        AND ((model_id IS NULL AND ${pvRow.model_id}::uuid IS NULL) OR model_id = ${pvRow.model_id}::uuid)
        AND operation = ${pvRow.operation}
        AND side = ${pvRow.side}
        AND currency = ${pvRow.currency}
      LIMIT 1
    `;
    if (!otherActiveStandard) {
      throw new GatewayError(
        409,
        "validation_error",
        "Cannot attach an override or modifier to the sole active standard price version; create a dedicated price version with is_dedicated=true instead",
      );
    }
    await tx`
      UPDATE public.price_versions
      SET is_dedicated = true
      WHERE id = ${pvRow.id}::uuid
    `;
  }

  return ref;
}

export function registerAdminPricingRuleRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  registerAdminPricingModifierRoutes(app, deps);
  registerAdminPricingOverrideRoutes(app, deps);
}
