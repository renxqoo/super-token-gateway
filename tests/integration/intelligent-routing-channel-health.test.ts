import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  flatFee,
  internalCall,
  startMockUpstream,
  tokenPrice,
  waitUntil,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("irch", true);

test("health rollups, timeseries, runtime overrides, probe recovery and retention pruning", async () => {
  let primaryFail = true;
  const primary = startMockUpstream("primary", async (req) => {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) {
      return Response.json({ object: "list", data: [{ id: "m" }] });
    }
    if (primaryFail) {
      return Response.json({ error: { message: "overloaded" } }, { status: 503 });
    }
    return Response.json({
      id: "x",
      object: "chat.completion",
      model: "m",
      choices: [
        { index: 0, message: { role: "assistant", content: "primary" }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  });
  const backup = startMockUpstream("backup");
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 2, baseOpenMs: 60_000 },
  });
  try {
    await runtime.start();
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(runtime.internalApp, m, p, b, runtime.db);
      expect(r.status, JSON.stringify(r.data)).toBe(p === "/internal/v1/prices" ? 201 : 200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `irch-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await call("PUT", "/internal/v1/upstream-accounts", { name: `sup-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "100000000",
    });
    const chPrimary = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `ch-primary-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `ch-backup-${tag}`,
      base_url: `${backup.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const custPrice = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...tokenPrice("1", "1"),
    });
    const supPrice = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...tokenPrice("1", "1"),
    });
    const model = `irch-model-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chPrimary.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
      priority: 10,
      weight: 1,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
      priority: 5,
      weight: 1,
    });

    const invoke = () =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hello" }],
            max_tokens: 16,
          }),
        }),
      );

    for (let i = 0; i < 2; i++) {
      const res = await invoke();
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message
          .content,
      ).toBe("backup");
    }
    await runtime.healthCollector.flush();

    const summary = await call(
      "GET",
      `/internal/v1/health/channels/summary?window=1h&model=${encodeURIComponent(model)}`,
    );
    const channels = summary.channels as Record<string, unknown>[];
    const pRow = channels.find((item) => item.channel_id === chPrimary.id)!;
    const bRow = channels.find((item) => item.channel_id === chBackup.id)!;
    expect(pRow.effective_status).toBe("OPEN");
    expect((pRow.failures as Record<string, number>).upstream_5xx).toBe(2);
    expect(pRow.failover_out_total).toBe(2);
    expect(bRow.effective_status).toBe("HEALTHY");
    expect(bRow.failover_in_success_total).toBe(2);
    expect(bRow.complete_deliveries).toBe(2);
    expect(typeof bRow.avg_tps).toBe("number");
    expect(Number(bRow.avg_tps)).toBeGreaterThan(0);

    const series = await call(
      "GET",
      `/internal/v1/health/channels/timeseries?window=1h&granularity=minute&channel_id=${chPrimary.id}`,
    );
    expect((series.items as unknown[]).length).toBeGreaterThanOrEqual(1);

    const events = await call(
      "GET",
      `/internal/v1/health/channels/events?channel_id=${chPrimary.id}`,
    );
    expect((events.items as { event_type: string }[]).map((e) => e.event_type)).toContain(
      "CIRCUIT_OPEN",
    );

    primaryFail = false;
    const diagnostic = await call("POST", `/internal/v1/channels/${chPrimary.id}/probe`, {
      mode: "models",
      recover_on_success: true,
    });
    expect(diagnostic).toMatchObject({ ok: true, recovered: false });
    const probeRes = await call("POST", `/internal/v1/channels/${chPrimary.id}/probe`, {
      mode: "chat_minimal",
      recover_on_success: true,
    });
    expect(probeRes).toMatchObject({ ok: true, recovered: true });
    await runtime.healthCollector.flush();

    const snapAfterProbe = runtime.router.snapshotChannelById(String(chPrimary.id));
    expect(snapAfterProbe?.state).toBe("SLOW_START");
    expect(snapAfterProbe?.slow_start_ratio).toBeLessThan(1);

    runtime.router.recordCooldown(String(chBackup.id), "rate_limit", 1_500, "rate_limited_429");
    await runtime.healthCollector.flush();
    const eventsAfterProbe = await call("GET", `/internal/v1/health/channels/events?limit=50`);
    const eventTypes = (eventsAfterProbe.items as { event_type: string }[]).map(
      (e) => e.event_type,
    );
    expect(eventTypes).toContain("CIRCUIT_SLOW_START");
    expect(eventTypes).toContain("RATE_LIMIT_COOLDOWN");
    runtime.router.clearCooldown(String(chBackup.id), "rate_limit");

    const drainRes = await call("PUT", `/internal/v1/channels/${chPrimary.id}/runtime-override`, {
      mode: "DRAINED",
      reason: "planned maintenance",
    });
    expect((drainRes.override as { mode: string }).mode).toBe("DRAINED");
    const [dbChannel] = await fx.db<{ state: string }[]>`
      SELECT state FROM public.channels WHERE id = ${chPrimary.id}::uuid
    `;
    expect(dbChannel?.state).toBe("ACTIVE");

    const primaryCallsBeforeDrain = primary.calls();
    const resWhileDrained = await invoke();
    expect(resWhileDrained.status).toBe(200);
    expect(
      ((await resWhileDrained.json()) as { choices: { message: { content: string } }[] })
        .choices[0]!.message.content,
    ).toBe("backup");
    expect(primary.calls()).toBe(primaryCallsBeforeDrain);

    await call("PUT", `/internal/v1/channels/${chPrimary.id}/runtime-override`, { mode: "NORMAL" });

    const oldBucket = new Date(Date.now() - 40 * 86_400_000).toISOString();
    await runtime.healthStore.flushMinuteRollups([
      {
        bucket_minute: oldBucket,
        node_id: "prune-test",
        channel_id: String(chPrimary.id),
        model,
        attempts_total: 1,
        success_total: 1,
        complete_deliveries: 1,
        connect_failures: 0,
        funding_failures: 0,
        quota_depleted_failures: 0,
        auth_failures: 0,
        rate_limit_failures: 0,
        saturated_failures: 0,
        upstream_5xx_failures: 0,
        logical_stream_failures: 0,
        first_content_timeouts: 0,
        stream_interruptions: 0,
        client_errors: 0,
        client_aborts: 0,
        failover_out_total: 0,
        failover_in_success_total: 0,
        in_place_cache_retries: 0,
        ambiguous_retry_blocked: 0,
        margin_guard_blocked: 0,
        subsidy_loss_atoms: "0",
        ttft_buckets: Array.from({ length: 14 }, () => 0),
        ttft_sum_ms: 0,
        ttft_count: 0,
        output_tokens_total: 0,
        generation_ms_total: 0,
        input_tokens_total: 0,
        cached_input_tokens_total: 0,
        cache_write_tokens_total: 0,
      },
    ]);
    const pruned = await runtime.healthStore.pruneExpired(30);
    expect(pruned.deleted_rollups).toBeGreaterThanOrEqual(1);

    const audit = await call("GET", "/internal/v1/audit/conservation");
    expect(audit.ok).toBe(true);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test("quota depletion quarantine and funding cooldown with recharge recovery", async () => {
  const quotaUp = startMockUpstream("quota-up", () =>
    Response.json(
      { error: { code: "insufficient_quota", message: "You exceeded your current quota" } },
      { status: 429 },
    ),
  );
  const fundingUp = startMockUpstream("funding-up");
  const backup = startMockUpstream("backup-ok");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const call = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(runtime.internalApp, m, p, b, runtime.db);
      expect(r.status, JSON.stringify(r.data)).toBe(p === "/internal/v1/prices" ? 201 : 200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await call("PUT", "/internal/v1/billing-accounts", {
      name: `qf-${tag}`,
      currency: "USD",
    });
    await call("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const key = await call("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const fundedAcc = await call("PUT", "/internal/v1/upstream-accounts", { name: `fa-${tag}` });
    await call("POST", `/internal/v1/upstream-accounts/${fundedAcc.id}/recharges`, {
      currency: "USD",
      external_ref: `r1-${tag}`,
      amount_atoms: "100000000",
    });
    const emptyAcc = await call("PUT", "/internal/v1/upstream-accounts", { name: `ea-${tag}` });

    const chQuota = await call("PUT", "/internal/v1/channels", {
      account_id: fundedAcc.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `quota-${tag}`,
      base_url: `${quotaUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chFunding = await call("PUT", "/internal/v1/channels", {
      account_id: emptyAcc.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `funding-${tag}`,
      base_url: `${fundingUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: fundedAcc.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `backup-${tag}`,
      base_url: `${backup.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });

    const price = await call("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...flatFee("10"),
    });
    const supPrice = await call("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("5"),
    });

    const quotaModel = `q-model-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: quotaModel,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: quotaModel,
      channel_id: chQuota.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: quotaModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 5,
    });

    const send = (model: string) =>
      runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }] }),
        }),
      );

    const r1 = await send(quotaModel);
    expect(r1.status).toBe(200);
    expect(
      ((await r1.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message
        .content,
    ).toBe("backup-ok");
    const quotaSummary = await call(
      "GET",
      "/internal/v1/health/channels/summary?channel_id=" + chQuota.id,
    );
    expect(quotaSummary.channels).toEqual([
      expect.objectContaining({
        route_quarantines: [
          expect.objectContaining({
            reason: "upstream_quota_depleted",
            model: quotaModel,
            operation: "chat",
            scope: "route",
            retry_at_ms: expect.any(Number),
          }),
        ],
      }),
    ]);

    const quotaCallsAfterFirst = quotaUp.calls();
    expect((await send(quotaModel)).status).toBe(200);
    expect(quotaUp.calls()).toBe(quotaCallsAfterFirst);

    const fundingModel = `f-model-${tag}`;
    await call("PUT", "/internal/v1/models", {
      name: fundingModel,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: fundingModel,
      channel_id: chFunding.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: fundingModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 5,
    });

    const f1 = await send(fundingModel);
    expect(f1.status).toBe(200);
    expect(
      ((await f1.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message
        .content,
    ).toBe("backup-ok");
    const fundingSummaryPath = "/internal/v1/health/channels/summary?channel_id=" + chFunding.id;
    const funding = await call("GET", fundingSummaryPath);
    expect(funding.channels).toEqual([
      expect.objectContaining({
        supplier_funding_cooldowns: [
          expect.objectContaining({ currency: "USD", minimum_atoms: "5" }),
        ],
      }),
    ]);

    await call("POST", `/internal/v1/upstream-accounts/${emptyAcc.id}/recharges`, {
      currency: "USD",
      external_ref: `r-empty-${tag}`,
      amount_atoms: "100000000",
    });
    expect((await call("GET", fundingSummaryPath)).channels).toEqual([
      expect.objectContaining({ supplier_funding_cooldowns: [] }),
    ]);

    const f2 = await send(fundingModel);
    expect(f2.status).toBe(200);
    expect(
      ((await f2.json()) as { choices: { message: { content: string } }[] }).choices[0]!.message
        .content,
    ).toBe("funding-up");
  } finally {
    await runtime.close();
    await Promise.all([quotaUp.stop(), fundingUp.stop(), backup.stop()]);
  }
});

test("multi-node Redis health Pub/Sub, cold-start active anomaly replay, and cluster node reporting", async () => {
  const ns = `irch_cluster_${crypto.randomUUID().slice(0, 8)}`;
  const failingUp = startMockUpstream("cluster-fail", () =>
    Response.json({ error: { message: "boom" } }, { status: 503 }),
  );
  const okUp = startMockUpstream("cluster-ok");

  const nodeA = createGatewayRuntime({
    config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns, nodeHealthReportMs: 100 }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
  });
  const nodeB = createGatewayRuntime({
    config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns, nodeHealthReportMs: 100 }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
  });
  let nodeC: ReturnType<typeof createGatewayRuntime> | null = null;

  try {
    await Promise.all([nodeA.start(), nodeB.start()]);
    await waitUntil(() => nodeA.cluster.isRedisConnected() && nodeB.cluster.isRedisConnected());

    const callA = async (m: string, p: string, b?: unknown) => {
      const r = await internalCall(nodeA.internalApp, m, p, b, nodeA.db);
      expect(r.status, JSON.stringify(r.data)).toBe(p === "/internal/v1/prices" ? 201 : 200);
      return r.data;
    };
    const tag = crypto.randomUUID().slice(0, 6);
    const ba = await callA("PUT", "/internal/v1/billing-accounts", {
      name: `cl-${tag}`,
      currency: "USD",
    });
    await callA("POST", `/internal/v1/wallets/${ba.id}/credits`, {
      currency: "USD",
      external_ref: `c-${tag}`,
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const key = await callA("PUT", "/internal/v1/api-keys", {
      billing_account_id: ba.id,
      name: "k",
    });
    const sup = await callA("PUT", "/internal/v1/upstream-accounts", { name: `sup-${tag}` });
    await callA("POST", `/internal/v1/upstream-accounts/${sup.id}/recharges`, {
      currency: "USD",
      external_ref: `r-${tag}`,
      amount_atoms: "100000000",
    });
    const chFail = await callA("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `cl-fail-${tag}`,
      base_url: `${failingUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chOk = await callA("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      adapter_version_id: builtinAdapterVersionId("openai"),
      name: `cl-ok-${tag}`,
      base_url: `${okUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const price = await callA("POST", "/internal/v1/prices", {
      side: "CUSTOMER",
      currency: "USD",
      ...flatFee("10"),
    });
    const supPrice = await callA("POST", "/internal/v1/prices", {
      side: "SUPPLIER",
      currency: "USD",
      ...flatFee("5"),
    });
    const model = `cl-model-${tag}`;
    await callA("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      routing_strategy: "ROUND_ROBIN",
      max_output_tokens: 64,
    });
    await callA("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chFail.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await callA("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chOk.id,
      upstream_model: "m",
      operation_allowlist: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 5,
    });

    const resA = await nodeA.publicApp.fetch(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model, messages: [{ role: "user", content: "trip" }] }),
      }),
    );
    expect(resA.status).toBe(200);
    await resA.text();
    const requestId = resA.headers.get("x-request-id");
    expect(requestId).toBeTruthy();
    const matchingLogs = async (failedChannel: unknown) => {
      const response = await internalCall(
        nodeA.internalApp,
        "GET",
        "/internal/v1/request-logs?request_id=" + requestId + "&failed_channel_id=" + failedChannel,
      );
      expect(response.status).toBe(200);
      return response.data.items as Record<string, unknown>[];
    };
    await waitUntil(async () => (await matchingLogs(chFail.id)).length === 1);
    expect(await matchingLogs(chFail.id)).toMatchObject([
      { request_id: requestId, channel_id: chOk.id, status: 200, failure_kind: null },
    ]);
    expect(await matchingLogs(chOk.id)).toEqual([]);

    await waitUntil(() => nodeB.router.snapshotChannelById(String(chFail.id))?.state === "OPEN");

    nodeA.router.recordCooldown(String(chFail.id), "quota_quarantine", 7_200_000);
    const importedIsolation = async (runtime: typeof nodeB) => {
      const health = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/health/channels/summary?channel_id=" + chFail.id,
      );
      const [channel] = health.data.channels as {
        route_quarantines: { reason: string; scope: string }[];
      }[];
      return (
        channel?.route_quarantines.some(
          (item) => item.reason === "upstream_quota_depleted" && item.scope === "channel",
        ) === true
      );
    };
    await waitUntil(() => importedIsolation(nodeB));

    nodeB.router.recordCooldown(String(chFail.id), "quota_quarantine", 10_000);
    const sentinel = crypto.randomUUID();
    nodeB.router.recordCooldown(sentinel, "quota_quarantine", 30_000);
    await waitUntil(
      () => nodeA.router.snapshotChannelById(sentinel)?.cooldown_reason === "quota_quarantine",
    );

    nodeC = createGatewayRuntime({
      config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns, nodeHealthReportMs: 100 }),
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
    });
    await nodeC.start();
    await waitUntil(
      async () =>
        nodeC!.cluster.isRedisConnected() &&
        nodeC!.router.snapshotChannelById(String(chFail.id))?.state === "OPEN" &&
        (await importedIsolation(nodeC!)),
    );

    await waitUntil(async () => {
      const s = await internalCall(
        nodeA.internalApp,
        "GET",
        "/internal/v1/health/channels/summary?window=1h",
      );
      const nodes = (s.data.nodes as { node_id: string }[]) ?? [];
      return nodes.length >= 3;
    });

    const bigLimit = 100_000_000_000_000_000_000n;
    const bigStep = 60_000_000_000_000_000_001n;
    const sub1 = await nodeA.cluster.consumeHourlySubsidyBudget("big:USD", bigStep, bigLimit);
    expect(sub1.allowed).toBe(true);
    expect(sub1.used_atoms).toBe(bigStep);
    const sub2 = await nodeB.cluster.consumeHourlySubsidyBudget("big:USD", bigStep, bigLimit);
    expect(sub2.allowed).toBe(false);
    expect(sub2.used_atoms).toBe(bigStep);
    const sub3 = await nodeB.cluster.consumeHourlySubsidyBudget(
      "big:USD",
      39_999_999_999_999_999_999n,
      bigLimit,
    );
    expect(sub3.allowed).toBe(true);
    expect(sub3.used_atoms).toBe(bigLimit);
    const redis = new RedisClient(fx.redisUrl);
    try {
      const keys = (await redis.send("KEYS", [ns + ":subsidy:big:USD:*"])) as string[];
      expect(keys).toHaveLength(1);
      expect(Number(await redis.send("PTTL", [keys[0]!]))).toBeGreaterThan(0);
      const ttl = (await redis.send("HPTTL", [
        ns + ":channel_health:active",
        "FIELDS",
        "1",
        String(chFail.id) + ":quota_quarantine",
      ])) as number[];
      expect(ttl[0]).toBeGreaterThan(3_600_000);
    } finally {
      redis.close();
    }
  } finally {
    await Promise.all([nodeA.close(), nodeB.close(), nodeC?.close()]);
    await Promise.all([failingUp.stop(), okUp.stop()]);
  }
});

test("symptom: the seven-day trend omits recent buckets when raw rows exceed 50,000", async () => {
  const channel = crypto.randomUUID();
  await fx.db`INSERT INTO public.channel_health_minute_rollups
    (bucket_minute, node_id, channel_id, model, attempts_total, success_total, complete_deliveries)
    SELECT '2026-01-01T00:00:00Z'::timestamptz + m * interval '1 minute',
           n::text, ${channel}, 'test', 1, 1, 1
      FROM generate_series(0, 10079) AS m
      CROSS JOIN generate_series(1, 5) AS n`;
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { status, data } = await internalCall(
      runtime.internalApp,
      "GET",
      "/internal/v1/health/channels/timeseries?granularity=hour" +
        "&channel_id=" +
        channel +
        "&from=2026-01-01T00:00:00Z&to=2026-01-07T23:59:00Z",
    );
    expect(status).toBe(200);
    const items = data.items as { bucket: string; attempts_total: number }[];
    expect(items).toHaveLength(168);
    expect(items[0]).toMatchObject({ bucket: "2026-01-01T00:00:00.000Z", attempts_total: 300 });
    expect(items.at(-1)).toMatchObject({ bucket: "2026-01-07T23:00:00.000Z", attempts_total: 300 });
    expect(items.reduce((count, item) => count + item.attempts_total, 0)).toBe(50_400);
  } finally {
    await runtime.close();
  }
});

test("symptom: subsidy estimates in different currencies collapse into one channel total", async () => {
  const channelId = crypto.randomUUID();
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  const now = Date.now();
  const from = new Date(Math.floor(now / 60_000) * 60_000).toISOString();
  try {
    await runtime.start();
    for (const [currency, atoms] of [
      ["USD", 9_007_199_254_740_993n],
      ["EUR", 13n],
      ["USD", 5n],
    ] as const) {
      runtime.healthCollector.recordAttemptOutcome({
        channelId,
        model: "m",
        success: false,
        subsidyLoss: { currency, atoms },
        nowMs: now,
      });
    }
    await runtime.healthCollector.flush();
    const summary = await runtime.healthStore.querySummary({ window: "1h", channel_id: channelId });
    const timeseries = await runtime.healthStore.queryTimeseries({
      from,
      granularity: "hour",
      channel_id: channelId,
    });
    const expected = {
      attempts_total: 0,
      subsidy_loss_by_currency: { USD: "9007199254740998", EUR: "13" },
    };
    expect(summary.overall).toMatchObject(expected);
    expect(timeseries.items).toHaveLength(1);
    expect(timeseries.items[0]).toMatchObject(expected);
  } finally {
    await runtime.close();
  }
});
