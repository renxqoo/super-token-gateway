import { GatewayError } from "@gateway/contracts";
import {
  estimateRequestTokens,
  estimatedTotalInputTokens,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { isConversationalOperation } from "@gateway/ai/values";
import { weightedHrwRank } from "@gateway/kernel";
import type { ChannelRuntimeOverride } from "@gateway/runtime";
import { canRouteMatchCurrency } from "../pricing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import { resolveRouteUpstreamProtocol } from "./provider-binding.ts";
import type { InferenceRequest } from "./types.ts";
import { adaptiveOrdering } from "./adaptive-routing.ts";
import { applyRoutingExtensions, filterCandidatesByPreferences } from "./routing-extensions.ts";
import type { InferenceAccounting } from "./accounting.ts";

export function channelTpmLimit(
  channel: Pick<HydratedCandidate["channel"], "routing_policy">,
): number | undefined {
  const raw = channel.routing_policy?.tpm_limit;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : undefined;
}

export function estimateChannelTokens(
  request: InferenceRequest,
  outputBound: number,
  prepared?: UpstreamRequestPlan | null,
): number {
  const measured = prepared?.inputTokenEstimate;
  const inputTokens = measured
    ? estimatedTotalInputTokens(measured)
    : isConversationalOperation(request.operation)
      ? estimateRequestTokens(request.operation, request.clientBody)
      : Math.ceil((request.initialChars ?? 200) / 4);
  return Math.min(
    Number.MAX_SAFE_INTEGER,
    Math.max(1, inputTokens + Number(prepared?.outputLimit ?? outputBound)),
  );
}

function channelLoadPressure(
  request: InferenceRequest,
  channel: Pick<HydratedCandidate["channel"], "id" | "rpm" | "concurrency" | "routing_policy">,
): number {
  const tpm = channelTpmLimit(channel);
  const estimatedTokens =
    tpm === undefined ? 0 : estimateChannelTokens(request, request.outputBound);
  return (
    request.deps.cluster?.getChannelLoad(
      `channel:${channel.id}`,
      {
        rpm: channel.rpm,
        tpm,
        concurrency: channel.concurrency,
      },
      estimatedTokens,
    ).pressure ?? 0
  );
}

function buildRuntimeOverridesMap(
  snap: InferenceRequest["snap"],
): ReadonlyMap<string, ChannelRuntimeOverride> | undefined {
  const raw = snap.channelRuntimeOverrides;
  if (!raw || raw.size === 0) return undefined;
  const map = new Map<string, ChannelRuntimeOverride>();
  for (const [channelId, rec] of raw) {
    map.set(channelId, {
      mode: rec.mode,
      weight_factor: rec.weight_factor,
      expires_at: rec.expires_at,
      reason: rec.reason,
    });
  }
  return map;
}

function isChannelDrained(
  overrides: ReadonlyMap<string, ChannelRuntimeOverride> | undefined,
  channelId: string,
  nowEpochMs: number,
): boolean {
  const ov = overrides?.get(channelId);
  if (!ov || ov.mode !== "DRAINED") return false;
  if (!ov.expires_at) return true;
  const exp = Date.parse(ov.expires_at);
  return Number.isFinite(exp) && exp > nowEpochMs;
}

function shouldBreakStickyPin(
  request: InferenceRequest,
  stickyChannelId: string,
  hydrated: readonly HydratedCandidate[],
  overrides: ReadonlyMap<string, ChannelRuntimeOverride> | undefined,
  nowEpochMs: number,
): boolean {
  const { deps, state, stickyAffinity } = request;
  const stickyCand = hydrated.find((c) => c.channel_id === stickyChannelId);
  if (
    !stickyCand ||
    !stickyCand.enabled ||
    !stickyCand.channel_enabled ||
    !stickyCand.account_active
  )
    return true;
  if (isChannelDrained(overrides, stickyChannelId, nowEpochMs)) return true;
  if (!deps.router.peekAvailable(stickyChannelId)) return true;

  const peers = hydrated.filter(
    (c) =>
      c.channel_id !== stickyChannelId &&
      c.priority >= stickyCand.priority &&
      c.enabled &&
      c.channel_enabled &&
      c.account_active &&
      !isChannelDrained(overrides, c.channel_id, nowEpochMs) &&
      deps.router.peekAvailable(c.channel_id),
  );
  if (peers.length === 0) return false;

  if (channelLoadPressure(request, stickyCand.channel) >= 1) {
    if (peers.some((peer) => channelLoadPressure(request, peer.channel) < 1)) return true;
  }

  if (stickyAffinity && !stickyAffinity.explicit && !stickyAffinity.hasExplicitCacheControl) {
    const util = deps.cluster.getLocalConcurrencyUtilization(
      `channel:${stickyChannelId}`,
      stickyCand.channel.concurrency,
    );
    if (util > 0.8) return true;
  }

  const stickyRate = state.adaptiveRouting.channelCompleteRate60s(stickyChannelId);
  if (stickyRate && stickyRate.attempts >= 12 && stickyRate.rate < 0.85) {
    for (const peer of peers) {
      const peerRate = state.adaptiveRouting.channelCompleteRate60s(peer.channel_id);
      if (peerRate && peerRate.attempts >= 12 && peerRate.rate - stickyRate.rate >= 0.1) {
        return true;
      }
    }
  }

  const stickyP90 = deps.healthCollector?.getP90TtftMs(stickyChannelId, nowEpochMs);
  if (stickyP90 !== undefined && stickyP90 > 3_000) {
    for (const peer of peers) {
      const peerP90 = deps.healthCollector?.getP90TtftMs(peer.channel_id, nowEpochMs);
      if (
        peerP90 !== undefined &&
        peerP90 > 0 &&
        stickyP90 - peerP90 > 3_000 &&
        stickyP90 / peerP90 > 2.5
      ) {
        return true;
      }
    }
  }

  return false;
}

function catalogCandidates(request: InferenceRequest): HydratedCandidate[] {
  const { state, snap, model, operation, isStream } = request;
  return state.getHydratedCandidates(snap, model.name, operation, isStream, () => {
    const rawRoutes = snap.routesByModel.get(model.name) ?? [];
    const list: HydratedCandidate[] = [];
    for (const r of rawRoutes) {
      const channel = snap.channels.get(r.channel_id);
      if (!channel) continue;
      const account = snap.accounts.get(channel.account_id);
      if (!account) continue;
      const billingPrice = snap.prices.get(r.billing_price_id);
      const costPrice = snap.prices.get(r.cost_version_id);
      if (!billingPrice || !costPrice) continue;
      const candidateUpstreamProto = resolveRouteUpstreamProtocol(
        snap,
        channel,
        r,
        operation,
        isStream,
      );
      list.push({
        id: r.id,
        channel_id: channel.id,
        account_id: account.id,
        priority: r.priority,
        weight: r.weight,
        operations: r.operations,
        enabled: r.enabled,
        channel_enabled: channel.state === "ACTIVE",
        account_active: account.state === "ACTIVE",
        same_protocol: candidateUpstreamProto !== null && candidateUpstreamProto === operation,
        route: r,
        channel,
        account,
        billingPrice,
        costPrice,
      });
    }
    return list;
  });
}

function activeForOperation(
  candidate: HydratedCandidate,
  operation: InferenceRequest["operation"],
) {
  return candidate.enabled && candidate.channel_enabled && candidate.operations.includes(operation);
}

function matchesBillingCurrency(request: InferenceRequest, candidate: HydratedCandidate) {
  return canRouteMatchCurrency(
    request.snap,
    candidate.billingPrice,
    request.billingAccount,
    request.model.name,
    request.operation,
    candidate.channel,
  );
}

function revokedPluginSignal(request: InferenceRequest, candidate: HydratedCandidate) {
  if (request.snap.revokedPlugins.size === 0) return undefined;
  const signal = request.deps.snapshot.pluginSignal(candidate.route, candidate.channel);
  return signal.aborted ? signal : undefined;
}

export function eligibleIngressCandidates(request: InferenceRequest): HydratedCandidate[] {
  const eligible = catalogCandidates(request).filter(
    (candidate) =>
      activeForOperation(candidate, request.operation) &&
      candidate.account_active &&
      matchesBillingCurrency(request, candidate) &&
      !revokedPluginSignal(request, candidate),
  );
  return filterCandidatesByPreferences(eligible, request.providerPrefs);
}

export function selectInferenceRoutes(
  request: InferenceRequest,
  accounting?: Pick<InferenceAccounting, "estimateCustomerAtoms">,
) {
  const { deps, state, snap, model, operation, billingAccount } = request;
  if (deps.routeQuarantine && !deps.routeQuarantine.isFresh())
    throw new GatewayError(503, "configuration_stale", "Gateway configuration is stale");
  let acquiredProbes: Map<string, symbol> | undefined;
  const baseHydrated = catalogCandidates(request);
  const hydrated: HydratedCandidate[] = [];
  let quarantined: Set<string> | undefined;
  let revokedRoute: AbortSignal | undefined;
  let hasMissingFx = false;
  let hasCurrencyMatch = false;
  for (const item of baseHydrated) {
    const enabled = activeForOperation(item, operation);
    if (!matchesBillingCurrency(request, item)) {
      hasMissingFx ||= enabled && item.account_active;
      continue;
    }
    hasCurrencyMatch = true;
    const signal = enabled ? revokedPluginSignal(request, item) : undefined;
    if (signal) {
      revokedRoute = signal;
      continue;
    }
    hydrated.push(item);
    if (
      enabled &&
      deps.routeQuarantine?.blocks({ route: item.route, channel: item.channel, operation })
    )
      (quarantined ??= new Set()).add(item.id);
  }

  const nowEpochMs = Date.now();
  const runtimeOverrides = buildRuntimeOverridesMap(snap);
  const filteredHydrated = request.providerPrefs
    ? filterCandidatesByPreferences(hydrated, request.providerPrefs)
    : hydrated;
  const selectable = quarantined
    ? filteredHydrated.filter((candidate) => !quarantined.has(candidate.id))
    : filteredHydrated;

  let stickyChannelId: string | undefined;
  let unavailableStickyChannelId: string | undefined;
  const stickyKey = request.stickyAffinity?.key ?? request.stickyKey;
  const stickyQualifies =
    stickyKey !== undefined &&
    !request.providerPrefs?.order?.length &&
    !request.providerPrefs?.sort &&
    (request.stickyAffinity === undefined ||
      request.stickyAffinity.explicit ||
      request.stickyAffinity.hasExplicitCacheControl ||
      request.stickyAffinity.estimatedInputTokens >=
        (request.routing.ordering?.cacheAffinityMinTokens ?? 1024));

  if (stickyQualifies && stickyKey) {
    const pinned = state.getStickyChannel(stickyKey, nowEpochMs);
    if (pinned) {
      stickyChannelId = pinned;
      if (
        !deps.router.peekAvailable(pinned) ||
        (quarantined && !selectable.some((candidate) => candidate.channel_id === pinned))
      )
        unavailableStickyChannelId = pinned;
    } else if (request.stickyAffinity && model.routing_strategy === "WEIGHTED") {
      const healthy = selectable.filter(
        (c) =>
          c.enabled &&
          c.channel_enabled &&
          c.account_active &&
          c.operations.includes(operation) &&
          !isChannelDrained(runtimeOverrides, c.channel_id, nowEpochMs) &&
          deps.router.peekAvailable(c.channel_id),
      );
      if (healthy.length > 1) {
        const topPriority = Math.max(...healthy.map((c) => c.priority));
        const topTier = healthy.filter((c) => c.priority === topPriority);
        const sameProto = topTier.filter((c) => c.same_protocol);
        const pool = sameProto.length > 0 ? sameProto : topTier;
        if (pool.length > 1) {
          const ranked = weightedHrwRank(
            stickyKey,
            pool.map((cand) => {
              const ov = runtimeOverrides?.get(cand.channel_id);
              const overrideActive =
                ov !== undefined &&
                (!ov.expires_at ||
                  (Number.isFinite(Date.parse(ov.expires_at)) &&
                    Date.parse(ov.expires_at) > nowEpochMs));
              const effWeight =
                overrideActive && ov.mode === "DEWEIGHTED" && ov.weight_factor > 0
                  ? cand.weight * ov.weight_factor
                  : cand.weight;
              return { id: cand.channel_id, weight: effWeight };
            }),
          );
          stickyChannelId = ranked[0]?.id;
        }
      }
    }
    if (
      stickyChannelId &&
      shouldBreakStickyPin(request, stickyChannelId, selectable, runtimeOverrides, nowEpochMs)
    ) {
      stickyChannelId = undefined;
    }
  }

  const extendedHydrated =
    request.providerPrefs || stickyChannelId
      ? applyRoutingExtensions(selectable, request.providerPrefs, stickyChannelId, deps.router, {
          ...(request.providerPrefs?.sort === "throughput"
            ? {
                throughput: (channelId: string) =>
                  state.providerThroughput(model.name, operation, channelId),
              }
            : {}),
          ...(request.providerPrefs?.sort === "price" && accounting
            ? {
                price: (candidate: HydratedCandidate) =>
                  accounting.estimateCustomerAtoms(candidate),
              }
            : {}),
        })
      : selectable;

  const ordering =
    request.providerPrefs?.order?.length || request.providerPrefs?.sort || stickyChannelId
      ? undefined
      : request.routing.ordering;
  const adaptive = ordering
    ? adaptiveOrdering(
        {
          policy: ordering,
          snapshot: snap,
          model,
          operation,
          isStream: request.isStream,
          outputBound: request.outputBound,
          clientBody: request.clientBody,
          initialChars: request.initialChars,
          defaultAttemptTimeoutMs: deps.config.attemptTimeoutMs,
          stats: state.adaptiveRouting,
          healthCollector: deps.healthCollector,
          observe: (decision) =>
            deps.metrics.routing.observeDecision(model.name, ordering.mode, decision),
        },
        extendedHydrated,
      )
    : undefined;
  const singleProviderAttempt = request.providerPrefs?.allowFallbacks === false;
  const selected = deps.router.selectCandidates(
    model.name,
    extendedHydrated,
    model.routing_strategy,
    operation,
    adaptive?.ordering,
    {
      runtimeOverrides,
      explorationRate: ordering?.mode === "active" ? ordering.explorationRate : undefined,
      allowAllOpenFailOpen: !request.fallbackModels?.length,
      nowEpochMs,
      firstCandidateOnly: singleProviderAttempt && !request.providerPrefs?.maxPrice,
      deferBackupProbes: true,
      channelLoad: (channelId) => {
        const ch = snap.channels.get(channelId);
        return ch ? channelLoadPressure(request, ch) : 0;
      },
    },
  );
  if (selected.length === 0) {
    revokedRoute?.throwIfAborted();
    if (hasMissingFx && !hasCurrencyMatch) {
      throw new GatewayError(
        503,
        "fx_rate_unavailable",
        `No active FX rate available to convert model pricing to ${billingAccount.currency}`,
      );
    }
    throw new GatewayError(503, "no_route", "No healthy channel available for this model");
  }
  const preferred = selected[0]!.route;
  const bypassedPreferredRoute = filteredHydrated.some(
    (candidate) =>
      candidate.enabled &&
      candidate.channel_enabled &&
      candidate.account_active &&
      candidate.operations.includes(operation) &&
      !isChannelDrained(runtimeOverrides, candidate.channel_id, nowEpochMs) &&
      candidate.channel_id !== preferred.channel_id &&
      (candidate.priority > preferred.priority ||
        candidate.channel_id === unavailableStickyChannelId) &&
      !selected.some(({ route }) => route.id === candidate.id),
  );
  for (let i = 0; i < selected.length; i++) {
    const entry = selected[i]!;
    if (entry.probe) (acquiredProbes ??= new Map()).set(entry.route.channel_id, entry.probe);
  }

  const releaseAllPendingProbes = () => {
    if (!acquiredProbes || acquiredProbes.size === 0) return;
    for (const [chId, probe] of acquiredProbes) {
      deps.router.releaseProbe(chId, probe);
    }
    acquiredProbes.clear();
  };

  const releaseProbeFor = (channelId: string) => {
    if (!acquiredProbes) return;
    const probe = acquiredProbes.get(channelId);
    if (probe && acquiredProbes.delete(channelId)) deps.router.releaseProbe(channelId, probe);
  };

  const markProbeCompleted = (channelId: string) => {
    acquiredProbes?.delete(channelId);
  };

  const releaseUnusedProbes = (fromIndex: number) => {
    if (!acquiredProbes || acquiredProbes.size === 0) return;
    for (let i = fromIndex; i < selected.length; i++) {
      if (selected[i]!.probe) {
        releaseProbeFor(selected[i]!.route.channel_id);
      }
    }
  };
  const ensureProbeFor = (index: number): boolean => {
    const entry = selected[index];
    if (!entry) return false;
    if (
      deps.routeQuarantine?.blocks({
        route: entry.route.route,
        channel: entry.route.channel,
        operation,
      })
    )
      return false;
    const channelId = entry.route.channel_id;
    if (entry.probe) {
      return deps.router.peekAvailable(channelId, entry.probe);
    }
    const claimed = deps.router.claimProbeIfNeeded(channelId);
    if (!claimed.available) return false;
    if (claimed.probe) {
      entry.probe = claimed.probe;
      (acquiredProbes ??= new Map()).set(channelId, claimed.probe);
    }
    return true;
  };
  return {
    selected,
    singleProviderAttempt,
    bypassedPreferredRoute,
    adaptive,
    stickyPrimaryChannelId: stickyChannelId,
    ensureProbeFor,
    releaseAllPendingProbes,
    releaseProbeFor,
    markProbeCompleted,
    releaseUnusedProbes,
    takeProbe(channelId: string) {
      if (!acquiredProbes) return undefined;
      const probe = acquiredProbes.get(channelId);
      acquiredProbes.delete(channelId);
      return probe;
    },
  };
}

export type InferenceRoutes = ReturnType<typeof selectInferenceRoutes>;
