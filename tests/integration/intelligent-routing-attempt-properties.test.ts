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

const fx = createIntelligentRoutingFixture("ir_attempts");

test.each([
  { code: "", status: 502, quarantined: false },
  {
    code: "content_policy_violation",
    message: "Input violates our policy because it contains an invalid API key",
    status: 502,
    quarantined: false,
  },
  { code: "region_restricted", status: 502, quarantined: false },
  { code: "permission_error", status: 502, quarantined: false },
  { code: "permission_error", message: "Invalid API key.", status: 502, quarantined: true },
  { code: "invalid_api_key", status: 502, quarantined: true },
])(
  "HTTP 403 with error code '$code' returns $status and auth quarantine=$quarantined",
  async ({ code, status, quarantined, message }) => {
    const source = startMockUpstream("policy", () =>
      Response.json(
        { error: { code, message: message ?? "Upstream rejected the request" } },
        { status: 403 },
      ),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const {
        channels: [channel],
        request,
      } = await seedRoutingProperty(runtime, [
        {
          upstream: source,
          cost: 1,
        },
      ]);
      const result = await request();
      expect(result.status).toBe(status);
      expect(await result.json()).toMatchObject({
        error: { code: "upstream_auth_error", message: "Upstream authentication failed" },
      });
      expect(source.calls()).toBe(1);
      expect(runtime.router.peekAvailable(channel!)).toBe(!quarantined);
      if (quarantined) {
        expect(runtime.router.snapshotChannelById(channel!)?.cooldown_reason).toBe(
          "auth_quarantine",
        );
      }
    } finally {
      await runtime.close();
      await source.stop();
    }
  },
);

test.each([
  { providerIdConfigured: true, mapsClientError: false, status: 429 },
  { providerIdConfigured: false, mapsClientError: false, status: 429 },
  { providerIdConfigured: false, mapsClientError: true, status: 400 },
])(
  "symptom: a cache-eligible 429 with no execution evidence is retried or loses accounting evidence (provider ID=$providerIdConfigured, client-error override=$mapsClientError)",
  async ({ providerIdConfigured, mapsClientError, status }) => {
    const source = startMockUpstream("busy", () =>
      Response.json(
        { error: { code: "rate_limit", message: "temporarily busy" } },
        { status: 429, headers: { "retry-after": "1", "x-vendor-request-id": "fixture-429" } },
      ),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream: source,
          cost: 1,
          supplierPricing: tokenPrice("1", "1", "1"),
          retryPolicy: { cache_429_in_place_retry: { enabled: true, min_input_tokens: 0 } },
          adapterOverrides: {
            ...(providerIdConfigured
              ? { reconciliation_response_id_header: "x-vendor-request-id" }
              : {}),
            ...(mapsClientError
              ? {
                  error_rules: [
                    {
                      path: "error.code",
                      equals: "rate_limit",
                      when_http_status: [429],
                      retry_kind: "client_error",
                    },
                  ],
                }
              : {}),
          },
        },
      ]);
      const result = await request({}, { "x-session-id": "explicit-cache" });
      expect(result.status).toBe(status);
      await result.text();
      expect(source.calls()).toBe(1);
      const [hold] = await fx.db<
        { state: string; supplier_holds: { provider_request_id?: string }[] }[]
      >`
      SELECT state, supplier_holds FROM public.billing_holds
      WHERE request_id = ${result.headers.get("x-request-id")}::uuid
    `;
      expect(hold?.state).toBe("UNKNOWN");
      expect(hold?.supplier_holds.map((entry) => entry.provider_request_id)).toEqual([
        providerIdConfigured ? "fixture-429" : undefined,
      ]);
    } finally {
      await runtime.close();
      await source.stop();
    }
  },
);

