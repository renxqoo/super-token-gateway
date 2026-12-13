import type { RedisClient } from "bun";
import { withRedisDeadline } from "./cluster-redis.ts";
import type { ChannelHealthSnapshot, CircuitTransition } from "./router.ts";

import {
  MAX_FUNDING_DENIALS_PER_SCOPE,
  type SupplierFundingEvent,
} from "./supplier-funding-cooldowns.ts";

type FundingEnvelope = {
  supplier_funding: SupplierFundingEvent;
  funding_node_id: string;
  issued_at_ms: number;
  expires_at_epoch_ms?: number;
};

const exactUnsigned = /^(?:0|[1-9][0-9]{0,37})$/;

export function isFundingEnvelope(event: unknown): event is FundingEnvelope {
  if (!event || typeof event !== "object" || !("supplier_funding" in event)) return false;
  const { funding_node_id: node, supplier_funding: funding } = event as Partial<FundingEnvelope>;
  return (
    typeof node === "string" &&
    Boolean(
      funding &&
      typeof funding.account_id === "string" &&
      typeof funding.currency === "string" &&
      typeof funding.revision === "string" &&
      exactUnsigned.test(funding.revision) &&
      (funding.kind === "recharged" ||
        (funding.kind === "denied" &&
          typeof funding.channel_id === "string" &&
          typeof funding.rejected_atoms === "string" &&
          exactUnsigned.test(funding.rejected_atoms) &&
          Number.isFinite(funding.expires_at_epoch_ms))),
    )
  );
}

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
  onFundingReplay: (event: SupplierFundingEvent) => void,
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
          if (isFundingEnvelope(entry)) {
            const funding = entry.supplier_funding;
            if (funding.kind === "recharged" || funding.expires_at_epoch_ms > now)
              onFundingReplay(funding);
            continue;
          }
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
local function decimal_lt(left, right)
  return #left < #right or (#left == #right and left < right)
end
local function covers_window(left, right)
  if until_ms(left) < until_ms(right) then return false end
  if left.supplier_funding and right.supplier_funding then
    local a, b = left.supplier_funding, right.supplier_funding
    return not decimal_lt(a.revision, b.revision) and not decimal_lt(b.rejected_atoms, a.rejected_atoms)
  end
  return left.issued_at_ms >= right.issued_at_ms
end
local function newer_or_equal(current, previous)
  if current.supplier_funding and previous.supplier_funding then
    return not decimal_lt(current.supplier_funding.revision, previous.supplier_funding.revision)
  end
  return current.issued_at_ms >= previous.issued_at_ms
end
local function covered(clearance, active)
  if clearance and clearance.supplier_funding and active.supplier_funding then
    return decimal_lt(active.supplier_funding.revision, clearance.supplier_funding.revision)
  end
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
    if track == 'funding_depleted' then clearance = read('funding_cleared') end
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
        if event.supplier_funding and #pending > ${MAX_FUNDING_DENIALS_PER_SCOPE} then
          table.sort(pending, function(left, right)
            local a, b = left.supplier_funding, right.supplier_funding
            if a.revision ~= b.revision then return decimal_lt(b.revision, a.revision) end
            if a.rejected_atoms ~= b.rejected_atoms then return decimal_lt(a.rejected_atoms, b.rejected_atoms) end
            return until_ms(left) > until_ms(right)
          end)
          for i=#pending,${MAX_FUNDING_DENIALS_PER_SCOPE} + 1,-1 do pending[i] = nil end
        end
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

export function publishRedisSupplierFunding(
  redis: RedisClient,
  circuitTopic: string,
  activeKey: string,
  nodeId: string,
  event: SupplierFundingEvent,
): void {
  const now = Date.now();
  const expiresAt = event.kind === "denied" ? event.expires_at_epoch_ms : now;
  const payload: FundingEnvelope = {
    supplier_funding: event,
    funding_node_id: nodeId,
    issued_at_ms: now,
    expires_at_epoch_ms: expiresAt,
  };
  persistHealthEvent(
    redis,
    activeKey,
    circuitTopic,
    `supplier-funding:${event.account_id}:${event.currency}`,
    JSON.stringify(payload),
    expiresAt,
    event.kind === "recharged" ? "funding_cleared" : "",
    ["funding_depleted"],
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
