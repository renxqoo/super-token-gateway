import { GatewayError } from "@gateway/contracts";
import { weightedHrwRank } from "@gateway/kernel";
import { isOverrideActive, type ChannelRuntimeOverride } from "@gateway/runtime";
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

function channelLoadPressure(
  request: InferenceRequest,
  channel: Pick<HydratedCandidate["channel"], "id" | "rpm" | "concurrency" | "routing_policy">,
): number {
  const tpm = channelTpmLimit(channel);
  const estimatedTokens =
    tpm !== undefined
      ? Math.max(
          1,
          Math.ceil((request.initialChars ?? 200) / 4) + Math.min(request.outputBound, 4096),
        )
      : 0;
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

function stickyChannelUsable(
  request: InferenceRequest,
  channelId: string,
  hydrated: readonly HydratedCandidate[],
  overrides: ReadonlyMap<string, ChannelRuntimeOverride> | undefined,
  nowEpochMs: number,
): boolean {
  const matching = hydrated.filter(
    (c) =>
      c.channel_id === channelId &&
      c.enabled &&
      c.channel_enabled &&
      c.account_active &&
      c.operations.includes(request.operation),
  );
  if (matching.length === 0) return false;
  const override = overrides?.get(channelId);
  if (isOverrideActive(override, nowEpochMs) && override.mode === "DRAINED") return false;
  if (!request.deps.router.peekAvailable(channelId)) return false;
  const channel = matching[0]!.channel;
  if (channelLoadPressure(request, channel) >= 1) {
    const pinnedPriority = Math.max(...matching.map((c) => c.priority));
    const hasHeadroomPeer = hydrated.some(
      (c) =>
        c.channel_id !== channelId &&
        c.priority >= pinnedPriority &&
        c.enabled &&
        c.channel_enabled &&
        c.account_active &&
        c.operations.includes(request.operation) &&
        !(
          isOverrideActive(overrides?.get(c.channel_id), nowEpochMs) &&
          overrides?.get(c.channel_id)?.mode === "DRAINED"
        ) &&
        request.deps.router.peekAvailable(c.channel_id) &&
        channelLoadPressure(request, c.channel) < 1,
    );
    if (hasHeadroomPeer) return false;
  }
  return true;
}

function rendezvousStickyChannel(
  request: InferenceRequest,
  key: string,
  hydrated: readonly HydratedCandidate[],
  overrides: ReadonlyMap<string, ChannelRuntimeOverride> | undefined,
  nowEpochMs: number,
): string | undefined {
  const healthy = hydrated.filter(
    (c) =>
      c.enabled &&
      c.channel_enabled &&
      c.account_active &&
      c.operations.includes(request.operation) &&
      stickyChannelUsable(request, c.channel_id, hydrated, overrides, nowEpochMs),
  );
  if (healthy.length < 2) return undefined;
  const topPriority = Math.max(...healthy.map((c) => c.priority));
  const topTier = healthy.filter((c) => c.priority === topPriority);
  const sameProto = topTier.filter((c) => c.same_protocol);
  const pool = sameProto.length > 0 ? sameProto : topTier;
  const weightByChannel = new Map<string, number>();
  for (const candidate of pool) {
    const override = overrides?.get(candidate.channel_id);
    const factor =
      isOverrideActive(override, nowEpochMs) &&
      override.mode === "DEWEIGHTED" &&
      override.weight_factor > 0
        ? override.weight_factor
        : 1;
    weightByChannel.set(
      candidate.channel_id,
      (weightByChannel.get(candidate.channel_id) ?? 0) + candidate.weight * factor,
    );
  }
  if (weightByChannel.size < 2) return undefined;
  return weightedHrwRank(
    key,
    [...weightByChannel.entries()].map(([id, weight]) => ({ id, weight })),
  )[0]?.id;
}

function resolveStickyChannel(
  request: InferenceRequest,
  hydrated: readonly HydratedCandidate[],
  overrides: ReadonlyMap<string, ChannelRuntimeOverride> | undefined,
  nowEpochMs: number,
): string | undefined {
  const { state, model, stickyAffinity, providerPrefs } = request;
  if (
    !stickyAffinity ||
    providerPrefs?.order?.length ||
    providerPrefs?.sort ||
    providerPrefs?.preferredMaxLatency !== undefined ||
    providerPrefs?.preferredMinThroughput !== undefined
  ) {
    return undefined;
  }
  const pinned = state.getStickyChannel(stickyAffinity.key, nowEpochMs);
  if (pinned) {
    return stickyChannelUsable(request, pinned, hydrated, overrides, nowEpochMs)
      ? pinned
      : undefined;
  }
  if (
    request.routing.ordering?.cacheAffinityMinTokens === undefined ||
    model.routing_strategy !== "WEIGHTED"
  ) {
    return undefined;
  }
  return rendezvousStickyChannel(request, stickyAffinity.key, hydrated, overrides, nowEpochMs);
}

export function selectInferenceRoutes(
  request: InferenceRequest,
  accounting?: Pick<InferenceAccounting, "estimateCustomerAtoms">,
) {
  const { deps, state, snap, model, operation, billingAccount } = request;
  let acquiredProbes: Map<string, symbol> | undefined;
  const baseHydrated = state.getHydratedCandidates(
    snap,
    model.name,
    operation,
    request.isStream,
    () => {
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
          request.isStream,
        );
        list.push({
          id: r.id,
          channel_id: channel.id,
          account_id: account.id,
          priority: r.priority,
          weight: r.weight,
          operations: r.operations,
          enabled: r.enabled,
          channel_enabled: channel.enabled,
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
    },
  );
  const hydrated: HydratedCandidate[] = [];
  let revokedRoute: AbortSignal | undefined;
  let hasMissingFx = false;
  let hasCurrencyMatch = false;
  for (const item of baseHydrated) {
    const enabled = item.enabled && item.channel_enabled && item.operations.includes(operation);
    if (
      !canRouteMatchCurrency(
        snap,
        item.billingPrice,
        billingAccount,
        model.name,
        operation,
        item.channel,
      )
    ) {
      hasMissingFx ||= enabled && item.account_active;
      continue;
    }
    hasCurrencyMatch = true;
    if (snap.revokedPlugins.size > 0 && enabled) {
      const signal = deps.snapshot.pluginSignal(item.route, item.channel);
      if (signal.aborted) {
        revokedRoute = signal;
        continue;
      }
    }
    hydrated.push(item);
  }

  const nowEpochMs = Date.now();
  const runtimeOverrides = snap.channelRuntimeOverrides;
  const filteredHydrated = request.providerPrefs
    ? filterCandidatesByPreferences(hydrated, request.providerPrefs)
    : hydrated;
  const stickyChannelId = resolveStickyChannel(
    request,
    filteredHydrated,
    runtimeOverrides,
    nowEpochMs,
  );

  const extendedHydrated =
    request.providerPrefs || stickyChannelId
      ? applyRoutingExtensions(
          filteredHydrated,
          request.providerPrefs,
          stickyChannelId,
          deps.router,
          {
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
          },
        )
      : filteredHydrated;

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
          timeoutConfig: deps.config,
          stats: state.adaptiveRouting,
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
