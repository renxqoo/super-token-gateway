import {
  type RequestPolicy,
  type ParameterPolicy,
  explicitThinkingMinOutputTokens,
  observedOutputLimit,
  estimatedTotalInputTokens,
  applyBodyTransforms,
  capKnownOutput,
  knownOutputLimitPath,
  normalizeProviderRequestParameters,
  requestsExplicitReasoning,
  type UpstreamRequestPlan,
} from "@gateway/ai";
import { resolveRouteUpstreamProtocol, routeBinding } from "./provider-binding.ts";
import { type Operation, isConversationalOperation } from "@gateway/ai/values";
import {
  createOutputBudgetClamper,
  minimumOutputTokens,
  permitsReservationClamp,
  resolveRequestReservationPolicy,
  type ReservationMeasurement,
} from "@gateway/kernel";
import type {
  ChannelRecord,
  ConfigSnapshot,
  ReservationPolicyDiagnostic,
  RouteRecord,
} from "@gateway/ledger";
import type { InferenceRequest } from "./types.ts";
import type { HydratedCandidate } from "../proxy-state.ts";
import type { EffectiveCustomerPrice } from "../pricing.ts";
import type { AttemptQuote, InferenceAccounting } from "./accounting.ts";
import type { InferenceTelemetry } from "./telemetry.ts";
import type { RequestIdentity } from "./request-identity.ts";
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

function routeOutputReservation(
  request: InferenceRequest,
  candidate: HydratedCandidate,
  body: Record<string, unknown>,
) {
  const { snap, operation, isStream, model, outputBound, maxOutputBound } = request;
  const { channel, route } = candidate;
  const enforcesBound = routeEnforcesOutputBound(snap, channel, route, operation, isStream);
  if (!enforcesBound) return { bound: model.max_output_tokens, minimum: 0, enforcesBound };
  const minimum = routeMinOutputTokens(snap, channel, route, operation, isStream, body);
  const nominal = Math.min(maxOutputBound, Math.max(outputBound, minimum));
  return { bound: nominal, minimum, enforcesBound, nominal };
}

