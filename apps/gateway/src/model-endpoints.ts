import type {
  ApiKeyRecord,
  BillingAccountRecord,
  ChannelRecord,
  ConfigSnapshot,
  ModelRecord,
  PriceVersionRecord,
  RouteRecord,
} from "@gateway/ledger";
import type { Operation } from "@gateway/ai/values";
import { canRouteMatchCurrency } from "./pricing.ts";
import type { SnapshotManager } from "./snapshot.ts";

export function routableModelEndpoints(
  snap: ConfigSnapshot,
  snapshot: Pick<SnapshotManager, "pluginSignal">,
  model: ModelRecord,
  scope?: {
    key: Pick<ApiKeyRecord, "models" | "operations">;
    billingAccount: Pick<BillingAccountRecord, "id" | "currency" | "customer_group_id">;
    operation?: Operation;
  },
) {
  if (!model.enabled) return [];
  if (scope?.key.models.length && !scope.key.models.includes(model.name)) return [];
  const endpoints: {
    route: RouteRecord;
    channel: ChannelRecord;
    billingPrice: PriceVersionRecord;
  }[] = [];
  for (const route of snap.routesByModel.get(model.name) ?? []) {
    if (!route.enabled) continue;
    const channel = snap.channels.get(route.channel_id);
    if (channel?.state !== "ACTIVE" || snap.accounts.get(channel.account_id)?.state !== "ACTIVE")
      continue;
    if (snap.revokedPlugins.size > 0 && snapshot.pluginSignal(route, channel).aborted) continue;
    const billingPrice = snap.prices.get(route.billing_price_id);
    if (!billingPrice || !snap.prices.has(route.cost_version_id)) continue;
    const available = route.operations.some(
      (operation) =>
        model.operations.includes(operation) &&
        (scope?.operation === undefined || scope.operation === operation) &&
        (!scope ||
          ((!scope.key.operations.length || scope.key.operations.includes(operation)) &&
            canRouteMatchCurrency(
              snap,
              billingPrice,
              scope.billingAccount,
              model.name,
              operation,
              channel,
            ))),
    );
    if (available) endpoints.push({ route, channel, billingPrice });
  }
  return endpoints.sort((a, b) => b.route.priority - a.route.priority);
}
