import {
  createRouteQuarantineRepository,
  type ChannelRecord,
  type RouteQuarantine,
  type RouteQuarantineReason,
  type RouteQuarantineScope,
  type RouteRecord,
} from "@gateway/ledger";
import type { Operation } from "@gateway/ai/values";
import type { SQL } from "bun";

type Target = {
  channel: ChannelRecord;
  route: RouteRecord;
  operation: Operation;
};

type QuarantineEvent = {
  channelId: string;
  routeId: string;
  operation: string;
  scope: string;
  reason: RouteQuarantineReason;
  recovered: boolean;
};

type QuarantineInput = Parameters<ReturnType<typeof createRouteQuarantineRepository>["record"]>[0];

const configurations = new WeakMap<RouteRecord, { channel: ChannelRecord; value: string }>();

export const routeRecoveryWindowMs = 60_000;

export function routeConfiguration({ channel, route }: Target) {
  const cached = configurations.get(route);
  if (cached?.channel === channel) return cached.value;
  const value = new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        channel.id,
        channel.account_id,
        channel.config_revision,
        channel.connection_revision,
        channel.adapter_version_id,
        route.upstream_model,
        route.operation_allowlist,
        route.adapter_overrides,
        route.request_policy,
      ]),
    )
    .digest("hex");
  configurations.set(route, { channel, value });
  return value;
}

export function routeVerificationKey(target: Target) {
  return `${target.route.id}:${target.operation}:${routeConfiguration(target)}`;
}

function scopeKey(scope: RouteQuarantineScope, id: string, operation: string) {
  return `${scope}:${id}:${operation}`;
}

function matchesTarget(incident: RouteQuarantine, target: Target) {
  if (incident.scope === "route")
    return incident.scope_id === target.route.id && incident.operation === target.operation;
  if (incident.scope === "channel") return incident.scope_id === target.channel.id;
  return incident.scope_id === target.channel.account_id;
}