export function createRouteAttemptQuoter(
  request: InferenceRequest,
  accounting: InferenceAccounting,
  minClampedOutputTokens: number,
  telemetry: InferenceTelemetry,
) {
  const {
    model,
    operation,
    routing: { failover },
  } = request;
  const published = request.snap.requestReservationPolicy;
  const policyFor = (candidate: HydratedCandidate) =>
    resolveRequestReservationPolicy(published, {
      billing_account_id: request.billingAccount.id,
      model: model.name,
      operation,
      upstream_account_id: candidate.account.id,
      channel_id: candidate.channel.id,
    });
  function outputFor(
    candidate: HydratedCandidate,
    body: Record<string, unknown>,
    customerBound?: number,
  ) {
    const policy = policyFor(candidate);
    const { mode } = policy;
    const range = routeOutputReservation(request, candidate, body);
    const output = {
      ...range,
      minimum: Math.max(range.minimum, explicitThinkingMinOutputTokens(operation, body)),
      policy,
      inherited: false,
      canClamp: minClampedOutputTokens > 0 && range.enforcesBound && mode.mode === "REGULAR",
    };
    if (
      customerBound === undefined ||
      !output.canClamp ||
      customerBound >= output.bound ||
      mode.mode !== "REGULAR" ||
      !permitsReservationClamp(mode, "CUSTOMER")
    )
      return output;
    const minimum = minimumOutputTokens(output.bound, minClampedOutputTokens, output.minimum);
    const ceiling = mode.max_clamped_output_tokens ?? output.bound;
    if (minimum > ceiling || minimum >= output.bound) return output;
    return {
      ...output,
      bound: Math.min(ceiling, Math.max(minimum, customerBound)),
      inherited: true,
    };
  }
  const buildClamper = (
    cand: HydratedCandidate,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: ReturnType<typeof outputFor>,
    supplierBudget: bigint,
    onSelected: (quote: AttemptQuote) => void,
  ) => {
    const { mode } = output.policy;
    return output.canClamp && mode.mode === "REGULAR"
      ? createOutputBudgetClamper({
          requestedOutputBound: output.bound,
          minClampedOutputTokens,
          maxClampedOutputTokens: mode.max_clamped_output_tokens,
          requiredOutputTokens: output.minimum,
          originalSupplierAtoms: supplierBudget,
          onSelected,
          quoteForBound: (bound) =>
            accounting.quote(cand, customer, measurement, bound === 0 ? "zero" : bound),
        })
      : undefined;
  };

  async function reserveAttempt(options: {
    attemptId: string;
    quote: AttemptQuote;
    initialReasons: ReservationPolicyDiagnostic["clamp_reasons"];
    measurement: ReservationMeasurement;
    output: ReturnType<typeof outputFor>;
    previous?: { attemptId: string; outcome: "FAILED" | "UNKNOWN" } | null;
    idempotency?: RequestIdentity | null;
    beforeRetry: () => void;
  }) {
    const { attemptId, quote, initialReasons, measurement, output, previous, idempotency } =
      options;
    const { candidate, customer } = quote;
    const policy = output.policy;
    const reasons = new Set(initialReasons);
    if (output.inherited) reasons.add("CUSTOMER");
    let selected = quote;
    const selectQuote = (value: AttemptQuote) => {
      selected = value;
    };
    const transact = async (current: AttemptQuote, bound: number) => {
      selected = current;
      const clamp = permitsReservationClamp(policy.mode, "CUSTOMER")
        ? buildClamper(
            candidate,
            customer,
            measurement,
            { ...output, bound },
            BigInt(current.supplierAtoms),
            selectQuote,
          )
        : undefined;
      const result = previous
        ? await accounting.switchSupplier(previous, attemptId, current, clamp)
        : await accounting.acquire(attemptId, current, idempotency ?? null, clamp);
      if (result.ok) {
        if (result.effective_output_bound === undefined) selected = current;
        else reasons.add("CUSTOMER");
      }
      return result;
    };
    let result = await transact(quote, output.bound);
    if (
      !result.ok &&
      result.code === "supplier_insufficient_balance" &&
      result.funding?.available_atoms !== undefined &&
      permitsReservationClamp(policy.mode, "SUPPLIER")
    ) {
      const budget = BigInt(result.funding.available_atoms);
      const reduced = buildClamper(
        candidate,
        customer,
        measurement,
        output,
        budget,
        selectQuote,
      )?.(BigInt(quote.customerAtoms));
      if (reduced?.clamped) {
        options.beforeRetry();
        const customerClamped = result.funding.customer_clamped;
        result = await transact(selected, reduced.output_bound);
        if (result.ok) {
          if (customerClamped) reasons.add("CUSTOMER");
          reasons.add("SUPPLIER");
          if (result.effective_output_bound === undefined)
            result = { ...result, effective_output_bound: reduced.output_bound };
        }
      }
    }
    telemetry.setReservationPolicy(attemptId, {
      revision: published?.revision ?? 0,
      mode: policy.mode.mode,
      rule_ids: policy.rule_ids,
      rule_names: policy.rule_ids.map(
        (id) => published?.rules.find((rule) => rule.id === id)?.name ?? id,
      ),
      clamp_reasons: [...reasons],
      ...(result.ok &&
        selected.customerQuote &&
        selected.supplierQuote && {
          customer_quote: selected.customerQuote,
          supplier_quote: selected.supplierQuote,
        }),
    });
    if (!result.ok && result.code === "supplier_insufficient_balance")
      accounting.recordFundingDenial(quote, result.funding);
    if (!result.ok) return result;
    const customerBound =
      reasons.has("CUSTOMER") && !reasons.has("SUPPLIER")
        ? (result.effective_output_bound ?? output.bound)
        : undefined;
    return { ...result, customerBound };
  }

  type OutputPlan = ReturnType<typeof outputFor>;

  function contextBound(
    output: OutputPlan,
    prepared: UpstreamRequestPlan | null,
    customer: EffectiveCustomerPrice,
  ) {
    const estimate = prepared?.inputTokenEstimate;
    const window = model.context_length;
    if (!estimate || typeof window !== "number") return output.bound;
    const minimum = minimumOutputTokens(output.bound, minClampedOutputTokens, output.minimum);
    const { mode } = output.policy;
    const fitOmitted = mode.mode === "REGULAR" && mode.fit_omitted_output_to_context;
    const available = window - estimatedTotalInputTokens(estimate);
    if (
      fitOmitted &&
      prepared.textInputCanBeEstimated &&
      !customer.meteredAllowedHostedTools?.size &&
      output.canClamp &&
      available < output.bound &&
      observedOutputLimit(request.clientBody, operation) === undefined
    ) {
      const fitted = Math.min(available, mode.max_clamped_output_tokens ?? output.bound);
      if (fitted >= minimum) return fitted;
    }
    const reducible = !fitOmitted && output.canClamp && minimum < output.bound;
    assertModelContextWindow(
      model,
      reducible ? { inputTokenEstimate: estimate, outputLimit: undefined } : prepared,
      reducible ? minimum : output.bound,
    );
    return output.bound;
  }

  const quoteAttempt = (
    cand: HydratedCandidate,
    customer: EffectiveCustomerPrice,
    measurement: ReservationMeasurement,
    output: OutputPlan,
    prepared: UpstreamRequestPlan | null,
  ) => {
    const bound = contextBound(output, prepared, customer);
    const initialReasons: ReservationPolicyDiagnostic["clamp_reasons"] = [];
    if (bound < output.bound) initialReasons.push("CONTEXT");
    const quote = accounting.quote(cand, customer, measurement, bound);
    const currency = customer.supplierSnapshot?.currency ?? cand.costPrice.currency;
    const limit = failover.supplierReserveLimit;
    if (!limit) return { quote, bound, initialReasons };
    const budget = BigInt(limit.atoms);
    if (limit.currency === currency && BigInt(quote.supplierAtoms) > budget) {
      let selected = quote;
      const lower = buildClamper(
        cand,
        customer,
        measurement,
        { ...output, bound },
        budget,
        (value) => {
          selected = value;
        },
      )?.(BigInt(quote.customerAtoms));
      if (lower?.clamped) {
        initialReasons.push("SUPPLIER_RESERVE_LIMIT");
        return { quote: selected, bound: lower.output_bound, initialReasons };
      }
    }
    enforceSupplierReserveLimit(failover, currency, quote.supplierAtoms);
    return { quote, bound, initialReasons };
  };

  return { outputFor, quoteAttempt, reserveAttempt };
}
