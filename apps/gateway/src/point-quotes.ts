import type { Operation } from "@gateway/ai/values";
import {
  canonical,
  DomainError,
  formatRational,
  multiplyRational,
  parseDerivedPositiveRational,
  parseRational,
  SERVICE_POINTS,
  type Pricing,
} from "@gateway/kernel";
import type { ConfigSnapshot } from "@gateway/ledger";
import { routableModelEndpoints } from "./model-endpoints.ts";
import {
  getCompiledRatingPlan,
  resolveCustomerPricingSnapshot,
  resolveEffectiveCustomerPrice,
} from "./pricing.ts";
import type { SnapshotManager } from "./snapshot.ts";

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
  const quotes: { model: string; operation: Operation; rates: Pricing["rates"] }[] = [];
  for (const name of new Set(models)) {
    const model = snap.models.get(name);
    if (!model) continue;
    const endpoints = routableModelEndpoints(snap, snapshot, model);
    for (const operation of model.operations) {
      let standard: Pricing["rates"] | null = null;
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
          const { snapshot: price } = resolveCustomerPricingSnapshot(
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
              upstream_account_id: channel.account_id,
              ...(account ? { billing_account_id: account.id } : {}),
              ...(account?.customer_group_id
                ? { customer_group_id: account.customer_group_id }
                : {}),
            },
            effectivePrice,
            { requireUniformRates: true },
          );
          const card = price.effective_card;
          if (
            card.cliff ||
            card.progressive ||
            card.quantizers ||
            card.reasoning_rate ||
            card.min_charge_atoms !== undefined ||
            card.max_charge_atoms !== undefined
          ) {
            uniform = false;
            break;
          }
          const multiplier = parseDerivedPositiveRational(price.combined_multiplier);
          const rates = Object.fromEntries(
            Object.entries(card.rates).map(([dimension, rate]) => [
              dimension,
              formatRational(multiplyRational(parseRational(rate), multiplier)),
            ]),
          ) as Pricing["rates"];
          if (standard && canonical(standard) !== canonical(rates)) {
            uniform = false;
            break;
          }
          standard = rates;
        } catch (error) {
          if (!(error instanceof DomainError) || error.code !== "tariff_unavailable") {
            uniform = false;
            break;
          }
        }
      }
      if (uniform && standard) quotes.push({ model: name, operation, rates: standard });
    }
  }
  return quotes;
}
