import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { RedisClient } from "bun";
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
      const r = await internalCall(runtime.internalApp, m, p, b);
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
      kind: "openai",
      name: `ch-primary-${tag}`,
      base_url: `${primary.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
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
      operations: ["chat"],
      billing_price_id: custPrice.id,
      cost_version_id: supPrice.id,
      priority: 10,
      weight: 1,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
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
    const modelsProbe = await call("POST", `/internal/v1/channels/${chPrimary.id}/probe`, {
      mode: "models",
      recover_on_success: true,
    });
    expect(modelsProbe.ok).toBe(true);
    expect(modelsProbe.recovered).toBe(false);
    expect(runtime.router.snapshotChannelById(String(chPrimary.id))?.state).toBe("OPEN");
    const probeRes = await call("POST", `/internal/v1/channels/${chPrimary.id}/probe`, {
      mode: "chat_minimal",
      recover_on_success: true,
    });
    expect(probeRes.ok).toBe(true);
    expect(probeRes.recovered).toBe(true);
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
    const [dbChannel] = await fx.db<{ enabled: boolean }[]>`
      SELECT enabled FROM public.channels WHERE id = ${chPrimary.id}::uuid
    `;
    expect(dbChannel?.enabled).toBe(true);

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
      const r = await internalCall(runtime.internalApp, m, p, b);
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
      kind: "openai",
      name: `quota-${tag}`,
      base_url: `${quotaUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chFunding = await call("PUT", "/internal/v1/channels", {
      account_id: emptyAcc.id,
      kind: "openai",
      name: `funding-${tag}`,
      base_url: `${fundingUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chBackup = await call("PUT", "/internal/v1/channels", {
      account_id: fundedAcc.id,
      kind: "openai",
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
      operations: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: quotaModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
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
    const quotaSnap = runtime.router.snapshotChannelById(String(chQuota.id));
    expect(quotaSnap?.cooldown_reason).toBe("quota_quarantine");
    expect(quotaSnap?.cooldown_remaining_ms).toBeGreaterThan(55_000);
    expect(quotaSnap?.cooldown_remaining_ms).toBeLessThanOrEqual(60_000);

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
      operations: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: fundingModel,
      channel_id: chBackup.id,
      upstream_model: "m",
      operations: ["chat"],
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
    const fundSnap = runtime.router.snapshotChannelById(String(chFunding.id));
    expect(fundSnap?.cooldown_reason).toBe("funding_depleted");
    expect(fundSnap?.cooldown_remaining_ms).toBeGreaterThan(0);

    await call("POST", `/internal/v1/upstream-accounts/${emptyAcc.id}/recharges`, {
      currency: "USD",
      external_ref: `r-empty-${tag}`,
      amount_atoms: "100000000",
    });
    expect(runtime.router.snapshotChannelById(String(chFunding.id))?.cooldown_remaining_ms).toBe(0);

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
      const r = await internalCall(nodeA.internalApp, m, p, b);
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
      kind: "openai",
      name: `cl-fail-${tag}`,
      base_url: `${failingUp.url}/openai`,
      api_key: "k",
      rpm: 1000,
      concurrency: 100,
    });
    const chOk = await callA("PUT", "/internal/v1/channels", {
      account_id: sup.id,
      kind: "openai",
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
      operations: ["chat"],
      billing_price_id: price.id,
      cost_version_id: supPrice.id,
      priority: 10,
    });
    await callA("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: chOk.id,
      upstream_model: "m",
      operations: ["chat"],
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

    await waitUntil(() => nodeB.router.snapshotChannelById(String(chFail.id))?.state === "OPEN");

    const redis = new RedisClient(fx.redisUrl, { autoReconnect: false });
    try {
      nodeA.router.recordCooldown(String(chFail.id), "funding_depleted", 20_000);
      await waitUntil(
        () =>
          nodeB.router.snapshotChannelById(String(chFail.id))?.cooldown_reason ===
          "funding_depleted",
      );
      const activeKey = `${ns}:channel_health:active`;
      const circuit = await redis.send("HGET", [activeKey, `${chFail.id}:circuit`]);
      expect(JSON.parse(String(circuit)).open_duration_ms).toBe(60_000);
      expect(await redis.send("HEXISTS", [activeKey, `${chFail.id}:funding_depleted`])).toBe(1);
    } finally {
      redis.close();
    }

    nodeC = createGatewayRuntime({
      config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns, nodeHealthReportMs: 100 }),
      db: fx.db,
      wasmExecutor: null,
      routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
    });
    await nodeC.start();
    await waitUntil(
      () =>
        nodeC!.cluster.isRedisConnected() &&
        nodeC!.router.snapshotChannelById(String(chFail.id))?.state === "OPEN",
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
  } finally {
    await Promise.all([nodeA.close(), nodeB.close(), nodeC?.close()]);
    await Promise.all([failingUp.stop(), okUp.stop()]);
  }
});

test("Redis subsidy adjustment preserves TTL across refunds and overruns, and Redis TIME rebases clock-skewed health events", async () => {
  const ns = `irch_skew_${crypto.randomUUID().slice(0, 8)}`;
  const nodeA = createGatewayRuntime({
    config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
  });
  const nodeB = createGatewayRuntime({
    config: fx.makeConfig({ redisUrl: fx.redisUrl, redisNamespace: ns }),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1, baseOpenMs: 60_000 },
  });
  const redis = new RedisClient(fx.redisUrl, { autoReconnect: false });
  try {
    await Promise.all([nodeA.start(), nodeB.start()]);
    await waitUntil(() => nodeA.cluster.isRedisConnected() && nodeB.cluster.isRedisConnected());

    const bucketNowMs = Date.now();
    const d = new Date(bucketNowMs);
    const hourBucket = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}${String(d.getUTCHours()).padStart(2, "0")}`;
    const scope = "skew-sub:USD";
    const limit = 100_000_000_000_000_000_000n;
    const step = 40_000_000_000_000_000_001n;
    const consumed = await nodeA.cluster.consumeHourlySubsidyBudget(
      scope,
      step,
      limit,
      bucketNowMs,
    );
    expect(consumed.allowed).toBe(true);
    expect(consumed.used_atoms).toBe(step);

    const redisKey = `${ns}:subsidy:${scope}:${hourBucket}`;
    const ttlBefore = Number(await redis.send("PTTL", [redisKey]));
    expect(ttlBefore).toBeGreaterThan(0);

    const afterOverrun = await nodeB.cluster.adjustHourlySubsidyBudget(
      scope,
      30_000_000_000_000_000_002n,
      bucketNowMs,
    );
    expect(afterOverrun).toBe(70_000_000_000_000_000_003n);
    const ttlAfterOverrun = Number(await redis.send("PTTL", [redisKey]));
    expect(ttlAfterOverrun).toBeGreaterThan(0);
    expect(ttlAfterOverrun).toBeLessThanOrEqual(ttlBefore);

    const afterClampedRefund = await nodeA.cluster.adjustHourlySubsidyBudget(
      scope,
      -99_000_000_000_000_000_000n,
      bucketNowMs,
    );
    expect(afterClampedRefund).toBe(0n);
    expect(Number(await redis.send("PTTL", [redisKey]))).toBeGreaterThan(0);

    const skewedChannelId = crypto.randomUUID();
    const futureSkewMs = Date.now() + 3_600_000;
    nodeA.cluster.publishCircuitEvent({
      channel_id: skewedChannelId,
      state: "OPEN",
      circuit_id: crypto.randomUUID(),
      issued_at_ms: futureSkewMs,
      open_duration_ms: 60_000,
      cooldown_duration_ms: 0,
      track: "circuit",
      expires_at_epoch_ms: futureSkewMs + 60_000,
    });
    await waitUntil(() => nodeB.router.snapshotChannelById(skewedChannelId)?.state === "OPEN");

    const activeRaw = await redis.send("HGET", [
      `${ns}:channel_health:active`,
      `${skewedChannelId}:circuit`,
    ]);
    const stored = JSON.parse(String(activeRaw)) as {
      issued_at_ms: number;
      expires_at_epoch_ms: number;
    };
    expect(Math.abs(stored.issued_at_ms - Date.now())).toBeLessThan(10_000);
    expect(stored.expires_at_epoch_ms - stored.issued_at_ms).toBe(60_000);

    nodeB.router.resetChannel(skewedChannelId);
    await waitUntil(() => nodeB.router.snapshotChannelById(skewedChannelId)?.state === "CLOSED");
    await waitUntil(() => nodeA.router.snapshotChannelById(skewedChannelId)?.state === "CLOSED");
  } finally {
    redis.close();
    await Promise.all([nodeA.close(), nodeB.close()]);
  }
});
