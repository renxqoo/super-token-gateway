import { ModelError, optionalObject } from "./values/errors.ts";
import type { HostedToolDimension, Operation } from "./values/vocabulary.ts";
import { numberLiteral } from "./protocol/json.ts";
import { responsesToolLists } from "./protocol/responses-tools.ts";
import { hasValue } from "./metering-bounds.ts";
import {
  hostedToolCallLimit,
  inspectMeteredRequestSignals,
  MeteredRequestError,
  type HostedToolLimits,
} from "./metering-attrs.ts";

export {
  explicitThinkingMinOutputTokens,
  hasMessagePricingMismatch,
  missingPartitionEvidence,
  observedOutputLimit,
  resolveOutputReservationBounds,
  usageAuthorizationViolation,
  type UsageAuthorization,
} from "./metering-bounds.ts";
export {
  hostedToolCallLimit,
  inspectMeteredRequestSignals,
  MeteredRequestError,
  type HostedToolLimits,
  type MeteredRequestSignals,
} from "./metering-attrs.ts";

export type MeteredValidationOptions = {
  allowPricedServiceTier?: boolean;
  allowPricedHostedTools?: boolean;
  requiredServiceTier?: string;
  allowPricedAttributes?: boolean;
  requiredPricingAttributes?: Record<string, string>;
  allowedHostedTools?: ReadonlySet<HostedToolDimension>;
  hostedToolLimits?: HostedToolLimits;
};

function requestsMultipleCandidates(body: Record<string, unknown>, key: string): boolean {
  return hasValue(body[key]) && (body[key] !== 1 || numberLiteral(body, key) !== undefined);
}

export function measureReservationInput(
  operation: Operation,
  body: Record<string, unknown>,
  chars: number | undefined,
) {
  let images: number | undefined;
  if (operation === "images" || operation === "image_edits") {
    if (body.n === undefined || body.n === null) {
      images = 1;
    } else if (
      typeof body.n === "number" &&
      Number.isInteger(body.n) &&
      Number.isSafeInteger(body.n) &&
      body.n > 0 &&
      numberLiteral(body, "n") === undefined
    ) {
      images = body.n;
    } else {
      throw new ModelError(400, "invalid_request", "n must be a positive integer");
    }
  }
  return {
    inputCharacters: chars === undefined ? undefined : String(chars),
    images,
  };
}

function reusesInterpreterContainer(body: Record<string, unknown>): boolean {
  for (const list of responsesToolLists(body)) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const tool = optionalObject(raw);
      if (tool.type !== "code_interpreter") continue;
      if (
        typeof tool.container === "string" ||
        (Array.isArray(body.input) &&
          body.input.some((item) => optionalObject(item).type === "code_interpreter_call"))
      )
        return true;
    }
  }
  return false;
}

export function hasUnmeteredContext(body: Record<string, unknown>, operation: Operation): boolean {
  const edits =
    operation === "messages"
      ? optionalObject(body.context_management).edits
      : body.context_management;
  const compacts =
    (operation === "messages" || operation === "responses") &&
    Array.isArray(edits) &&
    edits.some((edit) => {
      const { type } = optionalObject(edit);
      return typeof type === "string" && (type === "compaction" || /^compact_\d{8}$/.test(type));
    });
  const reusesInterpreterSession = operation === "responses" && reusesInterpreterContainer(body);
  return (
    compacts ||
    reusesInterpreterSession ||
    (operation === "responses" &&
      (hasValue(body.previous_response_id) ||
        hasValue(body.conversation) ||
        hasValue(body.prompt) ||
        (Array.isArray(body.input) &&
          body.input.some((item) => optionalObject(item).type === "item_reference")))) ||
    (operation === "gemini" && (hasValue(body.cachedContent) || hasValue(body.cached_content))) ||
    (operation === "messages" && hasValue(body.container))
  );
}

export function validateMeterableContext(
  body: Record<string, unknown>,
  operation: Operation,
): void {
  if (hasUnmeteredContext(body, operation)) {
    throw new MeteredRequestError(
      "unmetered_context",
      "Server-managed context without a verifiable reservation is not supported",
    );
  }
}

