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

export function resetChannelState(
  st: InternalChannelState,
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
  st.cooldownUntilMs = 0;
  st.tracks = {};
  st.trackObservations = {};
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
  return prevCircuitId;
}

export function observeCooldown(
  st: InternalChannelState,
  track: CooldownTrack,
  issuedAt: number,
  until: number,
  now: number,
): void {
  if (issuedAt <= (st.trackClearedAt[track] ?? 0) || until <= now) return;
  const observations = (st.trackObservations[track] ?? []).filter((item) => item.until > now);
  if (observations.some((item) => item.issuedAt >= issuedAt && item.until >= until)) return;
  const relevant = observations.filter((item) => item.issuedAt > issuedAt || item.until > until);
  relevant.push({ issuedAt, until });
  st.trackObservations[track] = relevant;
  st.tracks[track] = Math.max(st.tracks[track] ?? 0, until);
}

export function lastCooldownObservation(st: InternalChannelState, track: CooldownTrack): number {
  return (st.trackObservations[track] ?? []).reduce(
    (latest, item) => Math.max(latest, item.issuedAt),
    0,
  );
}

export function recomputeCooldownUntil(st: InternalChannelState): void {
  const rate = st.tracks.rate_limit ?? 0;
  const auth = st.tracks.auth_quarantine ?? 0;
  const quota = st.tracks.quota_quarantine ?? 0;
  st.cooldownUntilMs = Math.max(rate, auth, quota);
  st.dialUntilMs = st.tracks.dial_backoff ?? 0;
}
export function probeRecoveryVersion(
  st: InternalChannelState | undefined,
  now: number,
): string | undefined {
  if (!st) return undefined;
  const circuit = st.state === "OPEN" || st.state === "HALF_OPEN" ? st.circuitId : null;
  const auth =
    (st.tracks.auth_quarantine ?? 0) > now ? lastCooldownObservation(st, "auth_quarantine") : 0;
  const quota =
    (st.tracks.quota_quarantine ?? 0) > now ? lastCooldownObservation(st, "quota_quarantine") : 0;
  return circuit || auth || quota ? `${circuit ?? ""}:${auth}:${quota}` : undefined;
}

export function cooldownIssuedAt(
  st: InternalChannelState,
  track: CooldownTrack,
  epochNow: number,
): number {
  return Math.max(
    epochNow,
    (st.trackClearedAt[track] ?? 0) + 1,
    track === "auth_quarantine" || track === "quota_quarantine"
      ? lastCooldownObservation(st, track) + 1
      : 0,
  );
}

export function resetIssuedAt(st: InternalChannelState, now: number): number {
  return TRACK_ORDER.reduce(
    (latest, track) =>
      Math.max(latest, lastCooldownObservation(st, track), st.trackClearedAt[track] ?? 0),
    Math.max(now, st.circuitAt, st.circuitClearedAt + 1),
  );
}

