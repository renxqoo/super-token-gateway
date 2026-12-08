import { ModelError } from "@gateway/ai/values";
import { GatewayError, UpstreamPreDispatchError } from "@gateway/contracts";
import type { PriceVersionRecord } from "@gateway/ledger";
import type { PreparedDispatch } from "@gateway/runtime";
import {
  hasNonZeroCacheWriteInPriceVersion,
  hasPricedDimensionInPriceVersion,
} from "../pricing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import {
  MeteredRequestError,
  type MeteredValidationOptions,
  planDeclarativeRequest,
  type PreparedUpstreamRequest,
  type PrepareUpstreamOptions,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { channelFailureKind } from "./attempt/observation.ts";
import { createTransportTiming } from "../first-text-trace.ts";
import { channelSigner } from "./ai.ts";
import { bindProvider, providerHooks } from "./provider-binding.ts";
import type { InferenceRequest } from "./types.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { resolveAttemptTimeouts } from "./failover-policy.ts";

export function isRouteCompatibilityError(error: unknown): error is GatewayError {
  return (
    error instanceof MeteredRequestError ||
    (error instanceof ModelError &&
      (error.code === "conversion_loss" ||
        error.code === "unsupported_capability" ||
        (error.status === 400 && error.code === "invalid_request")))
  );
}

export function createUpstreamPreparation(request: InferenceRequest) {
  const { deps, snap, operation, outputBound, isStream, billingAccount, trace, multipartEntries } =
    request;
  const onFieldDropped: NonNullable<PrepareUpstreamOptions["onFieldDropped"]> = (
    source,
    target,
    field,
  ) => {
    deps.metrics.recordProtocolFieldDropped(source, target, field);
  };
  const onFieldRejected: NonNullable<PrepareUpstreamOptions["onFieldRejected"]> = (
    source,
    target,
    field,
  ) => {
    deps.metrics.recordProtocolFieldRejected(source, target, field);
  };
  function upstreamOptions(
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    canMutateClientBody = false,
    meteredValidation?: MeteredValidationOptions,
    outputBoundOverride = outputBound,
    suppressMetricCallbacks = false,
  ): Omit<PrepareUpstreamOptions, "signal"> {
    const binding = bindProvider(snap, cand.channel, cand.route);
    const wasmHooks = providerHooks(binding.resolved, {
      executor: deps.wasmExecutor,
      signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem,
    });
    const opts: Omit<PrepareUpstreamOptions, "signal"> = {
      binding,
      signer: channelSigner(
        cand.channel,
        deps.snapshot.decryptChannelSecret(cand.channel),
        deps.vertexTokens,
      ),
      operation,
      clientBody: body,
      outputBound: outputBoundOverride,
      isStream,
      canMutateClientBody,
      alreadyValidated: true,
      ...(meteredValidation ? { meteredValidation } : {}),
      ...(wasmHooks ? { wasmHooks } : {}),
      tenantId: billingAccount.id,
      ...(suppressMetricCallbacks ? {} : { onFieldDropped, onFieldRejected }),
      traceparent: trace.traceparent,
    };
    if (multipartEntries) opts.multipartEntries = multipartEntries;
    return opts;
  }

  function prepareForReservation(
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    customerPrice: PriceVersionRecord,
    supplierPrice: PriceVersionRecord = cand.costPrice,
    canMutateClientBody = false,
    meteredValidation?: MeteredValidationOptions,
    outputBoundOverride = outputBound,
    suppressMetricCallbacks = false,
  ): UpstreamRequestPlan | null {
    try {
      const opts = upstreamOptions(
        cand,
        body,
        canMutateClientBody,
        meteredValidation,
        outputBoundOverride,
        suppressMetricCallbacks,
      );
      opts.estimateInputTokens =
        (operation === "chat" ||
          operation === "responses" ||
          operation === "messages" ||
          operation === "gemini") &&
        (hasPricedDimensionInPriceVersion(customerPrice, "input_tokens") ||
          hasPricedDimensionInPriceVersion(supplierPrice, "input_tokens"));
      const prepared = planDeclarativeRequest(opts);
      if (
        prepared &&
        prepared.estimatedInputTokens !== undefined &&
        prepared.usageDialect !== "anthropic" &&
        (hasNonZeroCacheWriteInPriceVersion(customerPrice) ||
          hasNonZeroCacheWriteInPriceVersion(supplierPrice))
      ) {
        delete prepared.estimatedInputTokens;
      }
      return prepared;
    } catch (error) {
      if (isRouteCompatibilityError(error)) throw error;
      return null;
    }
  }
  return { upstreamOptions, prepareForReservation };
}

export type UpstreamPreparation = ReturnType<typeof createUpstreamPreparation>;

