import type { UpstreamPhase, UpstreamTimingObserver } from "@gateway/contracts";

export function markUpstream(observer: UpstreamTimingObserver | undefined, phase: UpstreamPhase) {
  if (!observer) return;
  try {
    observer(phase, performance.now());
  } catch {
    return;
  }
}
