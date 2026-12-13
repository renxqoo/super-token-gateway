import type { ProviderHealthScope, ProviderRetryKind } from "@gateway/ai";
import type { ChannelRecord } from "@gateway/ledger";
import type { AttemptRouting } from "./host.ts";

export function recordHardRejection(
  routing: AttemptRouting,
  channel:
    | Pick<ChannelRecord, "routing_policy">
    | { routing_policy?: Record<string, unknown> | undefined },
  kind: ProviderRetryKind,
  scope: ProviderHealthScope | undefined,
  status: number | undefined,
  latencyMs: number,
): Promise<void> | undefined {
  if (kind !== "quota_depleted" && kind !== "auth_error" && kind !== "model_unavailable")
    return undefined;
  const policy = channel.routing_policy?.quarantine;
  const settings =
    policy && typeof policy === "object" ? (policy as Record<string, unknown>) : undefined;
  const configured =
    kind === "quota_depleted" ? settings?.quota_depleted_ms : settings?.auth_error_ms;
  const delay = typeof configured === "number" ? configured : 300_000;
  if (!routing.persistQuarantine) {
    if (kind !== "model_unavailable") routing.channel.fail(kind, delay, latencyMs);
    return Promise.resolve();
  }
  routing.channel.release();
  const effectiveScope =
    kind === "model_unavailable"
      ? "route"
      : (scope ?? (kind === "auth_error" && status === 401 ? "channel" : "route"));
  const reason = kind === "quota_depleted" ? "upstream_quota_depleted" : kind;
  return routing.persistQuarantine(reason, effectiveScope, delay);
}
