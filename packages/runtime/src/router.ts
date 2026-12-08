import type { Operation } from "@gateway/ai/values";
import { slowStartWeightFactor } from "@gateway/kernel";
import {
  applyRemoteCircuitEvent,
  clearCooldownObservation,
  createChannelState,
  effectiveChannelLatencyMs,
  observeCooldown,
  probeRecoveryVersion,
  pushLatencySample,
  pushThroughputSample,
  recomputeCooldownUntil,
  cooldownIssuedAt,
  lastCooldownObservation,
  resetIssuedAt,
  buildChannelHealthSnapshot,
  isPeerRelativeAnomaly,
  resetChannelState,
} from "./router-sync.ts";
import {
  isOverrideActive,
  TRACK_ORDER,
  type AdaptiveOrdering,
  type ChannelActiveTrack,
  type ChannelHealthSnapshot,
  type ChannelRuntimeOverride,
  type CircuitEventTrack,
  type CircuitState,
  type CircuitTransition,
  type CooldownTrack,
  type InternalChannelState,
  type RoutableCandidate,
  type RoutingAttempt,
  type SelectCandidatesOptions,
  type SmartRouterOptions,
} from "./router-types.ts";
import {
  appendWeightedCandidates,
  candidateLoadWeightFactor,
  partitionByCapacityLoad,
  pickWeighted,
} from "./weighted-candidate-order.ts";
export { LocalRateLimiter } from "./local-rate-limiter.ts";
export type {
  ChannelActiveTrack,
  ChannelHealthSnapshot,
  ChannelRuntimeOverride,
  CircuitEventTrack,
  CircuitState,
  CircuitTransition,
  CooldownTrack,
  RoutableCandidate,
  SelectCandidatesOptions,
  SmartRouterOptions,
};

export class SmartRouter {
  private readonly channels = new Map<string, InternalChannelState>();
  private readonly rrCursors = new Map<string, number>();
  private readonly failureThreshold: number;
  private readonly windowSize: number;
  private readonly errorRateThreshold: number;
  private readonly baseOpenMs: number;
  private readonly maxOpenMs: number;
  private readonly defaultCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly probeTimeoutMs: number;
  private readonly slowStartWindowMs: number;
  private readonly authQuarantineMs: number;
  private readonly quotaQuarantineMs: number;
  private readonly peerRelativeMinSamples: number;
  private readonly peerRelativeDelta: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onStateChange: SmartRouterOptions["onStateChange"];

  constructor(options: SmartRouterOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 3;
    this.windowSize = options.windowSize ?? 20;
    this.errorRateThreshold = options.errorRateThreshold ?? 0.5;
    this.baseOpenMs = options.baseOpenMs ?? 15_000;
    this.maxOpenMs = options.maxOpenMs ?? 120_000;
    this.defaultCooldownMs = options.defaultCooldownMs ?? 5_000;
    this.maxCooldownMs = options.maxCooldownMs ?? 60_000;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 30_000;
    this.slowStartWindowMs = options.slowStartWindowMs ?? 0;
    this.authQuarantineMs = options.authQuarantineMs ?? 300_000;
    this.quotaQuarantineMs = options.quotaQuarantineMs ?? 300_000;
    this.peerRelativeMinSamples = options.peerRelativeMinSamples ?? 12;
    this.peerRelativeDelta = options.peerRelativeDelta ?? 0.15;
    this.now = options.now ?? (() => performance.now());
    this.random = options.random ?? Math.random;
    this.onStateChange = options.onStateChange;
  }

  private getOrCreate(channelId: string): InternalChannelState {
    let st = this.channels.get(channelId);
    if (!st) {
      st = createChannelState();
      this.channels.set(channelId, st);
    }
    return st;
  }

  private normalizeSlowStart(st: InternalChannelState, now: number): void {
    if (st.state === "SLOW_START" && now >= st.slowStartUntilMs) {
      st.state = "CLOSED";
      st.slowStartStartedAtMs = 0;
      st.slowStartUntilMs = 0;
      st.slowStartWindowMs = 0;
    }
  }

  private pushWindow(st: InternalChannelState, success: boolean): void {
    if (st.window.length < this.windowSize) {
      st.window.push(success);
    } else {
      st.window[st.windowCursor] = success;
      st.windowCursor = (st.windowCursor + 1) % this.windowSize;
    }
  }

