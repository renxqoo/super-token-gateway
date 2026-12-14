import { isConversationalOperation, ModelError } from "@gateway/ai/values";
import { GatewayError, UpstreamPreDispatchError } from "@gateway/contracts";
import type { PriceVersionRecord } from "@gateway/ledger";
import type { PreparedDispatch } from "@gateway/runtime";
import {
  hasNonZeroCacheWriteInPriceVersion,
  hasPricedDimensionInPriceVersion,
} from "../pricing.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import {
  bindingPartitionsCacheWrites,
  measureRequestInputTokens,
  estimatedTotalInputTokens,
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
import { bindProvider, providerHooks, usesSharedMessageConversion } from "./provider-binding.ts";
import { DomainError, type ReservationMeasurement } from "@gateway/kernel";
import type { RouteInput } from "./policy.ts";
import type { InferenceRequest } from "./types.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { InferenceResources } from "./resources.ts";
import { resolveChannelTimeouts } from "./failover-policy.ts";
import {
  checkTokenizerBound,
  countPinnedTokenizerInput,
  tokenizerReservationBound,
} from "./tokenizer-binding.ts";
import { countProviderInput } from "./provider-token-count.ts";
import { channelTpmLimit } from "./candidates.ts";

export function isRouteCompatibilityError(error: unknown): error is GatewayError {
  return (
    error instanceof MeteredRequestError ||
    (error instanceof ModelError &&
      (error.code === "conversion_loss" ||
        error.code === "unsupported_capability" ||
        (error.status === 400 && error.code === "invalid_request")))
  );
}

export function isInputReservationCeiling(
  error: unknown,
): error is DomainError & { code: "input_reservation_ceiling" } {
  return error instanceof DomainError && error.code === "input_reservation_ceiling";
}

