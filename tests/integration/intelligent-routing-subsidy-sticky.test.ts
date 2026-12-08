import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  CACHE_429_NOT_EXECUTED_FIXTURE,
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_subsidy_sticky");

test("symptom: a subsidized 429 retry takes session affinity and bypasses the exhausted hourly cap", async () => {
  const primary = startMockUpstream("quota-primary", () =>
    Response.json({ error: { code: "insufficient_quota" } }, { status: 402 }),
  );
  const backup = startMockUpstream("subsidized-retry", (_request, count) => {
    if (count === 1) {
      return Response.json(
        { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
        { status: 429, headers: { "retry-after": "0.2" } },
      );
    }
    return Response.json({
      id: "resp",
      object: "chat.completion",
      model: "m",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "backup response" },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 0 },
      },
    });
  });
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  const policy = {
    operations: ["chat"],
    mode: "observe",
    execution_policy: "route",
    first_content_target_ms: 1000,
    fallback_margin_policy: {
      default_mode: "budgeted_subsidy",
      max_loss_per_request_atoms: "1000000",
      max_loss_per_hour_atoms: "1000000",
    },
  };
  try {
    await runtime.start();
    const fixture = await seedRoutingProperty(
      runtime,
      [
        { upstream: primary, cost: 1, retryPolicy: {} },
        {
          upstream: backup,
          cost: 110,
          supplierPricing: tokenPrice("110", "0", "0"),
          retryPolicy: {
            cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1000 },
          },
          adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
        },
      ],
      policy,
    );
    const first = await fixture.request({}, { "x-session-id": "subsidized-session" });
    const wire = await first.text();
    expect(first.status, wire).toBe(200);
    expect(wire).toContain("backup response");
    expect(primary.calls()).toBe(1);
    expect(backup.calls()).toBe(2);
    const frozen = await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
      name: fixture.model,
      operations: ["chat"],
      max_output_tokens: 16,
      adaptive_routing: {
        ...policy,
        fallback_margin_policy: { ...policy.fallback_margin_policy, max_loss_per_hour_atoms: "0" },
      },
    });
    expect(frozen.status).toBe(200);
    for (const session of ["subsidized-session", "control-session"]) {
      const response = await fixture.request({}, { "x-session-id": session });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: "margin_guard_blocked" } });
    }
    expect(backup.calls()).toBe(2);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});