  private windowSuccessRate(st: InternalChannelState): number | null {
    if (st.window.length === 0) return null;
    let ok = 0;
    for (let i = 0; i < st.window.length; i++) {
      if (st.window[i]) ok++;
    }
    return ok / st.window.length;
  }

  private healthFactor(st: InternalChannelState): number {
    const rate = this.windowSuccessRate(st);
    return rate === null ? 1 : Math.max(0.1, rate);
  }

  private slowStartFactor(st: InternalChannelState, now: number): number {
    this.normalizeSlowStart(st, now);
    if (st.state !== "SLOW_START" || st.slowStartWindowMs <= 0) return 1;
    return slowStartWeightFactor(now - st.slowStartStartedAtMs, st.slowStartWindowMs);
  }

  private probeIsCurrent(
    st: InternalChannelState,
    probe: symbol | undefined,
    now = this.now(),
  ): boolean {
    return Boolean(probe && st.probe === probe && now - st.probeStartedAtMs < this.probeTimeoutMs);
  }

  private hasHardQuarantine(st: InternalChannelState, now: number): boolean {
    return (st.tracks.auth_quarantine ?? 0) > now || (st.tracks.quota_quarantine ?? 0) > now;
  }

  private softUnblockAt(st: InternalChannelState): number {
    return Math.max(
      st.state === "OPEN" ? st.openUntilMs : 0,
      st.tracks.rate_limit ?? 0,
      st.tracks.dial_backoff ?? 0,
    );
  }

  private claimProbe(st: InternalChannelState, now: number, allowSoftCooldown = false): symbol {
    const probe = Symbol();
    st.state = "HALF_OPEN";
    st.probe = probe;
    st.probeStartedAtMs = now;
    st.probeAllowsSoftCooldown = allowSoftCooldown;
    return probe;
  }

  isAvailable(channelId: string): { available: boolean; probe?: symbol } {
    const st = this.channels.get(channelId);
    if (!st) return { available: true };
    const now = this.now();
    if (!this.isChannelAvailable(st, now)) return { available: false };
    if (st.state === "CLOSED" || st.state === "SLOW_START") return { available: true };
    return { available: true, probe: this.claimProbe(st, now) };
  }

  claimProbeIfNeeded(channelId: string): { available: boolean; probe?: symbol } {
    return this.isAvailable(channelId);
  }

  peekAvailable(channelId: string, probe?: symbol): boolean {
    const st = this.channels.get(channelId);
    return !st || this.isChannelAvailable(st, this.now(), probe);
  }

  private isChannelAvailable(st: InternalChannelState, now: number, probe?: symbol): boolean {
    this.normalizeSlowStart(st, now);
    if (probe) {
      return (
        st.state === "HALF_OPEN" &&
        this.probeIsCurrent(st, probe, now) &&
        !this.hasHardQuarantine(st, now) &&
        (st.probeAllowsSoftCooldown || (st.cooldownUntilMs <= now && st.dialUntilMs <= now))
      );
    }
    if (st.cooldownUntilMs > now || st.dialUntilMs > now) return false;
    if (st.state === "OPEN") return st.openUntilMs <= now;
    return (
      st.state === "CLOSED" || st.state === "SLOW_START" || !this.probeIsCurrent(st, st.probe, now)
    );
  }

  releaseProbe(channelId: string, probe: symbol): void {
    const st = this.channels.get(channelId);
    if (st?.probe === probe) st.probe = undefined;
  }

  beginAttempt(channelId: string, probe?: symbol): RoutingAttempt {
    return { generation: this.channels.get(channelId)?.generation ?? 0, probe };
  }

  private accepts(st: InternalChannelState, attempt?: RoutingAttempt): boolean {
    this.normalizeSlowStart(st, this.now());
    if (attempt && attempt.generation !== st.generation) return false;
    if (st.state === "CLOSED" || st.state === "SLOW_START") return !attempt?.probe;
    return st.state === "HALF_OPEN" && this.probeIsCurrent(st, attempt?.probe);
  }

