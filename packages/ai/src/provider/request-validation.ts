import { ModelError, optionalObject } from "../values/errors.ts";
import type { ProviderModelProfile, ReasoningProfile, RequestPolicy } from "./config.ts";
import { numberLiteral } from "../protocol/json.ts";
import { decodeGeminiThinking, readGeminiGenerationConfig } from "../protocol/request-gemini.ts";
import { wireReasoningEffort } from "../protocol/request-reasoning.ts";
import { validateConditionalParameters, validateRequestPolicy } from "../protocol/policy.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { type captureAliasedParameters, validateAliasedParameters } from "./request-aliases.ts";

export type ParameterPreservation = {
  reasoningOff?: true;
  aliases?: ReturnType<typeof captureAliasedParameters>;
};

export function validateProviderPayload(
  body: Record<string, unknown>,
  protocol: Protocol | null,
  profile?: ProviderModelProfile,
  routePolicies?: RequestPolicy["upstream"],
  preservation?: ParameterPreservation,
): void {
  if (!protocol) return;
  const reasoningProfile = profile?.reasoning_by_protocol?.[protocol] ?? profile?.reasoning;
  if (preservation?.reasoningOff) validateDisabledReasoning(body, protocol, reasoningProfile);
  if (preservation?.aliases) validateAliasedParameters(body, preservation.aliases);
  const routePolicy = routePolicies?.[protocol];
  if (routePolicy) validateRequestPolicy(body, routePolicy);
  const policy = profile?.parameters?.[protocol];
  if (policy) validateRequestPolicy(body, policy);
  const conditional = profile?.conditional_parameters?.[protocol];
  if (conditional) validateConditionalParameters(body, conditional);
  if (protocol === "gemini") {
    const generation = readGeminiGenerationConfig(body, rejectGeminiField);
    const thinking = decodeGeminiThinking(generation, rejectGeminiField);
    const maximum = generation.maxOutputTokens ?? generation.max_output_tokens;
    const budget = thinking?.thinkingBudget;
    if (reasoningProfile)
      validateGeminiReasoning(
        thinking?.thinkingLevel,
        budget,
        thinking?.includeThoughts,
        reasoningProfile,
      );
    if (
      typeof maximum === "number" &&
      typeof budget === "number" &&
      budget > 0 &&
      budget >= maximum
    ) {
      throw new ModelError(
        422,
        "conversion_loss",
        "Gemini thinkingBudget must leave room within the output token limit",
      );
    }
    return;
  }
  if (reasoningProfile) validateWireEffort(body, protocol, reasoningProfile);
  if (protocol === "messages" && body.thinking) {
    const budget = optionalObject(body.thinking).budget_tokens;
    if (
      typeof body.max_tokens === "number" &&
      typeof budget === "number" &&
      budget > 0 &&
      budget >= body.max_tokens
    ) {
      throw new ModelError(
        422,
        "conversion_loss",
        "Messages thinking.budget_tokens must leave room within the output token limit",
      );
    }
  }
}

export function supportsExplicitThinkingOff(
  profile: ReasoningProfile | undefined,
  protocol: Protocol,
) {
  if (profile?.kind === "budget") {
    return (protocol === "gemini" || protocol === "messages") && profile.can_disable;
  }
  return (
    protocol !== "gemini" &&
    profile?.kind === "effort" &&
    (profile.can_disable === true ||
      profile.values?.includes("none") === true ||
      (protocol === "chat" && profile.chat_disable_via !== undefined))
  );
}

export function isUnset(value: unknown): boolean {
  return value === undefined || value === null;
}

export function rejectGeminiField(field: string): never {
  throw new ModelError(422, "unsupported_capability", `Invalid Gemini request field ${field}`);
}

function validateDisabledReasoning(
  body: Record<string, unknown>,
  protocol: Protocol,
  profile: ReasoningProfile | undefined,
): void {
  const thinking = optionalObject(body.thinking);
  const disabled = thinking.type === "disabled" && Object.keys(thinking).length === 1;
  let preserved: boolean;
  if (protocol === "gemini") {
    const config = readGeminiGenerationConfig(body, rejectGeminiField);
    preserved = decodeGeminiThinking(config, rejectGeminiField)?.thinkingBudget === 0;
  } else if (protocol === "responses") {
    preserved = optionalObject(body.reasoning).effort === "none";
  } else if (protocol === "messages") {
    preserved = disabled && isUnset(optionalObject(body.output_config).effort);
  } else if (profile?.kind === "effort" && profile.chat_disable_via) {
    preserved = disabled && isUnset(body.reasoning_effort);
  } else {
    preserved = body.reasoning_effort === "none" && isUnset(body.thinking);
  }
  if (!preserved) {
    throw new ModelError(
      422,
      "conversion_loss",
      "Provider request cannot preserve explicit thinking disable",
    );
  }
}

