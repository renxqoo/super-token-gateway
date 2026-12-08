import { computeSampleQuantile } from "@gateway/kernel";
import {
  TRACK_ORDER,
  type ChannelActiveTrack,
  type ChannelHealthSnapshot,
  type CircuitTransition,
  type CooldownTrack,
  type InternalChannelState,
} from "./router-types.ts";

const SAMPLE_RING_CAPACITY = 64;

export function pushLatencySample(st: InternalChannelState, latencyMs: number): void {
  const sample = Math.max(1, latencyMs);
  if (st.latencySamples.length < SAMPLE_RING_CAPACITY) {
    st.latencySamples.push(sample);
  } else {
    st.latencySamples[st.latencyCursor] = sample;
    st.latencyCursor = (st.latencyCursor + 1) % SAMPLE_RING_CAPACITY;
  }
}

export function pushThroughputSample(st: InternalChannelState, tps: number): void {
  if (st.tpsSamples.length < SAMPLE_RING_CAPACITY) {
    st.tpsSamples.push(tps);
  } else {
    st.tpsSamples[st.tpsCursor] = tps;
    st.tpsCursor = (st.tpsCursor + 1) % SAMPLE_RING_CAPACITY;
  }
}

export function effectiveChannelLatencyMs(st: InternalChannelState | undefined): number {
  if (!st) return 100;
  if (st.latencySamples.length < 8) return st.ewmaLatencyMs;
  const p50 = computeSampleQuantile(st.latencySamples, 0.5)!;
  const p95 = computeSampleQuantile(st.latencySamples, 0.95)!;
  return p95 > p50 * 2 ? Math.max(st.ewmaLatencyMs, 0.5 * p50 + 0.5 * p95) : st.ewmaLatencyMs;
}

export function createInitialChannelState(): InternalChannelState {
  return {
    state: "CLOSED",
    consecutiveFailures: 0,
    window: [],
    windowCursor: 0,
    ewmaLatencyMs: 100,
    ewmaTokensPerSec: 0,
    latencySamples: [],
    latencyCursor: 0,
    tpsSamples: [],
    tpsCursor: 0,
    openUntilMs: 0,
    cooldownUntilMs: 0,
    tracks: {},
    cooldownUpdatedAt: {},
    cooldownClearedAt: {},
    slowStartStartedAtMs: 0,
    slowStartUntilMs: 0,
    slowStartWindowMs: 0,
    probe: undefined,
    generation: 0,
    probeRevision: 0,
    circuitId: null,
    circuitAt: 0,
    lastEventAt: 0,
    circuitTrack: null,
    dialFailures: 0,
    dialUntilMs: 0,
    probeStartedAtMs: 0,
    backoffLevel: 0,
  };
}

export function setCooldownTrack(
  st: InternalChannelState,
  track: CooldownTrack,
  until: number,
  issuedAt: number,
): void {
  if (issuedAt < (st.cooldownClearedAt[track] ?? 0)) return;
  if (track === "auth_quarantine" || track === "quota_quarantine") st.probeRevision++;
  st.cooldownUpdatedAt[track] = Math.max(st.cooldownUpdatedAt[track] ?? 0, issuedAt);
  st.tracks[track] = Math.max(st.tracks[track] ?? 0, until);
}

export function clearCooldownTrack(
  st: InternalChannelState,
  track: CooldownTrack,
  issuedAt: number,
): void {
  st.cooldownClearedAt[track] = Math.max(st.cooldownClearedAt[track] ?? 0, issuedAt);
  if (issuedAt >= (st.cooldownUpdatedAt[track] ?? 0)) delete st.tracks[track];
}