  private closeCircuit(st: InternalChannelState, slowStartWindowMs = 0, now = this.now()): void {
    st.generation++;
    st.openUntilMs = 0;
    st.consecutiveFailures = 0;
    st.backoffLevel = 0;
    st.probe = undefined;
    st.window.length = 0;
    st.windowCursor = 0;
    if (slowStartWindowMs > 0) {
      st.state = "SLOW_START";
      st.slowStartStartedAtMs = now;
      st.slowStartWindowMs = slowStartWindowMs;
      st.slowStartUntilMs = now + slowStartWindowMs;
    } else {
      st.state = "CLOSED";
      st.slowStartStartedAtMs = 0;
      st.slowStartWindowMs = 0;
      st.slowStartUntilMs = 0;
    }
  }

  private rememberClosed(st: InternalChannelState, circuitId: string): void {
    const closed = (st.closedCircuits ??= new Set());
    closed.add(circuitId);
    if (closed.size > 16) closed.delete(closed.values().next().value!);
  }

  private openCircuit(
    channelId: string,
    st: InternalChannelState,
    duration: number,
    track: CircuitEventTrack = "circuit",
    reason?: string,
  ): void {
    const now = this.now();
    const epochNow = Math.max(
      Date.now(),
      st.circuitClearedAt + 1,
      (st.trackClearedAt.auth_quarantine ?? 0) + 1,
    );
    st.generation++;
    st.state = "OPEN";
    st.openUntilMs = now + duration;
    st.slowStartStartedAtMs = 0;
    st.slowStartUntilMs = 0;
    st.slowStartWindowMs = 0;
    st.probe = undefined;
    st.circuitId = crypto.randomUUID();
    st.circuitAt = epochNow;
    if (track === "auth_quarantine") observeCooldown(st, track, epochNow, now + duration, now);
    recomputeCooldownUntil(st);
    this.onStateChange?.({
      channel_id: channelId,
      state: "OPEN",
      circuit_id: st.circuitId,
      issued_at_ms: st.circuitAt,
      open_duration_ms: duration,
      cooldown_duration_ms: 0,
      track,
      expires_at_epoch_ms: epochNow + duration,
      ...(reason ? { reason } : {}),
    });
  }

  recordSuccess(channelId: string, latencyMs: number, attempt?: RoutingAttempt): boolean {
    const st = this.getOrCreate(channelId);
    if (!this.accepts(st, attempt)) return false;
    const now = this.now();
    if (st.state === "HALF_OPEN") {
      const slowStartMs = this.slowStartWindowMs;
      const closedCircuitId = st.circuitId;
      this.closeCircuit(st, slowStartMs, now);
      if (closedCircuitId) this.rememberClosed(st, closedCircuitId);
      const epochNow = Math.max(Date.now(), st.circuitAt);
      this.onStateChange?.({
        channel_id: channelId,
        state: "CLOSED",
        circuit_id: closedCircuitId,
        issued_at_ms: epochNow,
        open_duration_ms: 0,
        cooldown_duration_ms: 0,
        track: slowStartMs > 0 ? "probe_recovered" : "circuit",
        ...(slowStartMs > 0
          ? { slow_start_window_ms: slowStartMs, expires_at_epoch_ms: epochNow + slowStartMs }
          : {}),
      });
    }
    st.consecutiveFailures = 0;
    st.dialFailures = 0;
    st.ewmaLatencyMs = st.ewmaLatencyMs * 0.8 + Math.max(1, latencyMs) * 0.2;
    pushLatencySample(st, latencyMs);
    this.pushWindow(st, true);
    return true;
  }

  recordDialFailure(channelId: string, attempt?: RoutingAttempt): void {
    const st = this.getOrCreate(channelId);
    if (!this.accepts(st, attempt)) return;
    if (attempt?.probe) this.releaseProbe(channelId, attempt.probe);
    const now = this.now();
    if (st.dialUntilMs > now) return;
    if (++st.dialFailures >= this.failureThreshold) {
      st.dialFailures = 0;
      this.recordCooldown(channelId, "dial_backoff", 250);
    }
  }

  recordCooldown(
    channelId: string,
    track: CooldownTrack,
    durationMs: number,
    reason?: string,
  ): void {
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const st = this.getOrCreate(channelId);
    const now = this.now();
    const clamped =
      track === "rate_limit"
        ? Math.min(this.maxCooldownMs, Math.max(1_000, durationMs))
        : Math.max(250, durationMs);
    const epochNow = cooldownIssuedAt(st, track, Date.now());
    observeCooldown(st, track, epochNow, now + clamped, now);
    recomputeCooldownUntil(st);
    if (track === "dial_backoff") return;
    this.onStateChange?.({
      channel_id: channelId,
      state: st.state === "OPEN" ? "OPEN" : "HALF_OPEN",
      circuit_id: null,
      issued_at_ms: epochNow,
      open_duration_ms: 0,
      cooldown_duration_ms: clamped,
      track,
      expires_at_epoch_ms: epochNow + clamped,
      ...(reason ? { reason } : {}),
    });
  }

