import { createHash } from "node:crypto";
import type { Operation } from "@gateway/ai/values";
import type { ChannelRecord } from "@gateway/ledger";
import { missingSnapshotUsageDimensions } from "@gateway/kernel";
import {
  type AuthSchemeConfig,
  type ErrorMatchRule,
  type HeaderAuthScheme,
  type PreparedUpstreamRequest,
  type RequestSigner,
  type StaticAuthHeader,
  describeProviderError,
  observeProviderResponse,
  safeProviderIdentifier,
} from "@gateway/ai";
import { describeKnownInferenceError, getHeaderValue } from "./attempt/response/http.ts";
import type { AttemptPricing } from "./attempt/host.ts";
import type { ModelTransport } from "./attempt/transport.ts";
import type { ResponseDiagnostics } from "./attempt/execute.ts";
import {
  applyAuthToRequest,
  isValidHttpHeaderValue,
  validateAuthCredentials,
  type VertexTokens,
} from "@gateway/runtime";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import { cardPricesDimension } from "../pricing.ts";
import type { HydratedCandidate, ProxyRuntimeState } from "../proxy-state.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { ProxyDependencies } from "./types.ts";
import {
  buildEstimatedStreamUsage,
  buildModerationUsageFallback,
  buildUsageForOperation,
} from "./usage.ts";

type CachedSigner = { secret: string; vertexTokens: VertexTokens; signer: RequestSigner };

const channelSigners = new WeakMap<ChannelRecord, CachedSigner>();

export function createChannelSigner(secret: string, vertexTokens: VertexTokens): RequestSigner {
  let headerAuth: HeaderAuthScheme | undefined;
  let header: StaticAuthHeader | null = null;
  return {
    staticHeader(auth) {
      if (auth === headerAuth) return header;
      headerAuth = auth;
      header = secret
        ? {
            name: auth.scheme === "bearer" ? "authorization" : auth.header_name.toLowerCase(),
            value: auth.scheme === "bearer" ? `Bearer ${secret}` : `${auth.prefix ?? ""}${secret}`,
            valid: isValidHttpHeaderValue(secret),
          }
        : null;
      return header;
    },
    sign(auth, request, signal) {
      return applyAuthToRequest({
        auth,
        secret,
        ...(request.method ? { method: request.method } : {}),
        url: request.url,
        headers: request.headers,
        body: request.body,
        vertexTokens,
        signal,
      });
    },
  };
}

export function channelSigner(
  channel: ChannelRecord,
  secret: string,
  vertexTokens: VertexTokens,
): RequestSigner {
  const cached = channelSigners.get(channel);
  if (cached && cached.secret === secret && cached.vertexTokens === vertexTokens) {
    return cached.signer;
  }
  const signer = createChannelSigner(secret, vertexTokens);
  channelSigners.set(channel, { secret, vertexTokens, signer });
  return signer;
}

export function credentialValidator(secret: string): (auth: AuthSchemeConfig) => void {
  return (auth) => validateAuthCredentials(auth, secret);
}

const transports = new WeakMap<ProxyDependencies, ModelTransport>();

export function gatewayModelTransport(deps: ProxyDependencies): ModelTransport {
  let transport = transports.get(deps);
  if (!transport) {
    transport = {
      send: (url, request) =>
        deps.transport.fetchFast(
          url,
          request,
          deps.config.allowPrivateUpstreams,
          deps.config.privateUpstreamCidrs,
        ),
    };
    transports.set(deps, transport);
  }
  return transport;
}

export function createAttemptPricing(
  operation: Operation,
  state: ProxyRuntimeState,
  candidate: HydratedCandidate,
  customer: EffectiveCustomerPrice,
): AttemptPricing {
  const pricingInput = () => ({
    operation,
    customerPrice: customer.price,
    supplierPrice: candidate.costPrice,
    customerPricing: state.pricingOf(customer.price),
    supplierPricing: state.pricingOf(candidate.costPrice),
    ...(customer.customerSnapshot ? { customerSnapshot: customer.customerSnapshot } : {}),
    ...(customer.supplierSnapshot ? { supplierSnapshot: customer.supplierSnapshot } : {}),
    authorizedHostedTools: customer.meteredAllowedHostedTools ?? null,
  });
  return {
    missingUsageDimensions: (usage) => {
      const missing = new Set<string>();
      for (const [price, snapshot] of [
        [customer.price, customer.customerSnapshot],
        [candidate.costPrice, customer.supplierSnapshot],
      ] as const) {
        if ((snapshot?.basis ?? price.basis) !== "PROVIDER_USAGE") continue;
        const tokens = snapshot
          ? missingSnapshotUsageDimensions(snapshot, usage)
          : (["input_tokens", "output_tokens"] as const).filter(
              (dimension) =>
                usage[dimension] === undefined &&
                price.rates[dimension] &&
                price.rates[dimension].numerator !== "0",
            );
        for (const dimension of tokens) missing.add(dimension);
        if (
          (operation === "images" || operation === "image_edits") &&
          usage.images === undefined &&
          (snapshot
            ? cardPricesDimension(snapshot.effective_card, "images")
            : Boolean(price.rates.images))
        )
          missing.add("images");
      }
      return [...missing];
    },
    usageForOperation: (rawUsage, deliveredImages, authorizedImages) =>
      buildUsageForOperation(
        operation,
        customer.price,
        candidate.costPrice,
        rawUsage,
        deliveredImages,
        authorizedImages,
        customer.customerSnapshot,
        customer.supplierSnapshot,
        customer.meteredAllowedHostedTools,
      ),
    estimatedStreamUsage: (evidence) =>
      buildEstimatedStreamUsage({ ...pricingInput(), ...evidence }),
    moderationFallback: (observed, inputChars, outputChars, evidence) => {
      const { operation: _operation, ...pricing } = pricingInput();
      return buildModerationUsageFallback(observed, inputChars, outputChars, {
        ...pricing,
        ...evidence,
      });
    },
  };
}

