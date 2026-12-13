import { z } from "zod";
import {
  GATEWAY_CONSOLE_CONTRACT_PATH,
  GATEWAY_CONSOLE_CONTRACT_REVISION,
  channelHealthEventsQuerySchema,
  channelHealthSummaryQuerySchema,
  channelHealthTimeseriesQuerySchema,
} from "@gateway/contracts";
import {
  buildEmptyStatusTimeline,
  createChannelHealthStore,
  createChannelRuntimeOverrideRepository,
  type ChannelRuntimeOverrideRecord,
} from "@gateway/ledger";
import {
  canProbeRouteTarget,
  recoveryTargets,
  runManualRouteRecovery,
} from "./route-recovery-probe.ts";
import { probeChannelConnectivity } from "./channel-probe.ts";
import { fetchProviderBalance, observeProviderBalance } from "./provider-balance.ts";
import { createSupplierAccountingRepository } from "@gateway/ledger";
import {
  channelRuntimeOverrideInputSchema,
  probeChannelSchema,
  resetApiKeySpendSchema,
} from "./internal-catalog-schemas.ts";
import { parseBody, parseUuid } from "./internal-request.ts";
import type { InternalApiDeps, InternalJsonRoute, InternalRoute } from "./internal-route-types.ts";

function activeOverrideFor(
  override: ChannelRuntimeOverrideRecord | undefined,
  nowMs: number,
): ChannelRuntimeOverrideRecord | null {
  if (!override || override.mode === "NORMAL") return null;
  if (!override.expires_at) return override;
  const exp = Date.parse(override.expires_at);
  return Number.isFinite(exp) && exp > nowMs ? override : null;
}

function defaultHealthState(channelId: string) {
  return {
    channel_id: channelId,
    state: "CLOSED" as const,
    consecutive_failures: 0,
    ewma_latency_ms: 100,
    ewma_tokens_per_sec: 0,
    latency_p50_ms: null,
    latency_p75_ms: null,
    latency_p90_ms: null,
    latency_p95_ms: null,
    latency_p99_ms: null,
    tps_p50: null,
    tps_p75: null,
    tps_p90: null,
    tps_p99: null,
    open_until_ms: 0,
    cooldown_until_ms: 0,
    open_remaining_ms: 0,
    cooldown_remaining_ms: 0,
    cooldown_reason: null,
    active_tracks: [],
    window_success_rate: null,
    window_samples: 0,
    slow_start_ratio: 1,
    slow_start_remaining_ms: 0,
    probe_in_flight: false,
    backoff_level: 0,
  };
}

