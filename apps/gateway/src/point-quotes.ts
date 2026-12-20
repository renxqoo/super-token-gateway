import type { Operation } from "@gateway/ai/values";
import {
  canonical,
  DomainError,
  formatRational,
  multiplyRational,
  parseDerivedPositiveRational,
  parseRational,
  SERVICE_POINTS,
  type PointQuote,
  type Pricing,
  type PricingSnapshot,
} from "@gateway/kernel";
import type { ConfigSnapshot } from "@gateway/ledger";
import { routableModelEndpoints } from "./model-endpoints.ts";
import {
  getCompiledRatingPlan,
  resolveCustomerPricingSnapshot,
  resolveEffectiveCustomerPrice,
} from "./pricing.ts";
import type { SnapshotManager } from "./snapshot.ts";

function effectiveQuote(price: PricingSnapshot): PointQuote | null {
  const card = price.effective_card;
  if (
    card.progressive ||
    card.quantizers ||
    card.reasoning_rate ||
    card.min_charge_atoms !== undefined ||
    card.max_charge_atoms !== undefined
  )
    return null;
  const multiplier = parseDerivedPositiveRational(price.combined_multiplier);
  const scale = (rates: Pricing["rates"]) =>
    Object.fromEntries(
      Object.entries(rates).map(([dimension, rate]) => [
        dimension,
        formatRational(multiplyRational(parseRational(rate), multiplier)),
      ]),
    );
  if (!card.cliff) return { rates: scale(card.rates) };
  const { driver, tiers } = card.cliff;
  if (
    tiers.some((tier) => tier.reasoning_rate) ||
    !driver.every((dimension) =>
      [
        "input_tokens",
        "cached_input_tokens",
        "cache_write_tokens",
        "cache_write_5m_tokens",
        "cache_write_1h_tokens",
      ].includes(dimension),
    )
  )
    return null;
  return {
    rates: {},
    tiered_rates: {
      kind: "context",
      driver,
      tiers: tiers.map(({ min_driver, rates }) => ({
        min_driver,
        rates: scale({ ...card.rates, ...rates }),
      })),
    },
  };
}

function imageQuote(resolve: (size: string) => PricingSnapshot): PointQuote | null {
  const tiers = [];
  for (const size of ["1K", "2K", "4K"] as const) {
    const quote = effectiveQuote(resolve(size));
    if (!quote || quote.tiered_rates) return null;
    tiers.push({ size, rates: quote.rates });
  }
  const first = tiers[0]!.rates;
  if (tiers.every((tier) => canonical(tier.rates) === canonical(first))) return { rates: first };
  return { rates: {}, tiered_rates: { kind: "image_size", tiers } };
}

export function pointQuotes(
  snap: ConfigSnapshot,
  snapshot: SnapshotManager,
  models: readonly string[],
  accountId: string | undefined,
) {
  const account = accountId ? snap.billingAccounts.get(accountId) : undefined;
  if (accountId && (!account?.enabled || account.currency !== SERVICE_POINTS)) {
    throw new DomainError("not_found", "Active points account not found");
  }
  const plan = getCompiledRatingPlan(snap);
  const ratedAt = new Date().toISOString();
  const quotes: (PointQuote & { model: string; operation: Operation })[] = [];
  for (const name of new Set(models)) {
    const model = snap.models.get(name);
    if (!model) continue;
    const endpoints = routableModelEndpoints(snap, snapshot, model);
    for (const operation of model.operations) {
      let standard: PointQuote | null = null;
      let uniform = true;
      for (const { route, channel, billingPrice } of endpoints) {
        if (!route.operations.includes(operation)) continue;
        const effectivePrice = account
          ? resolveEffectiveCustomerPrice(
              snap,
              account.id,
              name,
              operation,
              billingPrice,
              SERVICE_POINTS,
            )
          : undefined;
        try {
          const resolve = (size?: string) =>
            resolveCustomerPricingSnapshot(
              plan,
              billingPrice,
              {
                model: name,
                operation,
                execution_mode: "SYNC",
                side: "CUSTOMER",
                currency: SERVICE_POINTS,
                rated_at: ratedAt,
                channel_id: channel.id,
                ...(size ? { attrs: { size } } : {}),
                upstream_account_id: channel.account_id,
                ...(account ? { billing_account_id: account.id } : {}),
                ...(account?.customer_group_id
                  ? { customer_group_id: account.customer_group_id }
                  : {}),
              },
              effectivePrice,
              { requireUniformRates: size ? "per_image_size" : true },
            ).snapshot;
          const quote =
            operation === "images" || operation === "image_edits"
              ? imageQuote(resolve)
              : effectiveQuote(resolve());
          if (!quote || (standard && canonical(standard) !== canonical(quote))) {
            uniform = false;
            break;
          }
          standard = quote;
        } catch (error) {
          if (!(error instanceof DomainError) || error.code !== "tariff_unavailable") {
            uniform = false;
            break;
          }
        }
      }
      if (uniform && standard) quotes.push({ model: name, operation, ...standard });
    }
  }
  return quotes;
}
