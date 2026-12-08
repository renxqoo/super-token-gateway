import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import {
  anchorFitsLargestOrder,
  selectActiveAnchor,
  type PointAnchor,
} from "./point-billing-policy.ts";
import type { ConsoleDeps } from "./routes/shared.ts";

export type NewPointAnchor = {
  id: string;
  base_currency: string;
  points_numerator: string;
  points_denominator: string;
  effective_from?: string | undefined;
};

function toPointAnchor(item: Record<string, unknown>): PointAnchor {
  return {
    id: String(item.id),
    ...(typeof item.cancelled_at === "string" ? { cancelled_at: item.cancelled_at } : {}),
    base_currency: String(item.base_currency),
    rate_numerator: String(item.rate_numerator),
    rate_denominator: String(item.rate_denominator),
    effective_from: String(item.effective_from),
    effective_to: typeof item.effective_to === "string" ? item.effective_to : null,
  };
}

export async function listPointAnchors(
  deps: ConsoleDeps,
  includeCancelled = false,
): Promise<PointAnchor[]> {
  const { items } = await deps.gateway.ext.listFxRates({
    quote_currency: SERVICE_POINTS,
    ...(includeCancelled ? { include_cancelled: "true" } : {}),
  });
  return items.map(toPointAnchor);
}

export async function currentPointAnchors(deps: ConsoleDeps, nowMs = Date.now()) {
  const anchors = await listPointAnchors(deps);
  return (currency: string) => selectActiveAnchor(anchors, currency, nowMs);
}

export async function createPointAnchor(deps: ConsoleDeps, input: NewPointAnchor, actor: AuthUser) {
  const existing = (await listPointAnchors(deps, true)).find((anchor) => anchor.id === input.id);
  if (!existing) {
    const [currency] = await deps.db<{ minor_digits: number }[]>`
    SELECT minor_digits FROM public.currencies WHERE code = ${input.base_currency}
  `;
    if (!currency) throw new GatewayError(404, "currency_not_found", "Currency does not exist");
    if (
      !anchorFitsLargestOrder(currency.minor_digits, {
        rate_numerator: input.points_numerator,
        rate_denominator: input.points_denominator,
      })
    ) {
      throw new GatewayError(
        400,
        "validation_error",
        "Points for the largest order must stay below 10^20",
      );
    }
    const now = Date.now();
    if (input.effective_from !== undefined && Date.parse(input.effective_from) < now) {
      throw new GatewayError(400, "validation_error", "effective_from must not be in the past");
    }
  }
  const created = await deps.gateway.ext.upsertFxRate({
    id: input.id,
    base_currency: input.base_currency,
    quote_currency: SERVICE_POINTS,
    rate_numerator: input.points_numerator,
    rate_denominator: input.points_denominator,
    ...(input.effective_from ? { effective_from: input.effective_from } : {}),
  });
  if (!created.replayed)
    await recordAuditLog(deps.orm, {
      actor,
      action: "points.anchor.create",
      targetType: "fx_rate",
      targetId: input.id,
      metadata: { ...input, effective_from: created.effective_from },
    });
  return { anchor: toPointAnchor(created), created: !created.replayed };
}
