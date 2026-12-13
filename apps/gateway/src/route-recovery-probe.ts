import { GatewayError } from "@gateway/contracts";
import { supportsInferenceProbe } from "@gateway/ai";
import { isConversationalOperation, type Operation } from "@gateway/ai/values";
import type { ChannelRecord, ConfigSnapshot, RouteQuarantine, RouteRecord } from "@gateway/ledger";
import { probeChannelConnectivity } from "./channel-probe.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";
import { routeConfiguration, routeVerificationKey } from "./route-quarantine.ts";

type ProbeDeps = Pick<
  InternalApiDeps,
  | "config"
  | "snapshot"
  | "transport"
  | "vertexTokens"
  | "healthCollector"
  | "wasmExecutor"
  | "routeQuarantine"
>;

type ProbeTarget = {
  channel: ChannelRecord;
  route: RouteRecord;
  operation: Operation;
};

export function* recoveryTargets(
  snapshot: ConfigSnapshot,
  channelId?: string,
  includeBlocked = false,
): Generator<ProbeTarget> {
  for (const [model, routes] of snapshot.routesByModel) {
    if (!includeBlocked && !snapshot.models.get(model)?.enabled) continue;
    for (const route of routes) {
      if ((!includeBlocked && !route.enabled) || (channelId && route.channel_id !== channelId))
        continue;
      const channel = snapshot.channels.get(route.channel_id);
      if (
        !channel ||
        (!includeBlocked &&
          (channel.state !== "ACTIVE" ||
            snapshot.accounts.get(channel.account_id)?.state !== "ACTIVE" ||
            snapshot.revokedPlugins.has(channel.adapter_version_id)))
      )
        continue;
      const override = snapshot.channelRuntimeOverrides?.get(channel.id);
      if (
        !includeBlocked &&
        override?.mode === "DRAINED" &&
        (!override.expires_at || Date.parse(override.expires_at) > Date.now())
      )
        continue;
      for (const operation of route.operations) yield { channel, route, operation };
    }
  }
}

function probePolicy(policy: unknown, operation?: Operation) {
  const cfg = policy && typeof policy === "object" ? (policy as Record<string, unknown>) : {};
  const samples = cfg.samples;
  const sample =
    samples && typeof samples === "object" && operation
      ? (samples as Record<string, unknown>)[operation]
      : undefined;
  return {
    sample:
      sample && typeof sample === "object" && !Array.isArray(sample)
        ? (sample as Record<string, unknown>)
        : undefined,
    stream: cfg.stream === true,
    paid: cfg.enabled !== false && cfg.mode === "chat_minimal",
    model: typeof cfg.upstream_model === "string" ? cfg.upstream_model : undefined,
    timeout: typeof cfg.timeout_ms === "number" ? cfg.timeout_ms : 5_000,
    interval: typeof cfg.interval_ms === "number" ? cfg.interval_ms : 30_000,
    threshold: typeof cfg.success_threshold === "number" ? cfg.success_threshold : 1,
  };
}

function isOrigin(target: ProbeTarget, incident: RouteQuarantine) {
  return (
    incident.origin_route_id === target.route.id && incident.origin_operation === target.operation
  );
}

function configurationUpdated(target: ProbeTarget, incident: RouteQuarantine) {
  return isOrigin(target, incident) && incident.configuration !== routeConfiguration(target);
}

export function canProbeRouteTarget(
  target: ProbeTarget,
  incident: RouteQuarantine,
  now = Date.now(),
) {
  return (
    (incident.lease_until_ms ?? 0) <= now &&
    (incident.retry_at_ms <= now || incident.probe_target !== routeVerificationKey(target)) &&
    (incident.reason !== "model_unavailable" || configurationUpdated(target, incident)) &&
    supportsInferenceProbe(
      target.operation,
      probePolicy(target.channel.routing_policy?.health_probe, target.operation).sample,
    )
  );
}