export function clearCooldownObservation(st: InternalChannelState, track: CooldownTrack): void {
  delete st.tracks[track];
  delete st.trackObservations[track];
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
  const elapsed = Number.isFinite(event.issued_at_ms)
    ? Math.max(0, epochNow - event.issued_at_ms)
    : 0;

  const issuedAt = Number.isFinite(event.issued_at_ms) ? event.issued_at_ms : epochNow;
  const clearTrack = (track: CooldownTrack) => {
    if ((st.trackClearedAt[track] ?? 0) >= issuedAt) return;
    st.trackClearedAt[track] = issuedAt;
    const remaining = (st.trackObservations[track] ?? []).filter(
      (item) => item.issuedAt > issuedAt && item.until > now,
    );
    if (!remaining.length) clearCooldownObservation(st, track);
    else {
      st.trackObservations[track] = remaining;
      st.tracks[track] = remaining.reduce((expiry, item) => Math.max(expiry, item.until), 0);
    }
  };

  if (event.track === "manual_reset") {
    if (event.circuit_id) helpers.rememberClosed(st, event.circuit_id);
    if (
      issuedAt >= st.circuitClearedAt &&
      issuedAt >= st.circuitAt &&
      issuedAt > st.manualResetAt
    ) {
      const { tracks, trackObservations } = st;
      resetChannelState(st, helpers.rememberClosed);
      st.tracks = tracks;
      st.trackObservations = trackObservations;
    }
    st.circuitClearedAt = Math.max(st.circuitClearedAt, issuedAt);
    st.manualResetAt = Math.max(st.manualResetAt, issuedAt);
    for (const track of TRACK_ORDER) clearTrack(track);
    helpers.recomputeCooldownUntil(st);
    return;
  }

  const remainingCooldown =
    event.expires_at_epoch_ms !== undefined &&
    Number.isFinite(event.expires_at_epoch_ms) &&
    event.cooldown_duration_ms > 0
      ? event.expires_at_epoch_ms - epochNow
      : event.cooldown_duration_ms - elapsed;

  if (remainingCooldown > 0) {
    const track: CooldownTrack =
      event.track === "auth_quarantine" ||
      event.track === "quota_quarantine" ||
      event.track === "rate_limit"
        ? event.track
        : "rate_limit";
    observeCooldown(st, track, issuedAt, now + remainingCooldown, now);
    helpers.recomputeCooldownUntil(st);
  }

  if (event.track === "probe_recovered" || event.track === "execution_probe_recovered") {
    if (event.track === "execution_probe_recovered") {
      clearTrack("auth_quarantine");
      clearTrack("quota_quarantine");
    }
    helpers.recomputeCooldownUntil(st);
    if (issuedAt <= st.circuitClearedAt) return;
    st.circuitClearedAt = issuedAt;
    if (issuedAt >= st.circuitAt && st.state !== "SLOW_START") {
      if (st.circuitId) helpers.rememberClosed(st, st.circuitId);
      if (event.circuit_id) helpers.rememberClosed(st, event.circuit_id);
      const remainingSlowStart =
        event.slow_start_window_ms && event.slow_start_window_ms > elapsed
          ? event.slow_start_window_ms - elapsed
          : 0;
      helpers.closeCircuit(st, remainingSlowStart, now);
    }
    return;
  }

  if (event.track === "auth_quarantine" && event.state === "OPEN" && event.circuit_id) {
    observeCooldown(st, "auth_quarantine", issuedAt, now + event.open_duration_ms - elapsed, now);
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
    issuedAt > st.circuitClearedAt &&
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

export function isPeerRelativeAnomaly(
  channelId: string,
  st: InternalChannelState,
  peerChannelIds: readonly string[],
  channels: ReadonlyMap<string, InternalChannelState>,
  minSamples: number,
  delta: number,
  windowSuccessRate: (state: InternalChannelState) => number | null,
): boolean {
  if (st.state !== "CLOSED" && st.state !== "SLOW_START") return false;
  if (st.window.length < minSamples) return false;
  const selfRate = windowSuccessRate(st);
  if (selfRate === null) return false;
  const selfFailRate = 1 - selfRate;
  const peerFailRates: number[] = [];
  for (const peerId of new Set(peerChannelIds)) {
    if (peerId === channelId) continue;
    const peer = channels.get(peerId);
    if (!peer || peer.window.length < minSamples) continue;
    const rate = windowSuccessRate(peer);
    if (rate !== null) peerFailRates.push(1 - rate);
  }
  if (peerFailRates.length < 2) return false;
  peerFailRates.sort((a, b) => a - b);
  const mid = Math.floor(peerFailRates.length / 2);
  const median =
    peerFailRates.length % 2 === 0
      ? (peerFailRates[mid - 1]! + peerFailRates[mid]!) / 2
      : peerFailRates[mid]!;
  return selfFailRate - median > delta;
}

export function createChannelState(): InternalChannelState {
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
    trackObservations: {},
    trackClearedAt: {},
    circuitClearedAt: 0,
    manualResetAt: 0,
    slowStartStartedAtMs: 0,
    slowStartUntilMs: 0,
    slowStartWindowMs: 0,
    probe: undefined,
    generation: 0,
    circuitId: null,
    circuitAt: 0,
    dialFailures: 0,
    dialUntilMs: 0,
    probeStartedAtMs: 0,
    probeAllowsSoftCooldown: false,
    backoffLevel: 0,
  };
}
