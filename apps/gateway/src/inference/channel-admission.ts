import type { UpstreamRequestPlan } from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { InferenceAccounting } from "./accounting.ts";
import { channelTpmLimit, estimateChannelTokens } from "./candidates.ts";
import type { InferenceResources } from "./resources.ts";
import type { InferenceRequest } from "./types.ts";

export async function acquireAttemptChannel(
  request: InferenceRequest,
  resources: InferenceResources,
  accounting: InferenceAccounting,
  cand: HydratedCandidate,
  prepared: UpstreamRequestPlan | null,
  outputBound: number,
): Promise<GatewayError | undefined> {
  const { cluster, config } = request.deps;
  resources.resetChannelPermit();
  const tpmLimit = channelTpmLimit(cand.channel);
  if (!prepared && tpmLimit !== undefined) return undefined;
  const estimatedTokens =
    tpmLimit === undefined ? 1 : estimateChannelTokens(request, outputBound, prepared);
  const recovering = request.deps.routeQuarantine?.recovering({
    route: cand.route,
    channel: cand.channel,
    operation: request.operation,
  });
  const limit = await cluster.acquireRateLimit(
    `channel:${cand.channel.id}`,
    {
      rpm: cand.channel.rpm,
      tpm: tpmLimit ?? Number.MAX_SAFE_INTEGER,
      concurrency: recovering ? 1 : cand.channel.concurrency,
    },
    estimatedTokens,
    config.holdTtlMs,
    resources.revokeChannelPermit,
  );
  if (limit.ok) {
    resources.setChannelLimit(
      limit.release,
      tpmLimit === undefined ? undefined : limit.settleTokens,
    );
    return undefined;
  }
  if (limit.reason === "unavailable") {
    await accounting.finishFailedRequest();
    throw new GatewayError(503, "rate_limit_unavailable", "Shared channel quota is unavailable");
  }
  request.deps.healthCollector?.recordAttemptOutcome({
    channelId: cand.channel.id,
    model: request.model.name,
    success: false,
    failureKind: "channel_saturated",
  });
  return new GatewayError(
    429,
    "channel_saturated",
    "Upstream channel concurrency, RPM or TPM limit reached",
  );
}
