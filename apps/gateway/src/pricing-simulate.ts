import {
  DomainError,
  evaluateMargin,
  evaluateSnapshotBreakdown,
  findActiveFx,
  parseIsoTimestampMs,
  quoteSnapshotReservation,
  resolvePricingSnapshotForCard,
  type CostBreakdown,
  type ExecutionMode,
  type MarginEvaluation,
  type MarginPolicy,
  type PricingContext,
  type PricingSnapshot,
  type SnapshotReservationMeasurement,
  type SnapshotReservationQuote,
} from "@gateway/kernel";
import type { AttrValue, Operation, Usage } from "@gateway/ai/values";
import { rateCardFromPriceVersion, type RouteRecord, type ConfigSnapshot } from "@gateway/ledger";
import {
  resolveCustomerPricingSnapshot,
  getCompiledRatingPlan,
  resolveEffectiveCustomerPrice,
} from "./pricing.ts";

function serializeBreakdown(b: CostBreakdown) {
  return {
    currency: b.currency,
    rate_card_id: b.rate_card_id,
    matched_cliff_tier_index: b.matched_cliff_tier_index,
    components: b.components,
    pre_modifier_numerator: b.pre_modifier_numerator,
    pre_modifier_denominator: b.pre_modifier_denominator,
    combined_multiplier: b.combined_multiplier,
    raw_atoms: b.raw_atoms.toString(),
    clamped_by: b.clamped_by,
    total_atoms: b.total_atoms.toString(),
  };
}

function serializeMargin(m: MarginEvaluation) {
  return {
    comparable: m.comparable,
    customer_currency: m.customer_currency,
    supplier_currency: m.supplier_currency,
    customer_atoms: m.customer_atoms.toString(),
    supplier_atoms: m.supplier_atoms.toString(),
    normalized_supplier_atoms:
      m.normalized_supplier_atoms !== null ? m.normalized_supplier_atoms.toString() : null,
    gross_margin_atoms: m.gross_margin_atoms !== null ? m.gross_margin_atoms.toString() : null,
    margin_bps: m.margin_bps !== null ? m.margin_bps.toString() : null,
    is_negative_margin: m.is_negative_margin,
    allowed: m.allowed,
    reason: m.reason,
  };
}