test.each([false, true])(
  "symptom: an extended final attempt outlives its billing hold with supplier switch=%s",
  async (switchSupplier) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const source = startMockUpstream("final", async () => {
      entered.resolve();
      await release.promise;
      return Response.json({
        id: "final",
        model: "m",
        choices: [
          { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
        ],
      });
    });
    const unavailable = startMockUpstream("unavailable", () =>
      Response.json({ error: { message: "unavailable" } }, { status: 503 }),
    );
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({
        attemptTimeoutMs: 500,
        firstByteTimeoutMs: 45_000,
        holdTtlMs: 1_000,
      }),
      db: fx.db,
      wasmExecutor: null,
    });
    let pending: Promise<Response> | undefined;
    try {
      await runtime.start();
      const { model, request } = await seedRoutingProperty(runtime, [
        ...(switchSupplier ? [{ upstream: unavailable, cost: 1 }] : []),
        { upstream: source, cost: 2 },
      ]);
      const arrivedAt = Date.now();
      pending = Promise.resolve(request());
      const first = await Promise.race([
        entered.promise.then(() => "dispatched"),
        pending.then((response) => `HTTP ${response.status}`),
      ]);
      expect(first).toBe("dispatched");
      const [hold] = await fx.db<{ state: string; expiry_ms: string }[]>`
        SELECT state, extract(epoch FROM expires_at) * 1000 AS expiry_ms
        FROM public.billing_holds WHERE model = ${model}
      `;
      expect(hold?.state).toBe("HELD");
      expect(Number(hold?.expiry_ms)).toBeGreaterThanOrEqual(arrivedAt + 45_000);
      release.resolve();
      const result = await pending;
      expect(result.status).toBe(200);
      await result.text();
      expect(unavailable.calls()).toBe(switchSupplier ? 1 : 0);
    } finally {
      release.resolve();
      await pending?.catch(() => undefined);
      await runtime.close();
      await Promise.all([source.stop(), unavailable.stop()]);
    }
  },
);

test("symptom: per-minute quota_exceeded 429 triggers funding quarantine", async () => {
  const source = startMockUpstream("busy", () =>
    Response.json(
      { error: { code: "quota_exceeded", message: "Requests per minute limit exceeded" } },
      { status: 429, headers: { "retry-after": "1" } },
    ),
  );
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const {
      channels: [channel],
      request,
    } = await seedRoutingProperty(runtime, [{ upstream: source, cost: 1 }]);
    const response = await request();
    expect(response.status).toBe(429);
    await response.text();
    expect(runtime.router.snapshotChannelById(channel!)?.cooldown_reason).toBe("rate_limit");
  } finally {
    await runtime.close();
    await source.stop();
  }
});

test("symptom: inspecting a 503 response for execution evidence changes its cooldown classification", async () => {
  const source = startMockUpstream("unavailable", () =>
    Response.json({ error: { code: "insufficient_quota" } }, { status: 503 }),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig(),
    db: fx.db,
    wasmExecutor: null,
    routerOptions: { failureThreshold: 1 },
  });
  try {
    await runtime.start();
    const {
      channels: [channel],
      request,
    } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        adapterOverrides: {
          reconciliation_response_id_header: "x-vendor-request-id",
          error_rules: [{ ...CACHE_429_NOT_EXECUTED_FIXTURE, when_http_status: [503] }],
        },
      },
    ]);
    const response = await request();
    expect(response.status).toBe(502);
    await response.text();
    const health = runtime.router.snapshotChannelById(channel!);
    expect(health?.state).toBe("OPEN");
    expect(health?.cooldown_reason).toBeNull();
  } finally {
    await runtime.close();
    await source.stop();
  }
});

