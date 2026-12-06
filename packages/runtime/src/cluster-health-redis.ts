import type { RedisClient } from "bun";
import {
  SUBSIDY_BUDGET_LUA,
  evalPermitPrepared,
  subsidyBudgetSha,
  withRedisDeadline,
} from "./cluster-redis.ts";
import type { ChannelHealthSnapshot, CircuitTransition } from "./router.ts";

export type ClusterCircuitEvent = CircuitTransition & { node_id: string };

export type NodeChannelHealthReport = {
  node_id: string;
  updated_at_ms: number;
  channels: ChannelHealthSnapshot[];
};

function parseRedisHashEntries(raw: unknown): [string, string][] {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    const out: [string, string][] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      out.push([String(raw[i]), String(raw[i + 1])]);
    }
    return out;
  }
  if (typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]);
  }
  return [];
}

export async function replayRedisActiveHealth(
  redis: RedisClient,
  activeHealthKey: string,
  onReplay: (events: ClusterCircuitEvent[]) => void,
): Promise<void> {
  try {
    const raw = await withRedisDeadline(redis.send("HGETALL", [activeHealthKey]), 500);
    const entries = parseRedisHashEntries(raw);
    if (entries.length === 0) return;
    const now = Date.now();
    const active: ClusterCircuitEvent[] = [];
    const expiredFields: string[] = [];
    for (const [field, value] of entries) {
      try {
        const event = JSON.parse(value) as ClusterCircuitEvent;
        if (!event || typeof event.channel_id !== "string") {
          expiredFields.push(field);
          continue;
        }
        const expiresAt =
          event.expires_at_epoch_ms ??
          (Number.isFinite(event.issued_at_ms)
            ? event.issued_at_ms +
              Math.max(event.open_duration_ms ?? 0, event.cooldown_duration_ms ?? 0)
            : 0);
        if (expiresAt > now) {
          active.push(event);
        } else {
          expiredFields.push(field);
        }
      } catch {
        expiredFields.push(field);
      }
    }
    if (expiredFields.length > 0) {
      void redis.send("HDEL", [activeHealthKey, ...expiredFields]).catch(() => undefined);
    }
    if (active.length > 0) {
      onReplay(active);
    }
  } catch {
    void 0;
  }
}

export function publishRedisCircuitEvent(
  redis: RedisClient,
  circuitTopic: string,
  activeKey: string,
  nodeId: string,
  event: Omit<ClusterCircuitEvent, "node_id">,
): void {
  const payload: ClusterCircuitEvent = { node_id: nodeId, ...event };
  const serialized = JSON.stringify(payload);
  void redis.publish(circuitTopic, serialized).catch(() => undefined);
  const ch = event.channel_id;
  if (event.track === "manual_reset") {
    void redis
      .send("HDEL", [
        activeKey,
        `${ch}:circuit`,
        `${ch}:rate_limit`,
        `${ch}:funding_depleted`,
        `${ch}:auth_quarantine`,
        `${ch}:quota_quarantine`,
      ])
      .catch(() => undefined);
    return;
  }
  if (event.track === "funding_cleared") {
    void redis.send("HDEL", [activeKey, `${ch}:funding_depleted`]).catch(() => undefined);
    return;
  }
  if (event.state === "CLOSED" || event.track === "probe_recovered") {
    void redis
      .send("HDEL", [activeKey, `${ch}:circuit`, `${ch}:auth_quarantine`, `${ch}:quota_quarantine`])
      .catch(() => undefined);
    return;
  }
  if (event.state === "OPEN") {
    const fields = [`${ch}:circuit`, serialized];
    if (event.track === "auth_quarantine") fields.push(`${ch}:auth_quarantine`, serialized);
    void redis.send("HSET", [activeKey, ...fields]).catch(() => undefined);
    void redis.send("EXPIRE", [activeKey, "3600"]).catch(() => undefined);
    return;
  }
  if (event.cooldown_duration_ms > 0) {
    const track =
      event.track === "funding_depleted" ||
      event.track === "auth_quarantine" ||
      event.track === "quota_quarantine" ||
      event.track === "rate_limit"
        ? event.track
        : "rate_limit";
    void redis.send("HSET", [activeKey, `${ch}:${track}`, serialized]).catch(() => undefined);
    void redis.send("EXPIRE", [activeKey, "3600"]).catch(() => undefined);
  }
}

export async function writeRedisNodeChannelHealth(
  redis: RedisClient,
  nodeHealthKey: string,
  nodeId: string,
  channels: ChannelHealthSnapshot[],
): Promise<void> {
  const report: NodeChannelHealthReport = {
    node_id: nodeId,
    updated_at_ms: Date.now(),
    channels,
  };
  try {
    await withRedisDeadline(
      redis.send("HSET", [nodeHealthKey, nodeId, JSON.stringify(report)]),
      500,
    );
    void redis.send("EXPIRE", [nodeHealthKey, "60"]).catch(() => undefined);
  } catch {
    void 0;
  }
}

export async function readRedisClusterChannelHealth(
  redis: RedisClient,
  nodeHealthKey: string,
  staleAfterMs = 30_000,
): Promise<NodeChannelHealthReport[]> {
  try {
    const raw = await withRedisDeadline(redis.send("HGETALL", [nodeHealthKey]), 500);
    const entries = parseRedisHashEntries(raw);
    const now = Date.now();
    const out: NodeChannelHealthReport[] = [];
    for (const [, value] of entries) {
      try {
        const parsed = JSON.parse(value) as NodeChannelHealthReport;
        if (
          parsed &&
          typeof parsed.node_id === "string" &&
          Number.isFinite(parsed.updated_at_ms) &&
          now - parsed.updated_at_ms <= staleAfterMs &&
          Array.isArray(parsed.channels)
        ) {
          out.push(parsed);
        }
      } catch {
        void 0;
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function consumeRedisHourlySubsidyBudget(
  redis: RedisClient,
  key: string,
  lossAtoms: bigint,
  limitAtoms: bigint,
): Promise<{ allowed: boolean; used: bigint } | null> {
  try {
    const raw = await withRedisDeadline(
      evalPermitPrepared(redis, SUBSIDY_BUDGET_LUA, [
        subsidyBudgetSha,
        "1",
        key,
        lossAtoms.toString(),
        limitAtoms.toString(),
        "7200",
      ]),
      500,
    );
    if (!Array.isArray(raw) || raw.length < 2) return null;
    return {
      allowed: Number(raw[0]) === 1,
      used: BigInt(String(raw[1])),
    };
  } catch {
    return null;
  }
}
