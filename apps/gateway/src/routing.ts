import type { Operation } from "@gateway/ai/values";
import type { CompiledRatingPlan, CurrencyDecimalsMap } from "@gateway/kernel";
import type { RoutingStrategy } from "./config.ts";
import {
  RoutingHealthTracker,
  type ChannelMetricsView,
  type KeyCooldownChangeEvent,
} from "./routing-health.ts";
import {
  effectiveChannelPriority,
  effectiveChannelWeight,
  getActiveRuntimeOverride,
  isRouteEligible,
  rankRouteOrder,
  rankSupplierCost,
  type DispatchCandidate,
  type ProviderRoutingPreferences,
} from "./routing-policy.ts";
import type {
  CatalogChannel,
  CatalogChannelKey,
  CatalogModel,
  CatalogModelRoute,
  GatewaySnapshot,
} from "./snapshot.ts";

export { type ChannelMetricsView, type KeyCooldownChangeEvent } from "./routing-health.ts";
export {
  effectiveChannelPriority,
  effectiveChannelWeight,
  getActiveRuntimeOverride,
  parseRoutingExtensions,
  resolveModelSuffix,
  stripRoutingExtensions,
  type DispatchCandidate,
  type ParsedRoutingRequest,
  type ProviderRoutingPreferences,
} from "./routing-policy.ts";

type RouteSelectionInput = {
  model: CatalogModel;
  routes: readonly CatalogModelRoute[];
  pricingPlan?: CompiledRatingPlan | undefined;
  currencyDecimals?: CurrencyDecimalsMap | undefined;
  operation?: Operation | undefined;
  strategy: RoutingStrategy;
  providerPrefs: ProviderRoutingPreferences | undefined;
  nowMs?: number | undefined;
};

export class GatewayRouter {
  private readonly health: RoutingHealthTracker;

  constructor(options?: {
    now?: (() => number) | undefined;
    onKeyCooldownChange?: ((event: KeyCooldownChangeEvent) => void) | undefined;
  }) {
    this.health = new RoutingHealthTracker(options);
  }

  syncSnapshotCooldowns(snapshot: GatewaySnapshot): void {
    this.health.syncSnapshotCooldowns(snapshot);
  }

  isKeyInCooldown(key: CatalogChannelKey, nowMs?: number): boolean {
    return this.health.isKeyInCooldown(key, nowMs);
  }

  getKeyCooldownUntilMs(keyId: string): number {
    return this.health.getKeyCooldownUntilMs(keyId);
  }

  recordKeyRateLimit(keyId: string, retryAfterMs?: number): number {
    return this.health.recordKeyRateLimit(keyId, retryAfterMs);
  }

  recordKeyFailure(keyId: string, kind: "5xx" | "auth" | "network", errorCode: string): number {
    return this.health.recordKeyFailure(keyId, kind, errorCode);
  }

  recordKeySuccess(keyId: string): void {
    this.health.recordKeySuccess(keyId);
  }

  recordChannelSuccess(channelId: string, ttftMs: number, outputTokens = 0, durationMs = 0): void {
    this.health.recordChannelSuccess(channelId, ttftMs, outputTokens, durationMs);
  }

  recordChannelFailure(channelId: string): void {
    this.health.recordChannelFailure(channelId);
  }

  getChannelMetrics(channelId: string): ChannelMetricsView {
    return this.health.getChannelMetrics(channelId);
  }

  hasHealthyKey(channel: CatalogChannel, nowMs?: number): boolean {
    return this.health.hasHealthyKey(channel, nowMs);
  }

  selectHealthyKeys(channel: CatalogChannel, nowMs?: number): CatalogChannelKey[] {
    return this.health.selectHealthyKeys(channel, nowMs);
  }

  selectCandidatesForModel(input: RouteSelectionInput): DispatchCandidate[] {
    const nowMs = input.nowMs ?? this.health.currentNowMs;
    const eligible = this.selectSortedRoutes(input, true, nowMs);
    const expanded: DispatchCandidate[] = [];
    for (const route of eligible) {
      const keys = this.health.selectHealthyKeys(route.channel, nowMs);
      for (const channelKey of keys) {
        expanded.push({ model: input.model, route, channelKey });
      }
    }
    return expanded;
  }

  selectNominalPrimaryCandidate(input: RouteSelectionInput): DispatchCandidate | null {
    const nowMs = input.nowMs ?? this.health.currentNowMs;
    const sorted = this.selectSortedRoutes(input, false, nowMs);
    const topRoute = sorted[0];
    if (!topRoute) return null;
    const topKey = topRoute.channel.keys.find((key) => key.enabled && key.weight > 0);
    if (!topKey) return null;
    return { model: input.model, route: topRoute, channelKey: topKey };
  }

  private selectSortedRoutes(
    input: RouteSelectionInput,
    useLiveHealth: boolean,
    nowMs: number,
  ): CatalogModelRoute[] {
    const { model, pricingPlan, currencyDecimals, strategy, providerPrefs } = input;
    const operation = input.operation ?? "chat";

    if (model.allowedOperations.length > 0 && !model.allowedOperations.includes(operation)) {
      return [];
    }

    const eligible = input.routes.filter(
      (route) =>
        isRouteEligible(route, operation, providerPrefs, nowMs) &&
        (useLiveHealth
          ? this.health.hasHealthyKey(route.channel, nowMs)
          : route.channel.keys.some((key) => key.enabled && key.weight > 0)),
    );

    if (eligible.length <= 1) return eligible;

    const orderTokens = providerPrefs?.order;
    return [...eligible].sort((a, b) => {
      if (orderTokens?.length) {
        const orderDiff = rankRouteOrder(a, orderTokens) - rankRouteOrder(b, orderTokens);
        if (orderDiff !== 0) return orderDiff;
      }
      if (strategy === "cost") {
        const costA = rankSupplierCost(a, model, operation, pricingPlan, currencyDecimals, nowMs);
        const costB = rankSupplierCost(b, model, operation, pricingPlan, currencyDecimals, nowMs);
        if (costA !== costB) return costA < costB ? -1 : 1;
      } else if (useLiveHealth && strategy === "latency") {
        const latA = this.health.getChannelMetrics(a.channelId).ewmaTtftMs;
        const latB = this.health.getChannelMetrics(b.channelId).ewmaTtftMs;
        if (latA !== latB) return latA - latB;
      } else if (useLiveHealth && strategy === "throughput") {
        const tpsA = this.health.getChannelMetrics(a.channelId).ewmaTps;
        const tpsB = this.health.getChannelMetrics(b.channelId).ewmaTps;
        if (tpsA !== tpsB) return tpsB - tpsA;
      }
      const prioA = getActiveRuntimeOverride(a.channel, nowMs)?.priorityOverride ?? a.priority;
      const prioB = getActiveRuntimeOverride(b.channel, nowMs)?.priorityOverride ?? b.priority;
      const prioDiff =
        prioB - prioA ||
        effectiveChannelPriority(b.channel, nowMs) - effectiveChannelPriority(a.channel, nowMs);
      if (prioDiff !== 0) return prioDiff;
      const weightA =
        a.weight *
        effectiveChannelWeight(a.channel, nowMs) *
        (useLiveHealth ? this.health.getChannelMetrics(a.channelId).successRate : 1);
      const weightB =
        b.weight *
        effectiveChannelWeight(b.channel, nowMs) *
        (useLiveHealth ? this.health.getChannelMetrics(b.channelId).successRate : 1);
      if (weightA !== weightB) return weightB - weightA;
      return a.id.localeCompare(b.id);
    });
  }
}