export function assertModelContextWindow(
  model: InferenceRequest["model"],
  prepared: Pick<PreparedUpstreamRequest, "inputTokenEstimate" | "outputLimit">,
  outputBound: number,
  observe?: (input: number, output: number, window: number | undefined) => void,
): void {
  const window = model.context_length;
  const estimate = prepared.inputTokenEstimate;
  if (!estimate) return;
  const input = estimatedTotalInputTokens(estimate);
  const output = prepared.outputLimit === undefined ? outputBound : Number(prepared.outputLimit);
  observe?.(input, output, window ?? undefined);
  if (typeof window !== "number" || input + output <= window) return;
  throw new GatewayError(
    400,
    "context_length_exceeded",
    `Estimated input of ${input} tokens and output limit of ${output} tokens exceed the model context window of ${window} tokens`,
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
      const priceNeedsInputEstimate =
        hasPricedDimensionInPriceVersion(customerPrice, "input_tokens") ||
        hasPricedDimensionInPriceVersion(supplierPrice, "input_tokens");
      opts.estimateInputTokens =
        isConversationalOperation(operation) &&
        (priceNeedsInputEstimate ||
          channelTpmLimit(cand.channel) !== undefined ||
          typeof request.model.context_length === "number" ||
          Boolean(opts.binding.overrides.tokenCount));
      const prepared = planDeclarativeRequest(opts);
      const cacheWritesPartitioned = bindingPartitionsCacheWrites(opts.binding);
      if (
        prepared &&
        prepared.estimatedInputTokens !== undefined &&
        (!priceNeedsInputEstimate ||
          (!cacheWritesPartitioned &&
            (hasNonZeroCacheWriteInPriceVersion(customerPrice) ||
              hasNonZeroCacheWriteInPriceVersion(supplierPrice))))
      ) {
        delete prepared.estimatedInputTokens;
      }
      return prepared;
    } catch (error) {
      if (isRouteCompatibilityError(error)) throw error;
      return null;
    }
  }

  function measurePreparedInput(
    candidate: HydratedCandidate,
    input: RouteInput,
    prepared: UpstreamRequestPlan | null,
  ): ReservationMeasurement {
    const estimated =
      prepared?.inputTokenEstimate ??
      (!prepared && isConversationalOperation(operation)
        ? measureRequestInputTokens(
            operation,
            input.body,
            usesSharedMessageConversion(
              snap,
              candidate.channel,
              candidate.route,
              operation,
              isStream,
            ),
          )
        : undefined);
    const bound = tokenizerReservationBound(deps, prepared);
    const tokens = bound && "tokens" in bound ? bound.tokens : undefined;
    return {
      ...input.measurement,
      ...(tokens !== undefined && { tokenizerBoundApplied: true }),
      visibleInputTokens: estimated?.visibleTokens,
      estimatedInputTokens: tokens ?? prepared?.estimatedInputTokens,
    };
  }

  function meterPreparedInput(
    cand: HydratedCandidate,
    prepared: UpstreamRequestPlan | null,
    signal: AbortSignal,
  ): Promise<void> | undefined {
    const measured =
      prepared?.tokenCount && prepared.inputTokenEstimate
        ? meterProviderInput(cand, prepared, signal)
        : meterLocalInput(cand, prepared, signal);
    if (!prepared || !deps.config.tokenizerReservationBounds?.length) return measured;
    return Promise.resolve(measured).then(() =>
      checkTokenizerBound(
        deps,
        snap,
        cand,
        prepared,
        AbortSignal.any([signal, request.c.req.raw.signal]),
      ),
    );
  }

  function meterLocalInput(
    cand: HydratedCandidate,
    prepared: UpstreamRequestPlan | null,
    signal: AbortSignal,
  ): Promise<void> | undefined {
    return countPinnedTokenizerInput(
      deps,
      snap,
      cand.route,
      prepared,
      billingAccount.id,
      signal,
    )?.then((input_tokens) => {
      if (!input_tokens || !prepared?.inputTokenEstimate) return;
      prepared.inputTokenEstimate = {
        ...prepared.inputTokenEstimate,
        visibleTokens: Math.max(prepared.inputTokenEstimate.visibleTokens, input_tokens),
        tokenizerInputTokens: input_tokens,
      };
      if (prepared.estimatedInputTokens !== undefined)
        prepared.estimatedInputTokens = Math.max(prepared.estimatedInputTokens, input_tokens);
    });
  }

  async function meterProviderInput(
    cand: HydratedCandidate,
    prepared: UpstreamRequestPlan,
    signal: AbortSignal,
  ): Promise<void> {
    const [count] = await Promise.all([
      countProviderInput(
        deps,
        cand.channel,
        prepared,
        AbortSignal.any([signal, request.c.req.raw.signal]),
      ),
      meterLocalInput(cand, prepared, signal),
    ]);
    const estimate = prepared.inputTokenEstimate!;
    if (count === undefined) return;
    estimate.providerInputTokens = count;
    if (estimate.mediaEstimateTokens > 0) return;
    estimate.visibleTokens = Math.max(estimate.visibleTokens, count);
    if (prepared.estimatedInputTokens !== undefined)
      prepared.estimatedInputTokens = Math.max(prepared.estimatedInputTokens, count);
  }

  return { upstreamOptions, prepareForReservation, measurePreparedInput, meterPreparedInput };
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
        watchDispatch();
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
            performance.now() +
              resolveChannelTimeouts(
                candidate.route.retry_policy,
                candidate.channel.routing_policy,
                deps.config,
              ).connectTimeoutMs,
          ),
        },
        deps.config.allowPrivateUpstreams,
        deps.config.privateUpstreamCidrs,
      );
      activeDispatchTiming = timing;
      watchDispatch();
    } catch (error) {
      if (error instanceof UpstreamPreDispatchError && !linked.signal.aborted) {
        telemetry.recordPreDispatchFailure(
          candidate.channel,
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
  function watchDispatch() {
    if (resources.admissionSignal.aborted) releaseDispatch();
    else resources.admissionSignal.addEventListener("abort", releaseDispatch, { once: true });
  }
  function detachDispatch() {
    resources.admissionSignal.removeEventListener("abort", releaseDispatch);
  }
  const releaseDispatch = () => {
    detachDispatch();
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
    detachDispatch,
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