function validateGeminiReasoning(
  level: string | undefined,
  budget: number | undefined,
  includeThoughts: boolean | undefined,
  profile: ReasoningProfile,
): void {
  if (
    profile.kind === "level" &&
    level !== undefined &&
    !profile.values.includes(level.toLowerCase())
  ) {
    throw new ModelError(422, "unsupported_capability", "Target model cannot accept thinkingLevel");
  }
  if (
    (budget === 0 && !supportsExplicitThinkingOff(profile, "gemini")) ||
    (profile.kind === "budget" &&
      (level !== undefined || (budget !== undefined && budget > 0 && budget < profile.minimum)))
  ) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Target model cannot accept the requested Gemini thinking parameters",
    );
  }
  if (
    (profile.kind === "unsupported" || profile.kind === "effort") &&
    (level !== undefined || budget !== undefined || includeThoughts === true)
  ) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Target model does not support Gemini thinking parameters",
    );
  }
}

function validateWireEffort(
  body: Record<string, unknown>,
  protocol: Exclude<Protocol, "gemini">,
  profile: ReasoningProfile,
): void {
  const reasoning = protocol === "responses" ? optionalObject(body.reasoning) : undefined;
  const effort = wireReasoningEffort(protocol, body);
  const thinking = protocol === "messages" ? optionalObject(body.thinking) : undefined;
  const mode =
    protocol === "chat" && profile.kind === "effort" && profile.can_disable === false
      ? optionalObject(body.thinking).type
      : thinking?.type;
  const budget = thinking?.budget_tokens;
  const values = profile.kind === "effort" ? profile.values : undefined;
  if (
    effort !== undefined &&
    effort !== null &&
    (profile.kind === "unsupported" ||
      profile.kind === "budget" ||
      profile.kind === "level" ||
      (effort === "none" &&
        (protocol === "messages" ||
          (profile.kind === "effort" && profile.can_disable === false))) ||
      (values && (typeof effort !== "string" || !values.includes(effort))))
  ) {
    const effortField =
      protocol === "chat"
        ? "reasoning_effort"
        : protocol === "responses"
          ? "reasoning.effort"
          : "output_config.effort";
    const accepted = values?.filter((value) => protocol !== "messages" || value !== "none");
    const alternative = accepted?.length ? ` or use one of ${accepted.join(", ")}` : "";
    throw new ModelError(
      422,
      "unsupported_capability",
      `Target model cannot accept the requested ${effortField}. Omit it${alternative}.`,
    );
  }
  if (
    protocol === "responses" &&
    (profile.kind === "unsupported" || profile.kind === "level") &&
    reasoning?.summary !== undefined &&
    reasoning.summary !== null
  ) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Target model cannot accept the requested reasoning.summary",
    );
  }
  if (
    mode === "disabled" &&
    ((values && !values.includes("none")) ||
      (profile.kind === "effort" && profile.can_disable === false) ||
      (profile.kind === "budget" && !profile.can_disable) ||
      profile.kind === "level")
  ) {
    const alternative =
      profile.kind === "effort" && profile.adaptive ? " or use thinking.type=adaptive" : "";
    throw new ModelError(
      422,
      "unsupported_capability",
      `Target model cannot accept thinking.type=disabled. Omit thinking${alternative}.`,
    );
  }
  if (
    ((profile.kind === "unsupported" || profile.kind === "level") &&
      (mode === "adaptive" || mode === "enabled")) ||
    (profile.kind === "effort" && mode === "adaptive" && profile.adaptive === false) ||
    (profile.kind === "budget" &&
      (mode === "adaptive" ||
        (mode === "enabled" &&
          (typeof budget !== "number" ||
            !Number.isSafeInteger(budget) ||
            budget < profile.minimum ||
            numberLiteral(thinking!, "budget_tokens") !== undefined))))
  ) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Target model cannot accept the requested reasoning controls",
    );
  }
}
