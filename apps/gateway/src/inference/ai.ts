import {
  authorizationForPrice,
  supplierSettlementSnapshot,
  requiresCacheEvidence,
} from "./authorization.ts";
import { createHash } from "node:crypto";
import { isImageOperation, type Operation, type Usage } from "@gateway/ai/values";
import type { ChannelRecord, InferenceAttemptDiagnostic } from "@gateway/ledger";
import { missingSnapshotUsageDimensions } from "@gateway/kernel";
import { GatewayError } from "@gateway/contracts";
import {
  type AuthSchemeConfig,
  type ErrorMatchRule,
  type HeaderAuthScheme,
  type PreparedUpstreamRequest,
  type RequestSigner,
  type SSEEvent,
  type StaticAuthHeader,
  describeProviderError,
  usageAuthorizationViolation,
  missingPartitionEvidence,
  confirmedPromptTokens,
  observeProviderResponse,
  observedProviderServiceTier,
  observedMessagePricingAttributes,
  createResponsesHostedToolObserver,
  parseProviderSseObject,
  providerReconciliationIdFromBody,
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
  providerUsageAtoms,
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
  prepared: PreparedUpstreamRequest,
  telemetry: Pick<InferenceTelemetry, "observeAttempt"> &
    Partial<Pick<InferenceTelemetry, "attemptDetails" | "attemptSnapshot">>,
  observeBoundUsage?: AttemptPricing["observeBoundUsage"],
): AttemptPricing {
  const { outputLimit, inputMeasurement } = prepared;
  const authorization = authorizationForPrice(customer, candidate.costPrice, outputLimit);
  const required = requiresCacheEvidence(
    operation,
    prepared.mergedOverrides.usage_cache_partition,
    customer,
    candidate.costPrice,
  );
  const currentSupplierSnapshot = () =>
    customer.supplierTierSnapshots
      ? supplierSettlementSnapshot(
          customer,
          (telemetry.attemptDetails?.() ?? telemetry.attemptSnapshot?.()?.details)
            ?.upstream_service_tier,
        )
      : customer.supplierSnapshot;
  const usesProviderUsage = () =>
    (customer.customerSnapshot?.basis ?? customer.price.basis) === "PROVIDER_USAGE" ||
    (currentSupplierSnapshot()?.basis ?? candidate.costPrice.basis) === "PROVIDER_USAGE";
  const authorizeUsage = (
    usage: Usage | null | undefined,
    source: "observed" | "estimated" = "observed",
    checkOutput = true,
  ): void => {
    if (!usage || !usesProviderUsage()) return;
    const violation = usageAuthorizationViolation(usage, authorization, checkOutput);
    if (violation) {
      telemetry.observeAttempt({ usage_outside_authorization: { usage, source } });
      throw new GatewayError(502, "invalid_upstream_usage", violation);
    }
  };
  const pricingInput = () => {
    const supplierSnapshot = currentSupplierSnapshot();
    return {
      operation,
      preparedBody: prepared.body,
      onEstimate: (
        settlement_estimate: NonNullable<InferenceAttemptDiagnostic["settlement_estimate"]>,
      ) => telemetry.observeAttempt({ settlement_estimate }),
      allowInputEstimation: inputMeasurement?.coverage === "complete",
      ...(inputMeasurement?.mediaEstimateTokens === 0 && {
        visibleInputTokens: inputMeasurement.visibleTokens,
      }),
      customerPrice: customer.price,
      supplierPrice: candidate.costPrice,
      customerPricing: state.pricingOf(customer.price),
      supplierPricing: state.pricingOf(candidate.costPrice),
      ...(customer.customerSnapshot ? { customerSnapshot: customer.customerSnapshot } : {}),
      ...(supplierSnapshot && { supplierSnapshot }),
      authorizedHostedTools: customer.meteredAllowedHostedTools ?? null,
    };
  };
  return {
    ...(observeBoundUsage && { observeBoundUsage }),
    prepareShadowQuote() {
      const supplier = currentSupplierSnapshot();
      const client = customer.customerSnapshot;
      return (candidateUsage, held) => {
        if (!outputLimit || usageAuthorizationViolation(candidateUsage, authorization))
          return { validation: "unauthorized" };
        if (
          (client?.basis ?? customer.price.basis) !== "PROVIDER_USAGE" ||
          (supplier?.basis ?? candidate.costPrice.basis) !== "PROVIDER_USAGE"
        )
          return { validation: "unpriced" };
        const usage = buildUsageForOperation(
          operation,
          customer.price,
          candidate.costPrice,
          candidateUsage,
          undefined,
          undefined,
          client,
          supplier,
          customer.meteredAllowedHostedTools,
        );
        if (!usage) return { validation: "unpriced" };
        const customerAtoms = providerUsageAtoms(usage, state.pricingOf(customer.price), client);
        const supplierAtoms = providerUsageAtoms(
          usage,
          state.pricingOf(candidate.costPrice),
          supplier,
        );
        if (customerAtoms > held.customerAtoms || supplierAtoms > held.supplierAtoms)
          return { validation: "outside_hold" };
        return {
          validation: "candidate",
          customer_atoms: customerAtoms.toString(),
          supplier_atoms: supplierAtoms.toString(),
          customer_currency: client?.currency ?? customer.price.currency,
          supplier_currency: supplier?.currency ?? candidate.costPrice.currency,
        };
      };
    },
    missingUsageDimensions: (usage) => {
      const missing = new Set<string>(required ? missingPartitionEvidence(usage) : []);
      for (const [price, snapshot] of [
        [customer.price, customer.customerSnapshot],
        [candidate.costPrice, currentSupplierSnapshot()],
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
          isImageOperation(operation) &&
          usage.images === undefined &&
          (snapshot
            ? cardPricesDimension(snapshot.effective_card, "images")
            : Boolean(price.rates.images))
        )
          missing.add("images");
      }
      return [...missing];
    },
    usageForOperation: (rawUsage, deliveredImages, authorizedImages) => {
      authorizeUsage(rawUsage);
      if (required) {
        if (
          rawUsage?.input_tokens === "0" &&
          rawUsage.cached_input_tokens === undefined &&
          confirmedPromptTokens(rawUsage) === "0"
        )
          rawUsage = { ...rawUsage, cached_input_tokens: "0" };
        if (missingPartitionEvidence(rawUsage).length) return null;
      }
      return buildUsageForOperation(
        operation,
        customer.price,
        candidate.costPrice,
        rawUsage,
        deliveredImages,
        authorizedImages,
        customer.customerSnapshot,
        currentSupplierSnapshot(),
        customer.meteredAllowedHostedTools,
      );
    },
    estimatedStreamUsage: (evidence) => {
      authorizeUsage(evidence.observedUsage, "observed", evidence.finalOutputUsage === true);
      if (
        required &&
        (!evidence.finalOutputUsage || missingPartitionEvidence(evidence.observedUsage).length)
      )
        return null;
      const interruptedOutputLimit = Number(outputLimit);
      const result = buildEstimatedStreamUsage({
        ...pricingInput(),
        ...evidence,
        ...(observeBoundUsage && { allowEstimation: false }),
        ...(!evidence.streamCompleted && Number.isSafeInteger(interruptedOutputLimit)
          ? { interruptedOutputLimit }
          : {}),
      });
      if ((required || observeBoundUsage) && result?.estimated) return null;
      authorizeUsage(result?.usage, result?.estimated ? "estimated" : "observed");
      return result;
    },
    moderationFallback: (observed, inputChars, outputChars, evidence) => {
      const exactOnly = required || Boolean(observeBoundUsage);
      if (
        exactOnly &&
        (!evidence.finalOutputUsage ||
          observed?.output_tokens === undefined ||
          observed.input_tokens === undefined ||
          (required && missingPartitionEvidence(observed).length))
      )
        return null;
      const { operation: _operation, ...pricing } = pricingInput();
      const usage = buildModerationUsageFallback(observed, inputChars, outputChars, {
        ...pricing,
        ...evidence,
      });
      authorizeUsage(usage, exactOnly ? "observed" : "estimated");
      return usage;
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
  bodyCorrelation?: { path: readonly string[]; remember: (id: string) => void },
): ResponseDiagnostics {
  let messageAttributes: Record<string, string> | undefined;
  let observeCalls: ReturnType<typeof createResponsesHostedToolObserver> | undefined;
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
  const bodyLimit =
    logDiagnostics || bodyCorrelation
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
  let needBodyCorrelation = bodyCorrelation !== undefined;
  function correlate(body: unknown): void {
    if (!needBodyCorrelation || !bodyCorrelation) return;
    const id = providerReconciliationIdFromBody(body, bodyCorrelation.path);
    if (!id) return;
    needBodyCorrelation = false;
    telemetry.observeAttempt({ upstream_request_id: id });
    telemetry.requestTrace?.bindProviderRequestId(id);
    bodyCorrelation.remember(id);
  }
  return {
    ...(bodyCorrelation && {
      observePreludeCorrelation(events: readonly SSEEvent[]) {
        for (const event of events) {
          if (!needBodyCorrelation) break;
          if (!event.data.trimStart().startsWith("{")) continue;
          try {
            correlate(parseProviderSseObject(event));
          } catch {
            continue;
          }
        }
      },
    }),
    observeResponse(body, event, error, adapted) {
      if (!adapted) {
        correlate(body);
        if (status < 400 && !error) {
          const protocol = prepared.upstreamProtocol ?? operation;
          const tier = observedProviderServiceTier(protocol, body);
          if (tier) telemetry.observeAttempt({ upstream_service_tier: tier });
          if (protocol === "responses") {
            observeCalls ??= createResponsesHostedToolObserver();
            const calls = observeCalls(body, event);
            if (calls) telemetry.observeAttempt({ upstream_hosted_tool_calls: calls });
          }
          if (prepared.usageDialect === "anthropic") {
            const attrs = observedMessagePricingAttributes(body, messageAttributes);
            if (attrs && attrs !== messageAttributes) {
              messageAttributes = attrs;
              telemetry.observeAttempt({ upstream_pricing_attributes: attrs });
            }
          }
        }
      }
      if (!logDiagnostics) return;
      try {
        const observation = observeProviderResponse(
          adapted ?? prepared.upstreamProtocol ?? operation,
          body,
          event,
          adapted ? undefined : diagnostics,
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
