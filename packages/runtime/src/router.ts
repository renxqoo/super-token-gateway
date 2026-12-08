import type { Operation } from "@gateway/ai/values";
import { DEFAULT_AUTH_QUARANTINE_MS, DEFAULT_QUOTA_QUARANTINE_MS } from "@gateway/contracts";
import { slowStartWeightFactor } from "@gateway/kernel";
import {
  applyRemoteCircuitEvent,
  buildChannelHealthSnapshot,
  createInitialChannelState,
  effectiveChannelLatencyMs,
  pushLatencySample,
  pushThroughputSample,
  resetChannelState,
  setCooldownTrack,
  clearCooldownTrack,
} from "./router-sync.ts";
import {
  isOverrideActive,
  type AdaptiveOrdering,
  type ChannelActiveTrack,
  type ChannelHealthSnapshot,
  type ChannelRuntimeOverride,
  type CircuitEventTrack,
  type CircuitState,
  type CircuitTransition,
  type CooldownTrack,
  type InternalChannelState,
  type ProbeRecoveryScope,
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

export { LocalRateLimiter, type ChannelLoadSnapshot } from "./local-rate-limiter.ts";
export { isOverrideActive } from "./router-types.ts";
export type {
  ChannelActiveTrack,
  ChannelHealthSnapshot,
  ChannelRuntimeOverride,
  CircuitEventTrack,
  CircuitState,
  CircuitTransition,
  CooldownTrack,
  ProbeRecoveryScope,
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
    this.authQuarantineMs = options.authQuarantineMs ?? DEFAULT_AUTH_QUARANTINE_MS;
    this.quotaQuarantineMs = options.quotaQuarantineMs ?? DEFAULT_QUOTA_QUARANTINE_MS;
    this.now = options.now ?? (() => performance.now());
    this.random = options.random ?? Math.random;
    this.onStateChange = options.onStateChange;
  }

  private getOrCreate(channelId: string): InternalChannelState {
    let st = this.channels.get(channelId);
    if (!st) {
      st = createInitialChannelState();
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

  private recomputeCooldownUntil(st: InternalChannelState): void {
    const rate = st.tracks.rate_limit ?? 0;
    const funding = st.tracks.funding_depleted ?? 0;
    const auth = st.tracks.auth_quarantine ?? 0;
    const quota = st.tracks.quota_quarantine ?? 0;
    st.cooldownUntilMs = Math.max(rate, funding, auth, quota);
    st.dialUntilMs = st.tracks.dial_backoff ?? 0;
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

  private claimProbe(st: InternalChannelState, now: number): symbol {
    const probe = Symbol();
    st.state = "HALF_OPEN";
    st.probe = probe;
    st.probeStartedAtMs = now;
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
    if (
      (st.state === "CLOSED" || st.state === "SLOW_START") &&
      st.cooldownUntilMs === 0 &&
      st.dialUntilMs === 0
    ) {
      return !probe;
    }
    if (st.cooldownUntilMs > now || st.dialUntilMs > now) return false;
    if (probe) return st.state === "HALF_OPEN" && this.probeIsCurrent(st, probe, now);
    if (st.state === "CLOSED" || st.state === "SLOW_START") return true;
    return st.openUntilMs <= now && !this.probeIsCurrent(st, st.probe, now);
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
    st.circuitTrack = null;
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

  private nextEventTimestamp(st: InternalChannelState, epochNow = Date.now()): number {
    const next = Math.max(epochNow, st.lastEventAt + 1, st.circuitAt + 1);
    st.lastEventAt = next;
    return next;
  }

  private openCircuit(
    channelId: string,
    st: InternalChannelState,
    duration: number,
    track: CircuitEventTrack = "circuit",
    reason?: string,
  ): void {
    const now = this.now();
    const epochNow = this.nextEventTimestamp(st);
    st.generation++;
    st.state = "OPEN";
    st.openUntilMs = now + duration;
    st.slowStartStartedAtMs = 0;
    st.slowStartUntilMs = 0;
    st.slowStartWindowMs = 0;
    st.probe = undefined;
    st.circuitId = crypto.randomUUID();
    st.circuitAt = epochNow;
    st.circuitTrack = track === "auth_quarantine" ? "auth_quarantine" : "circuit";
    if (track === "auth_quarantine") {
      setCooldownTrack(st, track, now + duration, epochNow);
      this.recomputeCooldownUntil(st);
    }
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
      const epochNow = this.nextEventTimestamp(st);
      st.circuitAt = epochNow;
      this.closeCircuit(st, slowStartMs, now);
      if (closedCircuitId) this.rememberClosed(st, closedCircuitId);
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
      st.tracks.dial_backoff = now + 250;
      st.dialUntilMs = st.tracks.dial_backoff;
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
    const epochNow = this.nextEventTimestamp(st);
    setCooldownTrack(st, track, now + clamped, epochNow);
    this.recomputeCooldownUntil(st);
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
    clearCooldownTrack(st, track, this.nextEventTimestamp(st));
    this.recomputeCooldownUntil(st);
    return true;
  }

  clearFundingCooldownForChannels(channelIds: readonly string[]): string[] {
    const cleared: string[] = [];
    for (const channelId of channelIds) {
      if (!this.clearCooldown(channelId, "funding_depleted")) continue;
      cleared.push(channelId);
      const st = this.channels.get(channelId);
      const epochNow = st ? st.lastEventAt : Date.now();
      this.onStateChange?.({
        channel_id: channelId,
        state: st?.state ?? "CLOSED",
        circuit_id: null,
        issued_at_ms: epochNow,
        open_duration_ms: 0,
        cooldown_duration_ms: 0,
        track: "funding_cleared",
        reason: "supplier_recharged",
      });
    }
    return cleared;
  }

  watchProbeRecovery(channelId: string): () => boolean {
    const state = this.getOrCreate(channelId);
    const { generation, probeRevision } = state;
    return () => state.generation === generation && state.probeRevision === probeRevision;
  }

  markProbeRecovered(channelId: string, scope: ProbeRecoveryScope): ChannelHealthSnapshot {
    const st = this.getOrCreate(channelId);
    const now = this.now();
    const epochNow = this.nextEventTimestamp(st);
    this.normalizeSlowStart(st, now);
    const circuitActive = st.state === "OPEN" || st.state === "HALF_OPEN";
    const authActive = (st.tracks.auth_quarantine ?? 0) > now;
    const closesCircuit =
      scope === "inference" || (circuitActive ? st.circuitTrack === "auth_quarantine" : authActive);
    const prevCircuitId = closesCircuit && circuitActive ? st.circuitId : null;
    clearCooldownTrack(st, "auth_quarantine", epochNow);
    if (scope === "inference") clearCooldownTrack(st, "quota_quarantine", epochNow);
    this.recomputeCooldownUntil(st);
    const slowStartWindowMs = closesCircuit ? this.slowStartWindowMs : 0;
    if (closesCircuit) {
      st.circuitAt = epochNow;
      this.closeCircuit(st, slowStartWindowMs, now);
      if (prevCircuitId) this.rememberClosed(st, prevCircuitId);
    }
    this.onStateChange?.({
      channel_id: channelId,
      state: closesCircuit ? "CLOSED" : st.state,
      circuit_id: prevCircuitId,
      issued_at_ms: epochNow,
      open_duration_ms: 0,
      cooldown_duration_ms: 0,
      track: scope === "inference" ? "probe_recovered" : "auth_recovered",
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
      pushLatencySample(st, latencyMs);
    }
    if (kind === "rate_limit") {
      this.recordCooldown(
        channelId,
        "rate_limit",
        Math.max(1_000, retryAfterMs ?? this.defaultCooldownMs),
      );
      return;
    }
    if (kind === "quota_depleted") {
      this.recordCooldown(
        channelId,
        "quota_quarantine",
        Math.max(10_000, retryAfterMs ?? this.quotaQuarantineMs),
        "upstream_quota_depleted",
      );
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

  applyRemoteEvent(event: CircuitTransition): void {
    applyRemoteCircuitEvent(this.getOrCreate(event.channel_id), event, this.now(), Date.now(), {
      rememberClosed: (st, circuitId) => this.rememberClosed(st, circuitId),
      recomputeCooldownUntil: (st) => this.recomputeCooldownUntil(st),
      closeCircuit: (st, slowStartWindowMs, now) => this.closeCircuit(st, slowStartWindowMs, now),
    });
  }

  applyActiveAnomalySnapshot(events: readonly CircuitTransition[]): void {
    for (const event of events) {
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
    let earlyProbe: { route: T; state: InternalChannelState } | undefined;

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
          isRecovering &&
          st.cooldownUntilMs <= now &&
          st.dialUntilMs <= now &&
          !this.probeIsCurrent(st, st.probe, now) &&
          (!earlyProbe ||
            st.openUntilMs < earlyProbe.state.openUntilMs ||
            (st.openUntilMs === earlyProbe.state.openUntilMs &&
              c.priority > earlyProbe.route.priority))
        ) {
          earlyProbe = { route: c, state: st };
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
      return earlyProbe
        ? [{ route: earlyProbe.route, probe: this.claimProbe(earlyProbe.state, now) }]
        : [];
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
          for (const item of group) ordered.push({ route: item.route, probe: item.probe });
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
          const weights =
            (adaptive?.mode === "active" ? adaptiveWeights : undefined) ??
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
    const epochNow = this.nextEventTimestamp(st);
    const prevCircuitId = resetChannelState(st, epochNow, (state, id) =>
      this.rememberClosed(state, id),
    );
    this.recomputeCooldownUntil(st);
    this.onStateChange?.({
      channel_id: channelId,
      state: "CLOSED",
      circuit_id: prevCircuitId,
      issued_at_ms: epochNow,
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
