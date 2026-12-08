import { expect, test } from "bun:test";
import {
  evaluateErrorRules,
  mergeAdapterOverrides,
  type DeclarativeProviderConfig,
} from "../index.ts";

function baseConfig(
  base_dialect: DeclarativeProviderConfig["base_dialect"],
): DeclarativeProviderConfig {
  return {
    base_dialect,
    usage_dialect:
      base_dialect === "anthropic_messages"
        ? "anthropic"
        : base_dialect === "gemini"
          ? "gemini"
          : "openai",
    auth: { scheme: "bearer" },
    endpoints: { default: { path: "/v1/chat/completions" } },
  };
}

test("built-in OpenAI, Anthropic, and Gemini dialects ship pre-execution 429 NOT_EXECUTED rules while letting explicit overrides win and keeping unknown 429 bodies unconfirmed", () => {
  for (const dialect of ["openai_chat", "openai_responses"] as const) {
    const rules = mergeAdapterOverrides(baseConfig(dialect)).error_rules;
    expect(
      evaluateErrorRules(429, { error: { code: "rate_limit_exceeded" } }, rules),
    ).toMatchObject({
      retry_kind: "rate_limit",
      execution: "NOT_EXECUTED",
    });
    expect(evaluateErrorRules(429, { error: { code: "rate_limit" } }, rules)).toBeNull();
    expect(evaluateErrorRules(500, { error: { code: "rate_limit_exceeded" } }, rules)).toBeNull();
  }

  const overridden = mergeAdapterOverrides(baseConfig("openai_chat"), undefined, {
    error_rules: [
      {
        when_http_status: [429],
        path: "error.code",
        equals: "rate_limit_exceeded",
        retry_kind: "rate_limit",
      },
    ],
  }).error_rules;
  const overriddenMatch = evaluateErrorRules(
    429,
    { error: { code: "rate_limit_exceeded" } },
    overridden,
  );
  expect(overriddenMatch).toMatchObject({
    retry_kind: "rate_limit",
    rule_index: 0,
  });
  expect(overriddenMatch?.execution).toBeUndefined();

  const anthropicRules = mergeAdapterOverrides(baseConfig("anthropic_messages")).error_rules;
  expect(
    evaluateErrorRules(429, { type: "error", error: { type: "rate_limit_error" } }, anthropicRules),
  ).toMatchObject({
    retry_kind: "rate_limit",
    execution: "NOT_EXECUTED",
  });
  expect(
    evaluateErrorRules(429, { type: "error", error: { type: "overloaded_error" } }, anthropicRules),
  ).toBeNull();

  const geminiRules = mergeAdapterOverrides(baseConfig("gemini")).error_rules;
  expect(
    evaluateErrorRules(429, { error: { status: "RESOURCE_EXHAUSTED" } }, geminiRules),
  ).toMatchObject({
    retry_kind: "rate_limit",
    execution: "NOT_EXECUTED",
  });
  expect(
    evaluateErrorRules(500, { error: { status: "RESOURCE_EXHAUSTED" } }, geminiRules),
  ).toBeNull();
});
