import {
  formatRateLimitResetDuration,
  type EdgeIpCheckResult,
  type RateLimitInfo,
} from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import { clientAddress } from "@gateway/runtime";
import type { AuthenticatedApiKey } from "./auth.ts";
import type { CatalogModel, GatewaySnapshot } from "./snapshot.ts";

export type ModelRateLimitOverride = {
  readonly rpmLimit: number | null;
  readonly tpmLimit: bigint | null;
  readonly maxConcurrency: number | null;
};

export type EffectiveRateLimits = {
  readonly orgRpmLimit: number;
  readonly orgTpmLimit: bigint;
  readonly orgModelRpmLimit: number;
  readonly orgModelTpmLimit: bigint;
  readonly orgModelMaxConcurrency: number;
  readonly keyModelRpmLimit: number;
  readonly keyModelTpmLimit: bigint;
  readonly keyModelMaxConcurrency: number;
};

export class GatewayAccessError extends GatewayError {
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly extra?: Readonly<Record<string, unknown>> | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    opts?: {
      readonly headers?: Readonly<Record<string, string>> | undefined;
      readonly extra?: Readonly<Record<string, unknown>> | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(status, code, message, opts?.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = "GatewayAccessError";
    this.headers = opts?.headers;
    this.extra = opts?.extra;
  }
}

export function buildRateLimitResponseHeaders(
  rateLimit: RateLimitInfo | undefined,
  isRejected: boolean,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (isRejected) {
    const retryMs = rateLimit?.retryAfterMs ?? 1_000;
    headers["retry-after"] = String(Math.max(1, Math.ceil(retryMs / 1_000)));
  }
  if (rateLimit?.requests && rateLimit.requests.limit > 0) {
    headers["x-ratelimit-limit-requests"] = String(rateLimit.requests.limit);
    headers["x-ratelimit-remaining-requests"] = String(Math.max(0, rateLimit.requests.remaining));
    headers["x-ratelimit-reset-requests"] = formatRateLimitResetDuration(
      rateLimit.requests.resetMs,
    );
  }
  if (rateLimit?.tokens && rateLimit.tokens.limit > 0) {
    headers["x-ratelimit-limit-tokens"] = String(rateLimit.tokens.limit);
    headers["x-ratelimit-remaining-tokens"] = String(Math.max(0, rateLimit.tokens.remaining));
    headers["x-ratelimit-reset-tokens"] = formatRateLimitResetDuration(rateLimit.tokens.resetMs);
  }
  return headers;
}

export function buildEdgeIpBlockError(
  check: Extract<EdgeIpCheckResult, { allowed: false }>,
): GatewayAccessError {
  const retrySec = Math.max(1, Math.ceil(check.retryAfterMs / 1_000));
  const headers: Record<string, string> = { "retry-after": String(retrySec) };
  if (check.reason === "ip_rate_limit_exceeded" && check.limit && check.limit > 0) {
    headers["x-ratelimit-limit-requests"] = String(check.limit);
    headers["x-ratelimit-remaining-requests"] = "0";
    headers["x-ratelimit-reset-requests"] = formatRateLimitResetDuration(
      check.resetMs ?? check.retryAfterMs,
    );
  }
  const limitKind = check.reason === "ip_auth_blocked" ? "ip_auth" : "ip_rpm";
  const message =
    check.reason === "ip_auth_blocked"
      ? "Too many failed authentication attempts from this IP address"
      : "IP request rate limit exceeded";
  return new GatewayAccessError(429, check.reason, message, {
    headers,
    extra: {
      scope: "ip",
      limit_kind: limitKind,
      retry_after_ms: check.retryAfterMs,
      details: {
        limit_kind: limitKind,
        scope: "ip",
        limit: check.limit ?? 0,
        retry_after_ms: check.retryAfterMs,
      },
    },
  });
}

export function buildIpAllowlistError(scope: "organization" | "api_key"): GatewayAccessError {
  const message =
    scope === "organization"
      ? "Client IP is not permitted by organization IP allowlist"
      : "Client IP is not permitted by API key IP allowlist";
  return new GatewayAccessError(403, "ip_not_allowed", message, {
    extra: {
      scope,
      details: { scope },
    },
  });
}

export function resolveGatewayClientIp(
  request: Request,
  peerIp: string | undefined,
  trustedProxyCidrs: readonly string[],
): string | undefined {
  return clientAddress(
    peerIp,
    request.headers.get("x-forwarded-for"),
    trustedProxyCidrs,
    request.headers.get("x-real-ip"),
  );
}

export function resolveEffectiveRateLimits(
  apiKey: AuthenticatedApiKey,
  model: CatalogModel,
  snapshot: GatewaySnapshot,
): EffectiveRateLimits {
  const orgRpmLimit =
    apiKey.orgRpmLimit !== undefined && apiKey.orgRpmLimit !== null
      ? apiKey.orgRpmLimit
      : (snapshot.settings.defaultOrgRpm ?? 0);
  const orgTpmLimit =
    apiKey.orgTpmLimit !== undefined && apiKey.orgTpmLimit !== null
      ? apiKey.orgTpmLimit
      : (snapshot.settings.defaultOrgTpm ?? 0n);

  const omOverride = snapshot.orgModelRateLimitsByKey?.get(`${apiKey.organizationId}:${model.id}`);
  const orgModelRpmLimit =
    omOverride && omOverride.rpmLimit !== null ? omOverride.rpmLimit : (model.defaultRpmLimit ?? 0);
  const orgModelTpmLimit =
    omOverride && omOverride.tpmLimit !== null
      ? omOverride.tpmLimit
      : (model.defaultTpmLimit ?? 0n);
  const orgModelMaxConcurrency =
    omOverride && omOverride.maxConcurrency !== null
      ? omOverride.maxConcurrency
      : (model.defaultMaxConcurrency ?? 0);

  const kmOverride = snapshot.keyModelRateLimitsByKey?.get(`${apiKey.id}:${model.id}`);
  return {
    orgRpmLimit,
    orgTpmLimit,
    orgModelRpmLimit,
    orgModelTpmLimit,
    orgModelMaxConcurrency,
    keyModelRpmLimit: kmOverride?.rpmLimit ?? 0,
    keyModelTpmLimit: kmOverride?.tpmLimit ?? 0n,
    keyModelMaxConcurrency: kmOverride?.maxConcurrency ?? 0,
  };
}