  clearCooldown(channelId: string, track: CooldownTrack): boolean {
    const st = this.channels.get(channelId);
    if (!st || st.tracks[track] === undefined) return false;
    clearCooldownObservation(st, track);
    recomputeCooldownUntil(st);
    return true;
  }

  probeRecoveryVersion(channelId: string): string | undefined {
    return probeRecoveryVersion(this.channels.get(channelId), this.now());
  }

  markProbeRecovered(channelId: string, slowStartWindowMs = 60_000): ChannelHealthSnapshot {
    const st = this.getOrCreate(channelId);
    const now = this.now();
    const epochNow = Math.max(
      Date.now(),
      st.circuitAt,
      st.circuitClearedAt + 1,
      lastCooldownObservation(st, "auth_quarantine"),
      lastCooldownObservation(st, "quota_quarantine"),
    );
    const prevCircuitId = st.circuitId;
    st.circuitClearedAt = epochNow;
    st.trackClearedAt.auth_quarantine = Math.max(st.trackClearedAt.auth_quarantine ?? 0, epochNow);
    st.trackClearedAt.quota_quarantine = Math.max(
      st.trackClearedAt.quota_quarantine ?? 0,
      epochNow,
    );
    clearCooldownObservation(st, "auth_quarantine");
    clearCooldownObservation(st, "quota_quarantine");
    recomputeCooldownUntil(st);
    this.closeCircuit(st, Math.max(0, slowStartWindowMs), now);
    if (prevCircuitId) this.rememberClosed(st, prevCircuitId);
    this.onStateChange?.({
      channel_id: channelId,
      state: "CLOSED",
      circuit_id: prevCircuitId,
      issued_at_ms: epochNow,
      open_duration_ms: 0,
      cooldown_duration_ms: 0,
      track: "probe_recovered",
      ...(slowStartWindowMs > 0
        ? {
            slow_start_window_ms: slowStartWindowMs,
            expires_at_epoch_ms: epochNow + slowStartWindowMs,
          }
        : {}),
      reason: "background_probe_recovered",
    });
    return this.snapshotChannel(channelId, st, now);
  }

  recordFailure(
    channelId: string,
    kind: "retryable" | "rate_limit" | "auth_error" | "quota_depleted" | "stream_interrupted",
    retryAfterMs?: number,
    latencyMs?: number,
    attempt?: RoutingAttempt,
  ): void {
    const st = this.getOrCreate(channelId);
    if (!this.accepts(st, attempt)) return;
    st.probe = undefined;
    if (latencyMs !== undefined && latencyMs > 0) {
      st.ewmaLatencyMs = st.ewmaLatencyMs * 0.8 + latencyMs * 0.2;
    }
    if (kind === "rate_limit") {
      const cd = Math.min(
        this.maxCooldownMs,
        Math.max(1000, retryAfterMs ?? this.defaultCooldownMs),
      );
      this.recordCooldown(channelId, "rate_limit", cd);
      return;
    }
    if (kind === "quota_depleted") {
      const quarantineMs = Math.max(10_000, retryAfterMs ?? this.quotaQuarantineMs);
      this.recordCooldown(channelId, "quota_quarantine", quarantineMs, "upstream_quota_depleted");
      return;
    }
    if (kind === "auth_error") {
      const duration = Math.max(5_000, retryAfterMs ?? this.authQuarantineMs);
      st.consecutiveFailures = this.failureThreshold;
      this.openCircuit(channelId, st, duration, "auth_quarantine", "auth_error");
      return;
    }

    st.consecutiveFailures++;
    this.pushWindow(st, false);
    const failCount = st.window.filter((v) => !v).length;
    const rateTripped =
      st.window.length >= Math.min(10, this.windowSize) &&
      failCount / st.window.length > this.errorRateThreshold;

    if (
      st.state === "HALF_OPEN" ||
      st.consecutiveFailures >= this.failureThreshold ||
      rateTripped
    ) {
      const duration = Math.min(this.maxOpenMs, this.baseOpenMs * 2 ** st.backoffLevel);
      st.backoffLevel = Math.min(st.backoffLevel + 1, 5);
      this.openCircuit(channelId, st, duration, "circuit", kind);
    }
  }

