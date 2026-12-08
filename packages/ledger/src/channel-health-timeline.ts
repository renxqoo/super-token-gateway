import type { SQL } from "bun";
import type { ChannelHealthWindow } from "./channel-health.ts";

export type ChannelHealthStatusSlotState = "ok" | "degraded" | "outage" | "empty";

export type ChannelHealthStatusSlot = {
  bucket_start: string;
  bucket_end: string;
  status: ChannelHealthStatusSlotState;
  attempts: number;
  complete_deliveries: number;
  channel_failures: number;
  rate_limited_429: number;
  complete_rate: number | null;
  failover_out: number;
};

export type RouteHealthRollupTimeline = {
  channel_id: string;
  model: string;
  attempts_total: number;
  complete_deliveries: number;
  channel_failures_total: number;
  rate_limited_429: number;
  complete_rate: number | null;
  failover_out_total: number;
  subsidy_loss_atoms: string;
  timeline: ChannelHealthStatusSlot[];
};

const TIMELINE_GRID: Record<ChannelHealthWindow, { slots: number; slotMs: number }> = {
  "15m": { slots: 15, slotMs: 60_000 },
  "1h": { slots: 60, slotMs: 60_000 },
  "6h": { slots: 60, slotMs: 6 * 60_000 },
  "24h": { slots: 60, slotMs: 24 * 60_000 },
  "7d": { slots: 56, slotMs: 3 * 60 * 60_000 },
};

type RawTimelineSlotRow = {
  channel_id: string;
  model: string;
  slot_index: string | number;
  attempts_total: string | number;
  complete_deliveries: string | number;
  channel_failures: string | number;
  rate_limited_429: string | number;
  failover_out_total: string | number;
  subsidy_loss_atoms: string;
};

export function classifyHealthSlotStatus(
  attempts: number,
  completeDeliveries: number,
  channelFailures: number,
): ChannelHealthStatusSlotState {
  if (attempts <= 0) return "empty";
  const upstreamTotal = completeDeliveries + channelFailures;
  if (upstreamTotal <= 0) return "ok";
  const ratio = completeDeliveries / upstreamTotal;
  if (ratio >= 0.95) return "ok";
  if (ratio >= 0.7) return "degraded";
  return "outage";
}

export function buildEmptyStatusTimeline(
  window: ChannelHealthWindow,
  nowMs = Date.now(),
): ChannelHealthStatusSlot[] {
  const { slots, slotMs } = TIMELINE_GRID[window];
  const endMs = Math.floor(nowMs / slotMs) * slotMs + slotMs;
  const startMs = endMs - slots * slotMs;
  return Array.from({ length: slots }, (_, index) => ({
    bucket_start: new Date(startMs + index * slotMs).toISOString(),
    bucket_end: new Date(startMs + (index + 1) * slotMs).toISOString(),
    status: "empty",
    attempts: 0,
    complete_deliveries: 0,
    channel_failures: 0,
    rate_limited_429: 0,
    complete_rate: null,
    failover_out: 0,
  }));
}

function addIntoSlot(
  slot: ChannelHealthStatusSlot,
  attempts: number,
  completeDeliveries: number,
  channelFailures: number,
  rateLimited429: number,
  failoverOut: number,
) {
  slot.attempts += attempts;
  slot.complete_deliveries += completeDeliveries;
  slot.channel_failures += channelFailures;
  slot.rate_limited_429 += rateLimited429;
  slot.failover_out += failoverOut;
  slot.complete_rate = slot.attempts > 0 ? slot.complete_deliveries / slot.attempts : null;
  slot.status = classifyHealthSlotStatus(
    slot.attempts,
    slot.complete_deliveries,
    slot.channel_failures,
  );
}