async function verifyQuarantine(
  deps: ProbeDeps,
  target: ProbeTarget,
  incident: RouteQuarantine,
  timeout: number,
  manual: boolean,
  signal: AbortSignal,
) {
  const service = deps.routeQuarantine!;
  const configuration = routeConfiguration(target);
  const updated = configurationUpdated(target, incident);
  const { interval, threshold, sample, stream } = probePolicy(
    target.channel.routing_policy?.health_probe,
    target.operation,
  );
  if (!canProbeRouteTarget(target, incident) || (sample && !manual)) return undefined;
  const leaseMs = Math.max(interval, timeout + 1_000);
  const started = performance.now();
  const claim = await service.claim(incident, target, interval, leaseMs, manual || updated);
  if (!claim) return undefined;
  const currentEpoch = () => {
    const snap = deps.snapshot.get();
    const current = [...recoveryTargets(snap, target.channel.id)].find(
      (item) => item.route.id === target.route.id && item.operation === target.operation,
    );
    return current && routeConfiguration(current) === configuration ? snap.epoch : null;
  };
  let completed = false;
  try {
    signal.throwIfAborted();
    const remaining = Math.floor(leaseMs - (performance.now() - started));
    if (remaining <= 0 || currentEpoch() === null) return undefined;
    const probeSignal = AbortSignal.any([
      signal,
      deps.snapshot.pluginRevisionSignal(target.channel.adapter_version_id),
    ]);
    const result = await probeChannelConnectivity(
      deps,
      target.channel.id,
      {
        mode: "chat_minimal",
        operation: target.operation,
        execution_sample: sample,
        execution_stream: stream || (isOrigin(target, incident) && incident.origin_stream),
        timeout_ms: Math.min(timeout, remaining),
      },
      probeSignal,
      target.route,
    );
    const epoch =
      !probeSignal.aborted && result.status === 200 && result.recoverable ? currentEpoch() : null;
    const recovered = await service.complete(incident, target, claim, epoch, threshold, interval, [
      ...recoveryTargets(deps.snapshot.get(), undefined, true),
    ]);
    completed = true;
    return {
      ...result,
      body: { ...result.body, recovered, route_id: target.route.id, operation: target.operation },
    };
  } finally {
    if (!completed) await service.complete(incident, target, claim, null, threshold, interval, []);
  }
}

export async function runRouteRecoveryProbes(deps: ProbeDeps, signal: AbortSignal) {
  await deps.routeQuarantine?.prune();
  if (!deps.routeQuarantine?.list().some((row) => row.resolved_at_ms === null)) return 0;
  const due: { target: ProbeTarget; incident: RouteQuarantine; timeout: number }[] = [];
  const now = Date.now();
  for (const target of recoveryTargets(deps.snapshot.get())) {
    if (signal.aborted) return 0;
    if (!isConversationalOperation(target.operation)) continue;
    const policy = probePolicy(target.channel.routing_policy?.health_probe);
    if (!policy.paid || (policy.model && policy.model !== target.route.upstream_model)) continue;
    for (const incident of deps.routeQuarantine.incidents(target)) {
      const updated = configurationUpdated(target, incident);
      if ((incident.lease_until_ms ?? 0) > now || (incident.retry_at_ms > now && !updated))
        continue;
      due.push({ target, incident, timeout: policy.timeout });
    }
  }
  due.sort((left, right) => {
    const order =
      left.incident.retry_at_ms - right.incident.retry_at_ms ||
      left.incident.incident_id.localeCompare(right.incident.incident_id);
    if (order) return order;
    const previous = left.incident.probe_target;
    const a = routeVerificationKey(left.target);
    const b = routeVerificationKey(right.target);
    if (previous && left.incident.consecutive_successes > 0) {
      if (a === previous) return -1;
      if (b === previous) return 1;
    }
    return (previous ? Number(a <= previous) - Number(b <= previous) : 0) || a.localeCompare(b);
  });
  const attempted = new Set<string>();
  let count = 0;
  for (const { target, incident, timeout } of due) {
    if (count >= 4 || signal.aborted) break;
    if (attempted.has(incident.incident_id)) continue;
    const result = await verifyQuarantine(deps, target, incident, timeout, false, signal);
    if (result) {
      attempted.add(incident.incident_id);
      count++;
    }
  }
  return count;
}

export async function runManualRouteRecovery(
  deps: ProbeDeps,
  channelId: string,
  options: {
    route_id?: string | undefined;
    incident_id?: string | undefined;
    upstream_model?: string | undefined;
    operation?: Operation | undefined;
    timeout_ms: number;
  },
  signal: AbortSignal,
) {
  const service = deps.routeQuarantine;
  if (!service) return undefined;
  await service.refresh();
  const candidates = [...recoveryTargets(deps.snapshot.get(), channelId)].filter(
    (target) =>
      (!options.route_id || target.route.id === options.route_id) &&
      (!options.upstream_model || target.route.upstream_model === options.upstream_model) &&
      (!options.operation || target.operation === options.operation),
  );
  for (const target of candidates) {
    const incident = service
      .incidents(target)
      .find((item) => !options.incident_id || item.incident_id === options.incident_id);
    if (!incident) continue;
    const result = await verifyQuarantine(deps, target, incident, options.timeout_ms, true, signal);
    if (result) return result;
    throw new GatewayError(
      409,
      "recovery_probe_unavailable",
      "The route cannot be verified at this time",
    );
  }
  if (options.route_id || options.incident_id)
    throw new GatewayError(404, "not_found", "No matching route awaiting verification");
  const blocked = [...recoveryTargets(deps.snapshot.get(), channelId, true)].some(
    (target) => service.incidents(target).length > 0,
  );
  if (blocked)
    throw new GatewayError(
      409,
      "recovery_probe_unavailable",
      "Specify an eligible route and operation to verify",
    );
  return undefined;
}