  checkPeerRelativeBreaker(channelId: string, peerChannelIds: readonly string[]): boolean {
    const st = this.channels.get(channelId);
    if (!st) return false;
    this.normalizeSlowStart(st, this.now());
    if (
      !isPeerRelativeAnomaly(
        channelId,
        st,
        peerChannelIds,
        this.channels,
        this.peerRelativeMinSamples,
        this.peerRelativeDelta,
        (state) => this.windowSuccessRate(state),
      )
    ) {
      return false;
    }
    const duration = Math.min(this.maxOpenMs, this.baseOpenMs * 2 ** st.backoffLevel);
    st.backoffLevel = Math.min(st.backoffLevel + 1, 5);
    this.openCircuit(channelId, st, duration, "circuit", "peer_relative_anomaly");
    return true;
  }

  applyRemoteEvent(event: CircuitTransition): void {
    applyRemoteCircuitEvent(this.getOrCreate(event.channel_id), event, this.now(), Date.now(), {
      rememberClosed: (st, circuitId) => this.rememberClosed(st, circuitId),
      recomputeCooldownUntil: (st) => recomputeCooldownUntil(st),
      closeCircuit: (st, slowStartWindowMs, now) => this.closeCircuit(st, slowStartWindowMs, now),
    });
  }

  applyActiveAnomalySnapshot(events: readonly CircuitTransition[]): void {
    for (const event of [...events].sort((a, b) => a.issued_at_ms - b.issued_at_ms)) {
      this.applyRemoteEvent(event);
    }
  }

  selectCandidates<T extends RoutableCandidate>(
    modelKey: string,
    candidates: readonly T[],
    strategy: "WEIGHTED" | "ROUND_ROBIN" | "LEAST_LATENCY",
    operation: Operation,
    adaptive?: AdaptiveOrdering<T>,
    options?: SelectCandidatesOptions,
  ): { route: T; probe?: symbol | undefined }[] {
    const now = this.now();
    const nowEpochMs = options?.nowEpochMs ?? Date.now();
    const overrides = options?.runtimeOverrides;
    const eligible: {
      route: T;
      probe?: symbol | undefined;
      st: InternalChannelState | undefined;
      weightMultiplier: number;
    }[] = [];
    const softBlocked: {
      route: T;
      st: InternalChannelState;
      unblockAt: number;
    }[] = [];

    const deferBackupProbes = options?.deferBackupProbes === true;
    let seenRecovering: Set<string> | undefined;
    let firstPriority: number | undefined;
    let samePriority = true;
    let hasSameProto = false;
    let hasCrossProto = false;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      if (!c.enabled || !c.channel_enabled || !c.account_active) continue;
      if (!c.operations.includes(operation)) continue;
      const override = overrides?.get(c.channel_id);
      const activeOverride = isOverrideActive(override, nowEpochMs) ? override : undefined;
      if (activeOverride?.mode === "DRAINED") continue;

      const st = this.channels.get(c.channel_id);
      const isRecovering = Boolean(st && (st.state === "OPEN" || st.state === "HALF_OPEN"));
      if (st && !this.isChannelAvailable(st, now)) {
        if (
          options?.allowAllOpenFailOpen &&
          !this.hasHardQuarantine(st, now) &&
          !this.probeIsCurrent(st, st.probe, now)
        ) {
          softBlocked.push({ route: c, st, unblockAt: this.softUnblockAt(st) });
        }
        continue;
      }
      if (deferBackupProbes && isRecovering) {
        seenRecovering ??= new Set();
        if (seenRecovering.has(c.channel_id)) continue;
        seenRecovering.add(c.channel_id);
      }
      if (firstPriority === undefined) firstPriority = c.priority;
      else if (c.priority !== firstPriority) samePriority = false;
      if (c.same_protocol === true) hasSameProto = true;
      else hasCrossProto = true;
      let weightMultiplier = 1;
      if (st) weightMultiplier *= this.slowStartFactor(st, now);
      if (activeOverride?.mode === "DEWEIGHTED" && activeOverride.weight_factor > 0) {
        weightMultiplier *= activeOverride.weight_factor;
      }
      const probe = !deferBackupProbes && st && isRecovering ? this.claimProbe(st, now) : undefined;
      eligible.push({ route: c, probe, st, weightMultiplier });
    }
    if (eligible.length === 0) {
      if (options?.allowAllOpenFailOpen && softBlocked.length > 0) {
        softBlocked.sort(
          (a, b) => a.unblockAt - b.unblockAt || b.route.priority - a.route.priority,
        );
        const earliest = softBlocked[0]!;
        return [{ route: earliest.route, probe: this.claimProbe(earliest.st, now, true) }];
      }
      return [];
    }
    if (eligible.length === 1) {
      const only = eligible[0]!;
      const probe =
        only.probe ??
        (deferBackupProbes && only.st && (only.st.state === "OPEN" || only.st.state === "HALF_OPEN")
          ? this.claimProbe(only.st, now)
          : undefined);
      return [{ route: only.route, probe }];
    }

