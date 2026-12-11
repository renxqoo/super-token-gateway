import {
  type RequestPolicy,
  type ParameterPolicy,
  explicitThinkingMinOutputTokens,
  applyBodyTransforms,
  capKnownOutput,
  knownOutputLimitPath,
  normalizeProviderRequestParameters,
  requestsExplicitReasoning,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { resolveRouteUpstreamProtocol, routeBinding } from "./provider-binding.ts";
import { type Operation, ModelError, isConversationalOperation } from "@gateway/ai/values";
import { DomainError, type ReservationMeasurement } from "@gateway/kernel";
import type {
  BudgetClampResult,
  ChannelRecord,
  ConfigSnapshot,
  RouteRecord,
} from "@gateway/ledger";
import type { InferenceRequest } from "./types.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import type { InferenceAccounting } from "./accounting.ts";
import { enforceSupplierReserveLimit } from "./failover-policy.ts";
import { assertModelContextWindow } from "./upstream-attempt.ts";

function outputRangeMinimum(policy: ParameterPolicy | undefined, path: string): number {
  const bound = policy?.parameter_ranges?.[path]?.minimum;
  return typeof bound === "number" && Number.isFinite(bound) && bound > 0 ? Math.ceil(bound) : 0;
}

export function routeEnforcesOutputBound(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  isStream: boolean,
): boolean {
  if (operation === "completions") {
    const binding = routeBinding(snapshot, channel, route);
    return binding !== undefined && binding.resolved.config.base_dialect !== "passthrough";
  }
  if (!isConversationalOperation(operation)) return false;
  return resolveRouteUpstreamProtocol(snapshot, channel, route, operation, isStream) !== null;
}

export function routeMinOutputTokens(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  isStream: boolean,
  body: Record<string, unknown>,
): number {
  if (!isConversationalOperation(operation)) return 0;
  const upstreamProtocol = resolveRouteUpstreamProtocol(
    snapshot,
    channel,
    route,
    operation,
    isStream,
  );
  if (!upstreamProtocol) return 0;
  const requestPolicy = route.request_policy as RequestPolicy | undefined;
  const binding = routeBinding(snapshot, channel, route);
  if (!binding) return 0;
  const { resolved, overrides: merged } = binding;
  const { modelProfile } = merged;
  const routePolicy = requestPolicy?.upstream?.[upstreamProtocol];
  const providerPolicy = modelProfile?.parameters?.[upstreamProtocol];
  const hasRanges =
    routePolicy?.parameter_ranges !== undefined || providerPolicy?.parameter_ranges !== undefined;
  const reasoningProfile =
    modelProfile?.reasoning_by_protocol?.[upstreamProtocol] ?? modelProfile?.reasoning;
  const needsReasoning =
    reasoningProfile?.kind === "budget" &&
    reasoningProfile.minimum > 0 &&
    (upstreamProtocol === "gemini" || upstreamProtocol === "messages");
  if (!hasRanges && !needsReasoning) return 0;
  let effectiveBody = body;
  if (modelProfile?.request_aliases?.[operation]?.length) {
    try {
      effectiveBody =
        normalizeProviderRequestParameters(
          resolved,
          modelProfile,
          operation,
          upstreamProtocol,
          body,
          requestPolicy,
        )?.body ?? body;
    } catch {}
  }
  let min = 0;
  if (hasRanges) {
    const wire = operation === upstreamProtocol ? effectiveBody : {};
    let outputPath = knownOutputLimitPath(wire, upstreamProtocol);
    if (merged.request_transforms.length) {
      const sample = structuredClone(wire);
      capKnownOutput(sample, upstreamProtocol, Number.MAX_SAFE_INTEGER);
      const transformed = applyBodyTransforms(sample, merged.request_transforms);
      outputPath = knownOutputLimitPath(transformed, upstreamProtocol);
    }
    min = Math.max(
      outputRangeMinimum(routePolicy, outputPath),
      outputRangeMinimum(providerPolicy, outputPath),
    );
  }
  if (needsReasoning && requestsExplicitReasoning(operation, effectiveBody)) {
    min = Math.max(min, reasoningProfile.minimum + 1);
  }
  return min;
}

export function routeOutputReservation(
  request: InferenceRequest,
  candidate: HydratedCandidate,
  body: Record<string, unknown>,
  inheritedBound = request.outputBound,
) {
  const { snap, operation, isStream, model, outputBound, maxOutputBound } = request;
  const { channel, route } = candidate;
  const enforcesBound = routeEnforcesOutputBound(snap, channel, route, operation, isStream);
  if (!enforcesBound) return { bound: model.max_output_tokens, minimum: 0, enforcesBound };
  const minimum = routeMinOutputTokens(snap, channel, route, operation, isStream, body);
  const nominal = Math.min(maxOutputBound, Math.max(outputBound, minimum));
  const bound = Math.min(nominal, Math.max(inheritedBound, minimum));
  return { bound, minimum, enforcesBound, nominal };
}

export type OutputBoundQuote = {
  customerAtoms: string;
  supplierAtoms: string;
};

export function minimumOutputTokensForRequest(
  operation: Operation,
  body: Record<string, unknown>,
  requestedOutputBound: number,
  minClampedOutputTokens: number,
  routeMinOutput = 0,
): number {
  const baseMin = Math.min(minClampedOutputTokens, requestedOutputBound);
  const thinkingMin = explicitThinkingMinOutputTokens(operation, body);
  return Math.max(baseMin, thinkingMin, routeMinOutput);
}

export function createOutputBudgetClamper(options: {
  operation: Operation;
  body: Record<string, unknown>;
  requestedOutputBound: number;
  minClampedOutputTokens: number;
  routeMinOutput?: number;
  originalSupplierAtoms: bigint;
  quoteForBound: (outputBound: number) => OutputBoundQuote;
}): ((maxCustomerAtoms: bigint) => BudgetClampResult | null) | undefined {
  const {
    operation,
    body,
    requestedOutputBound,
    minClampedOutputTokens,
    routeMinOutput = 0,
    originalSupplierAtoms,
    quoteForBound,
  } = options;
  if (minClampedOutputTokens <= 0 || requestedOutputBound <= 0) return undefined;
  const minBound = minimumOutputTokensForRequest(
    operation,
    body,
    requestedOutputBound,
    minClampedOutputTokens,
    routeMinOutput,
  );

  const safeQuote = (
    bound: number,
  ): { customerAtoms: bigint; supplierAtoms: bigint; raw: OutputBoundQuote } | null => {
    try {
      const raw = quoteForBound(bound);
      return {
        customerAtoms: BigInt(raw.customerAtoms),
        supplierAtoms: BigInt(raw.supplierAtoms),
        raw,
      };
    } catch (error) {
      if (error instanceof ModelError || error instanceof DomainError) return null;
      throw error;
    }
  };

  return (maxCustomerAtoms: bigint): BudgetClampResult | null => {
    const q1 = safeQuote(1);
    if (!q1) return null;

    if (q1.customerAtoms > maxCustomerAtoms) {
      const zero = safeQuote(0);
      return {
        clamped: false,
        affordable_output_tokens: 0,
        requested_output_tokens: requestedOutputBound,
        minimum_output_tokens: minBound,
        covers_input: zero === null || zero.customerAtoms <= maxCustomerAtoms,
      };
    }

    let low = 1;
    let high = requestedOutputBound - 1;
    let bestBound = 0;
    let bestQuote: { customerAtoms: bigint; supplierAtoms: bigint; raw: OutputBoundQuote } | null =
      null;
    while (low <= high) {
      const mid = low + Math.floor((high - low) / 2);
      const candidate = safeQuote(mid);
      if (
        candidate &&
        candidate.customerAtoms <= maxCustomerAtoms &&
        candidate.supplierAtoms <= originalSupplierAtoms
      ) {
        bestBound = mid;
        bestQuote = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    if (bestBound >= minBound && bestQuote !== null) {
      return {
        clamped: true,
        output_bound: bestBound,
        customer_atoms: bestQuote.raw.customerAtoms,
        supplier_atoms: bestQuote.raw.supplierAtoms,
      };
    }
    return {
      clamped: false,
      affordable_output_tokens: bestBound,
      requested_output_tokens: requestedOutputBound,
      minimum_output_tokens: minBound,
      covers_input: true,
    };
  };
}

export function createRouteAttemptQuoter(
  request: InferenceRequest,
  accounting: InferenceAccounting,
  minClampedOutputTokens: number,
) {
  const {
    model,
    operation,
    routing: { failover },
  } = request;
  const buildClamper = (
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: ReturnType<typeof routeOutputReservation>,
    supplierBudget: bigint,
  ) =>
    minClampedOutputTokens > 0 && output.enforcesBound
      ? createOutputBudgetClamper({
          operation,
          body,
          requestedOutputBound: output.bound,
          minClampedOutputTokens,
          routeMinOutput: output.minimum,
          originalSupplierAtoms: supplierBudget,
          quoteForBound: (bound) =>
            accounting.quote(cand, customer, measurement, bound === 0 ? "zero" : bound),
        })
      : undefined;

  const quoteAttempt = (
    cand: HydratedCandidate,
    body: Record<string, unknown>,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: ReturnType<typeof routeOutputReservation>,
    prepared: UpstreamRequestPlan | null,
  ) => {
    const canReduceOutput =
      output.enforcesBound &&
      minClampedOutputTokens > 0 &&
      minimumOutputTokensForRequest(
        operation,
        body,
        output.bound,
        minClampedOutputTokens,
        output.minimum,
      ) < output.bound;
    if (prepared?.inputTokenEstimate)
      assertModelContextWindow(
        model,
        canReduceOutput
          ? { inputTokenEstimate: prepared.inputTokenEstimate, outputLimit: undefined }
          : prepared,
        canReduceOutput ? 1 : output.bound,
      );
    const quote = accounting.quote(cand, customer, measurement, output.bound);
    const currency = customer.supplierSnapshot?.currency ?? cand.costPrice.currency;
    const limit = failover.supplierReserveLimit;
    if (!limit) return { quote, bound: output.bound };
    const budget = BigInt(limit.atoms);
    if (limit.currency === currency && BigInt(quote.supplierAtoms) > budget) {
      const lower = buildClamper(
        cand,
        body,
        customer,
        measurement,
        output,
        budget,
      )?.(BigInt(quote.customerAtoms));
      if (lower?.clamped) {
        return {
          quote: {
            ...quote,
            customerAtoms: lower.customer_atoms,
            supplierAtoms: lower.supplier_atoms,
          },
          bound: lower.output_bound,
        };
      }
    }
    enforceSupplierReserveLimit(failover, currency, quote.supplierAtoms);
    return { quote, bound: output.bound };
  };

  return { buildClamper, quoteAttempt };
}
