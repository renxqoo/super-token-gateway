import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";
import {
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_channel_scope");

test("the authenticated Console preview forwards several API operations to the Gateway", async () => {
  const harness = await createConsoleTestHarness();
  try {
    const { accessToken } = await harness.bootstrapAdmin();
    const path = "/admin/v1/finance/credit-policy/request-reservation";
    const initial = await harness.adminApi("GET", path, accessToken);
    expect(initial.status).toBe(200);
    const rule = {
      id: crypto.randomUUID(),
      name: "DSH operations",
      scope: { operation: ["chat", "responses", "messages"] },
      policy: { mode: "STRICT" },
    };
    const result = await harness.adminApi("PUT", path, accessToken, {
      dry_run: true,
      expected_revision: initial.data.revision,
      default_policy: initial.data.default_policy,
      reason: "Preview DSH operations",
      rules: [rule],
    });
    expect(result.status, JSON.stringify(result.data)).toBe(200);
    expect(result.data).toMatchObject({ policy: { rules: [rule] } });
    const saved = await harness.adminApi("GET", path, accessToken);
    expect(saved.data).toEqual(initial.data);
  } finally {
    await harness.close();
  }
});

test("previews and stores a rule with several operations and selected channels of one account", async () => {
  const upstream = startMockUpstream("selected-channels");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const route = { upstream, cost: 1, retryPolicy: {} };
    const seeded = await seedRoutingProperty(runtime, [
      route,
      route,
      route,
      { ...route, unfunded: true },
    ]);
    const [first, omitted, last, foreign] = seeded.channels;
    const [account] = await fx.db<{ account_id: string }[]>`
      SELECT account_id FROM public.channels WHERE id = ${first}::uuid
    `;
    const path = "/internal/v1/request-reservation-policy";
    const existing = await internalCall(runtime.internalApp, "GET", path);
    const rule = {
      id: crypto.randomUUID(),
      name: "Selected channels",
      scope: {
        model: seeded.model,
        operation: ["responses", "messages", "chat"],
        upstream_account_id: account!.account_id,
        channel_id: [first, last],
      },
      policy: { mode: "STRICT" },
    };
    const update = {
      expected_revision: existing.data.revision,
      reason: "Preview selected routes",
      default_policy: { mode: "STRICT" },
      rules: [rule],
    };
    const preview = await internalCall(runtime.internalApp, "PUT", path, {
      ...update,
      dry_run: true,
    });
    expect(preview.status, JSON.stringify(preview.data)).toBe(200);
    expect(preview.data).toMatchObject({
      scopes: [{ id: rule.id, route_count: 2, channel_count: 2 }],
    });
    const invalid = await internalCall(runtime.internalApp, "PUT", path, {
      ...update,
      dry_run: true,
      rules: [{ ...rule, scope: { ...rule.scope, channel_id: [omitted, foreign] } }],
    });
    expect(invalid.status).toBe(400);
    expect(invalid.data).toMatchObject({
      error: { code: "validation_error", message: expect.stringContaining("upstream account") },
    });
    const save = await internalCall(runtime.internalApp, "PUT", path, update);
    expect(save.status, JSON.stringify(save.data)).toBe(200);
    expect((await internalCall(runtime.internalApp, "GET", path)).data).toMatchObject({
      rules: [rule],
    });
  } finally {
    await Promise.all([runtime.close(), upstream.stop()]);
  }
});