test("symptom: client cancellation after a proven unexecuted 429 leaves a supplier hold UNKNOWN", async () => {
  const received = Promise.withResolvers<void>();
  const sendRejection = Promise.withResolvers<void>();
  const source = startMockUpstream("rate-limited", async () => {
    received.resolve();
    await sendRejection.promise;
    return Response.json(
      { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
      { status: 429, headers: { "retry-after": "1", "x-vendor-request-id": "unexecuted" } },
    );
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ unaryClientAbortGraceMs: 3_000 }),
    db: fx.db,
    wasmExecutor: null,
  });
  let pending: Promise<Response> | undefined;
  try {
    await runtime.start();
    const { model, request } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: { cache_429_in_place_retry: { enabled: true, min_input_tokens: 0 } },
        adapterOverrides: {
          error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE],
          reconciliation_response_id_header: "x-vendor-request-id",
        },
      },
    ]);
    expect(
      await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 16,
        adaptive_routing: {
          operations: ["chat"],
          mode: "active",
          execution_policy: "protected",
          first_content_target_ms: 1_500,
        },
      }),
    ).toMatchObject({ status: 200 });
    const abort = new AbortController();
    pending = Promise.resolve(request({}, { "x-session-id": "cancelled" }, abort.signal));
    expect(
      await Promise.race([
        received.promise.then(() => "dispatched"),
        pending.then((response) => `HTTP ${response.status}`),
      ]),
    ).toBe("dispatched");
    abort.abort();
    sendRejection.resolve();
    const result = await pending;
    expect(result.status).toBe(499);
    await result.text();
    expect(source.calls()).toBe(1);
    const [hold] = await fx.db<{ state: string }[]>`
      SELECT state FROM public.billing_holds WHERE model = ${model}
    `;
    expect(hold?.state).toBe("RELEASED");
  } finally {
    sendRejection.resolve();
    await pending?.catch(() => undefined);
    await runtime.close();
    await source.stop();
  }
});

test("symptom: a documented short 429 cannot retry inside a subsecond first-content budget", async () => {
  const source = startMockUpstream("short-retry", (_request, call) =>
    call === 1
      ? Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
          { status: 429, headers: { "retry-after": "0.05" } },
        )
      : Response.json({
          id: "recovered",
          model: "m",
          choices: [
            { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 900 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: {
          attempt_timeout_ms: 200,
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 500 },
        },
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
      },
    ]);
    const response = await request({}, { "x-session-id": "short-retry" });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("done");
    expect(source.calls()).toBe(2);
  } finally {
    await runtime.close();
    await source.stop();
  }
});

