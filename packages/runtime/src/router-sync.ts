import {
  TRACK_ORDER,
  type ChannelActiveTrack,
  type ChannelHealthSnapshot,
  type CircuitTransition,
  type CooldownTrack,
  type InternalChannelState,
} from "./router-types.ts";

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

  if (event.track === "probe_recovered") {
    clearCooldownTrack(st, "auth_quarantine", issuedAt);
    clearCooldownTrack(st, "quota_quarantine", issuedAt);
    helpers.recomputeCooldownUntil(st);
    if (
      issuedAt >= st.circuitAt &&
      (st.cooldownUpdatedAt.auth_quarantine ?? 0) <= issuedAt &&
      (st.cooldownUpdatedAt.quota_quarantine ?? 0) <= issuedAt
    ) {
      if (st.circuitId) helpers.rememberClosed(st, st.circuitId);
      if (event.circuit_id) helpers.rememberClosed(st, event.circuit_id);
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
  for (const peerId of peerChannelIds) {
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