    const ordered: { route: T; probe?: symbol | undefined }[] = [];
    const firstOnly = options?.firstCandidateOnly === true;
    const firstWeightedOnly = firstOnly && strategy === "WEIGHTED";
    const finishOrdering = () => {
      if (deferBackupProbes && ordered.length > 0) {
        const first = ordered[0]!;
        const st = this.channels.get(first.route.channel_id);
        if (
          st &&
          (st.state === "OPEN" || st.state === "HALF_OPEN") &&
          this.isChannelAvailable(st, now)
        ) {
          first.probe = this.claimProbe(st, now);
        }
      }
      if (!firstOnly) return ordered;
      const first = ordered[0]!;
      for (const item of eligible) {
        if (item.probe && item.probe !== first.probe) {
          this.releaseProbe(item.route.channel_id, item.probe);
        }
      }
      return [first];
    };

    const explorationRate = Math.max(0, Math.min(0.25, options?.explorationRate ?? 0));
    const channelLoad = options?.channelLoad;

    const orderSubgroup = (
      p: number,
      suffix: string,
      rawGroup: {
        route: T;
        probe?: symbol | undefined;
        st: InternalChannelState | undefined;
        weightMultiplier: number;
      }[],
    ) => {
      if (rawGroup.length === 0 || (firstWeightedOnly && ordered.length > 0)) return;
      if (rawGroup.length === 1) {
        ordered.push({ route: rawGroup[0]!.route, probe: rawGroup[0]!.probe });
        return;
      }
      const batches = partitionByCapacityLoad(rawGroup, channelLoad);
      for (const group of batches) {
        if (firstWeightedOnly && ordered.length > 0) return;
        if (group.length === 1) {
          ordered.push({ route: group[0]!.route, probe: group[0]!.probe });
          continue;
        }
        if (strategy === "LEAST_LATENCY") {
          group.sort((a, b) => effectiveChannelLatencyMs(a.st) - effectiveChannelLatencyMs(b.st));
          for (let i = 0; i < group.length; i++) {
            const item = group[i]!;
            ordered.push({ route: item.route, probe: item.probe });
          }
        } else if (strategy === "ROUND_ROBIN") {
          const cursorKey = `${modelKey}:${p}${suffix}`;
          const cursor = this.rrCursors.get(cursorKey) ?? 0;
          this.rrCursors.set(cursorKey, (cursor + 1) % group.length);
          for (let i = 0; i < group.length; i++) {
            const item = group[(cursor + i) % group.length]!;
            ordered.push({ route: item.route, probe: item.probe });
          }
        } else {
          const factors = adaptive?.factors(group.map((item) => item.route));
          const scoredWeights =
            factors &&
            group.map(
              (item) =>
                item.route.weight *
                item.weightMultiplier *
                candidateLoadWeightFactor(channelLoad, item.route.channel_id) *
                (factors.get(item.route.id) ?? 0),
            );
          const adaptiveWeights = scoredWeights?.every(
            (weight) => Number.isFinite(weight) && weight > 0,
          )
            ? scoredWeights
            : undefined;
          let activeWeights = adaptive?.mode === "active" ? adaptiveWeights : undefined;
          if (activeWeights && explorationRate > 0 && activeWeights.length > 1) {
            const total = activeWeights.reduce((sum, weight) => sum + weight, 0);
            const floor = (total * explorationRate) / activeWeights.length;
            activeWeights = activeWeights.map((weight) => weight * (1 - explorationRate) + floor);
          }
          const weights =
            activeWeights ??
            group.map(
              (item) =>
                item.route.weight *
                item.weightMultiplier *
                candidateLoadWeightFactor(channelLoad, item.route.channel_id) *
                (item.st ? this.healthFactor(item.st) : 1),
            );
          const compareFirst =
            adaptive?.mode === "observe" && adaptiveWeights
              ? (index: number, draw: number) =>
                  adaptive.compare(index !== pickWeighted(adaptiveWeights, draw))
              : undefined;
          appendWeightedCandidates(
            group,
            weights,
            this.random,
            ordered,
            compareFirst,
            firstWeightedOnly,
          );
        }
      }
    };

