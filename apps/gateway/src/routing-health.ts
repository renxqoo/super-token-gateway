import type { CatalogChannel, CatalogChannelKey, GatewaySnapshot } from "./snapshot.ts";

export type KeyCooldownChangeEvent = {
  readonly channelKeyId: string;
  readonly cooldownUntilMs: number | null;
  readonly consecutiveFailures: number;
  readonly lastErrorCode: string | null;
};

export type ChannelMetricsView = {
  readonly ewmaTtftMs: number;
  readonly ewmaTps: number;
  readonly successRate: number;
  readonly samples: number;
};

type KeyHealthState = {
  cooldownUntilMs: number;
  consecutiveFailures: number;
  backoffLevel: number;
  lastErrorCode: string | null;
  lastFailureAtMs: number;
  source: "local" | "snapshot";
};

type ClearedCooldownRecord = {
  readonly clearedAtMs: number;
  readonly clearedUntilMs: number;
};

type ChannelMetricState = {
  ewmaTtftMs: number;
  ewmaTps: number;
  window: boolean[];
  windowCursor: number;
  samples: number;
};

const METRIC_WINDOW_SIZE = 32;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 300_000;
const BASE_ERROR_COOLDOWN_MS = 15_000;
const MAX_ERROR_COOLDOWN_MS = 120_000;
const AUTH_ERROR_COOLDOWN_MS = 300_000;
const FAILURE_DECAY_WINDOW_MS = 300_000;

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export class RoutingHealthTracker {
  private readonly keyHealth = new Map<string, KeyHealthState>();
  private readonly keyClearedAtMs = new Map<string, ClearedCooldownRecord>();
  private readonly channelMetrics = new Map<string, ChannelMetricState>();
  private readonly keyCursors = new Map<string, number>();
  private readonly appliedResetMs = new Map<string, number>();
  private readonly now: () => number;
  private readonly onKeyCooldownChange: ((event: KeyCooldownChangeEvent) => void) | undefined;

  constructor(options?: {
    now?: (() => number) | undefined;
    onKeyCooldownChange?: ((event: KeyCooldownChangeEvent) => void) | undefined;
  }) {
    this.now = options?.now ?? (() => Date.now());
    this.onKeyCooldownChange = options?.onKeyCooldownChange;
  }

  get currentNowMs(): number {
    return this.now();
  }

  syncSnapshotCooldowns(snapshot: GatewaySnapshot): void {
    const nowMs = this.now();
    const activeKeyIds = new Set<string>();
    const activeChannelIds = new Set<string>();
    for (const channel of snapshot.channelsById.values()) {
      activeChannelIds.add(channel.id);
      const resetMs = channel.lastCircuitResetAtMs ?? 0;
      const prevResetMs = this.appliedResetMs.get(channel.id) ?? 0;
      const forceResetChannel = resetMs > 0 && resetMs > prevResetMs;
      if (forceResetChannel) {
        this.appliedResetMs.set(channel.id, resetMs);
      }
      for (const key of channel.keys) {
        activeKeyIds.add(key.id);
        const existing = this.keyHealth.get(key.id);
        if (forceResetChannel) {
          this.keyHealth.delete(key.id);
          this.keyClearedAtMs.set(key.id, {
            clearedAtMs: Math.max(nowMs, resetMs),
            clearedUntilMs: Math.max(existing?.cooldownUntilMs ?? 0, key.cooldownUntilMs),
          });
          continue;
        }
        if (key.cooldownUntilMs > nowMs) {
          const cleared = this.keyClearedAtMs.get(key.id);
          if (
            cleared &&
            (snapshot.loadedAtMs <= cleared.clearedAtMs ||
              (cleared.clearedUntilMs > 0 && key.cooldownUntilMs <= cleared.clearedUntilMs))
          ) {
            continue;
          }
          this.keyClearedAtMs.delete(key.id);
          if (!existing || existing.cooldownUntilMs < key.cooldownUntilMs) {
            this.keyHealth.set(key.id, {
              cooldownUntilMs: key.cooldownUntilMs,
              consecutiveFailures: Math.max(
                existing?.consecutiveFailures ?? 0,
                key.consecutiveFailures,
              ),
              backoffLevel: existing?.backoffLevel ?? 0,
              lastErrorCode: key.lastErrorCode,
              lastFailureAtMs: existing?.lastFailureAtMs ?? nowMs,
              source: "snapshot",
            });
          }
        } else {
          if (existing?.source === "snapshot") {
            this.keyHealth.delete(key.id);
          } else if (
            existing &&
            existing.cooldownUntilMs <= nowMs &&
            existing.lastFailureAtMs > 0 &&
            nowMs - existing.lastFailureAtMs >= FAILURE_DECAY_WINDOW_MS
          ) {
            this.keyHealth.delete(key.id);
          }
          this.keyClearedAtMs.delete(key.id);
        }
      }
    }
    for (const keyId of this.keyHealth.keys()) {
      if (!activeKeyIds.has(keyId)) this.keyHealth.delete(keyId);
    }
    for (const keyId of this.keyClearedAtMs.keys()) {
      if (!activeKeyIds.has(keyId)) this.keyClearedAtMs.delete(keyId);
    }
    for (const channelId of this.channelMetrics.keys()) {
      if (!activeChannelIds.has(channelId)) this.channelMetrics.delete(channelId);
    }
    for (const channelId of this.keyCursors.keys()) {
      if (!activeChannelIds.has(channelId)) this.keyCursors.delete(channelId);
    }
    for (const channelId of this.appliedResetMs.keys()) {
      if (!activeChannelIds.has(channelId)) this.appliedResetMs.delete(channelId);
    }
  }

  isKeyInCooldown(key: CatalogChannelKey, nowMs = this.now()): boolean {
    const state = this.keyHealth.get(key.id);
    const localUntil = state?.cooldownUntilMs ?? 0;
    if (localUntil > nowMs) return true;
    const cleared = this.keyClearedAtMs.get(key.id);
    if (cleared) {
      if (cleared.clearedUntilMs === 0 || key.cooldownUntilMs <= cleared.clearedUntilMs) {
        return false;
      }
    }
    return key.cooldownUntilMs > nowMs;
  }

  getKeyCooldownUntilMs(keyId: string): number {
    return this.keyHealth.get(keyId)?.cooldownUntilMs ?? 0;
  }

  private getOrDecayKeyState(keyId: string, nowMs: number): KeyHealthState {
    const existing = this.keyHealth.get(keyId);
    if (!existing) {
      return {
        cooldownUntilMs: 0,
        consecutiveFailures: 0,
        backoffLevel: 0,
        lastErrorCode: null,
        lastFailureAtMs: 0,
        source: "local",
      };
    }
    if (
      existing.lastFailureAtMs > 0 &&
      nowMs - existing.lastFailureAtMs >= FAILURE_DECAY_WINDOW_MS
    ) {
      existing.consecutiveFailures = 0;
      existing.backoffLevel = 0;
      if (existing.cooldownUntilMs <= nowMs) {
        existing.cooldownUntilMs = 0;
      }
    }
    return existing;
  }

  recordKeyRateLimit(keyId: string, retryAfterMs?: number): number {
    const nowMs = this.now();
    this.keyClearedAtMs.delete(keyId);
    const state = this.getOrDecayKeyState(keyId, nowMs);
    const defaultDuration = Math.min(
      MAX_RATE_LIMIT_COOLDOWN_MS,
      DEFAULT_RATE_LIMIT_COOLDOWN_MS * 2 ** state.backoffLevel,
    );
    const durationMs =
      retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, Math.max(1_000, Math.trunc(retryAfterMs)))
        : defaultDuration;
    state.consecutiveFailures += 1;
    state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    state.cooldownUntilMs = nowMs + durationMs;
    state.lastErrorCode = "rate_limit_429";
    state.lastFailureAtMs = nowMs;
    state.source = "local";
    this.keyHealth.set(keyId, state);
    this.onKeyCooldownChange?.({
      channelKeyId: keyId,
      cooldownUntilMs: state.cooldownUntilMs,
      consecutiveFailures: state.consecutiveFailures,
      lastErrorCode: state.lastErrorCode,
    });
    return state.cooldownUntilMs;
  }

  recordKeyFailure(keyId: string, kind: "5xx" | "auth" | "network", errorCode: string): number {
    const nowMs = this.now();
    this.keyClearedAtMs.delete(keyId);
    const state = this.getOrDecayKeyState(keyId, nowMs);
    state.consecutiveFailures += 1;
    state.lastErrorCode = errorCode;
    state.lastFailureAtMs = nowMs;
    state.source = "local";
    if (kind === "auth") {
      state.cooldownUntilMs = nowMs + AUTH_ERROR_COOLDOWN_MS;
      state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    } else if (state.consecutiveFailures >= 2) {
      const durationMs = Math.min(
        MAX_ERROR_COOLDOWN_MS,
        BASE_ERROR_COOLDOWN_MS * 2 ** state.backoffLevel,
      );
      state.cooldownUntilMs = nowMs + durationMs;
      state.backoffLevel = Math.min(state.backoffLevel + 1, 4);
    }
    this.keyHealth.set(keyId, state);
    this.onKeyCooldownChange?.({
      channelKeyId: keyId,
      cooldownUntilMs: state.cooldownUntilMs > 0 ? state.cooldownUntilMs : null,
      consecutiveFailures: state.consecutiveFailures,
      lastErrorCode: state.lastErrorCode,
    });
    return state.cooldownUntilMs;
  }

  recordKeySuccess(keyId: string): void {
    const nowMs = this.now();
    const existing = this.keyHealth.get(keyId);
    this.keyClearedAtMs.set(keyId, {
      clearedAtMs: nowMs,
      clearedUntilMs: existing?.cooldownUntilMs ?? 0,
    });
    if (!existing) return;
    this.keyHealth.delete(keyId);
    this.onKeyCooldownChange?.({
      channelKeyId: keyId,
      cooldownUntilMs: null,
      consecutiveFailures: 0,
      lastErrorCode: null,
    });
  }

  recordChannelSuccess(channelId: string, ttftMs: number, outputTokens = 0, durationMs = 0): void {
    const state = this.getOrCreateMetrics(channelId);
    const safeTtft = Number.isFinite(ttftMs) && ttftMs > 0 ? ttftMs : 1;
    state.ewmaTtftMs = state.samples === 0 ? safeTtft : state.ewmaTtftMs * 0.75 + safeTtft * 0.25;
    if (outputTokens > 0 && durationMs > 0) {
      const tps = outputTokens / (durationMs / 1000);
      if (Number.isFinite(tps) && tps > 0) {
        state.ewmaTps = state.ewmaTps <= 0 ? tps : state.ewmaTps * 0.7 + tps * 0.3;
      }
    }
    this.pushChannelOutcome(state, true);
  }

  recordChannelFailure(channelId: string): void {
    const state = this.getOrCreateMetrics(channelId);
    this.pushChannelOutcome(state, false);
  }

  getChannelMetrics(channelId: string): ChannelMetricsView {
    const state = this.channelMetrics.get(channelId);
    if (!state || state.window.length === 0) {
      return { ewmaTtftMs: 250, ewmaTps: 0, successRate: 1, samples: 0 };
    }
    let ok = 0;
    for (let i = 0; i < state.window.length; i++) {
      if (state.window[i]) ok += 1;
    }
    return {
      ewmaTtftMs: state.ewmaTtftMs,
      ewmaTps: state.ewmaTps,
      successRate: ok / state.window.length,
      samples: state.samples,
    };
  }

  hasHealthyKey(channel: CatalogChannel, nowMs = this.now()): boolean {
    return channel.keys.some(
      (key) => key.enabled && key.weight > 0 && !this.isKeyInCooldown(key, nowMs),
    );
  }

  selectHealthyKeys(channel: CatalogChannel, nowMs = this.now()): CatalogChannelKey[] {
    const healthy = channel.keys.filter(
      (key) => key.enabled && key.weight > 0 && !this.isKeyInCooldown(key, nowMs),
    );
    if (healthy.length <= 1) return healthy;
    const sorted = [...healthy].sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id));
    let totalWeight = 0;
    let step = 0;
    for (const key of sorted) {
      totalWeight += key.weight;
      step = step === 0 ? key.weight : gcd(step, key.weight);
    }
    const cursor = (this.keyCursors.get(channel.id) ?? 0) % totalWeight;
    this.keyCursors.set(channel.id, (cursor + step) % totalWeight);
    let acc = 0;
    let start = 0;
    for (let i = 0; i < sorted.length; i++) {
      acc += sorted[i]!.weight;
      if (cursor < acc) {
        start = i;
        break;
      }
    }
    return [...sorted.slice(start), ...sorted.slice(0, start)];
  }

  private getOrCreateMetrics(channelId: string): ChannelMetricState {
    let state = this.channelMetrics.get(channelId);
    if (!state) {
      state = {
        ewmaTtftMs: 250,
        ewmaTps: 0,
        window: [],
        windowCursor: 0,
        samples: 0,
      };
      this.channelMetrics.set(channelId, state);
    }
    return state;
  }

  private pushChannelOutcome(state: ChannelMetricState, success: boolean): void {
    state.samples += 1;
    if (state.window.length < METRIC_WINDOW_SIZE) {
      state.window.push(success);
    } else {
      state.window[state.windowCursor] = success;
      state.windowCursor = (state.windowCursor + 1) % METRIC_WINDOW_SIZE;
    }
  }
}