test("symptom: a cache retry consumes the time needed by a healthy backup", async () => {
  const primary = startMockUpstream("short-retry", () =>
    Response.json(
      { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
      { status: 429, headers: { "retry-after": "0.9" } },
    ),
  );
  const backup = startMockUpstream("slower-healthy-backup", async () => {
    await Bun.sleep(450);
    const chunk = {
      id: "backup",
      object: "chat.completion.chunk",
      model: "m",
      choices: [{ index: 0, delta: { content: "backup complete" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 1200 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { request } = await seedRoutingProperty(runtime, [
      {
        upstream: primary,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: {
          first_content_timeout_ms: 1200,
          total_first_content_budget_ms: 1200,
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1000 },
        },
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
      },
      {
        upstream: backup,
        cost: 2,
        retryPolicy: { first_content_timeout_ms: 1200, total_first_content_budget_ms: 1200 },
      },
    ]);
    const response = await request({ stream: true }, { "x-session-id": "short-retry" });
    const stream = await response.text();
    expect(response.status, stream).toBe(200);
    expect(stream).toContain("backup complete");
    expect(stream).toContain("data: [DONE]");
    expect(primary.calls()).toBe(1);
    expect(backup.calls()).toBe(1);
  } finally {
    await runtime.close();
    await Promise.all([primary.stop(), backup.stop()]);
  }
});

test("a second route to the throttled channel does not reserve a failover window", async () => {
  const source = startMockUpstream("two-model-routes", (_request, call) =>
    call === 1
      ? Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
          { status: 429, headers: { "retry-after": "0.9" } },
        )
      : Response.json({
          id: "recovered",
          model: "m",
          choices: [
            { index: 0, message: { role: "assistant", content: "done" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
  );
  const runtime = createGatewayRuntime({
    config: fx.makeConfig({ firstByteTimeoutMs: 1500 }),
    db: fx.db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { model, request } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        supplierPricing: tokenPrice("1", "1", "1"),
        retryPolicy: {
          cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1000 },
        },
        adapterOverrides: { error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE] },
      },
    ]);
    const [primary] = runtime.snapshot.get().routesByModel.get(model)!;
    const added = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: primary!.channel_id,
      upstream_model: "another-upstream-model",
      operations: ["chat"],
      billing_price_id: primary!.billing_price_id,
      cost_version_id: primary!.cost_version_id,
      priority: 0,
    });
    expect(added.status).toBe(200);
    const response = await request({}, { "x-session-id": "short-retry" });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("done");
    expect(source.calls()).toBe(2);
  } finally {
    await runtime.close();
    await source.stop();
  }
});

test.each([
  { finalReceipt: false, backupState: "RELEASED" },
  { finalReceipt: true, backupState: "UNKNOWN" },
])(
  "an unexecuted backup becomes $backupState when a final receipt exists=$finalReceipt",
  async ({ finalReceipt, backupState }) => {
    const config = fx.makeConfig();
    const role = `routing_retry_${crypto.randomUUID().replaceAll("-", "")}`;
    const password = crypto.randomUUID();
    const roleSql = await Bun.file(
      new URL("../../infra/postgres/roles.sql", import.meta.url),
    ).text();
    const admin = await fx.db.reserve();
    try {
      await admin.unsafe(
        roleSql.replace(/^\\set .*$/gm, "").replace(/^SELECT format\(.*\\gexec$/gm, ""),
      );
    } finally {
      admin.release();
    }
    await fx.db.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' IN ROLE stg_data`);
    const dataUrl = new URL(config.databaseUrl);
    dataUrl.username = role;
    dataUrl.password = password;
    const received = Promise.withResolvers<void>();
    const sendRejection = Promise.withResolvers<void>();
    const primary = startMockUpstream("ambiguous", () =>
      Response.json(
        { error: { code: "maybe_executed" } },
        { status: 503, headers: { "x-vendor-request-id": "primary-unknown" } },
      ),
    );
    const backup = startMockUpstream("unexecuted", async () => {
      received.resolve();
      await sendRejection.promise;
      return Response.json(
        { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
        { status: 429, headers: { "retry-after": "2", "x-vendor-request-id": "backup-rejected" } },
      );
    });
    const runtime = createGatewayRuntime({
      config: {
        ...config,
        databaseUrl: dataUrl.toString(),
        internalDatabaseUrl: config.databaseUrl,
      },
      wasmExecutor: null,
    });
    let pending: Promise<Response> | undefined;
    try {
      await runtime.start();
      const { channels, model, request } = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 1,
          retryPolicy: { retry_on_ambiguous: true },
          adapterOverrides: { reconciliation_response_id_header: "x-vendor-request-id" },
        },
        {
          upstream: backup,
          cost: 2,
          supplierPricing: tokenPrice("1", "1", "1"),
          retryPolicy: {
            cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 500 },
          },
          adapterOverrides: {
            reconciliation_response_id_header: "x-vendor-request-id",
            error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE],
          },
        },
      ]);
      pending = Promise.resolve(request({}, { "x-session-id": "mixed-execution" }));
      expect(
        await Promise.race([
          received.promise.then(() => "dispatched"),
          pending.then((response) => `HTTP ${response.status}`),
        ]),
      ).toBe("dispatched");
      if (finalReceipt) {
        const [held] = await fx.db<
          {
            request_id: string;
            supplier_holds: { attempt_id: string; account_id: string; channel_id: string }[];
          }[]
        >`
        SELECT request_id, supplier_holds FROM public.billing_holds WHERE model = ${model}
      `;
        const attempt = held!.supplier_holds[1]!;
        const receipt = await internalCall(
          runtime.internalApp,
          "POST",
          "/internal/v1/reconciliation/receipts",
          {
            receipts: [
              {
                request_id: held!.request_id,
                attempt_id: attempt.attempt_id,
                account_id: attempt.account_id,
                channel_id: attempt.channel_id,
                currency: "USD",
                provider_request_id: "backup-rejected",
                evidence_ref: "supplier-final-proof",
                match_reason: "supplier receipt identifies the request and the attempt",
                verdict: "FINAL",
                supplier_cost_atoms: "1",
              },
            ],
          },
        );
        expect(receipt).toMatchObject({ status: 200, data: { results: [{ status: "accepted" }] } });
      }
      sendRejection.resolve();
      const result = await pending;
      expect(result.status).toBe(429);
      await result.text();
      expect(primary.calls()).toBe(1);
      expect(backup.calls()).toBe(1);
      const [hold] = await fx.db<
        {
          state: string;
          supplier_holds: {
            channel_id: string;
            state: string;
            provider_request_id?: string;
          }[];
        }[]
      >`
      SELECT state, supplier_holds FROM public.billing_holds
      WHERE request_id = ${result.headers.get("x-request-id")}::uuid
    `;
      expect(hold?.state).toBe("UNKNOWN");
      expect(
        hold?.supplier_holds.map(({ channel_id, state, provider_request_id }) => ({
          channel_id,
          state,
          provider_request_id,
        })),
      ).toEqual([
        { channel_id: channels[0]!, state: "UNKNOWN", provider_request_id: "primary-unknown" },
        { channel_id: channels[1]!, state: backupState, provider_request_id: "backup-rejected" },
      ]);
      const audit = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/audit/conservation",
      );
      expect(audit).toMatchObject({
        status: 200,
        data: { ok: true, supplier_ledger_mismatches: 0, reservation_mismatches: 0 },
      });
    } finally {
      sendRejection.resolve();
      await pending?.catch(() => undefined);
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
      await fx.db.unsafe(`DROP ROLE ${role}`);
    }
  },
);