    if (samePriority) {
      if (hasSameProto && hasCrossProto) {
        const sameProto: typeof eligible = [];
        const crossProto: typeof eligible = [];
        for (let i = 0; i < eligible.length; i++) {
          const item = eligible[i]!;
          if (item.route.same_protocol === true) sameProto.push(item);
          else crossProto.push(item);
        }
        orderSubgroup(firstPriority!, ":same", sameProto);
        orderSubgroup(firstPriority!, ":cross", crossProto);
      } else {
        orderSubgroup(firstPriority!, "", eligible);
      }
      return finishOrdering();
    }

    const byPriority = new Map<number, typeof eligible>();
    for (const e of eligible) {
      const group = byPriority.get(e.route.priority);
      if (group) group.push(e);
      else byPriority.set(e.route.priority, [e]);
    }
    const priorities = [...byPriority.keys()].sort((a, b) => b - a);

    for (const p of priorities) {
      const group = byPriority.get(p)!;
      const sameProto = group.filter((item) => item.route.same_protocol === true);
      if (sameProto.length > 0 && sameProto.length < group.length) {
        const crossProto = group.filter((item) => item.route.same_protocol !== true);
        orderSubgroup(p, ":same", sameProto);
        orderSubgroup(p, ":cross", crossProto);
      } else {
        orderSubgroup(p, "", group);
      }
    }
    return finishOrdering();
  }

  recordThroughput(channelId: string, outputTokens: number, durationMs: number): void {
    if (!Number.isFinite(outputTokens) || outputTokens <= 0) return;
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    const st = this.getOrCreate(channelId);
    const tps = outputTokens / (durationMs / 1000);
    st.ewmaTokensPerSec = st.ewmaTokensPerSec <= 0 ? tps : st.ewmaTokensPerSec * 0.7 + tps * 0.3;
    pushThroughputSample(st, tps);
  }

  resetChannel(channelId: string): ChannelHealthSnapshot {
    const st = this.getOrCreate(channelId);
    const now = this.now();
    const issuedAt = resetIssuedAt(st, Date.now());
    const prevCircuitId = resetChannelState(st, (state, id) => this.rememberClosed(state, id));
    st.manualResetAt = st.circuitClearedAt = issuedAt;
    for (const track of TRACK_ORDER) st.trackClearedAt[track] = issuedAt;
    this.onStateChange?.({
      channel_id: channelId,
      state: "CLOSED",
      circuit_id: prevCircuitId,
      issued_at_ms: issuedAt,
      open_duration_ms: 0,
      cooldown_duration_ms: 0,
      track: "manual_reset",
      reason: "manual_reset",
    });
    return this.snapshotChannel(channelId, st, now);
  }

  private snapshotChannel(
    id: string,
    st: InternalChannelState,
    now: number,
  ): ChannelHealthSnapshot {
    return buildChannelHealthSnapshot(id, st, now, {
      normalizeSlowStart: (state, t) => this.normalizeSlowStart(state, t),
      windowSuccessRate: (state) => this.windowSuccessRate(state),
      slowStartFactor: (state, t) => this.slowStartFactor(state, t),
      probeIsCurrent: (state, probe) => this.probeIsCurrent(state, probe),
    });
  }

  snapshotChannelById(channelId: string): ChannelHealthSnapshot | null {
    const st = this.channels.get(channelId);
    if (!st) return null;
    return this.snapshotChannel(channelId, st, this.now());
  }

  snapshot(): ChannelHealthSnapshot[] {
    const now = this.now();
    const out: ChannelHealthSnapshot[] = [];
    for (const [id, st] of this.channels) {
      out.push(this.snapshotChannel(id, st, now));
    }
    return out;
  }
}