export async function queryChannelStatusTimelines(
  db: SQL,
  query: {
    window: ChannelHealthWindow;
    channel_id?: string | undefined;
    model?: string | undefined;
    node_id?: string | undefined;
  },
  nowMs: number,
): Promise<{
  byChannel: Map<string, ChannelHealthStatusSlot[]>;
  byRoute: Map<string, RouteHealthRollupTimeline>;
}> {
  const { slots, slotMs } = TIMELINE_GRID[query.window];
  const endMs = Math.floor(nowMs / slotMs) * slotMs + slotMs;
  const startMs = endMs - slots * slotMs;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();
  const slotSeconds = Math.floor(slotMs / 1000);
  const channelId = query.channel_id ?? null;
  const model = query.model ?? null;
  const nodeId = query.node_id ?? null;

  const slotRows = await db<RawTimelineSlotRow[]>`
    SELECT
      channel_id,
      model,
      FLOOR(EXTRACT(EPOCH FROM (bucket_minute - ${startIso}::timestamptz)) / ${slotSeconds})::int AS slot_index,
      SUM(attempts_total) AS attempts_total,
      SUM(complete_deliveries) AS complete_deliveries,
      SUM(
        connect_failures + funding_failures + quota_depleted_failures + auth_failures +
        rate_limit_failures + saturated_failures + upstream_5xx_failures +
        logical_stream_failures + first_content_timeouts + stream_interruptions
      ) AS channel_failures,
      SUM(rate_limit_failures) AS rate_limited_429,
      SUM(failover_out_total) AS failover_out_total,
      SUM(subsidy_loss_atoms)::text AS subsidy_loss_atoms
    FROM public.channel_health_minute_rollups
    WHERE bucket_minute >= ${startIso}::timestamptz
      AND bucket_minute < ${endIso}::timestamptz
      AND (${channelId}::uuid IS NULL OR channel_id = ${channelId}::uuid)
      AND (${model}::text IS NULL OR model = ${model}::text)
      AND (${nodeId}::text IS NULL OR node_id = ${nodeId}::text)
    GROUP BY 1, 2, 3
    ORDER BY 1, 2, 3
  `;

  const byChannel = new Map<string, ChannelHealthStatusSlot[]>();
  const ensureChannelTimeline = (id: string) => {
    let list = byChannel.get(id);
    if (!list) {
      list = buildEmptyStatusTimeline(query.window, nowMs);
      byChannel.set(id, list);
    }
    return list;
  };

  type RouteAcc = {
    channel_id: string;
    model: string;
    attempts_total: number;
    complete_deliveries: number;
    channel_failures_total: number;
    rate_limited_429: number;
    failover_out_total: number;
    subsidy_loss_atoms: bigint;
    timeline: ChannelHealthStatusSlot[];
  };
  const routeAccMap = new Map<string, RouteAcc>();
  const ensureRouteAcc = (chId: string, modelName: string) => {
    const key = `${chId}\0${modelName}`;
    let entry = routeAccMap.get(key);
    if (!entry) {
      entry = {
        channel_id: chId,
        model: modelName,
        attempts_total: 0,
        complete_deliveries: 0,
        channel_failures_total: 0,
        rate_limited_429: 0,
        failover_out_total: 0,
        subsidy_loss_atoms: 0n,
        timeline: buildEmptyStatusTimeline(query.window, nowMs),
      };
      routeAccMap.set(key, entry);
    }
    return entry;
  };

  for (const sr of slotRows) {
    const idx = Number(sr.slot_index);
    if (idx < 0 || idx >= slots) continue;
    const attempts = Number(sr.attempts_total);
    const completeDeliveries = Number(sr.complete_deliveries);
    const channelFailures = Number(sr.channel_failures);
    const rateLimited429 = Number(sr.rate_limited_429);
    const failoverOut = Number(sr.failover_out_total);
    const subsidyAtoms = BigInt(sr.subsidy_loss_atoms || "0");

    addIntoSlot(
      ensureChannelTimeline(sr.channel_id)[idx]!,
      attempts,
      completeDeliveries,
      channelFailures,
      rateLimited429,
      failoverOut,
    );

    const routeAcc = ensureRouteAcc(sr.channel_id, sr.model);
    routeAcc.attempts_total += attempts;
    routeAcc.complete_deliveries += completeDeliveries;
    routeAcc.channel_failures_total += channelFailures;
    routeAcc.rate_limited_429 += rateLimited429;
    routeAcc.failover_out_total += failoverOut;
    routeAcc.subsidy_loss_atoms += subsidyAtoms;
    addIntoSlot(
      routeAcc.timeline[idx]!,
      attempts,
      completeDeliveries,
      channelFailures,
      rateLimited429,
      failoverOut,
    );
  }

  const byRoute = new Map<string, RouteHealthRollupTimeline>();
  for (const [key, acc] of routeAccMap) {
    byRoute.set(key, {
      channel_id: acc.channel_id,
      model: acc.model,
      attempts_total: acc.attempts_total,
      complete_deliveries: acc.complete_deliveries,
      channel_failures_total: acc.channel_failures_total,
      rate_limited_429: acc.rate_limited_429,
      complete_rate: acc.attempts_total > 0 ? acc.complete_deliveries / acc.attempts_total : null,
      failover_out_total: acc.failover_out_total,
      subsidy_loss_atoms: acc.subsidy_loss_atoms.toString(),
      timeline: acc.timeline,
    });
  }

  return { byChannel, byRoute };
}
