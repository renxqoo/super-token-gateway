import { DEFAULT_PROBE_INTERVAL_MS } from "@gateway/contracts";
import {
  channelHealthProbePolicy,
  needsChannelRecovery,
  probeChannelConnectivity,
  type ChannelProbeDeps,
} from "./channel-probe.ts";
import type { SmartRouter } from "@gateway/runtime";

export function createBackgroundChannelProbes(deps: ChannelProbeDeps & { router: SmartRouter }) {
  const scheduled = new Map<string, { lastAttemptAt: number; successes: number }>();
  let active: Promise<number> | undefined;
  const shutdown = new AbortController();

  function pendingRecoveries() {
    if (!deps.snapshot.isLoaded()) return [];
    const snap = deps.snapshot.get();
    return deps.router.snapshot().flatMap((health) => {
      const channel = snap.channels.get(health.channel_id);
      if (!channel?.enabled) return [];
      const policy = channelHealthProbePolicy(channel.routing_policy);
      if (policy?.enabled !== true) return [];
      const scope = policy.mode === "chat_minimal" ? "inference" : "credentials";
      if (!needsChannelRecovery(health, scope)) return [];
      return [{ channelId: channel.id, policy, probing: health.probe_in_flight }];
    });
  }

  function due(channelId: string, interval = DEFAULT_PROBE_INTERVAL_MS) {
    return Date.now() - (scheduled.get(channelId)?.lastAttemptAt ?? 0) >= interval;
  }

  async function run(signal: AbortSignal): Promise<number> {
    const pending = pendingRecoveries();
    const pendingIds = new Set(pending.map(({ channelId }) => channelId));
    for (const id of scheduled.keys()) {
      if (!pendingIds.has(id)) scheduled.delete(id);
    }
    let probed = 0;
    for (const { channelId, policy, probing } of pending) {
      if (signal.aborted) break;
      if (probing || !due(channelId, policy.interval_ms)) continue;
      const state = scheduled.get(channelId) ?? { lastAttemptAt: 0, successes: 0 };
      const now = Date.now();
      state.lastAttemptAt = now;
      scheduled.set(channelId, state);
      let recoverable = false;
      await probeChannelConnectivity(
        deps,
        channelId,
        { mode: policy.mode ?? "models", timeout_ms: policy.timeout_ms ?? 5_000 },
        {
          signal,
          onRecoverable: () => {
            recoverable = true;
            return ++state.successes >= (policy.success_threshold ?? 1);
          },
        },
      );
      if (!recoverable) state.successes = 0;
      if (state.successes >= (policy.success_threshold ?? 1)) scheduled.delete(channelId);
      probed++;
    }
    return probed;
  }

  return {
    due: () =>
      !active &&
      pendingRecoveries().some(
        ({ channelId, policy, probing }) => !probing && due(channelId, policy.interval_ms),
      ),
    run: (signal: AbortSignal) =>
      (active ??= run(AbortSignal.any([signal, shutdown.signal])).finally(() => {
        active = undefined;
      })),
    async close() {
      shutdown.abort();
      await active;
    },
  };
}
