import { GatewayError, optionalObject, type RequestPolicy } from "@gateway/contracts";
import { DomainError, type Operation, type ParameterPolicy, type Protocol } from "@gateway/kernel";
import type {
  BudgetClampResult,
  ChannelRecord,
  ConfigSnapshot,
  RouteRecord,
} from "@gateway/ledger";
import {
  applyBodyTransforms,
  capKnownOutput,
  isConversationalOperation,
  knownOutputLimitPath,
  mergeOverridesForResolved,
  normalizeProviderRequestParameters,
  resolvePinnedProviderPlugin,
} from "@gateway/plugin-engine";
import { explicitThinkingMinOutputTokens } from "../request-metering.ts";
import { resolveRouteUpstreamProtocol } from "../upstream.ts";
import type { InferenceRequest } from "./types.ts";
import type { HydratedCandidate } from "../proxy-state.ts";

function outputRangeMinimum(policy: ParameterPolicy | undefined, path: string): number {
  const bound = policy?.parameter_ranges?.[path]?.minimum;
  return typeof bound === "number" && Number.isFinite(bound) && bound > 0 ? Math.ceil(bound) : 0;
}

function hasActiveReasoningEffort(operation: Protocol, body: Record<string, unknown>): boolean {
  if (operation === "chat") {
    return (
      typeof body.reasoning_effort === "string" &&
      body.reasoning_effort.length > 0 &&
      body.reasoning_effort !== "none"
    );
  }
  if (operation === "responses") {
    const effort = optionalObject(body.reasoning).effort;
    return typeof effort === "string" && effort.length > 0 && effort !== "none";
  }
  if (operation === "messages") {
    const effort = optionalObject(body.output_config).effort;
    return (
      (typeof effort === "string" && effort.length > 0 && effort !== "none") ||
      optionalObject(body.thinking).type === "enabled"
    );
  }
  const gen = optionalObject(body.generationConfig ?? body.generation_config);
  const tc = optionalObject(gen.thinkingConfig ?? gen.thinking_config);
  const level = tc.thinkingLevel ?? tc.thinking_level;
  const budget = tc.thinkingBudget ?? tc.thinking_budget;
  return (
    (typeof level === "string" && level.length > 0) ||
    (typeof budget === "number" && Number.isSafeInteger(budget) && budget > 0)
  );
}

export function routeEnforcesOutputBound(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  isStream: boolean,
): boolean {
  if (operation === "completions") {
    const resolved = channel.provider_plugin_id
      ? resolvePinnedProviderPlugin(channel.provider_plugin_id, snapshot)
      : null;
    return resolved !== null && resolved.config.base_dialect !== "passthrough";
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
  const resolved = channel.provider_plugin_id
    ? resolvePinnedProviderPlugin(channel.provider_plugin_id, snapshot)
    : null;
  if (!resolved) return 0;
  const merged = mergeOverridesForResolved(
    resolved,
    route.upstream_model,
    channel.adapter_config,
    route.adapter_overrides,
  );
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
  if (needsReasoning && hasActiveReasoningEffort(operation, effectiveBody)) {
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
      if (error instanceof GatewayError || error instanceof DomainError) return null;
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