export function providerErrorRuleDigest(rule: ErrorMatchRule): string {
  return createHash("sha256")
    .update(JSON.stringify(rule, Object.keys(rule).sort()))
    .digest("hex");
}

export function createResponseDiagnostics(
  deps: ProxyDependencies,
  telemetry: InferenceTelemetry,
  prepared: PreparedUpstreamRequest,
  upstreamModel: string,
  status: number,
  headers: Headers | Record<string, string>,
  providerIdHeader: string | undefined,
  operation: Operation,
): ResponseDiagnostics {
  const logDiagnostics = deps.recordInferenceRequest !== undefined;
  const diagnostics =
    deps.traceQueue || logDiagnostics ? prepared.mergedOverrides.error_diagnostics : undefined;
  const describeFailure =
    diagnostics?.summaries || logDiagnostics
      ? (body?: unknown) => {
          try {
            return (
              describeProviderError(
                diagnostics,
                diagnostics?.code_header
                  ? getHeaderValue(headers, diagnostics.code_header.toLowerCase())
                  : null,
                body,
              ) ?? (logDiagnostics ? describeKnownInferenceError(body, upstreamModel) : undefined)
            );
          } catch {
            deps.metrics.traceCaptureFailures++;
            return undefined;
          }
        }
      : undefined;
  const bodyLimit = logDiagnostics
    ? Math.max(
        Math.min(deps.config.maxBodyBytes, 8192),
        deps.config.traceExport?.errorBodyMaxBytes ?? 0,
      )
    : (deps.config.traceExport?.errorBodyMaxBytes ?? 8192);
  const describeEventFailure =
    describeFailure && (diagnostics?.code_path || logDiagnostics)
      ? (data: string) => {
          if (data.length > bodyLimit || Buffer.byteLength(data) > bodyLimit)
            return describeFailure();
          try {
            return describeFailure(JSON.parse(data));
          } catch {
            return describeFailure();
          }
        }
      : undefined;
  telemetry.requestTrace?.observeHeaders(status);
  telemetry.observeAttempt({ upstream_status: status });
  const diagnosticIdHeader = diagnostics?.request_id_header ?? providerIdHeader;
  const observedId = safeProviderIdentifier(
    (diagnosticIdHeader && getHeaderValue(headers, diagnosticIdHeader.toLowerCase())) ||
      getHeaderValue(headers, "x-request-id") ||
      getHeaderValue(headers, "request-id"),
  );
  if (observedId) telemetry.observeAttempt({ upstream_request_id: observedId });
  const headerCode = diagnostics?.code_header
    ? safeProviderIdentifier(getHeaderValue(headers, diagnostics.code_header.toLowerCase()))
    : undefined;
  if (headerCode)
    telemetry.observeAttempt({
      upstream_business_code: headerCode,
      ...(status >= 400 && { provider_error: { code: headerCode, source: "header" } }),
    });
  if (diagnosticIdHeader && (deps.traceQueue || logDiagnostics)) {
    const providerId = safeProviderIdentifier(
      getHeaderValue(headers, diagnosticIdHeader.toLowerCase()),
    );
    if (providerId) telemetry.requestTrace?.bindProviderRequestId(providerId);
  }
  return {
    observeResponse(body, event, error, adapted) {
      if (!logDiagnostics) return;
      try {
        const observation = observeProviderResponse(
          adapted ?? prepared.upstreamProtocol ?? operation,
          body,
          event,
          adapted ? undefined : diagnostics?.code_path,
          error,
          status >= 400,
        );
        if (adapted) {
          const {
            upstream_response_id,
            upstream_response_status,
            terminal_event,
            finish_reasons,
            provider_error,
          } = observation;
          telemetry.observeAttempt({
            ...(upstream_response_id && { adapted_response_id: upstream_response_id }),
            ...(upstream_response_status && { adapted_response_status: upstream_response_status }),
            ...(terminal_event && { adapted_terminal_event: terminal_event }),
            ...(finish_reasons && { adapted_finish_reasons: finish_reasons }),
            ...(provider_error && { adapted_provider_error: provider_error }),
          });
          return;
        }
        if (observation.provider_error) {
          if (!observation.provider_error.code && headerCode) {
            observation.provider_error.code = headerCode;
            observation.provider_error.source = "header";
          }
          const detail = describeFailure?.(body);
          if (
            detail?.summary &&
            (!observation.provider_error.code || detail.code === observation.provider_error.code)
          )
            observation.provider_error.summary = detail.summary;
        }
        const rule =
          error?.rule_index === undefined
            ? undefined
            : prepared.mergedOverrides.error_rules[error.rule_index];
        if (observation.provider_error && rule) {
          telemetry.observeAttempt({
            ...observation,
            provider_error: {
              ...observation.provider_error,
              rule_digest: providerErrorRuleDigest(rule),
            },
          });
        } else if (Object.keys(observation).length) {
          telemetry.observeAttempt(observation);
        }
      } catch {
        deps.metrics.traceCaptureFailures++;
      }
    },
    describeFailure,
    describeEventFailure,
    bodyLimit,
    codePathDiagnostics: diagnostics?.code_path !== undefined,
    logDiagnostics,
  };
}