export function resetChannelState(
  st: InternalChannelState,
  issuedAt: number,
  rememberClosed: (st: InternalChannelState, circuitId: string) => void,
): string | null {
  const prevCircuitId = st.circuitId;
  st.state = "CLOSED";
  st.consecutiveFailures = 0;
  st.window = [];
  st.windowCursor = 0;
  st.latencySamples = [];
  st.latencyCursor = 0;
  st.tpsSamples = [];
  st.tpsCursor = 0;
  st.openUntilMs = 0;
  st.circuitAt = issuedAt;
  for (const track of TRACK_ORDER) clearCooldownTrack(st, track, issuedAt);
  st.slowStartStartedAtMs = 0;
  st.slowStartUntilMs = 0;
  st.slowStartWindowMs = 0;
  st.dialFailures = 0;
  st.dialUntilMs = 0;
  st.probe = undefined;
  st.probeStartedAtMs = 0;
  st.backoffLevel = 0;
  st.generation++;
  if (prevCircuitId) {
    rememberClosed(st, prevCircuitId);
    st.circuitId = null;
  }
  st.circuitTrack = null;
  return prevCircuitId;
}

export function applyRemoteCircuitEvent(
  st: InternalChannelState,
  event: CircuitTransition,
  now: number,
  epochNow: number,
  helpers: {
    rememberClosed: (st: InternalChannelState, circuitId: string) => void;
    recomputeCooldownUntil: (st: InternalChannelState) => void;
    closeCircuit: (st: InternalChannelState, slowStartWindowMs: number, now: number) => void;
  },
): void {
  if (!Number.isFinite(event.issued_at_ms)) return;
  const issuedAt = event.issued_at_ms;
  const elapsed = Math.max(0, epochNow - issuedAt);

  if (event.track === "manual_reset") {
    if (issuedAt >= st.circuitAt) {
      resetChannelState(st, issuedAt, helpers.rememberClosed);
      if (event.circuit_id) helpers.rememberClosed(st, event.circuit_id);
    } else {
      for (const track of TRACK_ORDER) clearCooldownTrack(st, track, issuedAt);
    }
    helpers.recomputeCooldownUntil(st);
    return;
  }

  if (event.track === "funding_cleared") {
    clearCooldownTrack(st, "funding_depleted", issuedAt);
    helpers.recomputeCooldownUntil(st);
    return;
  }

  if (event.track === "probe_recovered" || event.track === "auth_recovered") {
    const inference = event.track === "probe_recovered";
    const circuitActive = st.state === "OPEN" || st.state === "HALF_OPEN";
    const authActive = (st.tracks.auth_quarantine ?? 0) > now;
    const closesCircuit =
      inference || (circuitActive ? st.circuitTrack === "auth_quarantine" : authActive);
    clearCooldownTrack(st, "auth_quarantine", issuedAt);
    if (inference) clearCooldownTrack(st, "quota_quarantine", issuedAt);
    helpers.recomputeCooldownUntil(st);
    if (event.circuit_id) helpers.rememberClosed(st, event.circuit_id);
    if (
      closesCircuit &&
      issuedAt >= st.circuitAt &&
      (st.cooldownUpdatedAt.auth_quarantine ?? 0) <= issuedAt &&
      (!inference || (st.cooldownUpdatedAt.quota_quarantine ?? 0) <= issuedAt)
    ) {
      if (st.circuitId) helpers.rememberClosed(st, st.circuitId);
      st.circuitAt = issuedAt;
      helpers.closeCircuit(st, Math.max(0, (event.slow_start_window_ms ?? 0) - elapsed), now);
    }
    return;
  }

  const duration =
    event.track === "auth_quarantine"
      ? Math.max(event.open_duration_ms, event.cooldown_duration_ms)
      : event.cooldown_duration_ms;
  const remainingCooldown = duration - elapsed;
  if (remainingCooldown > 0) {
    const track =
      event.track === "funding_depleted" ||
      event.track === "auth_quarantine" ||
      event.track === "quota_quarantine" ||
      event.track === "rate_limit"
        ? event.track
        : "rate_limit";
    setCooldownTrack(st, track, now + remainingCooldown, issuedAt);
    helpers.recomputeCooldownUntil(st);
  }

  if (!event.circuit_id || !Number.isFinite(event.issued_at_ms)) return;
  if (event.state === "CLOSED") {
    helpers.rememberClosed(st, event.circuit_id);
    if (event.circuit_id === st.circuitId && st.state !== "CLOSED") {
      const remainingSlowStart =
        event.slow_start_window_ms && event.slow_start_window_ms > elapsed
          ? event.slow_start_window_ms - elapsed
          : 0;
      helpers.closeCircuit(st, remainingSlowStart, now);
    }
  } else if (
    event.state === "OPEN" &&
    event.circuit_id !== st.circuitId &&
    (event.issued_at_ms > st.circuitAt ||
      (event.issued_at_ms === st.circuitAt && event.circuit_id > (st.circuitId ?? "")))
  ) {
    st.circuitId = event.circuit_id;
    st.circuitAt = event.issued_at_ms;
    if (st.closedCircuits?.has(event.circuit_id)) {
      helpers.closeCircuit(st, 0, now);
    } else {
      st.generation++;
      st.state = "OPEN";
      st.circuitTrack = event.track === "auth_quarantine" ? "auth_quarantine" : "circuit";
      st.openUntilMs = now + event.open_duration_ms - elapsed;
      st.slowStartStartedAtMs = 0;
      st.slowStartUntilMs = 0;
      st.slowStartWindowMs = 0;
      st.probe = undefined;
    }
  }
}