export function createRouteQuarantine(
  db: SQL,
  notify: (channelId: string) => void,
  event: (transition: QuarantineEvent) => void,
) {
  const repository = createRouteQuarantineRepository(db);
  const pending = new Map<string, QuarantineInput>();
  const writes = new Map<string, Promise<void>>();
  const committed = new WeakSet<QuarantineInput>();
  let rows: RouteQuarantine[] = [];
  let indexed = new Map<string, RouteQuarantine[]>();
  let refreshing: Promise<void> | undefined;
  let reload = false;
  let refreshedAt = Number.NEGATIVE_INFINITY;
  let lastPruned = 0;
  let timer: ReturnType<typeof setInterval> | undefined;

  function refresh(): Promise<void> {
    reload = true;
    refreshing ??= (async () => {
      while (reload) {
        reload = false;
        const next = await repository.list();
        if (reload) continue;
        const nextIndex = new Map<string, RouteQuarantine[]>();
        for (const incident of next) {
          const key = scopeKey(incident.scope, incident.scope_id, incident.operation);
          const incidents = nextIndex.get(key);
          if (incidents) incidents.push(incident);
          else nextIndex.set(key, [incident]);
        }
        rows = next;
        indexed = nextIndex;
        refreshedAt = performance.now();
      }
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing.then(() => (reload ? refresh() : undefined));
  }

  function logFailure(error: unknown) {
    console.error(
      JSON.stringify({
        service: "gateway",
        event: "route_quarantine_update_failed",
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    );
  }

  function save(key: string) {
    const existing = writes.get(key);
    if (existing) return existing;
    const write = (async () => {
      for (;;) {
        const input = pending.get(key);
        if (!input) return;
        if (!committed.has(input)) {
          await repository.record(input);
          committed.add(input);
          notify(input.origin_channel_id);
          event({
            channelId: input.origin_channel_id,
            routeId: input.origin_route_id,
            operation: input.origin_operation,
            scope: input.scope,
            reason: input.reason,
            recovered: false,
          });
        }
        await refresh();
        if (pending.get(key) === input) pending.delete(key);
      }
    })()
      .catch(logFailure)
      .finally(() => {
        writes.delete(key);
      });
    writes.set(key, write);
    return write;
  }

  function targetIncidents(target: Target) {
    if (!indexed.size) return [];
    const route = scopeKey("route", target.route.id, target.operation);
    const channel = scopeKey("channel", target.channel.id, "");
    const account = scopeKey("account", target.channel.account_id, "");
    return [route, channel, account].flatMap((key) => indexed.get(key) ?? []);
  }

  return {
    refresh,
    isFresh: () => performance.now() - refreshedAt < 5_000,

    async start() {
      await refresh();
      timer = setInterval(() => {
        if (!refreshing) void refresh().catch(logFailure);
        for (const key of pending.keys()) void save(key);
      }, 1_000);
      timer.unref();
    },

    async close() {
      if (timer) clearInterval(timer);
      await Promise.allSettled([...writes.values(), refreshing]);
    },

    async prune() {
      const now = Date.now();
      if (now - lastPruned < 60_000) return;
      lastPruned = now;
      await repository.prune().catch(logFailure);
    },

    list() {
      return rows;
    },

    blocks(target: Target) {
      if (pending.size) {
        for (const input of pending.values()) {
          if (
            input.scope === "route" &&
            input.scope_id === target.route.id &&
            input.operation === target.operation
          )
            return true;
          if (input.scope === "channel" && input.scope_id === target.channel.id) return true;
          if (input.scope === "account" && input.scope_id === target.channel.account_id)
            return true;
        }
      }
      const incidents = targetIncidents(target);
      return incidents.some(
        (incident) =>
          incident.resolved_at_ms === null &&
          incident.verified_routes[routeVerificationKey(target)] === undefined,
      );
    },

    recovering(target: Target, now = Date.now()) {
      return targetIncidents(target).some((incident) => {
        const verified = incident.verified_routes[routeVerificationKey(target)];
        return verified !== undefined && verified + routeRecoveryWindowMs > now;
      });
    },

    incidents(target: Target) {
      const key = routeVerificationKey(target);
      return targetIncidents(target).filter(
        (incident) =>
          incident.resolved_at_ms === null && incident.verified_routes[key] === undefined,
      );
    },

    async importLegacy(
      target: Target,
      reason: RouteQuarantineReason,
      remainingMs: number,
      observedAt: number,
    ) {
      await repository.record(
        {
          scope: "channel",
          scope_id: target.channel.id,
          operation: "",
          reason,
          delay_ms: remainingMs,
          origin_channel_id: target.channel.id,
          origin_route_id: target.route.id,
          origin_operation: target.operation,
          origin_stream: false,
          configuration: routeConfiguration(target),
        },
        observedAt,
      );
      await refresh();
    },

    async record(
      target: Target,
      reason: RouteQuarantineReason,
      scope: RouteQuarantineScope,
      delayMs: number,
      stream: boolean,
    ) {
      const scopeId =
        scope === "route"
          ? target.route.id
          : scope === "channel"
            ? target.channel.id
            : target.channel.account_id;
      const operation = scope === "route" ? target.operation : "";
      const key = `${scopeKey(scope, scopeId, operation)}:${reason}`;
      pending.set(key, {
        scope,
        scope_id: scopeId,
        operation,
        reason,
        delay_ms: delayMs,
        origin_channel_id: target.channel.id,
        origin_route_id: target.route.id,
        origin_operation: target.operation,
        origin_stream: stream,
        configuration: routeConfiguration(target),
      });
      await save(key);
    },

    async claim(
      incident: RouteQuarantine,
      target: Target,
      intervalMs: number,
      leaseMs: number,
      allowEarly: boolean,
    ) {
      if (!matchesTarget(incident, target)) return undefined;
      const result = await repository.claim(
        incident,
        routeVerificationKey(target),
        intervalMs,
        leaseMs,
        allowEarly,
      );
      if (result) {
        notify(target.channel.id);
        void refresh().catch(logFailure);
      }
      return result;
    },

    async complete(
      incident: RouteQuarantine,
      target: Target,
      lease: string,
      epoch: number | null,
      threshold: number,
      retryDelayMs: number,
      allTargets: Target[],
    ) {
      const requiredTargets = allTargets
        .filter((candidate) => matchesTarget(incident, candidate))
        .map(routeVerificationKey);
      const recovered = await repository.complete(
        incident,
        routeVerificationKey(target),
        lease,
        epoch,
        threshold,
        retryDelayMs,
        requiredTargets,
      );
      notify(target.channel.id);
      await refresh().catch(logFailure);
      if (recovered)
        event({
          channelId: target.channel.id,
          routeId: target.route.id,
          operation: target.operation,
          scope: incident.scope,
          reason: incident.reason,
          recovered: true,
        });
      return recovered;
    },
  };
}

export type RouteQuarantines = ReturnType<typeof createRouteQuarantine>;
