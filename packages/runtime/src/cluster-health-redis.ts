import type { RedisClient } from "bun";
import { withRedisDeadline } from "./cluster-redis.ts";
import type { ChannelHealthSnapshot, CircuitTransition } from "./router.ts";

export type ClusterCircuitEvent = CircuitTransition & { node_id: string };

const channelTracks = new Set<string>([
  "circuit",
  "rate_limit",
  "auth_quarantine",
  "quota_quarantine",
  "dial_backoff",
  "probe_recovered",
  "execution_probe_recovered",
  "manual_reset",
  "route_quarantine_changed",
]);

export function isChannelHealthEvent(event: unknown): event is ClusterCircuitEvent {
  if (!event || typeof event !== "object") return false;
  const channel = event as Partial<ClusterCircuitEvent>;
  return (
    typeof channel.channel_id === "string" &&
    (channel.track === undefined || channelTracks.has(channel.track))
  );
}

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
  onReplay: ((events: ClusterCircuitEvent[]) => void) | undefined,
): Promise<void> {
  try {
    const raw = await withRedisDeadline(redis.send("HGETALL", [activeHealthKey]), 500);
    const entries = parseRedisHashEntries(raw);
    if (entries.length === 0) return;
    const now = Date.now();
    const active: ClusterCircuitEvent[] = [];
    const byField = new Map(entries);
    for (const [field, value] of byField) {
      if (byField.has(field + ":windows")) continue;
      try {
        const decoded: unknown = JSON.parse(value);
        for (const entry of Array.isArray(decoded) ? decoded : [decoded]) {
          if (!isChannelHealthEvent(entry)) continue;
          const event = entry;
          const expiresAt =
            event.expires_at_epoch_ms ??
            event.issued_at_ms + Math.max(event.open_duration_ms, event.cooldown_duration_ms);
          if (isHealthClearance(event) || expiresAt > now) active.push(event);
        }
      } catch {
        continue;
      }
    }
    if (active.length > 0) {
      onReplay?.(active);
    }
  } catch {
    void 0;
  }
}

function isHealthClearance(event: CircuitTransition): boolean {
  return (
    event.track === "manual_reset" ||
    event.track === "probe_recovered" ||
    event.track === "execution_probe_recovered" ||
    event.state === "CLOSED"
  );
}

const PERSIST_HEALTH_EVENT = `
local key, topic = KEYS[1], ARGV[1]
local channel, value, expires, marker = ARGV[2], ARGV[3], tonumber(ARGV[4]), ARGV[5]
local event = cjson.decode(value)
local function read(field)
  local raw = redis.call('HGET', key, channel .. ':' .. field)
  if raw then return cjson.decode(raw) end
  return nil
end
local function write(field, encoded, until_ms)
  local name = channel .. ':' .. field
  redis.call('HSET', key, name, encoded)
  redis.call('HPEXPIREAT', key, until_ms, 'FIELDS', 1, name)
end
local function until_ms(window)
  return window.expires_at_epoch_ms or
    window.issued_at_ms + math.max(window.open_duration_ms, window.cooldown_duration_ms)
end
local function windows(track)
  local history = read(track .. ':windows')
  if history then return history end
  local active = read(track)
  return active and {active} or {}
end
local function save_windows(track, pending)
  local latest_expiry, strongest = 0, nil
  for _, window in ipairs(pending) do
    if until_ms(window) > latest_expiry then
      latest_expiry, strongest = until_ms(window), window
    end
  end
  if strongest then write(track, cjson.encode(strongest), latest_expiry)
  else redis.call('HDEL', key, channel .. ':' .. track) end
  local history = track .. ':windows'
  if #pending > 1 then write(history, cjson.encode(pending), latest_expiry)
  else redis.call('HDEL', key, channel .. ':' .. history) end
end
local function covers_window(left, right)
  if until_ms(left) < until_ms(right) then return false end
  return left.issued_at_ms >= right.issued_at_ms
end
local function newer_or_equal(current, previous)
  return current.issued_at_ms >= previous.issued_at_ms
end
local function covered(clearance, active)
  return clearance and clearance.issued_at_ms >= active.issued_at_ms
    and (clearance.track ~= 'circuit' or clearance.circuit_id == active.circuit_id)
end
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
if marker ~= '' then
  local previous = read(marker)
  if not previous or newer_or_equal(event, previous) then
    local retain = event.issued_at_ms + 86400000
    for i=6,#ARGV do
      local track = ARGV[i]
      local pending = {}
      for _, window in ipairs(windows(track)) do
        local expiry = until_ms(window)
        if covered(event, window) and (string.sub(marker, 1, 15) ~= 'circuit_closed:' or window.circuit_id == event.circuit_id) then
          retain = math.max(retain, expiry)
        elseif expiry > now then
          pending[#pending + 1] = window
        end
      end
      save_windows(track, pending)
    end
    write(marker, value, retain)
  end
elseif expires > now and not covered(read('manual_reset'), event) then
  for i=6,#ARGV do
    local track = ARGV[i]
    local clearance = nil
    if track == 'auth_quarantine' or track == 'quota_quarantine' then
      clearance = read('execution_probe_recovered')
    end
    if track == 'circuit' then
      local soft, execution = read('probe_recovered'), read('execution_probe_recovered')
      clearance = covered(soft, event) and soft or execution
    end
    local closed = track == 'circuit' and read('circuit_closed:' .. event.circuit_id) or nil
    if not covered(clearance, event) and not (covered(closed, event) and closed.circuit_id == event.circuit_id) then
      if track == 'circuit' then
        local last = read(track)
        if not last or event.issued_at_ms > last.issued_at_ms
          or (event.issued_at_ms == last.issued_at_ms and event.circuit_id > last.circuit_id) then
          write(track, value, expires)
        end
      else
        local pending, dominated = {}, false
        for _, window in ipairs(windows(track)) do
          local expiry = until_ms(window)
          if expiry > now then
            if covers_window(window, event) then
              dominated = true
              pending[#pending + 1] = window
            elseif not covers_window(event, window) then
              pending[#pending + 1] = window
            end
          end
        end
        if not dominated then pending[#pending + 1] = event end
        save_windows(track, pending)
      end
    end
  end
end
return redis.call('PUBLISH', topic, value)
`;

