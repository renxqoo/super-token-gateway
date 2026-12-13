import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { Scenario } from "../../apps/mock-providers/src/app.ts";
import {
  AGENT_TOOLS,
  consumeChatStream,
  createIntelligentRoutingFixture,
  fetchChargeRow,
  internalCall,
  makeUsdProviderPrice,
  startMockProviderNode,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("aglf", false);

test("complex 6-turn long-context streaming agent failover with mock-providers and exact double-entry ledger verification", async () => {
  const mockPrimary = startMockProviderNode();
  const mockBackup = startMockProviderNode();
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ streamEstimatedSettlement: false }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1, baseOpenMs: 60_000, slowStartWindowMs: 60_000 },
  });
  try {
    await runtime.start();
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await internalCall(runtime.internalApp, method, path, body, runtime.db);
      expect(res.status, `${method} ${path}: ${JSON.stringify(res.data)}`).toBe(
        path === "/internal/v1/prices" ? 201 : 200,
      );
      return res.data;
    };

    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `agent-org-${tag}`,
      currency: "USD",
    });
    const initialCustomerAtoms = "50000000000000000000";
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `cust-topup-${tag}`,
      amount_atoms: initialCustomerAtoms,
      kind: "CASH",
    });
    const apiKey = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "agent-runner-key",
    });

    const supPrimary = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `sup-primary-${tag}`,
    });
    const supBackup = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `sup-backup-${tag}`,
    });
    for (const supId of [supPrimary.id, supBackup.id]) {
      await call("POST", `/internal/v1/upstream-accounts/${supId}/recharges`, {
        currency: "USD",
        external_ref: `sup-topup-${supId}-${tag}`,
        amount_atoms: "50000000000000000000",
      });
    }

    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: supPrimary.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `primary-cache-${tag}`,
      base_url: `${mockPrimary.url}/openai`,
      api_key: "primary-secret",
      rpm: 1000,
      concurrency: 100,
      routing_policy: {
        timeouts: { first_content_timeout_ms: 1_200, stream_idle_timeout_ms: 5_000 },
        cache_affinity: { cache_ttl_ms: 900_000, min_cache_tokens: 1024 },
        health_probe: { enabled: true, mode: "models", interval_ms: 30_000 },
      },
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: supBackup.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `backup-std-${tag}`,
      base_url: `${mockBackup.url}/openai`,
      api_key: "backup-secret",
      rpm: 1000,
      concurrency: 100,
      routing_policy: {
        timeouts: { first_content_timeout_ms: 5_000, stream_idle_timeout_ms: 5_000 },
        cache_affinity: { cache_ttl_ms: 900_000, min_cache_tokens: 1024 },
      },
    });

    const custPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("CUSTOMER", "3000000000000", "300000000000", "15000000000000"),
    );
    const primarySupPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("SUPPLIER", "2000000000000", "200000000000", "10000000000000"),
    );
    const backupSupPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("SUPPLIER", "2600000000000", "260000000000", "13000000000000"),
    );

    const model = `agent-frontier-${tag}`;
    const upstreamModel = `upstream-agent-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "WEIGHTED",
      max_output_tokens: 2048,
      adaptive_routing: {
        operations: ["chat"],
        mode: "active",
        execution_policy: "route",
        profile: "balanced",
        first_content_target_ms: 1500,
        cache_affinity_min_tokens: 1024,
        fallback_margin_policy: { default_mode: "no_loss" },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: upstreamModel,
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: primarySupPrice.id,
      priority: 10,
      weight: 100,
      retry_policy: {
        max_attempts: 2,
        first_content_timeout_ms: 1_200,
        retry_on_ambiguous: true,
        ambiguous_retry_max_input_tokens: 64_000,
        cache_429_in_place_retry: { enabled: true, min_input_tokens: 16_000, max_wait_ms: 2_000 },
      },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chBackup.id,
      upstream_model: upstreamModel,
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: backupSupPrice.id,
      priority: 5,
      weight: 100,
      retry_policy: { max_attempts: 2, first_content_timeout_ms: 5_000 },
    });

    const systemContext =
      "You are an autonomous production reliability engineer auditing a multi-region LLM gateway. " +
      "CONTEXT_BLOCK:".repeat(8_000);
    const messages: Record<string, unknown>[] = [
      { role: "system", content: systemContext },
      {
        role: "user",
        content:
          "Run the full 5-step repository audit, verify failover ledger cost impacts, and produce a final report.",
      },
    ];
    const cacheKey = `agent-sess-${tag}`;

    const runAgentTurn = async () => {
      const resp = await runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey.key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model,
            stream: true,
            stream_options: { include_usage: true },
            prompt_cache_key: cacheKey,
            max_tokens: 1024,
            tools: AGENT_TOOLS,
            messages,
          }),
        }),
      );
      expect(resp.status).toBe(200);
      return consumeChatStream(resp);
    };

    const appendToolTurn = (
      toolCall: { id: string; name: string; arguments: string },
      stepTag: string,
    ) => {
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: toolCall.id,
            type: "function",
            function: { name: toolCall.name, arguments: toolCall.arguments },
          },
        ],
      });
      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: JSON.stringify({
          step: stepTag,
          status: "ok",
          evidence: `payload_${stepTag}_`.repeat(1_800),
        }),
      });
    };

    const baseScenario = (providerTag: string, promptTokensOverride: number): Scenario => ({
      agentWorkflow: true,
      agentMaxSteps: 5,
      simulateKvCache: true,
      promptTokensOverride,
      outputTokens: 500,
      providerTag,
    });

    await mockPrimary.setScenario(upstreamModel, baseScenario("primary-A", 32_000));
    await mockBackup.setScenario(upstreamModel, baseScenario("backup-B", 32_000));
    const t1 = await runAgentTurn();
    expect(t1.done).toBe(true);
    expect(t1.channel).toBe(String(chPrimary.name));
    expect(t1.toolCall?.name).toBe("search_codebase");
    const c1 = await fetchChargeRow(fx.db, t1.requestId);
    expect(c1.usage).toMatchObject({
      input_tokens: "32000",
      cached_input_tokens: "0",
      output_tokens: "500",
    });
    expect(c1.customer_atoms).toBe("103500000000000000");
    expect(c1.supplier_cost_atoms).toBe("69000000000000000");
    appendToolTurn(t1.toolCall!, "step1");

    await mockPrimary.setScenario(upstreamModel, baseScenario("primary-A", 40_000));
    const t2 = await runAgentTurn();
    expect(t2.done).toBe(true);
    expect(t2.channel).toBe(String(chPrimary.name));
    expect(t2.toolCall?.name).toBe("read_source_file");
    const c2 = await fetchChargeRow(fx.db, t2.requestId);
    expect(c2.usage).toMatchObject({
      input_tokens: "8000",
      cached_input_tokens: "32000",
      output_tokens: "500",
    });
    expect(c2.customer_atoms).toBe("41100000000000000");
    expect(c2.supplier_cost_atoms).toBe("27400000000000000");
    appendToolTurn(t2.toolCall!, "step2");

    await mockPrimary.setScenario(upstreamModel, {
      ...baseScenario("primary-A", 48_000),
      failSequence: [{ status: 429, retryAfterSeconds: 0.2 }, "ok"],
    });
    const backupReqsBeforeT3 = mockBackup.stats.requests;
    const t3 = await runAgentTurn();
    expect(t3.done).toBe(true);
    expect(t3.channel).toBe(String(chPrimary.name));
    expect(t3.toolCall?.name).toBe("analyze_ledger_impact");
    expect(mockBackup.stats.requests).toBe(backupReqsBeforeT3);
    const c3 = await fetchChargeRow(fx.db, t3.requestId);
    expect(c3.usage).toMatchObject({
      input_tokens: "8000",
      cached_input_tokens: "40000",
      output_tokens: "500",
    });
    expect(c3.customer_atoms).toBe("43500000000000000");
    expect(c3.supplier_cost_atoms).toBe("29000000000000000");
    appendToolTurn(t3.toolCall!, "step3");

    await mockPrimary.setScenario(upstreamModel, {
      ...baseScenario("primary-A", 56_000),
      pingOnlyStallMs: 5_000,
    });
    await mockBackup.setScenario(upstreamModel, baseScenario("backup-B", 56_000));
    const t4 = await runAgentTurn();
    expect(t4.done).toBe(true);
    expect(t4.channel).toBe(String(chBackup.name));
    expect(t4.toolCall?.name).toBe("run_verification_suite");
    expect(runtime.router.snapshotChannelById(String(chPrimary.id))?.state).toBe("OPEN");
    const c4 = await fetchChargeRow(fx.db, t4.requestId);
    expect(c4.channel_id).toBe(String(chBackup.id));
    expect(c4.usage).toMatchObject({
      input_tokens: "56000",
      cached_input_tokens: "0",
      output_tokens: "500",
    });
    expect(c4.customer_atoms).toBe("175500000000000000");
    expect(c4.supplier_cost_atoms).toBe("152100000000000000");
    const [t4Hold] = await fx.db<
      { state: string; supplier_holds: { channel_id: string; state: string }[] }[]
    >`
      SELECT state, supplier_holds FROM public.billing_holds WHERE request_id = ${t4.requestId}::uuid
    `;
    expect(t4Hold?.state).toBe("SETTLED");
    expect(t4Hold?.supplier_holds).toHaveLength(2);
    expect(t4Hold?.supplier_holds[0]).toMatchObject({
      channel_id: String(chPrimary.id),
      state: "UNKNOWN",
    });
    expect(t4Hold?.supplier_holds[1]).toMatchObject({
      channel_id: String(chBackup.id),
      state: "SETTLED",
    });
    appendToolTurn(t4.toolCall!, "step4");

    await mockBackup.setScenario(upstreamModel, baseScenario("backup-B", 64_000));
    const t5 = await runAgentTurn();
    expect(t5.done).toBe(true);
    expect(t5.channel).toBe(String(chBackup.name));
    expect(t5.toolCall?.name).toBe("generate_cost_report");
    const c5 = await fetchChargeRow(fx.db, t5.requestId);
    expect(c5.usage).toMatchObject({
      input_tokens: "8000",
      cached_input_tokens: "56000",
      output_tokens: "500",
    });
    expect(c5.customer_atoms).toBe("48300000000000000");
    expect(c5.supplier_cost_atoms).toBe("41860000000000000");
    appendToolTurn(t5.toolCall!, "step5");

    await mockPrimary.setProbeStatus(200);
    const probePath = `/internal/v1/channels/${chPrimary.id}/probe`;
    const connectivity = await call("POST", probePath, {
      mode: "models",
      recover_on_success: true,
    });
    expect(connectivity).toMatchObject({ ok: true, recovered: false });
    expect(runtime.router.snapshotChannelById(String(chPrimary.id))?.state).toBe("OPEN");

    await mockPrimary.setScenario(upstreamModel, { outputTokens: 8 });
    const execution = await call("POST", probePath, {
      mode: "chat_minimal",
      upstream_model: upstreamModel,
      operation: "chat",
      recover_on_success: true,
    });
    expect(execution).toMatchObject({ ok: true, recovered: true });
    expect(runtime.router.snapshotChannelById(String(chPrimary.id))?.state).toBe("SLOW_START");

    await mockPrimary.setScenario(upstreamModel, baseScenario("primary-A", 72_000));
    await mockBackup.setScenario(upstreamModel, baseScenario("backup-B", 72_000));
    const t6 = await runAgentTurn();
    expect(t6.done).toBe(true);
    expect(t6.channel).toBe(String(chBackup.name));
    expect(t6.text).toContain("[backup-B] Agent completed 5 tool steps");
    const c6 = await fetchChargeRow(fx.db, t6.requestId);
    expect(c6.usage).toMatchObject({
      input_tokens: "8000",
      cached_input_tokens: "64000",
      output_tokens: "500",
    });
    expect(c6.customer_atoms).toBe("50700000000000000");
    expect(c6.supplier_cost_atoms).toBe("43940000000000000");

    const allCharges = [c1, c2, c3, c4, c5, c6];
    const totalCustomerAtoms = allCharges.reduce((s, r) => s + BigInt(r.customer_atoms), 0n);
    const totalSupplierAtoms = allCharges.reduce((s, r) => s + BigInt(r.supplier_cost_atoms), 0n);
    expect(totalCustomerAtoms).toBe(462_600_000_000_000_000n);
    expect(totalSupplierAtoms).toBe(363_300_000_000_000_000n);

    const wallet = await call("GET", `/internal/v1/wallets/${ba.id}?currency=USD`);
    expect(wallet.spent_atoms).toBe(totalCustomerAtoms.toString());
    expect(wallet.reserved_atoms).toBe("0");

    const journalSums = await fx.db<{ journal_id: string; sum_atoms: string }[]>`
      SELECT journal_id::text, sum(atoms)::text AS sum_atoms
      FROM public.ledger_entries
      WHERE request_id = ANY(${fx.db.array(
        allCharges.map((c) => c.request_id),
        "UUID",
      )})
      GROUP BY journal_id
    `;
    expect(journalSums.length).toBe(12);
    for (const row of journalSums) {
      expect(row.sum_atoms).toBe("0");
    }

    await runtime.healthCollector.flush();
    const healthSummary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const chRows = healthSummary.channels as Record<string, unknown>[];
    const pHealth = chRows.find((r) => r.channel_id === chPrimary.id)!;
    const bHealth = chRows.find((r) => r.channel_id === chBackup.id)!;
    expect(pHealth.in_place_cache_retries).toBe(1);
    expect(pHealth.failover_out_total).toBe(1);
    expect((pHealth.failures as Record<string, number>).first_content_timeout).toBe(1);
    expect(bHealth.failover_in_success_total).toBe(1);
    expect(bHealth.complete_deliveries).toBe(3);

    const audit = await call("GET", "/internal/v1/audit/conservation");
    expect(audit.ok).toBe(true);
    expect(audit.unbalanced_journals).toBe(0);
    expect(audit.open_holds).toBe(0);
    expect(audit.unknown_holds).toBe(0);
  } finally {
    await runtime.close();
    await Promise.all([mockPrimary.stop(), mockBackup.stop()]);
  }
});

test("long-context failover margin guard (no_loss vs budgeted_subsidy vs VIP availability_first) and mid-stream non-failover with mock-providers", async () => {
  const mockPrimary = startMockProviderNode();
  const mockExpensiveBackup = startMockProviderNode();
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ streamEstimatedSettlement: false }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 10, baseOpenMs: 60_000 },
  });
  try {
    await runtime.start();
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await internalCall(runtime.internalApp, method, path, body, runtime.db);
      expect(res.status, `${method} ${path}: ${JSON.stringify(res.data)}`).toBe(
        path === "/internal/v1/prices" ? 201 : 200,
      );
      return res.data;
    };

    const tag = crypto.randomUUID().slice(0, 6);
    const stdBa = await call("PUT", "/internal/v1/billing-accounts", {
      name: `std-org-${tag}`,
      currency: "USD",
    });
    const vipBa = await call("PUT", "/internal/v1/billing-accounts", {
      name: `vip-org-${tag}`,
      currency: "USD",
    });
    await call("PUT", `/internal/v1/billing-accounts/${vipBa.id}/customer-group`, {
      customer_group_id: "enterprise_vip",
      source_revision: 0,
    });
    for (const id of [stdBa.id, vipBa.id]) {
      await call("POST", `/internal/v1/wallets/${id}/credits`, {
        currency: "USD",
        external_ref: `c-${id}-${tag}`,
        amount_atoms: "50000000000000000000",
        kind: "CASH",
      });
    }
    const stdKey = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: stdBa.id,
      name: "std-key",
    });
    const vipKey = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: vipBa.id,
      name: "vip-key",
    });

    const supPrimary = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `sup-p-${tag}`,
    });
    const supExpensive = await call("PUT", "/internal/v1/upstream-accounts", {
      name: `sup-e-${tag}`,
    });
    for (const id of [supPrimary.id, supExpensive.id]) {
      await call("POST", `/internal/v1/upstream-accounts/${id}/recharges`, {
        currency: "USD",
        external_ref: `r-${id}-${tag}`,
        amount_atoms: "50000000000000000000",
      });
    }

    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: supPrimary.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `p-margin-${tag}`,
      base_url: `${mockPrimary.url}/openai`,
      api_key: "k1",
      rpm: 1000,
      concurrency: 100,
    });
    const chExpensive = await call("PUT", "/internal/v1/channels", {
      account_id: supExpensive.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `e-margin-${tag}`,
      base_url: `${mockExpensiveBackup.url}/openai`,
      api_key: "k2",
      rpm: 1000,
      concurrency: 100,
    });

    const custPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("CUSTOMER", "3000000000000", "300000000000", "15000000000000"),
    );
    const primarySupPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("SUPPLIER", "2000000000000", "200000000000", "10000000000000"),
    );
    const expensiveSupPrice = await call(
      "POST",
      "/internal/v1/prices",
      makeUsdProviderPrice("SUPPLIER", "3600000000000", "360000000000", "18000000000000"),
    );

    const model = `margin-agent-${tag}`;
    const upstreamModel = `upstream-margin-${tag}`;
    const configureModel = (fallbackMarginPolicy: Record<string, unknown>) =>
      call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        routing_strategy: "WEIGHTED",
        max_output_tokens: 1024,
        adaptive_routing: {
          operations: ["chat"],
          mode: "active",
          execution_policy: "route",
          profile: "balanced",
          first_content_target_ms: 1500,
          fallback_margin_policy: fallbackMarginPolicy,
        },
      });

    await configureModel({ default_mode: "no_loss" });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: upstreamModel,
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: primarySupPrice.id,
      priority: 10,
      weight: 100,
      retry_policy: { max_attempts: 2 },
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chExpensive.id,
      upstream_model: upstreamModel,
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: expensiveSupPrice.id,
      priority: 5,
      weight: 100,
      retry_policy: { max_attempts: 2 },
    });

    const longPrompt = "A".repeat(64_000);
    await mockPrimary.setScenario(upstreamModel, { status: 503 });
    await mockExpensiveBackup.setScenario(upstreamModel, {
      simulateKvCache: true,
      promptTokensOverride: 64_000,
      outputTokens: 500,
      output: "[expensive-C] fallback response",
      providerTag: "expensive-C",
    });

    const sendLong = (key: string, stream = false) =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            stream,
            max_tokens: 512,
            messages: [{ role: "user", content: longPrompt }],
          }),
        }),
      );

    const noLossRes = await sendLong(String(stdKey.key));
    expect(noLossRes.status).toBe(503);
    expect(((await noLossRes.json()) as { error: { code: string } }).error.code).toBe(
      "margin_guard_blocked",
    );
    expect(mockExpensiveBackup.stats.requests).toBe(0);

    await configureModel({
      default_mode: "budgeted_subsidy",
      currency: "USD",
      max_loss_per_request_atoms: "60000000000000000",
      max_loss_per_hour_atoms: "50000000000000000",
      customer_group_overrides: {
        enterprise_vip: { mode: "availability_first" },
      },
    });

    const subOkRes = await sendLong(String(stdKey.key));
    expect(subOkRes.status).toBe(200);
    expect(subOkRes.headers.get("x-gateway-channel")).toBe(String(chExpensive.name));
    const subCharge = await fetchChargeRow(fx.db, subOkRes.headers.get("x-request-id")!);
    expect(subCharge.customer_atoms).toBe("199500000000000000");
    expect(subCharge.supplier_cost_atoms).toBe("239400000000000000");
    expect(BigInt(subCharge.supplier_cost_atoms) - BigInt(subCharge.customer_atoms)).toBe(
      39_900_000_000_000_000n,
    );

    const subExhaustedRes = await sendLong(String(stdKey.key));
    expect(subExhaustedRes.status).toBe(503);
    expect(((await subExhaustedRes.json()) as { error: { code: string } }).error.code).toBe(
      "margin_guard_blocked",
    );

    const vipRes = await sendLong(String(vipKey.key));
    expect(vipRes.status).toBe(200);
    expect(vipRes.headers.get("x-gateway-channel")).toBe(String(chExpensive.name));
    const vipCharge = await fetchChargeRow(fx.db, vipRes.headers.get("x-request-id")!);
    expect(BigInt(vipCharge.supplier_cost_atoms)).toBeGreaterThan(BigInt(vipCharge.customer_atoms));

    await mockPrimary.setScenario(upstreamModel, {
      simulateKvCache: true,
      promptTokensOverride: 32_000,
      outputTokens: 200,
      output: "partial-agent-delta",
      truncate: true,
      providerTag: "primary-A",
    });
    const backupReqsBeforeTrunc = mockExpensiveBackup.stats.requests;
    const truncRes = await sendLong(String(stdKey.key), true);
    expect(truncRes.status).toBe(200);
    const truncStream = await consumeChatStream(truncRes);
    expect(truncStream.channel).toBe(String(chPrimary.name));
    expect(truncStream.text).toContain("partial-agent-delta");
    expect(truncStream.done).toBe(false);
    expect(truncStream.errorCode).toBe("stream_truncated");
    expect(mockExpensiveBackup.stats.requests).toBe(backupReqsBeforeTrunc);

    await runtime.healthCollector.flush();
    const summary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const expRow = (summary.channels as Record<string, unknown>[]).find(
      (r) => r.channel_id === chExpensive.id,
    )!;
    expect(expRow.margin_guard_blocked).toBe(2);
    expect(BigInt((expRow.subsidy_loss_by_currency as Record<string, string>).USD!) > 0n).toBe(
      true,
    );

    const events = await call("GET", "/internal/v1/health/channels/events?limit=50");
    const eventTypes = (events.items as { event_type: string }[]).map((e) => e.event_type);
    expect(eventTypes).toContain("SUBSIDY_BUDGET_WARN");
    expect(eventTypes).toContain("SUBSIDY_BUDGET_EXHAUSTED");

    const audit = await call("GET", "/internal/v1/audit/conservation");
    expect(audit.ok).toBe(true);
    expect(audit.unbalanced_journals).toBe(0);
    expect(audit.open_holds).toBe(0);
  } finally {
    await runtime.close();
    await Promise.all([mockPrimary.stop(), mockExpensiveBackup.stop()]);
  }
});
