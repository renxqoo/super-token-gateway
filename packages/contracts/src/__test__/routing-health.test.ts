import { describe, expect, test } from "bun:test";
import {
  adaptiveRoutingSchema,
  channelRoutingPolicySchema,
  channelRuntimeOverrideInputSchema,
  routeRetryPolicySchema,
} from "../index.ts";

describe("routing health contracts", () => {
  const baseAdaptive = {
    operations: ["chat"],
    mode: "active",
    execution_policy: "route",
    first_content_target_ms: 1500,
  };

  test("adaptiveRoutingSchema accepts multi-protocol operations, cache affinity and a margin guard", () => {
    expect(adaptiveRoutingSchema.safeParse(baseAdaptive).success).toBe(true);
    const extended = adaptiveRoutingSchema.parse({
      ...baseAdaptive,
      operations: ["chat", "responses", "messages", "gemini"],
      cache_affinity_min_tokens: 4096,
      margin_guard: {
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
  });

  test.each([
    ["profile", { profile: "cost_first" }],
    ["exploration_rate", { exploration_rate: 0.02 }],
    ["slow_start_window_ms", { slow_start_window_ms: 60_000 }],
    ["fallback_margin_policy", { fallback_margin_policy: { default_mode: "no_loss" } }],
  ])("adaptiveRoutingSchema rejects the removed %s field", (_field, extra) => {
    expect(adaptiveRoutingSchema.safeParse({ ...baseAdaptive, ...extra }).success).toBe(false);
  });

  test.each([
    ["budgeted_subsidy without any loss cap", { default_mode: "budgeted_subsidy" }, false],
    [
      "a budgeted_subsidy group override without any loss cap",
      { default_mode: "no_loss", customer_group_overrides: { vip: { mode: "budgeted_subsidy" } } },
      false,
    ],
    [
      "a budgeted_subsidy group override inheriting the hourly cap",
      {
        default_mode: "no_loss",
        max_loss_per_hour_atoms: "1000",
        customer_group_overrides: { vip: { mode: "budgeted_subsidy" } },
      },
      true,
    ],
  ])("margin_guard with %s is valid=%p", (_label, marginGuard, valid) => {
    expect(
      adaptiveRoutingSchema.safeParse({ ...baseAdaptive, margin_guard: marginGuard }).success,
    ).toBe(valid);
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
    expect(
      channelRoutingPolicySchema.safeParse({ cache_affinity: { min_cache_tokens: 1024 } }).success,
    ).toBe(false);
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

  test("adaptiveRoutingSchema expands server-side presets and validates semantic fallbacks and channel tpm_limit", () => {
    const profit = adaptiveRoutingSchema.parse({ preset: "profit_first" });
    expect(profit).toMatchObject({
      mode: "active",
      execution_policy: "protected",
      first_content_target_ms: 1500,
      margin_guard: { default_mode: "no_loss" },
    });
    const balanced = adaptiveRoutingSchema.parse({
      preset: "balanced",
      operations: ["chat", "messages"],
      context_window_fallbacks: ["claude-sonnet-1m"],
      content_policy_fallbacks: ["uncensored-fallback"],
    });
    expect(balanced).toMatchObject({
      operations: ["chat", "messages"],
      mode: "active",
      execution_policy: "protected",
      cache_affinity_min_tokens: 4096,
      margin_guard: { default_mode: "budgeted_subsidy" },
      context_window_fallbacks: ["claude-sonnet-1m"],
      content_policy_fallbacks: ["uncensored-fallback"],
    });
    expect(adaptiveRoutingSchema.safeParse({ preset: "unknown_preset" }).success).toBe(false);
    expect(
      adaptiveRoutingSchema.safeParse({
        ...baseAdaptive,
        context_window_fallbacks: Array.from({ length: 11 }, (_, i) => `m-${i}`),
      }).success,
    ).toBe(false);
    expect(channelRoutingPolicySchema.parse({ tpm_limit: 250_000 }).tpm_limit).toBe(250_000);
    expect(channelRoutingPolicySchema.safeParse({ tpm_limit: 0 }).success).toBe(false);
    expect(channelRoutingPolicySchema.safeParse({ tpm_limit: -10 }).success).toBe(false);
  });
});