export function simulatePricing(
  snap: ConfigSnapshot,
  input: {
    model: string;
    operation: Operation;
    currency: string;
    route_id?: string | undefined;
    billing_account_id?: string | undefined;
    customer_group_id?: string | undefined;
    channel_id?: string | undefined;
    upstream_account_id?: string | undefined;
    rated_at?: string | undefined;
    execution_mode?: ExecutionMode | undefined;
    service_tier?: string | undefined;
    region?: string | undefined;
    attrs?: Record<string, AttrValue> | undefined;
    usage: Usage;
    input_characters?: string | undefined;
    output_bound?: number | undefined;
    estimated_input_tokens?: number | undefined;
    images?: number | undefined;
    margin_policy?:
      | {
          allow_negative_margin?: boolean | undefined;
          min_margin_bps?: number | undefined;
          max_loss_atoms?: string | undefined;
        }
      | undefined;
  },
  draftRoutes?: readonly RouteRecord[],
) {
  const billingAccountId = input.billing_account_id?.toLowerCase();
  const routeId = input.route_id?.toLowerCase();
  const channelId = input.channel_id?.toLowerCase();
  const billingAccount = billingAccountId ? snap.billingAccounts.get(billingAccountId) : undefined;
  const customerGroupId = input.customer_group_id ?? billingAccount?.customer_group_id;
  const ratedAt = input.rated_at ?? new Date().toISOString();
  const plan = getCompiledRatingPlan(snap);
  const context = {
    model: input.model,
    operation: input.operation,
    rated_at: ratedAt,
    execution_mode: input.execution_mode ?? "SYNC",
    ...(billingAccountId ? { billing_account_id: billingAccountId } : {}),
    ...(customerGroupId ? { customer_group_id: customerGroupId } : {}),
    ...(input.service_tier ? { service_tier: input.service_tier } : {}),
    ...(input.region ? { region: input.region } : {}),
    ...(input.attrs ? { attrs: input.attrs } : {}),
  } satisfies Omit<PricingContext, "side" | "currency">;

  const rateRoute = (route: RouteRecord) => {
    const baseCustomerPrice = snap.prices.get(route.billing_price_id);
    const baseSupplierPrice = snap.prices.get(route.cost_version_id);
    if (!baseCustomerPrice || !baseSupplierPrice) {
      throw new DomainError("tariff_unavailable", "Route price versions are missing from snapshot");
    }
    const upstreamAccountId =
      input.upstream_account_id?.toLowerCase() ?? snap.channels.get(route.channel_id)?.account_id;
    const routeContext = {
      ...context,
      channel_id: route.channel_id,
      ...(upstreamAccountId ? { upstream_account_id: upstreamAccountId } : {}),
    };
    const accountPrice = billingAccountId
      ? resolveEffectiveCustomerPrice(
          snap,
          billingAccountId,
          input.model,
          input.operation,
          baseCustomerPrice,
          input.currency,
        )
      : undefined;
    const { snapshot: customerSnapshot } = resolveCustomerPricingSnapshot(
      plan,
      baseCustomerPrice,
      {
        ...routeContext,
        side: "CUSTOMER",
        currency: input.currency,
      },
      accountPrice,
    );
    const supplierSnapshot = resolvePricingSnapshotForCard(
      plan,
      rateCardFromPriceVersion(baseSupplierPrice),
      { ...routeContext, side: "SUPPLIER", currency: baseSupplierPrice.currency },
    );
    return { route, customerSnapshot, supplierSnapshot };
  };

  const routes = (draftRoutes ?? snap.routesByModel.get(input.model) ?? []).filter(
    (route) =>
      route.enabled &&
      route.operations.includes(input.operation) &&
      (!channelId || route.channel_id === channelId) &&
      (!routeId || route.id === routeId),
  );
  const inTargetCurrency = (route: RouteRecord) =>
    snap.prices.get(route.billing_price_id)?.currency === input.currency;
  routes.sort((a, b) => Number(inTargetCurrency(b)) - Number(inTargetCurrency(a)));
  let ratedRoute: ReturnType<typeof rateRoute> | undefined;
  let firstUnavailable: DomainError | undefined;
  for (const route of routes) {
    try {
      ratedRoute = rateRoute(route);
      break;
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== "tariff_unavailable") throw error;
      firstUnavailable ??= error;
    }
  }
  if (!ratedRoute) {
    throw (
      firstUnavailable ??
      new DomainError(
        "tariff_unavailable",
        `No enabled route found for ${input.model}/${input.operation} in ${input.currency}`,
      )
    );
  }
  const { route, customerSnapshot, supplierSnapshot } = ratedRoute;

  const hasProviderUsage = Object.keys(input.usage).length > 0;
  const hasCharacterUsage =
    input.input_characters !== undefined || input.usage.characters !== undefined;
  const breakdown = (snapshot: PricingSnapshot) => {
    const hasUsage = snapshot.basis === "INPUT_CHARACTERS" ? hasCharacterUsage : hasProviderUsage;
    return hasUsage || snapshot.basis === "REQUEST_COMPLETION"
      ? evaluateSnapshotBreakdown(snapshot, input.usage, input.input_characters)
      : null;
  };
  const customerBreakdown = breakdown(customerSnapshot);
  const supplierBreakdown = breakdown(supplierSnapshot);

  let customerReservation: SnapshotReservationQuote | null = null;
  let supplierReservation: SnapshotReservationQuote | null = null;
  if (
    input.output_bound !== undefined ||
    input.estimated_input_tokens !== undefined ||
    input.images !== undefined ||
    input.input_characters !== undefined
  ) {
    const measurement: SnapshotReservationMeasurement = {
      ...(input.input_characters !== undefined ? { inputCharacters: input.input_characters } : {}),
      ...(input.estimated_input_tokens !== undefined
        ? { estimatedInputTokens: input.estimated_input_tokens }
        : {}),
      ...(input.images !== undefined ? { images: input.images } : {}),
    };
    const outBound = input.output_bound ?? 0;
    customerReservation = quoteSnapshotReservation(customerSnapshot, measurement, outBound);
    supplierReservation = quoteSnapshotReservation(supplierSnapshot, measurement, outBound);
  }

  let margin: ReturnType<typeof serializeMargin> | null = null;
  if (customerBreakdown && supplierBreakdown) {
    const marginPolicy: MarginPolicy | undefined = input.margin_policy
      ? {
          ...(input.margin_policy.allow_negative_margin !== undefined
            ? { allow_negative_margin: input.margin_policy.allow_negative_margin }
            : {}),
          ...(input.margin_policy.min_margin_bps !== undefined
            ? { min_margin_bps: BigInt(input.margin_policy.min_margin_bps) }
            : {}),
          ...(input.margin_policy.max_loss_atoms !== undefined
            ? { max_loss_atoms: BigInt(input.margin_policy.max_loss_atoms) }
            : {}),
        }
      : undefined;
    const fxToCustomer = findActiveFx(
      plan,
      supplierBreakdown.currency,
      customerBreakdown.currency,
      parseIsoTimestampMs(ratedAt),
    )?.raw.rate;
    margin = serializeMargin(
      evaluateMargin({
        customerAtoms: customerBreakdown.total_atoms,
        customerCurrency: customerBreakdown.currency,
        supplierAtoms: supplierBreakdown.total_atoms,
        supplierCurrency: supplierBreakdown.currency,
        ...(fxToCustomer ? { supplierToCustomerFx: fxToCustomer } : {}),
        ...(marginPolicy ? { policy: marginPolicy } : {}),
      }),
    );
  }

  return {
    route_id: route.id,
    rated_at: ratedAt,
    customer_snapshot: customerSnapshot,
    supplier_snapshot: supplierSnapshot,
    ...(customerBreakdown ? { customer_breakdown: serializeBreakdown(customerBreakdown) } : {}),
    ...(supplierBreakdown ? { supplier_breakdown: serializeBreakdown(supplierBreakdown) } : {}),
    ...(customerReservation ? { customer_reservation: customerReservation } : {}),
    ...(supplierReservation ? { supplier_reservation: supplierReservation } : {}),
    ...(margin ? { margin } : {}),
  };
}