export function createDispatchReservation(
  request: InferenceRequest,
  resources: InferenceResources,
  telemetry: InferenceTelemetry,
) {
  const { c, deps, firstByteDeadlineMs, snap } = request;
  let activeDispatch: PreparedDispatch | undefined;
  let activeDispatchTiming: ReturnType<typeof createTransportTiming> | undefined;
  const reserveDispatch = (
    candidate: HydratedCandidate,
    prepared: UpstreamRequestPlan | null,
    pluginSignal: AbortSignal,
    reservationDeadlineMs?: number,
  ): void | Promise<void> => {
    if (!prepared || "authorize" in prepared) return;
    if (
      !c.req.raw.signal.aborted &&
      !pluginSignal.aborted &&
      (reservationDeadlineMs === undefined || performance.now() < reservationDeadlineMs) &&
      !resources.interrupted() &&
      deps.snapshot.isFresh() &&
      deps.snapshot.get().epoch === snap.epoch
    ) {
      const fast = deps.transport.tryPrepareDispatchSync?.(
        prepared.url,
        deps.config.allowPrivateUpstreams,
        deps.config.privateUpstreamCidrs,
      );
      if (fast) {
        activeDispatch = fast;
        if (telemetry.requestTrace) {
          const timing = createTransportTiming();
          timing.values.connection_reused = true;
          telemetry.requestTrace.observeAdmission(timing.values);
          activeDispatchTiming = timing;
        } else {
          activeDispatchTiming = undefined;
        }
        return;
      }
    }
    return reserveDispatchAsync(candidate, prepared, pluginSignal, reservationDeadlineMs);
  };
  const dispatchTimeoutMs = (candidate: HydratedCandidate) => {
    const timeouts = resolveAttemptTimeouts(
      candidate.route.retry_policy,
      candidate.channel.routing_policy,
      deps.config,
      request.isStream,
    );
    return Math.min(timeouts.connectTimeoutMs ?? Infinity, timeouts.attemptTimeoutMs);
  };
  const reserveDispatchAsync = async (
    candidate: HydratedCandidate,
    prepared: PreparedUpstreamRequest,
    pluginSignal: AbortSignal,
    reservationDeadlineMs: number | undefined,
  ) => {
    const linked = resources.link([c.req.raw.signal, pluginSignal]);
    const timing = telemetry.requestTrace ? createTransportTiming() : undefined;
    const startedAt = timing ? performance.now() : 0;
    if (timing) telemetry.requestTrace?.observeAdmission(timing.values);
    try {
      activeDispatch = await deps.transport.prepareDispatch(
        prepared.url,
        typeof prepared.body === "string"
          ? Buffer.byteLength(prepared.body)
          : prepared.body.byteLength,
        {
          signal: linked.signal,
          ...(timing ? { onTiming: timing.observe } : {}),
          dispatchDeadline: Math.min(
            reservationDeadlineMs ?? Infinity,
            firstByteDeadlineMs ?? Infinity,
            performance.now() + dispatchTimeoutMs(candidate),
          ),
        },
        deps.config.allowPrivateUpstreams,
        deps.config.privateUpstreamCidrs,
      );
      activeDispatchTiming = timing;
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError && !linked.signal.aborted) {
        telemetry.recordPreDispatchFailure(
          candidate.channel.name,
          error.code,
          channelFailureKind(error.code),
          timing,
          undefined,
          startedAt,
        );
      }
      throw error;
    } finally {
      linked.dispose();
    }
    pluginSignal.throwIfAborted();
    if (resources.interrupted()) {
      throw resources.admissionError(resources.quotaLost());
    }
    if (!deps.snapshot.isFresh() || deps.snapshot.get().epoch !== snap.epoch) {
      throw new GatewayError(
        503,
        "config_unavailable",
        "Gateway configuration changed before dispatch",
      );
    }
  };
  const releaseDispatch = () => {
    activeDispatch?.release();
    activeDispatch = undefined;
    activeDispatchTiming = undefined;
  };
  const preDispatchGatewayError = (error: UpstreamPreDispatchError) => {
    if (error.code === "upstream_capacity") return error;
    if (error.code === "upstream_not_dispatched") {
      if (resources.interrupted(true)) {
        return resources.admissionError(resources.quotaLost(true));
      }
      return new GatewayError(504, "upstream_timeout", error.message);
    }
    return new GatewayError(503, "upstream_unreachable", error.message);
  };
  return {
    reserveDispatch,
    releaseDispatch,
    preDispatchGatewayError,
    get timing() {
      return activeDispatchTiming;
    },
    get dispatch() {
      return activeDispatch;
    },
  };
}

export type DispatchReservation = ReturnType<typeof createDispatchReservation>;
