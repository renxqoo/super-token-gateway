import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { createLedgerQueries, fastUuid } from "@gateway/ledger";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

async function releasePassthroughChatProvider(runtime: ReturnType<typeof createGatewayRuntime>) {
  const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
    name: "passthrough-chat-" + crypto.randomUUID(),
    version: "1",
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    provider_config: {
      base_dialect: "passthrough",
      usage_dialect: "openai",
      auth: { scheme: "bearer" },
      endpoints: { chat: { path: "/v1/chat/completions" } },
    },
  });
  expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
  const release = await internalCall(runtime.internalApp, "POST", "/internal/v1/plugin-releases", {
    id: crypto.randomUUID(),
    expected_epoch: runtime.snapshot.get().epoch,
    targets: [{ plugin_id: plugin.data.id }],
  });
  expect(release.status, JSON.stringify(release.data)).toBe(200);
  return String(plugin.data.id);
}

test("routing observation records first tool output and counts a 200 SSE interruption as failed delivery", async () => {
  const models = new Set<string>();
  const sent = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  const upstream = fakeUpstream("observed-stream", {
    streamFrames: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"index":0,"delta":{"role":"assistant"}}]}\n\n'),
        );
        sent.resolve(controller);
      },
    }),
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({
      routingObservationModels: models,
    }),
    db,
    wasmExecutor: null,
  });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    await runtime.start();
    const { model, chat, resolveUnknownHolds } = await setup(runtime, [upstream]);
    models.add(model);
    const response = await chat(true);
    expect(response.status).toBe(200);
    reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"role":"assistant"');
    const scrape = async () => (await runtime.metricsResponse()).text();
    expect(await scrape()).not.toMatch(/^gateway_routing_upstream_first_content_seconds_count\{/m);
    const controller = await sent.promise;
    controller.enqueue(
      encoder.encode(
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":"{}"}}]}}]}\n\n',
      ),
    );
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"name":"lookup"');
    expect(await scrape()).toMatch(
      /^gateway_routing_upstream_first_content_seconds_count\{[^\n]+\} 1$/m,
    );
    controller.close();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("stream_truncated");
    expect((await reader.read()).done).toBe(true);
    const metrics = await scrape();
    expect(metrics).toContain(
      `gateway_routing_deliveries_total{model="${model}",mode="stream",outcome="failed"} 1`,
    );
    expect(metrics).toMatch(
      /^gateway_routing_attempts_total\{[^\n]*dispatch="sent",outcome="failed"\} 1$/m,
    );
    await resolveUnknownHolds();
  } finally {
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("routing cost reports supplier expense in the original request window and unknown exposure separately", async () => {
  const upstream = fakeUpstream("cost-observation");
  const runtime = createGatewayRuntime({
    config: makeConfig({ streamEstimatedSettlement: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model, chat, resolveUnknownHolds } = await setup(runtime, [upstream]);
    const from = new Date(Date.now() - 1000);
    const success = await chat();
    expect(success.status).toBe(200);
    await success.json();
    upstream.set({ truncate: true });
    const failure = await chat(true);
    expect(await failure.text()).toContain("stream_truncated");
    const requestId = failure.headers.get("x-request-id");
    const [attempt] = await db<{ id: string; held_atoms: string; cutoff: Date }[]>`
      SELECT supplier_holds->0->>'attempt_id' AS id, supplier_holds->0->>'held_atoms' AS held_atoms,
             clock_timestamp() AS cutoff
      FROM public.billing_holds WHERE request_id = ${requestId}
    `;
    const to = attempt!.cutoff;
    await db`
      UPDATE public.billing_holds SET reconciliation_started_at = clock_timestamp() - interval '2 minutes'
      WHERE request_id = ${requestId} AND state = 'UNKNOWN' AND reconciliation_started_at IS NOT NULL
    `;
    const getCost = () => createLedgerQueries(db).getRoutingCostReport({ model, from, to });
    const before = await getCost();
    expect(before.cohort_requests).toBe(2);
    expect(before.currencies).toEqual([
      {
        currency: "USD",
        supplier_cost_atoms: "15",
        unknown_reserved_atoms: attempt!.held_atoms,
        unknown_attempts: 1,
        unknown_attempts_without_reconciliation_start: 0,
        oldest_unknown_reconciliation_age_ms: expect.any(Number),
      },
    ]);
    expect(before.currencies[0]!.oldest_unknown_reconciliation_age_ms).toBeGreaterThanOrEqual(
      120_000,
    );
    expect(
      await runtime.ledger.resolveSupplierAttempt({
        request_id: requestId!,
        attempt_id: attempt!.id,
        action: "SETTLE",
        supplier_cost_atoms: "7",
        evidence_ref: "observation-test-receipt",
        actor: "fixture",
        reason: "late supplier charge",
      }),
    ).toMatchObject({ ok: true, state: "SETTLED" });
    expect((await getCost()).currencies).toEqual([
      {
        currency: "USD",
        supplier_cost_atoms: "22",
        unknown_reserved_atoms: "0",
        unknown_attempts: 0,
        unknown_attempts_without_reconciliation_start: 0,
        oldest_unknown_reconciliation_age_ms: null,
      },
    ]);
    await resolveUnknownHolds();
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test.each([1, 2, 3])(
  "the routing cost report includes every pending supplier exposure when %i holds time out",
  async (count) => {
    const upstream = fakeUpstream("expired-hold-cost");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const fixture = await setup(runtime, [upstream]);
      const from = new Date(Date.now() - 1000);
      const channel = fixture.channels[0]!;
      const reserves = [7, 3, 11].slice(0, count);
      const requests: string[] = [];
      for (const reserve of reserves) {
        const requestId = fastUuid();
        const held = await runtime.ledger.acquireHold({
          request_id: requestId,
          attempt_id: fastUuid(),
          billing_account_id: fixture.billingAccountId,
          model: fixture.model,
          operation: "chat",
          currency: "USD",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: "20",
          supplier_account_id: String(channel.account_id),
          supplier_channel_id: String(channel.id),
          supplier_currency: "USD",
          supplier_atoms: String(reserve),
          expires_at: new Date(Date.now() - 1).toISOString(),
        });
        expect(held).toMatchObject({ ok: true, request_id: requestId });
        requests.push(requestId);
      }
      const range = { model: fixture.model, from, to: new Date(Date.now() + 1000) };
      const queries = createLedgerQueries(db);
      expect(await queries.getRoutingCostReport(range)).toEqual({
        cohort_requests: count,
        currencies: [],
      });
      expect(await runtime.ledger.sweepTimedOutHolds()).toBe(count);
      const holds = await db`
      SELECT state, supplier_holds->0->>'state' AS attempt_state
      FROM public.billing_holds WHERE request_id = ANY(${requests}::uuid[])
    `;
      expect(holds).toEqual(reserves.map(() => ({ state: "UNKNOWN", attempt_state: "HELD" })));
      const report = await queries.getRoutingCostReport(range);
      expect(report).toMatchObject({
        cohort_requests: count,
        currencies: [
          {
            currency: "USD",
            supplier_cost_atoms: "0",
            unknown_reserved_atoms: String(reserves.reduce((total, reserve) => total + reserve, 0)),
            unknown_attempts: count,
            unknown_attempts_without_reconciliation_start: 0,
            oldest_unknown_reconciliation_age_ms: expect.any(Number),
          },
        ],
      });
      await fixture.resolveUnknownHolds();
    } finally {
      await runtime.close();
      upstream.server.stop(true);
    }
  },
);

test("routing observation counts a normal SSE terminator with missing usage as a failed upstream attempt", async () => {
  const models = new Set<string>();
  const upstream = fakeUpstream("observation-missing-usage", {
    streamFrames:
      'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({
      routingObservationModels: models,
      streamEstimatedSettlement: false,
    }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model, chat, resolveUnknownHolds } = await setup(runtime, [upstream]);
    models.add(model);
    const response = await chat(true);
    expect(await response.text()).toContain("invalid_upstream_usage");
    const metrics = await (await runtime.metricsResponse()).text();
    expect(metrics).toMatch(
      /^gateway_routing_attempts_total\{[^\n]*dispatch="sent",outcome="failed"\} 1$/m,
    );
    await resolveUnknownHolds();
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test("same-priority weighted routes both receive first attempts and a 429 is counted separately from successful delivery", async () => {
  const models = new Set<string>();
  const upstreams = [
    fakeUpstream("observation-weighted-a"),
    fakeUpstream("observation-weighted-b"),
  ];
  const draws = [0, 0, 0.999, 0];
  const runtime = createGatewayRuntime({
    config: makeConfig({ routingObservationModels: models }),
    db,
    wasmExecutor: null,
    routerOptions: { random: () => draws.shift() ?? 0 },
  });
  try {
    await runtime.start();
    const { model, chat } = await setup(runtime, upstreams, {
      strategy: "WEIGHTED",
      adaptiveRouting: false,
      priority: [100, 100],
    });
    const hidden = await chat();
    await hidden.json();
    expect(await (await runtime.metricsResponse()).text()).not.toMatch(
      /^gateway_routing_deliveries_total\{/m,
    );
    const first = upstreams.find((upstream) => upstream.calls() === 1)!;
    draws.unshift(0, 0, 0.999, 0);
    models.add(model);
    for (let i = 0; i < 2; i++) {
      const response = await chat();
      expect(response.status).toBe(200);
      await response.json();
    }
    expect(upstreams.map((upstream) => upstream.calls()).sort()).toEqual([1, 2]);
    draws.length = 0;
    first.set({ status: 429 });
    const recovered = await chat();
    expect(recovered.status).toBe(200);
    await recovered.json();
    expect(upstreams.map((upstream) => upstream.calls()).sort()).toEqual([2, 3]);
    const metrics = await (await runtime.metricsResponse()).text();
    expect(metrics).toContain(
      `gateway_routing_deliveries_total{model="${model}",mode="unary",outcome="complete"} 3`,
    );
    expect(metrics).toContain(
      `gateway_routing_completed_delivery_duration_seconds_count{model="${model}",mode="unary"} 3`,
    );
    expect(metrics).toMatch(
      /^gateway_routing_attempts_total\{[^\n]*dispatch="sent",outcome="rate_limited"\} 1$/m,
    );
    expect(
      metrics.match(
        /^gateway_routing_attempts_total\{[^\n]*dispatch="sent",outcome="complete"\} [12]$/gm,
      ),
    ).toHaveLength(2);
  } finally {
    await runtime.close();
    await Promise.all(upstreams.map((upstream) => upstream.server.stop(true)));
  }
});

test("symptom: a chat stream relayed by a passthrough provider fed neither first content nor completion to routing", async () => {
  const models = new Set<string>();
  const upstream = fakeUpstream("passthrough-first-content");
  const runtime = createGatewayRuntime({
    config: makeConfig({ routingObservationModels: models }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model, chat, resolveUnknownHolds } = await setup(runtime, [upstream], {
      providerPluginId: await releasePassthroughChatProvider(runtime),
    });
    models.add(model);
    const response = await chat(true);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"content":"passthrough-first-content"');
    const metrics = await (await runtime.metricsResponse()).text();
    expect(metrics).toMatch(/^gateway_routing_upstream_first_content_seconds_count\{[^\n]+\} 1$/m);
    expect(metrics).toMatch(
      /^gateway_routing_attempts_total\{[^\n]*dispatch="sent",outcome="complete"\} 1$/m,
    );
    await resolveUnknownHolds();
  } finally {
    await runtime.close();
    await upstream.server.stop(true);
  }
});

test.each([
  { provider: "native", end: "complete", estimated: false },
  { provider: "passthrough", end: "complete", estimated: false },
  { provider: "native", end: "idle", estimated: false },
  { provider: "passthrough", end: "idle", estimated: false },
  { provider: "native", end: "duration", estimated: false },
  { provider: "passthrough", end: "duration", estimated: false },
  { provider: "native", end: "duration", estimated: true },
] as const)(
  "a $provider stream with $end termination keeps delivery, routing and accounting consistent",
  async ({ provider, end, estimated }) => {
    const models = new Set<string>();
    const encoder = new TextEncoder();
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let heartbeats = 0;
    const upstream = fakeUpstream("stream-deadline", {
      streamFrames: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{"content":"visible prefix"}}]}\n\n',
            ),
          );
          if (end === "complete") {
            controller.enqueue(
              encoder.encode(
                'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
              ),
            );
            controller.close();
          } else if (end === "duration") {
            heartbeat = setInterval(() => {
              heartbeats++;
              controller.enqueue(encoder.encode(": heartbeat\n\n"));
            }, 25);
          }
        },
        cancel() {
          clearInterval(heartbeat);
        },
      }),
    });
    const backup = fakeUpstream("no-retry-after-delivery");
    const runtime = createGatewayRuntime({
      config: makeConfig({
        routingObservationModels: models,
        streamEstimatedSettlement: estimated,
        streamMaxDurationMs: end === "duration" ? 300 : 2500,
        streamIdleTimeoutMs: end === "idle" ? 130 : 1500,
      }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const fixture = await setup(runtime, [upstream, backup], {
        priority: [10, 0],
        ...(provider === "passthrough"
          ? { providerPluginId: await releasePassthroughChatProvider(runtime) }
          : {}),
      });
      models.add(fixture.model);
      const response = await fixture.chat(true);
      expect(response.status).toBe(200);
      const body = await response.text();
      const completed = end === "complete";
      expect(body).toContain("visible prefix");
      expect(body.includes("[DONE]")).toBe(completed);
      expect(body.match(/^event: error$/gm)?.length ?? 0).toBe(completed ? 0 : 1);
      if (!completed) expect(body).toContain("stream_interrupted");
      if (end === "duration") expect(heartbeats).toBeGreaterThanOrEqual(2);
      expect(upstream.calls()).toBe(1);
      expect(backup.calls()).toBe(0);
      const metrics = await (await runtime.metricsResponse()).text();
      const outcomes = metrics
        .split("\n")
        .filter(
          (line) =>
            line.startsWith("gateway_routing_attempts_total{") &&
            line.includes('mode="stream",dispatch="sent"'),
        );
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toEndWith(completed ? 'outcome="complete"} 1' : 'outcome="failed"} 1');
      expect(
        metrics
          .split("\n")
          .some(
            (line) =>
              line.startsWith("gateway_channel_failures_total{") &&
              line.includes('stage="stream",kind="timeout"'),
          ),
      ).toBe(end === "idle");
      const billed = await runtime.queries.getRequestBilling(response.headers.get("x-request-id")!);
      expect(billed.hold?.state).toBe(completed || estimated ? "SETTLED" : "UNKNOWN");
      if (!completed && !estimated) expect(billed.charge).toBeNull();
      else expect(billed.charge?.outcome).toBe("SETTLED");
      await fixture.resolveUnknownHolds();
    } finally {
      clearInterval(heartbeat);
      await runtime.close();
      await Promise.all([upstream.server.stop(true), backup.server.stop(true)]);
    }
  },
);
