import type { SmartRouter } from "@gateway/runtime";
import type { ChannelOutcome, ChannelVerdictKind, HeldChannelOutcome } from "./attempt/host.ts";
import type { InferenceRoutes } from "./candidates.ts";

type ChannelRouter = Pick<
  SmartRouter,
  "beginAttempt" | "recordSuccess" | "recordFailure" | "recordDialFailure" | "releaseProbe"
>;

type ProbeLedger = Pick<InferenceRoutes, "markProbeCompleted" | "releaseProbeFor" | "takeProbe">;

export function openChannelOutcome(
  router: ChannelRouter,
  probes: ProbeLedger,
  channelId: string,
  probe: symbol | undefined,
) {
  let attempt = router.beginAttempt(channelId, probe);
  let successRecorded = false;
  const recordSuccess = (latencyMs: number) => {
    if (successRecorded) return;
    successRecorded = router.recordSuccess(channelId, latencyMs, attempt);
    if (successRecorded && attempt.probe) attempt = router.beginAttempt(channelId);
  };
  const recordFailure = (
    kind: ChannelVerdictKind,
    retryAfterMs: number | undefined,
    latencyMs: number,
  ) => router.recordFailure(channelId, kind, retryAfterMs, latencyMs, attempt);
  const channel: ChannelOutcome = {
    succeed(latencyMs) {
      recordSuccess(latencyMs);
      probes.markProbeCompleted(channelId);
    },
    fail(kind, retryAfterMs, latencyMs) {
      recordFailure(kind, retryAfterMs, latencyMs);
      probes.markProbeCompleted(channelId);
    },
    release: () => probes.releaseProbeFor(channelId),
  };
  return {
    channel,
    holdChannel(): HeldChannelOutcome {
      const held = probes.takeProbe(channelId);
      let resolved = false;
      return {
        probing: held !== undefined,
        get resolved() {
          return resolved;
        },
        succeed(latencyMs) {
          resolved = true;
          recordSuccess(latencyMs);
        },
        fail(kind, retryAfterMs, latencyMs) {
          resolved = true;
          recordFailure(kind, retryAfterMs, latencyMs);
        },
        release() {
          if (resolved) return;
          resolved = true;
          if (held) router.releaseProbe(channelId, held);
        },
      };
    },
    recordDialFailure: () => router.recordDialFailure(channelId, attempt),
  };
}