test.each([
  { code: "insufficient_quota", responseStatus: 200, fallbackCalls: 1 },
  { code: "invalid_request_error", responseStatus: 400, fallbackCalls: 0 },
])(
  "cross-model fallback on HTTP 400 distinguishes $code",
  async ({ code, responseStatus, fallbackCalls }) => {
    const primary = startMockUpstream("rejected", () =>
      Response.json({ error: { code } }, { status: 400 }),
    );
    const backup = startMockUpstream("fallback");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [{ upstream: primary, cost: 1 }]);
      const { model: fallbackModel } = await seedRoutingProperty(runtime, [
        { upstream: backup, cost: 1 },
      ]);
      const response = await request({ models: [fallbackModel] });
      expect(response.status).toBe(responseStatus);
      expect(backup.calls()).toBe(fallbackCalls);
      if (fallbackCalls) {
        expect(response.headers.get("x-gateway-routed-model")).toBe(fallbackModel);
        await response.text();
      } else {
        expect(await response.json()).toMatchObject({
          error: { code: "upstream_client_error", message: "Upstream rejected the request" },
        });
      }
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test.each([false, true])(
  "symptom: prelude routing hides an unnamed upstream SSE error when a done marker is present=%s",
  async (doneMarker) => {
    const primary = startMockUpstream(
      "stream-error",
      () =>
        new Response(
          'data: {"error":{"message":"provider rejected generation"}}\n\n' +
            (doneMarker ? "data: [DONE]\n\n" : ""),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    const backup = startMockUpstream("unexpected-fallback");
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        { upstream: primary, cost: 1, retryPolicy: { retry_on_ambiguous: true } },
        { upstream: backup, cost: 1 },
      ]);
      const response = await request({ stream: true });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain('"code":"upstream_error"');
      expect(body).toContain('"message":"Upstream request failed"');
      expect(backup.calls()).toBe(0);
    } finally {
      await runtime.close();
      await Promise.all([primary.stop(), backup.stop()]);
    }
  },
);

test("an explicit client-error response mapping still quarantines a depleted supplier", async () => {
  const source = startMockUpstream("depleted", () =>
    Response.json({ error: { code: "insufficient_quota" } }, { status: 402 }),
  );
  const backup = startMockUpstream("unused");
  const runtime = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
  try {
    await runtime.start();
    const { channels, request } = await seedRoutingProperty(runtime, [
      {
        upstream: source,
        cost: 1,
        adapterOverrides: {
          error_rules: [
            {
              path: "error.code",
              equals: "insufficient_quota",
              when_http_status: [402],
              execution: "NOT_EXECUTED",
              retry_kind: "client_error",
            },
          ],
        },
      },
      { upstream: backup, cost: 1 },
    ]);
    const response = await request();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "upstream_client_error", message: "Upstream rejected the request" },
    });
    expect(runtime.router.snapshotChannelById(channels[0]!)?.cooldown_reason).toBe(
      "quota_quarantine",
    );
    expect(backup.calls()).toBe(0);
  } finally {
    await runtime.close();
    await Promise.all([source.stop(), backup.stop()]);
  }
});