export function publishRedisCircuitEvent(
  redis: RedisClient,
  circuitTopic: string,
  activeKey: string,
  nodeId: string,
  event: Omit<ClusterCircuitEvent, "node_id">,
): void {
  const payload: ClusterCircuitEvent = { node_id: nodeId, ...event };
  const serialized = JSON.stringify(payload);
  if (event.track === "route_quarantine_changed") {
    void redis.send("PUBLISH", [circuitTopic, serialized]).catch(() => undefined);
    return;
  }
  const sharedTracks = ["circuit", "auth_quarantine", "quota_quarantine"];
  let fields: string[] = [];
  let marker = "";
  if (event.track === "manual_reset") {
    marker = event.track;
    fields = [...sharedTracks, "rate_limit"];
  } else if (event.track === "execution_probe_recovered") {
    marker = event.track;
    fields = sharedTracks;
  } else if (event.track === "probe_recovered") {
    marker = event.track;
    fields = ["circuit"];
  } else if (event.state === "CLOSED") {
    if (event.circuit_id) marker = `circuit_closed:${event.circuit_id}`;
    fields = marker ? ["circuit"] : [];
  } else if (event.state === "OPEN" && event.circuit_id) {
    fields = event.track === "auth_quarantine" ? ["circuit", event.track] : ["circuit"];
  } else if (event.cooldown_duration_ms > 0) {
    fields = [event.track ?? "rate_limit"];
  }
  const expiresAt =
    event.expires_at_epoch_ms ??
    event.issued_at_ms + Math.max(event.open_duration_ms, event.cooldown_duration_ms);
  persistHealthEvent(
    redis,
    activeKey,
    circuitTopic,
    event.channel_id,
    serialized,
    expiresAt,
    marker,
    fields,
  );
}

function persistHealthEvent(
  redis: RedisClient,
  activeKey: string,
  topic: string,
  scope: string,
  value: string,
  expiresAt: number,
  marker: string,
  fields: string[],
): void {
  void redis
    .send("EVAL", [
      PERSIST_HEALTH_EVENT,
      "1",
      activeKey,
      topic,
      scope,
      value,
      String(expiresAt),
      marker,
      ...fields,
    ])
    .catch(() => undefined);
}

function writeExpiringHealthFields(
  redis: RedisClient,
  key: string,
  value: string,
  expiresAt: number,
  field: string,
) {
  return redis.send("EVAL", [
    `redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
     return redis.call('HPEXPIREAT', KEYS[1], ARGV[3], 'FIELDS', 1, ARGV[1])`,
    "1",
    key,
    field,
    value,
    String(expiresAt),
  ]);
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
      writeExpiringHealthFields(
        redis,
        nodeHealthKey,
        JSON.stringify(report),
        report.updated_at_ms + 60_000,
        nodeId,
      ),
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
