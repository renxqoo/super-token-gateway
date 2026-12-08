import type { RedisClient } from "bun";
import {
  SUBSIDY_BUDGET_ADJUST_LUA,
  SUBSIDY_BUDGET_LUA,
  evalPermitPrepared,
  subsidyBudgetAdjustSha,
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

const MAX_HEALTH_EVENT_AGE_MS = 86_400_000;

const publishHealthLua = `
local changes = cjson.decode(ARGV[2])
local event = cjson.decode(ARGV[1])
local t = redis.call('TIME')
local nowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local drift = (event.issued_at_ms or nowMs) - nowMs
if drift > 2000 or drift < -2000 then
  local origIssued = event.issued_at_ms or nowMs
  event.issued_at_ms = nowMs
  if event.expires_at_epoch_ms then
    event.expires_at_epoch_ms = nowMs + math.max(0, event.expires_at_epoch_ms - origIssued)
  end
end
local encoded = cjson.encode(event)
for _, change in ipairs(changes) do
  local previous = redis.call('HGET', KEYS[1], change.field)
  local old = previous and cjson.decode(previous) or nil
  if not old or (old.issued_at_ms <= event.issued_at_ms and
      (not change.matchCircuit or old.circuit_id == event.circuit_id or old.state ~= 'OPEN')) then
    redis.call('HSET', KEYS[1], change.field, encoded)
    local expireAt = nowMs + math.max(1000, tonumber(change.ttlMs) or 1000)
    redis.call('HPEXPIREAT', KEYS[1], expireAt, 'FIELDS', 1, change.field)
  end
end
redis.call('PUBLISH', ARGV[3], encoded)
return 1
`;

const writeNodeHealthLua = `
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return redis.call('HEXPIRE', KEYS[1], 60, 'FIELDS', 1, ARGV[1])
`;

export async function replayRedisActiveHealth(
  redis: RedisClient,
  activeHealthKey: string,
  onReplay: (events: ClusterCircuitEvent[]) => void,
): Promise<void> {
  try {
    const raw = await withRedisDeadline(redis.send("HGETALL", [activeHealthKey]), 500);
    const now = Date.now();
    const active: ClusterCircuitEvent[] = [];
    const payloads = new Set(parseRedisHashEntries(raw).map(([, value]) => value));
    for (const value of payloads) {
      try {
        const event = JSON.parse(value) as ClusterCircuitEvent;
        if (!event || typeof event.channel_id !== "string") continue;
        const expiry =
          event.expires_at_epoch_ms ??
          event.issued_at_ms + Math.max(event.open_duration_ms, event.cooldown_duration_ms);
        const isClear =
          event.track === "manual_reset" ||
          event.track === "funding_cleared" ||
          event.track === "probe_recovered" ||
          event.track === "auth_recovered" ||
          event.state === "CLOSED";
        if (isClear || expiry > now) active.push(event);
      } catch {
        continue;
      }
    }
    if (active.length > 0) {
      active.sort((a, b) => a.issued_at_ms - b.issued_at_ms);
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
  const changes: { field: string; ttlMs: number; matchCircuit?: true }[] = [];
  const expiresAt =
    event.expires_at_epoch_ms ??
    event.issued_at_ms + Math.max(event.open_duration_ms, event.cooldown_duration_ms);
  const activeTtlMs = Math.max(1_000, expiresAt - event.issued_at_ms);
  const tombstoneTtlMs = MAX_HEALTH_EVENT_AGE_MS;
  const field = (track: string) => `${event.channel_id}:${track}`;
  if (event.track === "manual_reset") {
    for (const track of [
      "circuit",
      "rate_limit",
      "funding_depleted",
      "auth_quarantine",
      "quota_quarantine",
    ]) {
      changes.push({ field: field(track), ttlMs: tombstoneTtlMs });
    }
  } else if (event.track === "funding_cleared") {
    changes.push({ field: field("funding_depleted"), ttlMs: tombstoneTtlMs });
  } else if (event.track === "probe_recovered") {
    for (const track of ["circuit", "auth_quarantine", "quota_quarantine"]) {
      changes.push({ field: field(track), ttlMs: tombstoneTtlMs });
    }
  } else if (event.track === "auth_recovered") {
    changes.push({ field: field("auth_quarantine"), ttlMs: tombstoneTtlMs });
    if (event.circuit_id) {
      changes.push({ field: field("circuit"), ttlMs: tombstoneTtlMs, matchCircuit: true });
    }
  } else {
    if (
      event.track === "funding_depleted" ||
      event.track === "auth_quarantine" ||
      event.track === "quota_quarantine" ||
      event.track === "rate_limit"
    ) {
      changes.push({ field: field(event.track), ttlMs: activeTtlMs });
    }
    if (event.circuit_id && event.state === "OPEN" && event.open_duration_ms > 0) {
      changes.push({ field: field("circuit"), ttlMs: activeTtlMs });
    } else if (event.circuit_id && event.state === "CLOSED") {
      changes.push({ field: field("circuit"), ttlMs: tombstoneTtlMs, matchCircuit: true });
    }
  }
  void redis
    .send("EVAL", [
      publishHealthLua,
      "1",
      activeKey,
      JSON.stringify(payload),
      JSON.stringify(changes),
      circuitTopic,
    ])
    .catch(() => undefined);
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
      redis.send("EVAL", [writeNodeHealthLua, "1", nodeHealthKey, nodeId, JSON.stringify(report)]),
      500,
    );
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

export async function adjustRedisHourlySubsidyBudget(
  redis: RedisClient,
  key: string,
  deltaAtoms: bigint,
): Promise<bigint | null> {
  try {
    const raw = await withRedisDeadline(
      evalPermitPrepared(redis, SUBSIDY_BUDGET_ADJUST_LUA, [
        subsidyBudgetAdjustSha,
        "1",
        key,
        deltaAtoms.toString(),
        "7200",
      ]),
      500,
    );
    if (raw === null || raw === undefined) return null;
    return BigInt(String(raw));
  } catch {
    return null;
  }
}
