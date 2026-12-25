import type { AttrValue, Operation, Usage } from "@gateway/ai/values";
import type {
  EdgeIpGuard,
  HoldLease,
  QuotaGuard,
  RateLimitInfo,
  SettlementBatcher,
} from "@gateway/billing";
import type { InferenceLogAttempt } from "@gateway/db";
import type { CompiledSnapshot, SnapshotReservationMeasurement } from "@gateway/kernel";
import type { ModerationWebhookClient, PiiGuard } from "@gateway/providers";
import type { createTransport, Lifecycle, VertexTokens } from "@gateway/runtime";
import type { SQL } from "bun";
import type { ApiKeyUsageTracker } from "../api-key-usage-tracker.ts";
import type { ApiKeyCache, AuthenticatedApiKey } from "../auth.ts";
import type { GatewayConfig } from "../config.ts";
import type { GatewayMetrics } from "../metrics.ts";
import type { RequestLogWriter } from "../request-log-writer.ts";
import type { DispatchCandidate, GatewayRouter, ParsedRoutingRequest } from "../routing.ts";
import type { CatalogModel, GatewaySnapshot, SnapshotStore } from "../snapshot.ts";
import type { SubsidyBudgetTracker } from "../subsidy.ts";

const UNSAFE_UPSTREAM_MIME_TYPES = new Set(["text/html", "application/xhtml+xml", "image/svg+xml"]);

export function sanitizeUpstreamContentType(
  raw: string | null | undefined,
  emptyFallback: "application/octet-stream" | "application/json" = "application/octet-stream",
  unsafeFallback: "application/octet-stream" | "application/json" = "application/octet-stream",
): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return emptyFallback;
  const mime = trimmed.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!mime || UNSAFE_UPSTREAM_MIME_TYPES.has(mime)) {
    return unsafeFallback;
  }
  return trimmed;
}

export function candidateRouteKey(modelId: string, channelId: string): string {
  return `${modelId}:${channelId}`;
}

export type GatewayTransport = ReturnType<typeof createTransport>;

export type GatewayDeps = {
  readonly db: SQL;
  readonly quotaGuard: QuotaGuard;
  readonly edgeIpGuard?: EdgeIpGuard | undefined;
  readonly settlementBatcher: SettlementBatcher;
  readonly snapshotStore: SnapshotStore;
  readonly apiKeyCache: ApiKeyCache;
  readonly apiKeyUsageTracker: ApiKeyUsageTracker;
  readonly router: GatewayRouter;
  readonly metrics: GatewayMetrics;
  readonly transport: GatewayTransport;
  readonly vertexTokens: VertexTokens;
  readonly lifecycle: Lifecycle;
  readonly piiGuard: PiiGuard;
  readonly moderationWebhook: ModerationWebhookClient | null;
  readonly requestLogWriter: RequestLogWriter;
  readonly subsidyTracker: SubsidyBudgetTracker;
  readonly config: GatewayConfig;
  readonly nowMs: () => number;
};

export type DecodedInferenceRequest = {
  readonly requestId: string;
  readonly operation: Operation;
  readonly isStream: boolean;
  readonly geminiStreamJsonArray?: boolean | undefined;
  readonly clientBody: Record<string, unknown>;
  readonly clientHeaders: Headers;
  readonly multipartEntries?: readonly [string, string | File][] | undefined;
  readonly rawModel: string;
  readonly routing: ParsedRoutingRequest;
  readonly estimatedInputTokens: number;
  readonly requestedOutputBound: number;
  readonly requiredOutputTokens: number;
  readonly inputCharacters?: string | undefined;
  readonly serviceTier?: string | undefined;
  readonly pricingAttrs?: Record<string, AttrValue> | undefined;
  readonly requestMetrics?: Record<string, string> | undefined;
  readonly reservationMeasurement: SnapshotReservationMeasurement;
  readonly startedAtMs: number;
};

export type AdmittedRequest = {
  readonly lease: HoldLease;
  readonly admittedAtMs: number;
  readonly admittedAtIso: string;
  readonly effectiveOutputBound: number;
  readonly maxEstAtoms: bigint;
  readonly minBalanceAtoms?: bigint | undefined;
  readonly customerSnapshotsByModelId: ReadonlyMap<string, CompiledSnapshot | null>;
  readonly customerSnapshotsByRouteKey?: ReadonlyMap<string, CompiledSnapshot | null> | undefined;
  readonly requestCustomMetrics?: Record<string, string> | undefined;
  readonly admittedModelIds: ReadonlySet<string>;
  readonly rateLimit?: RateLimitInfo | undefined;
  readonly stopRenew: () => void;
};

export type RecordRequestLogInput = {
  readonly chargeId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly modelPublicId?: string | undefined;
  readonly httpStatus: number;
  readonly durationMs: number;
  readonly ttftMs?: number | null | undefined;
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly responseId?: string | null | undefined;
};

export type RequestContext = {
  readonly requestId: string;
  readonly apiKey: AuthenticatedApiKey;
  readonly snapshot: GatewaySnapshot;
  readonly decoded: DecodedInferenceRequest;
  readonly primaryModel: CatalogModel;
  readonly admitted: AdmittedRequest;
  readonly clientSignal: AbortSignal;
  readonly drainSignal: AbortSignal;
  readonly handoffStreamLifecycle: (done: Promise<void>) => void;
  readonly attempts?: InferenceLogAttempt[] | undefined;
  readonly recordRequestLog?: ((input: RecordRequestLogInput) => void) | undefined;
};

export type AttemptRetrySignal = {
  readonly kind: "retry";
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly reason: "rate_limit" | "auth_error" | "upstream_5xx" | "network" | "stream_error";
  readonly retryAfterMs?: number | undefined;
};

export type AttemptResult =
  { readonly kind: "response"; readonly response: Response } | AttemptRetrySignal;

export type SettleSuccessInput = {
  readonly chargeId?: string | undefined;
  readonly candidate: DispatchCandidate;
  readonly primaryCandidate?: DispatchCandidate | undefined;
  readonly usage: Usage;
  readonly customMetrics?: Readonly<Record<string, string>> | undefined;
  readonly latencyMs: number;
  readonly ttftMs?: number | null | undefined;
  readonly responseId?: string | null | undefined;
  readonly errorCode?: string | null | undefined;
};

export type FailureReleaseInput = {
  readonly candidate?: DispatchCandidate | undefined;
  readonly latencyMs: number;
  readonly errorCode: string;
  readonly recordErrorCharge?: boolean | undefined;
};