export function registerInternalHealthRoutes({
  deps,
  route,
  jsonRoute,
  onConfigUpdated,
}: {
  deps: InternalApiDeps;
  route: InternalRoute;
  jsonRoute: InternalJsonRoute;
  onConfigUpdated: (epoch: number) => Promise<void>;
}) {
  const healthStore = deps.healthStore ?? createChannelHealthStore(deps.db);
  const accounting = createSupplierAccountingRepository(deps.db);
  const runtimeOverrides = createChannelRuntimeOverrideRepository(deps.db);

  route("GET", GATEWAY_CONSOLE_CONTRACT_PATH, "ops", (c) =>
    c.json({ console_contract_revision: GATEWAY_CONSOLE_CONTRACT_REVISION }),
  );

  route("GET", "/internal/v1/upstream-accounts/:accountId/provider-balance", "ops", async (c) => {
    const accountId = parseUuid(c.req.param("accountId"), "accountId");
    const channelId = parseUuid(c.req.query("channel_id"), "channel_id");
    return c.json(
      await observeProviderBalance(deps, accounting, accountId, channelId, c.req.raw.signal),
    );
  });

  route("GET", "/internal/v1/health", "ops", (c) =>
    c.json({
      ok: true,
      epoch: deps.snapshot.isLoaded() ? deps.snapshot.get().epoch : 0,
      redis_connected: deps.cluster.isRedisConnected(),
      channels: deps.router.snapshot(),
    }),
  );

  jsonRoute(
    "POST",
    "/internal/v1/health/channels/probe-due",
    "ops",
    z.strictObject({}),
    async (c) =>
      c.json({ probed: (await deps.runBackgroundChannelProbes?.(c.req.raw.signal)) ?? 0 }),
  );

  route("GET", "/internal/v1/health/channels", "ops", async (c) => {
    const snap = deps.snapshot.get();
    const nowMs = Date.now();
    const includeAll = c.req.query("include_all") === "true";
    const observed = deps.router.snapshot();
    const observedById = new Map(observed.map((item) => [item.channel_id, item]));
    const ids = new Set<string>(observedById.keys());
    if (snap.channelRuntimeOverrides) {
      for (const [id, ov] of snap.channelRuntimeOverrides) {
        if (activeOverrideFor(ov, nowMs)) ids.add(id);
      }
    }
    if (includeAll) {
      for (const id of snap.channels.keys()) ids.add(id);
    }
    const channels = [...ids].map((id) => {
      const base = observedById.get(id) ?? defaultHealthState(id);
      const rate60s = deps.state?.adaptiveRouting.channelCompleteRate60s(id);
      const override = activeOverrideFor(snap.channelRuntimeOverrides?.get(id), nowMs);
      const ch = snap.channels.get(id);
      const load = ch
        ? deps.cluster.getChannelLoad(`channel:${id}`, {
            rpm: ch.rpm,
            tpm:
              typeof ch.routing_policy?.tpm_limit === "number"
                ? ch.routing_policy.tpm_limit
                : undefined,
            concurrency: ch.concurrency,
          })
        : undefined;
      return {
        ...base,
        in_flight: load?.active ?? 0,
        concurrency_utilization: load?.concurrencyUtilization ?? 0,
        complete_rate_60s: rate60s ? rate60s.rate : null,
        runtime_override: override,
      };
    });
    const nodes = deps.cluster.isRedisConnected()
      ? await deps.cluster.readClusterChannelHealth()
      : undefined;
    return c.json({
      channels,
      total_channels: snap.channels.size,
      ...(nodes ? { nodes } : {}),
    });
  });

  route("GET", "/internal/v1/health/channels/summary", "ops", async (c) => {
    const query = parseBody(channelHealthSummaryQuerySchema, c.req.query());
    const snap = deps.snapshot.get();
    const nowMs = Date.now();
    const recoveryByChannel = new Map<
      string,
      {
        targetCount: number;
        blockedCount: number;
        recovering: boolean;
        items: {
          route_id: string;
          incident_id: string;
          can_verify: boolean;
          model: string;
          operation: string;
          reason: string;
          scope: string;
          retry_at_ms: number;
          verification_in_progress: boolean;
        }[];
      }
    >();
    const quarantine = deps.routeQuarantine;
    if (quarantine?.list().length) {
      for (const target of recoveryTargets(snap, query.channel_id)) {
        if (query.model && target.route.model_name !== query.model) continue;
        const state = recoveryByChannel.get(target.channel.id) ?? {
          targetCount: 0,
          blockedCount: 0,
          recovering: false,
          items: [],
        };
        recoveryByChannel.set(target.channel.id, state);
        state.targetCount++;
        state.recovering ||= quarantine.recovering(target, nowMs);
        const incidents = quarantine.incidents(target);
        if (incidents.length) state.blockedCount++;
        for (const incident of incidents) {
          state.items.push({
            route_id: target.route.id,
            incident_id: incident.incident_id,
            can_verify: canProbeRouteTarget(target, incident, nowMs),
            model: target.route.model_name,
            operation: target.operation,
            reason: incident.reason,
            scope: incident.scope,
            retry_at_ms: incident.retry_at_ms,
            verification_in_progress: (incident.lease_until_ms ?? 0) > nowMs,
          });
        }
      }
    }
    const [summaryRes, nodes] = await Promise.all([
      healthStore.querySummary({
        window: query.window,
        channel_id: query.channel_id,
        model: query.model,
        node_id: query.node_id,
      }),
      deps.cluster.isRedisConnected()
        ? deps.cluster.readClusterChannelHealth()
        : Promise.resolve([]),
    ]);
    const rollupByChannel = new Map(summaryRes.channels.map((item) => [item.channel_id, item]));
    const liveByChannel = new Map(deps.router.snapshot().map((item) => [item.channel_id, item]));

    const summaryCounts = {
      healthy: 0,
      degraded: 0,
      open: 0,
      cooldown: 0,
      slow_start: 0,
      drained: 0,
      deweighted: 0,
      disabled: 0,
    };
    const channelEntries = [...snap.channels.values()].filter(
      (ch) => !query.channel_id || ch.id === query.channel_id,
    );
    const channels = channelEntries.map((ch) => {
      const live = liveByChannel.get(ch.id) ?? defaultHealthState(ch.id);
      const recovery = recoveryByChannel.get(ch.id);
      const override = activeOverrideFor(snap.channelRuntimeOverrides?.get(ch.id), nowMs);
      const rate60s = deps.state?.adaptiveRouting.channelCompleteRate60s(ch.id);
      const rollup = rollupByChannel.get(ch.id);
      let effectiveStatus:
        | "DISABLED"
        | "DRAINED"
        | "OPEN"
        | "COOLDOWN"
        | "SLOW_START"
        | "DEWEIGHTED"
        | "DEGRADED"
        | "HEALTHY";
      if (ch.state !== "ACTIVE" || snap.accounts.get(ch.account_id)?.state !== "ACTIVE") {
        effectiveStatus = "DISABLED";
        summaryCounts.disabled++;
      } else if (override?.mode === "DRAINED") {
        effectiveStatus = "DRAINED";
        summaryCounts.drained++;
      } else if (live.state === "OPEN" || live.state === "HALF_OPEN") {
        effectiveStatus = "OPEN";
        summaryCounts.open++;
      } else if (
        live.active_tracks.length > 0 ||
        (recovery?.blockedCount && recovery.blockedCount === recovery.targetCount)
      ) {
        effectiveStatus = "COOLDOWN";
        summaryCounts.cooldown++;
      } else if (live.state === "SLOW_START" || recovery?.recovering) {
        effectiveStatus = "SLOW_START";
        summaryCounts.slow_start++;
      } else if (override?.mode === "DEWEIGHTED") {
        effectiveStatus = "DEWEIGHTED";
        summaryCounts.deweighted++;
      } else if (
        recovery?.blockedCount ||
        (rollup &&
          rollup.attempts_total >= 12 &&
          rollup.complete_rate !== null &&
          rollup.complete_rate < 0.9) ||
        (rate60s && rate60s.attempts >= 12 && rate60s.rate < 0.9)
      ) {
        effectiveStatus = "DEGRADED";
        summaryCounts.degraded++;
      } else {
        effectiveStatus = "HEALTHY";
        summaryCounts.healthy++;
      }
      const load = deps.cluster.getChannelLoad(`channel:${ch.id}`, {
        rpm: ch.rpm,
        tpm:
          typeof ch.routing_policy?.tpm_limit === "number"
            ? ch.routing_policy.tpm_limit
            : undefined,
        concurrency: ch.concurrency,
      });
      return {
        ...live,
        in_flight: load.active,
        concurrency_utilization: load.concurrencyUtilization,
        channel_name: ch.name,
        account_id: ch.account_id,
        route_quarantines: recovery?.items ?? [],
        supplier_funding_cooldowns: deps.cluster.supplierFunding.activeForAccount(
          ch.account_id,
          nowMs,
        ),
        adapter_name: snap.plugins.get(ch.adapter_version_id)?.name ?? null,
        channel_state: ch.state,
        effective_status: effectiveStatus,
        complete_rate_60s: rate60s ? rate60s.rate : null,
        runtime_override: override,
        attempts_total: rollup?.attempts_total ?? 0,
        success_total: rollup?.success_total ?? 0,
        complete_deliveries: rollup?.complete_deliveries ?? 0,
        channel_failures_total: rollup?.channel_failures_total ?? 0,
        complete_rate: rollup?.complete_rate ?? null,
        success_rate: rollup?.success_rate ?? null,
        error_rate: rollup?.error_rate ?? null,
        rate_limit_rate: rollup?.rate_limit_rate ?? null,
        p50_ttft_ms: rollup?.p50_ttft_ms ?? null,
        p95_ttft_ms: rollup?.p95_ttft_ms ?? null,
        avg_ttft_ms: rollup?.avg_ttft_ms ?? null,
        avg_tps: rollup?.avg_tps ?? null,
        cache_hit_rate: rollup?.cache_hit_rate ?? null,
        failover_out_total: rollup?.failover_out_total ?? 0,
        failover_in_success_total: rollup?.failover_in_success_total ?? 0,
        in_place_cache_retries: rollup?.in_place_cache_retries ?? 0,
        ambiguous_retry_blocked: rollup?.ambiguous_retry_blocked ?? 0,
        margin_guard_blocked: rollup?.margin_guard_blocked ?? 0,
        subsidy_loss_by_currency: rollup?.subsidy_loss_by_currency ?? {},
        output_tokens_total: rollup?.output_tokens_total ?? 0,
        input_tokens_total: rollup?.input_tokens_total ?? 0,
        cached_input_tokens_total: rollup?.cached_input_tokens_total ?? 0,
        cache_write_tokens_total: rollup?.cache_write_tokens_total ?? 0,
        failures: rollup?.failures ?? {
          connect_error: 0,
          supplier_funding_failed: 0,
          upstream_quota_depleted: 0,
          auth_error: 0,
          rate_limited_429: 0,
          channel_saturated: 0,
          upstream_5xx: 0,
          logical_stream_error: 0,
          first_content_timeout: 0,
          stream_interrupted: 0,
          client_error: 0,
          client_aborted: 0,
        },
        timeline:
          rollup?.timeline ?? buildEmptyStatusTimeline(query.window, summaryRes.timeline_now_ms),
      };
    });

    const channelSummaryById = new Map(channels.map((item) => [item.channel_id, item]));
    const routeRollupByKey = new Map(
      summaryRes.routes.map((item) => [`${item.channel_id}\0${item.model}`, item]),
    );
    const seenRouteKeys = new Set<string>();
    const routes: Array<Record<string, unknown>> = [];

    for (const [modelName, modelRoutes] of snap.routesByModel) {
      if (query.model && modelName !== query.model) continue;
      for (const route of modelRoutes) {
        if (query.channel_id && route.channel_id !== query.channel_id) continue;
        const ch = channelSummaryById.get(route.channel_id);
        if (!ch) continue;
        const key = `${route.channel_id}\0${modelName}`;
        if (seenRouteKeys.has(key)) continue;
        seenRouteKeys.add(key);
        const routeRollup = routeRollupByKey.get(key);
        const accountName = snap.accounts.get(ch.account_id)?.name ?? ch.account_id;
        routes.push({
          route_id: route.id,
          model: modelName,
          upstream_model: route.upstream_model,
          channel_id: route.channel_id,
          channel_name: ch.channel_name,
          account_id: ch.account_id,
          account_name: accountName,
          adapter_name: ch.adapter_name,
          priority: route.priority,
          weight: route.weight,
          enabled: route.enabled && ch.channel_state === "ACTIVE",
          effective_status: route.enabled
            ? ch.route_quarantines.some((item) => item.route_id === route.id)
              ? "COOLDOWN"
              : ch.effective_status
            : "DISABLED",
          route_quarantines: ch.route_quarantines.filter((item) => item.route_id === route.id),
          channel_state: ch.state,
          open_remaining_ms: ch.open_remaining_ms,
          cooldown_remaining_ms: ch.cooldown_remaining_ms,
          cooldown_reason: ch.cooldown_reason,
          slow_start_ratio: ch.slow_start_ratio,
          slow_start_remaining_ms: ch.slow_start_remaining_ms,
          probe_in_flight: ch.probe_in_flight,
          runtime_override: ch.runtime_override,
          in_flight: ch.in_flight,
          concurrency_utilization: ch.concurrency_utilization,
          latency_p99_ms: ch.latency_p99_ms,
          tps_p90: ch.tps_p90,
          attempts_total: routeRollup?.attempts_total ?? 0,
          complete_deliveries: routeRollup?.complete_deliveries ?? 0,
          channel_failures_total: routeRollup?.channel_failures_total ?? 0,
          rate_limited_429: routeRollup?.rate_limited_429 ?? 0,
          complete_rate: routeRollup?.complete_rate ?? null,
          failover_out_total: routeRollup?.failover_out_total ?? 0,
          subsidy_loss_atoms: routeRollup?.subsidy_loss_atoms ?? "0",
          timeline:
            routeRollup?.timeline ??
            buildEmptyStatusTimeline(query.window, summaryRes.timeline_now_ms),
        });
      }
    }

    routes.sort((a, b) => {
      const aAttempts = Number(a.attempts_total ?? 0);
      const bAttempts = Number(b.attempts_total ?? 0);
      if (bAttempts !== aAttempts) return bAttempts - aAttempts;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return String(a.model).localeCompare(String(b.model));
    });

    return c.json({
      window: query.window,
      since: summaryRes.since,
      total_channels: snap.channels.size,
      overall: summaryRes.overall,
      summary_counts: summaryCounts,
      channels,
      routes,
      nodes,
    });
  });

  route("GET", "/internal/v1/health/channels/timeseries", "ops", async (c) => {
    const query = parseBody(channelHealthTimeseriesQuerySchema, c.req.query());
    const result = await healthStore.queryTimeseries({
      from: query.from,
      to: query.to,
      window: query.window,
      granularity: query.granularity,
      channel_id: query.channel_id,
      model: query.model,
      node_id: query.node_id,
    });
    return c.json(result);
  });

  route("GET", "/internal/v1/health/channels/events", "ops", async (c) => {
    const query = parseBody(channelHealthEventsQuerySchema, c.req.query());
    const result = await healthStore.listEvents({
      channel_id: query.channel_id,
      funding_account_id:
        query.channel_id === undefined
          ? undefined
          : deps.snapshot.get().channels.get(query.channel_id.toLowerCase())?.account_id,
      event_type: query.event_type,
      severity: query.severity,
      limit: query.limit,
      before_occurred_at: query.before_occurred_at,
      before_id: query.before_id,
    });
    return c.json(result);
  });

  jsonRoute(
    "PUT",
    "/internal/v1/channels/:id/runtime-override",
    "ops",
    channelRuntimeOverrideInputSchema,
    async (c, body) => {
      const channelId = parseUuid(c.req.param("id"), "id");
      const actor = c.get("principal").id;
      const saved = await runtimeOverrides.upsert({
        channel_id: channelId,
        mode: body.mode,
        weight_factor: body.weight_factor,
        expires_at: body.expires_at ?? null,
        reason: body.reason ?? null,
        updated_by: actor,
      });
      await onConfigUpdated(saved.config_epoch);
      const eventInput = {
        channel_id: channelId,
        event_type: "MANUAL_OVERRIDE" as const,
        severity: "info" as const,
        reason: body.reason ?? `manual_override_${body.mode.toLowerCase()}`,
        detail: {
          mode: body.mode,
          weight_factor: saved.override.weight_factor,
          expires_at: saved.override.expires_at,
          actor,
        },
      };
      if (deps.healthCollector) {
        deps.healthCollector.recordEvent(eventInput);
      } else {
        await healthStore
          .recordEvents([{ ...eventInput, node_id: deps.cluster.nodeId }])
          .catch(() => undefined);
      }
      return c.json({ ok: true, override: saved.override });
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/channels/:id/circuit/reset",
    "ops",
    resetApiKeySpendSchema,
    (c) => {
      const channelId = parseUuid(c.req.param("id"), "id");
      return c.json({ ok: true, channel: deps.router.resetChannel(channelId) });
    },
  );

  jsonRoute(
    "POST",
    "/internal/v1/channels/:id/probe",
    "ops",
    probeChannelSchema,
    async (c, body) => {
      const channelId = parseUuid(c.req.param("id"), "id");
      const { mode, verify_connection, ...options } = body;
      if (mode === "chat_minimal" && options.recover_on_success) {
        const recovery = await runManualRouteRecovery(deps, channelId, options, c.req.raw.signal);
        if (recovery) return c.json(recovery.body, recovery.status);
      }
      const result =
        mode === "balance"
          ? await (async () => {
              const snapshot = deps.snapshot.isLoaded()
                ? deps.snapshot.get()
                : await deps.snapshot.load();
              const channel = snapshot.channels.get(channelId);
              if (!channel)
                return {
                  status: 404 as const,
                  body: { error: { code: "not_found", message: "Channel not found" } },
                };
              try {
                const balance = await fetchProviderBalance(
                  { ...deps, readBalanceConnection: accounting.balance },
                  channel.account_id,
                  channelId,
                  c.req.raw.signal,
                  true,
                );
                return {
                  status: 200 as const,
                  body: {
                    ok: true,
                    reachable: true,
                    connection_revision: balance.connection_revision,
                  },
                };
              } catch (error) {
                return {
                  status: 200 as const,
                  body: {
                    ok: false,
                    reachable: false,
                    connection_revision: channel.connection_revision,
                    error: error instanceof Error ? error.message : "Balance verification failed",
                  },
                };
              }
            })()
          : await probeChannelConnectivity(
              deps,
              channelId,
              { ...options, mode, verify_connection },
              c.req.raw.signal,
            );
      const revision =
        "connection_revision" in result.body ? result.body.connection_revision : undefined;
      if (!verify_connection || revision === undefined || result.status !== 200)
        return c.json(result.body, result.status);
      const recorded = await deps.catalog.verifyChannelConnection(
        channelId,
        revision,
        result.body.ok,
      );
      if (recorded && recorded.epoch !== null) await onConfigUpdated(recorded.epoch);
      return c.json({
        ...result.body,
        verified_connection_revision: recorded?.channel.verified_connection_revision ?? null,
        verification_recorded: recorded !== undefined,
      });
    },
  );
}
