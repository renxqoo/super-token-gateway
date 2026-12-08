import { describe, expect, test } from "bun:test";
import {
  adaptiveRoutingSchema,
  channelRoutingPolicySchema,
  fallbackMarginPolicySchema,
  channelRuntimeOverrideInputSchema,
  routeRetryPolicySchema,
} from "../index.ts";

describe("routing health contracts", () => {
  test("adaptiveRoutingSchema preserves legacy chat config and accepts extended multi-protocol margin policy", () => {
    expect(
      adaptiveRoutingSchema.parse({
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 1500,
      }),
    ).toBeDefined();

    const extended = adaptiveRoutingSchema.parse({
      operations: ["chat", "responses", "messages", "gemini"],
      mode: "active",
      execution_policy: "route",
      profile: "cost_first",
      first_content_target_ms: 2000,
      exploration_rate: 0.02,
      slow_start_window_ms: 60_000,
      cache_affinity_min_tokens: 4096,
      fallback_margin_policy: {
        default_mode: "budgeted_subsidy",
        currency: "USD",
        max_loss_per_request_atoms: "50000000",
        max_loss_per_hour_atoms: "20000000000",
        customer_group_overrides: {
          enterprise_vip: { mode: "availability_first" },
          free_tier: { mode: "no_loss" },
        },
      },
    });
    expect(extended && typeof extended === "object" ? extended.operations.length : 0).toBe(4);
    expect(
      adaptiveRoutingSchema.safeParse({
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 1500,
        fallback_margin_policy: {
          default_mode: "budgeted_subsidy",
        },
      }).success,
    ).toBe(false);
    expect(
      adaptiveRoutingSchema.safeParse({
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 1500,
        fallback_margin_policy: {
          default_mode: "no_loss",
          customer_group_overrides: {
            vip: { mode: "budgeted_subsidy" },
          },
        },
      }).success,
    ).toBe(false);
    expect(
      adaptiveRoutingSchema.safeParse({
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        first_content_target_ms: 1500,
        fallback_margin_policy: {
          default_mode: "no_loss",
          max_loss_per_request_atoms: "10",
          max_loss_per_hour_atoms: "1000",
          customer_group_overrides: {
            vip: { mode: "budgeted_subsidy" },
          },
        },
      }).success,
    ).toBe(true);
  });

  test("channelRoutingPolicySchema validates timeouts, probe, quarantine and preserves custom keys", () => {
    const parsed = channelRoutingPolicySchema.parse({
      zdr: true,
      tags: ["us-east"],
      timeouts: {
        connect_timeout_ms: 4000,
        first_content_timeout_ms: 60000,
        stream_idle_timeout_ms: 45000,
      },
      health_probe: {
        enabled: true,
        interval_ms: 30000,
        mode: "models",
      },
      custom_flag: "kept",
    });
    expect(parsed.timeouts?.first_content_timeout_ms).toBe(60000);
    expect(parsed.custom_flag).toBe("kept");
  });

  test("routeRetryPolicySchema and runtime override validate required bounds", () => {
    const retry = routeRetryPolicySchema.parse({
      max_attempts: 3,
      first_content_timeout_ms: 90000,
      allow_final_attempt_no_abort: true,
      retry_on_ambiguous: true,
      ambiguous_retry_max_input_tokens: 32000,
      ambiguous_retry_max_cost_atoms: "50000000",
      cache_429_in_place_retry: { enabled: true, min_input_tokens: 16000, max_wait_ms: 2000 },
    });
    expect(retry.ambiguous_retry_max_input_tokens).toBe(32000);
    expect(channelRuntimeOverrideInputSchema.safeParse({ mode: "DEWEIGHTED" }).success).toBe(false);
    expect(
      channelRuntimeOverrideInputSchema.safeParse({ mode: "DEWEIGHTED", weight_factor: 0.1 })
        .success,
    ).toBe(true);
  });
});

test.each(["max_loss_per_request_atoms", "max_loss_per_hour_atoms"] as const)(
  "symptom: a single %s cap admits a budgeted subsidy without both limits",
  (field) => {
    for (const policy of [
      { default_mode: "budgeted_subsidy", [field]: "1" },
      {
        default_mode: "no_loss",
        [field]: "1",
        customer_group_overrides: { paid: { mode: "budgeted_subsidy" } },
      },
    ]) {
      expect(fallbackMarginPolicySchema.safeParse(policy).success).toBe(false);
    }
  },
);

test.each([
  [0.00001, false],
  [0.0001, true],
  [0.10345, false],
  [0.1034, true],
  [1, true],
])("a runtime override accepts only exactly representable weight %s", (weight_factor, accepted) => {
  const result = channelRuntimeOverrideInputSchema.safeParse({ mode: "DEWEIGHTED", weight_factor });
  expect(result.success).toBe(accepted);
  if (result.success) expect(result.data.weight_factor).toBe(weight_factor);
});

test("adaptiveRoutingSchema expands preset aliases with optional semantic fallback overrides", () => {
  const parsed = adaptiveRoutingSchema.parse({
    preset: "balanced",
    context_window_fallbacks: ["gpt-4o-long"],
  });
  expect(parsed).toMatchObject({
    mode: "active",
    execution_policy: "protected",
    profile: "balanced",
    first_content_target_ms: 2000,
    cache_affinity_min_tokens: 4096,
    context_window_fallbacks: ["gpt-4o-long"],
    fallback_margin_policy: { default_mode: "budgeted_subsidy" },
  });
});