export function validateMeteredRequest(
  body: Record<string, unknown>,
  operation: Operation,
  options?: MeteredValidationOptions,
): void {
  if (operation === "responses" && hasValue(body.background)) {
    if (typeof body.background !== "boolean") {
      throw new ModelError(400, "invalid_request", "background must be a boolean");
    }
    if (body.background) {
      throw new ModelError(
        422,
        "unsupported_capability",
        "Background Responses generation is not supported",
      );
    }
  }
  if (
    ((operation === "chat" || operation === "completions") &&
      requestsMultipleCandidates(body, "n")) ||
    (operation === "completions" &&
      (requestsMultipleCandidates(body, "best_of") ||
        (Array.isArray(body.prompt) &&
          body.prompt.length > 1 &&
          body.prompt.some((prompt) => typeof prompt !== "number")))) ||
    (operation === "gemini" &&
      [body.generationConfig, body.generation_config].some((value) => {
        const config = optionalObject(value);
        return (
          requestsMultipleCandidates(config, "candidateCount") ||
          requestsMultipleCandidates(config, "candidate_count")
        );
      }))
  ) {
    throw new MeteredRequestError("billing_ceiling", "Only one generation candidate is supported");
  }

  validateMeterableContext(body, operation);

  const signals = inspectMeteredRequestSignals(body, operation);
  const sentAttributes = Object.entries(signals.pricedAttributes ?? {});
  const requiredAttributes = Object.entries(options?.requiredPricingAttributes ?? {});
  if (
    options?.allowPricedAttributes !== true &&
    (sentAttributes.length !== requiredAttributes.length ||
      requiredAttributes.some(([key, value]) => value !== signals.pricedAttributes?.[key]))
  )
    throw new MeteredRequestError(
      "billing_ceiling",
      "Provider request cannot preserve the priced options",
    );
  if (
    options?.requiredServiceTier !== undefined &&
    (signals.hasInvalidServiceTier || options.requiredServiceTier !== signals.serviceTier)
  ) {
    throw new ModelError(
      422,
      "conversion_loss",
      "Provider request cannot preserve the priced service_tier",
    );
  }
  const serviceTierAllowed =
    !signals.serviceTier ||
    options?.allowPricedServiceTier === true ||
    options?.requiredServiceTier === signals.serviceTier;
  if (signals.hasInvalidServiceTier || !serviceTierAllowed) {
    throw new MeteredRequestError(
      "billing_ceiling",
      "Non-default service_tier without a billing dimension is not supported",
    );
  }

  const hostedToolsAllowed =
    signals.hostedTools.size === 0 ||
    options?.allowPricedHostedTools === true ||
    (options?.allowedHostedTools !== undefined &&
      [...signals.hostedTools].every((tool) => options.allowedHostedTools!.has(tool)));
  if (signals.hasUnknownServerTool || !hostedToolsAllowed) {
    throw new MeteredRequestError(
      "unmetered_tool",
      "Server-executed tools without a billing dimension are not supported",
    );
  }
  if (options?.allowedHostedTools) {
    for (const dimension of options.allowedHostedTools) {
      const cap = hostedToolCallLimit(options.hostedToolLimits, dimension);
      const sentCap = hostedToolCallLimit(signals.hostedToolLimits, dimension);
      if (!signals.hostedTools.has(dimension) || cap !== sentCap) {
        throw new ModelError(
          422,
          "conversion_loss",
          "Provider request cannot preserve hosted tool authorization",
        );
      }
    }
    const total = options.hostedToolLimits?.total;
    if (total !== undefined) {
      const sentTotal =
        signals.hostedToolLimits?.total ??
        [...signals.hostedTools].reduce(
          (sum, dimension) =>
            sum + (hostedToolCallLimit(signals.hostedToolLimits, dimension) ?? Infinity),
          0,
        );
      if (sentTotal !== total) {
        throw new ModelError(
          422,
          "conversion_loss",
          "Provider request cannot preserve the total hosted tool limit",
        );
      }
    }
  }
}