export function buildChannelHealthSnapshot(
  id: string,
  st: InternalChannelState,
  now: number,
  helpers: {
    normalizeSlowStart: (st: InternalChannelState, now: number) => void;
    windowSuccessRate: (st: InternalChannelState) => number | null;
    slowStartFactor: (st: InternalChannelState, now: number) => number;
    probeIsCurrent: (st: InternalChannelState, probe: symbol | undefined) => boolean;
  },
): ChannelHealthSnapshot {
  helpers.normalizeSlowStart(st, now);
  const activeTracks: ChannelActiveTrack[] = [];
  let primaryReason: CooldownTrack | null = null;
  let maxCooldownRemaining = 0;
  for (const track of TRACK_ORDER) {
    const until = st.tracks[track] ?? 0;
    const remaining = Math.max(0, Math.round(until - now));
    if (remaining > 0) {
      activeTracks.push({ track, remaining_ms: remaining });
      if (primaryReason === null) primaryReason = track;
      if (track !== "dial_backoff" && remaining > maxCooldownRemaining) {
        maxCooldownRemaining = remaining;
      }
    }
  }
  const openRemaining = st.state === "OPEN" ? Math.max(0, Math.round(st.openUntilMs - now)) : 0;
  const slowStartRemaining =
    st.state === "SLOW_START" ? Math.max(0, Math.round(st.slowStartUntilMs - now)) : 0;
  return {
    channel_id: id,
    state: st.state,
    consecutive_failures: st.consecutiveFailures,
    ewma_latency_ms: st.ewmaLatencyMs,
    ewma_tokens_per_sec: st.ewmaTokensPerSec,
    latency_p50_ms: computeSampleQuantile(st.latencySamples, 0.5),
    latency_p75_ms: computeSampleQuantile(st.latencySamples, 0.75),
    latency_p90_ms: computeSampleQuantile(st.latencySamples, 0.9),
    latency_p95_ms: computeSampleQuantile(st.latencySamples, 0.95),
    latency_p99_ms: computeSampleQuantile(st.latencySamples, 0.99),
    tps_p50: computeSampleQuantile(st.tpsSamples, 0.5),
    tps_p75: computeSampleQuantile(st.tpsSamples, 0.25),
    tps_p90: computeSampleQuantile(st.tpsSamples, 0.1),
    tps_p99: computeSampleQuantile(st.tpsSamples, 0.01),
    open_until_ms: st.openUntilMs,
    cooldown_until_ms: st.cooldownUntilMs,
    open_remaining_ms: openRemaining,
    cooldown_remaining_ms: maxCooldownRemaining,
    cooldown_reason: primaryReason,
    active_tracks: activeTracks,
    window_success_rate: helpers.windowSuccessRate(st),
    window_samples: st.window.length,
    slow_start_ratio: helpers.slowStartFactor(st, now),
    slow_start_remaining_ms: slowStartRemaining,
    probe_in_flight: helpers.probeIsCurrent(st, st.probe),
    backoff_level: st.backoffLevel,
  };
}
