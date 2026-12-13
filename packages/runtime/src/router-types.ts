import type { Operation } from "@gateway/ai/values";

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN" | "SLOW_START";

export type CooldownTrack = "rate_limit" | "auth_quarantine" | "quota_quarantine" | "dial_backoff";

export type CircuitEventTrack =
  | "circuit"
  | CooldownTrack
  | "probe_recovered"
  | "execution_probe_recovered"
  | "manual_reset"
  | "route_quarantine_changed";

export type ChannelActiveTrack = {
  track: CooldownTrack;
  remaining_ms: number;
};

export type ChannelRuntimeOverride = {
  mode: "NORMAL" | "DRAINED" | "DEWEIGHTED";
  weight_factor: number;
  expires_at?: string | null | undefined;
  reason?: string | null | undefined;
};

export type ChannelHealthSnapshot = {
  channel_id: string;
  state: CircuitState;
  consecutive_failures: number;
  ewma_latency_ms: number;
  ewma_tokens_per_sec: number;
  latency_p50_ms: number | null;
  latency_p75_ms: number | null;
  latency_p90_ms: number | null;
  latency_p95_ms: number | null;
  latency_p99_ms: number | null;
  tps_p50: number | null;
  tps_p75: number | null;
  tps_p90: number | null;
  tps_p99: number | null;
  open_until_ms: number;
  cooldown_until_ms: number;
  open_remaining_ms: number;
  cooldown_remaining_ms: number;
  cooldown_reason: CooldownTrack | null;
  active_tracks: ChannelActiveTrack[];
  window_success_rate: number | null;
  window_samples: number;
  slow_start_ratio: number;
  slow_start_remaining_ms: number;
  probe_in_flight: boolean;
  backoff_level: number;
};

export type RoutableCandidate = {
  id: string;
  channel_id: string;
  account_id: string;
  priority: number;
  weight: number;
  operations: readonly Operation[];
  enabled: boolean;
  channel_enabled: boolean;
  account_active: boolean;
  same_protocol?: boolean;
};

export type AdaptiveOrdering<T extends RoutableCandidate> = {
  mode: "observe" | "active";
  factors: (group: readonly T[]) => ReadonlyMap<string, number> | undefined;
  compare: (changed: boolean) => void;
};

export type SelectCandidatesOptions = {
  runtimeOverrides?: ReadonlyMap<string, ChannelRuntimeOverride> | undefined;
  explorationRate?: number | undefined;
  allowAllOpenFailOpen?: boolean | undefined;
  nowEpochMs?: number | undefined;
  firstCandidateOnly?: boolean | undefined;
  deferBackupProbes?: boolean | undefined;
  channelLoad?: ((channelId: string) => number) | undefined;
};

export type SmartRouterOptions = {
  failureThreshold?: number;
  windowSize?: number;
  errorRateThreshold?: number;
  baseOpenMs?: number;
  maxOpenMs?: number;
  defaultCooldownMs?: number;
  maxCooldownMs?: number;
  probeTimeoutMs?: number;
  slowStartWindowMs?: number;
  authQuarantineMs?: number;
  quotaQuarantineMs?: number;
  peerRelativeMinSamples?: number;
  peerRelativeDelta?: number;
  now?: () => number;
  random?: () => number;
  onStateChange?: (event: CircuitTransition) => void;
};

export type CircuitTransition = {
  channel_id: string;
  state: CircuitState;
  circuit_id: string | null;
  issued_at_ms: number;
  open_duration_ms: number;
  cooldown_duration_ms: number;
  track?: CircuitEventTrack | undefined;
  expires_at_epoch_ms?: number | undefined;
  slow_start_window_ms?: number | undefined;
  reason?: string | undefined;
};

export type RoutingAttempt = { generation: number; probe: symbol | undefined };

export const TRACK_ORDER: readonly CooldownTrack[] = [
  "auth_quarantine",
  "quota_quarantine",
  "rate_limit",
  "dial_backoff",
];

export type InternalChannelState = {
  state: CircuitState;
  consecutiveFailures: number;
  window: boolean[];
  windowCursor: number;
  ewmaLatencyMs: number;
  ewmaTokensPerSec: number;
  latencySamples: number[];
  latencyCursor: number;
  tpsSamples: number[];
  tpsCursor: number;
  openUntilMs: number;
  cooldownUntilMs: number;
  tracks: Partial<Record<CooldownTrack, number>>;
  trackObservations: Partial<Record<CooldownTrack, { issuedAt: number; until: number }[]>>;
  trackClearedAt: Partial<Record<CooldownTrack, number>>;
  circuitClearedAt: number;
  manualResetAt: number;
  slowStartStartedAtMs: number;
  slowStartUntilMs: number;
  slowStartWindowMs: number;
  probe: symbol | undefined;
  generation: number;
  circuitId: string | null;
  circuitAt: number;
  closedCircuits?: Set<string>;
  dialFailures: number;
  dialUntilMs: number;
  probeStartedAtMs: number;
  probeAllowsSoftCooldown: boolean;
  backoffLevel: number;
};

export function isOverrideActive(
  override: ChannelRuntimeOverride | undefined,
  nowEpochMs: number,
): override is ChannelRuntimeOverride {
  if (!override || override.mode === "NORMAL") return false;
  if (!override.expires_at) return true;
  const parsed = Date.parse(override.expires_at);
  return Number.isFinite(parsed) && parsed > nowEpochMs;
}
