import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createInferenceRequestLogReader,
  createInferenceRequestLogWriter,
  type InferenceRequestLog,
} from "@gateway/ledger";
import {
  chatRequest,
  db,
  internalCall,
  makeConfig,
  registerBillingFixture,
  seed,
  waitFor,
} from "./adversarial-billing-fixture.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

registerBillingFixture();

const upstreamMessage =
  "claude-opus-5-5 requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort";

test.each([
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
])(
  "property: attempt diagnostics retain the newest version across writes (%i, %i, %i)",
  async (first, second, third) => {
    const reader = createInferenceRequestLogReader(db);
    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    const row: InferenceRequestLog = {
      request_id: requestId,
      billing_request_id: null,
      billing_account_id: null,
      api_key_id: null,
      enterprise_member_id: null,
      started_at: new Date().toISOString(),
      duration_ms: 10,
      operation: "chat",
      model: null,
      channel: null,
      status: 502,
      error_code: "invalid_upstream_usage",
      error_message: null,
      attempts: [],
    };
    const persist = async (record: InferenceRequestLog, batch: number[]) => {
      const writer = createInferenceRequestLogWriter(db);
      for (const version of batch) {
        writer.record(record, [
          {
            request_id: record.request_id,
            attempt_id: attemptId,
            write_version: version,
            details: { order: 1, channel: "provider", upstream_request_id: `ticket-${version}` },
          },
        ]);
      }
      await writer.drain(5000);
    };
    const foreignId = crypto.randomUUID();
    try {
      await persist(row, [first, second]);
      await persist(row, [third]);
      await persist({ ...row, request_id: foreignId }, [4]);
      expect((await reader.diagnostics(requestId))?.attempts).toMatchObject([
        { attempt_id: attemptId, upstream_request_id: "ticket-3" },
      ]);
      expect((await reader.diagnostics(foreignId))?.attempts).toEqual([]);
    } finally {
      await db`DELETE FROM public.inference_attempt_diagnostics WHERE attempt_id = ${attemptId}`;
      await db`DELETE FROM public.inference_request_logs WHERE request_id IN (${requestId}, ${foreignId})`;
    }
  },
);

test("inference logs paginate newest first and retain diagnostics for a released request and an ingress rejection", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const payload = (await request.json()) as { messages: { content: string }[] };
      if (payload.messages[0]?.content === "fail") {
        return Response.json(
          {
            error: { type: "api_error", message: upstreamMessage, debug: "private-provider-debug" },
          },
          { status: 400 },
        );
      }
      if (payload.messages[0]?.content === "stream-error") {
        return new Response(
          'data: {"id":"response","model":"claude-opus-5-5","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\nevent: error\ndata: {"error":{"message":"Internal error, please try again later"}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return Response.json({
        id: "response",
        model: "claude-opus-5-5",
        object: "chat.completion",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
      });
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ maxBodyBytes: 4096, accessLog: false }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { call, customer, supplier, channel, key } = await seed(runtime, upstream.url.origin);
    const model = "log-fixture";
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      max_output_tokens: 50,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: "claude-opus-5-5",
      operations: ["chat"],
      billing_price_id: customer.id,
      cost_version_id: supplier.id,
    });
    const invoke = (content: string, stream: boolean) =>
      runtime.fetchPublic(
        chatRequest(key, model, { messages: [{ role: "user", content }], stream }),
      );
    const success = await invoke("private-prompt", false);
    const successfulId = success.headers.get("x-request-id")!;
    expect(success.status).toBe(200);
    await success.text();

    const failure = await invoke("fail", true);
    const failedId = failure.headers.get("x-request-id")!;
    expect(failure.status).toBe(400);
    expect(await failure.json()).toMatchObject({ error: { code: "upstream_client_error" } });
    expect(await call("GET", `/internal/v1/requests/${failedId}`)).toMatchObject({
      hold: { state: "RELEASED" },
      charge: null,
    });

    const rejected = await runtime.fetchPublic(
      new Request("http://gateway.local/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "4097" },
        body: "{}",
      }),
    );
    const rejectedId = rejected.headers.get("x-request-id")!;
    expect(rejected.status).toBe(413);

    await waitFor(async () => {
      const page = await call("GET", "/internal/v1/request-logs");
      return (page.items as unknown[]).length === 3;
    });

    const page = await call("GET", "/internal/v1/request-logs?limit=2");
    const items = page.items as InferenceRequestLog[];
    expect(items.map((row) => row.request_id)).toEqual([rejectedId, failedId]);
    expect(items[0]).toMatchObject({ channel: null, status: 413, attempts: [] });
    expect(items[1]).toMatchObject({
      status: 400,
      channel: channel.name,
      error_code: "upstream_client_error",
      error_message: upstreamMessage,
      attempts: [
        { status: 400, error_code: "adaptive_thinking_required", error_message: upstreamMessage },
      ],
    });
    expect(JSON.stringify(page)).not.toContain("private-provider-debug");

    const cursor = new URLSearchParams(page.next_cursor as Record<string, string>);
    const remaining = await call("GET", `/internal/v1/request-logs?limit=2&${cursor}`);
    expect(remaining.items).toMatchObject([{ request_id: successfulId, status: 200 }]);
    expect((remaining.items as unknown[]).length).toBe(1);
    expect(JSON.stringify(remaining)).not.toContain("private-prompt");
    expect(remaining.next_cursor).toBeNull();

    const originalKeyId = (remaining.items as InferenceRequestLog[])[0]?.api_key_id;
    expect(originalKeyId).toBeString();
    await db`UPDATE public.inference_request_logs SET api_key_id = NULL WHERE request_id = ${successfulId}`;
    for (const holdHasKey of [true, false]) {
      if (!holdHasKey)
        await db`UPDATE public.billing_holds SET api_key_id = NULL WHERE request_id = ${successfulId}`;
      const historical = await call("GET", `/internal/v1/request-logs?request_id=${successfulId}`);
      expect(historical.items, `hold has key: ${holdHasKey}`).toMatchObject([
        { api_key_id: originalKeyId, billing_link_id: successfulId },
      ]);
    }

    const filtered = await call(
      "GET",
      `/internal/v1/request-logs?request_id=${failedId}&outcome=failed`,
    );
    expect((filtered.items as InferenceRequestLog[]).map((row) => row.request_id)).toEqual([
      failedId,
    ]);
    expect(
      (
        await internalCall(
          runtime.internalApp,
          "GET",
          "/internal/v1/request-logs",
          undefined,
          "invalid",
        )
      ).status,
    ).toBe(401);
    const streamResponse = await invoke("stream-error", true);
    const streamId = streamResponse.headers.get("x-request-id");
    await streamResponse.text();
    await waitFor(async () => {
      const result = await call(
        "GET",
        `/internal/v1/request-logs?request_id=${streamId}&outcome=failed`,
      );
      const item = (result.items as InferenceRequestLog[])[0];
      if (!item) return false;
      expect(item.error_code).not.toBeNull();
      expect(item.attempts).toMatchObject([{ status: 200, channel: channel.name }]);
      return true;
    });
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
});

test("symptom: a length-limited Chat response with missing usage only shows an unknown hold", async () => {
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const body = await request.json();
      const content = body.messages[0].content;
      if (content === "http rejected") {
        return Response.json(
          { code: "NO_API_CREDIT", message: "private-provider-body" },
          {
            status: 429,
            headers: { "x-vendor-request-id": "ghp_0123456789AbCdEf0123456789AbCdEf0123" },
          },
        );
      }
      if (content === "vendor rejected") {
        return Response.json(
          { base_resp: { status_code: 7421, status_msg: "private-provider-body" } },
          {
            headers: { "x-request-id": "upstream-request-7421" },
          },
        );
      }
      if (content === "stream rejected") {
        return new Response(
          'data: {"id":"chatcmpl-stream","choices":[{"index":0,"delta":{"content":"private-stream-output"}}]}\n\n' +
            'event: error\ndata: {"error":{"code":"vendor_stream_failure","type":"vendor_error","message":"private-provider-body"}}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      const complete = content === "with usage";
      return Response.json({
        id: "chatcmpl-limited",
        object: "chat.completion",
        base_resp: { status_code: 0 },
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: content === "oversized" ? "a".repeat(2_048) : "private-output",
            },
            finish_reason: "length",
          },
        ],
        ...(complete
          ? { usage: { prompt_tokens: 4, completion_tokens: 8, total_tokens: 12 } }
          : {}),
      });
    },
  });
  const runtime = createGatewayRuntime({
    config: makeConfig({ maxBodyBytes: 1024 }),
    db,
    wasmExecutor: null,
  });
  try {
    await runtime.start();
    const { call, customer, supplier, channel, key } = await seed(runtime, upstream.url.origin);
    const model = "length-diagnostic-fixture";
    await call("PUT", "/internal/v1/models", {
      name: model,
      operations: ["chat"],
      max_output_tokens: 50,
    });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: model,
      operations: ["chat"],
      billing_price_id: customer.id,
      cost_version_id: supplier.id,
      adapter_overrides: {
        reconciliation_response_id_header: "x-vendor-request-id",
        reconciliation_evidence_required: false,
        error_diagnostics: { code_path: "base_resp.status_code" },
        error_rules: [
          {
            path: "base_resp.status_code",
            equals: 7421,
            retry_kind: "client_error",
            execution: "NOT_EXECUTED",
          },
        ],
      },
    });
    const response = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "without usage" }],
        max_tokens: 8,
        stream: false,
      }),
    );
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_upstream_usage" } });
    const requestId = response.headers.get("x-request-id");
    const result = await call("GET", `/internal/v1/requests/${requestId}`);
    expect(result).toMatchObject({
      hold: { state: "UNKNOWN", reconciliationReason: "usage_missing" },
      charge: null,
      diagnostics: {
        attempts: [
          {
            upstream_status: 200,
            upstream_response_id: "chatcmpl-limited",
            terminal_event: "response_body",
            finish_reasons: [{ index: 0, reason: "length", category: "length" }],
            sent_output_tokens: "8",
            billing_usage: { status: "missing" },
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain("private-output");

    const control = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "with usage" }],
        max_tokens: 8,
        stream: false,
      }),
    );
    expect(control.status).toBe(200);
    const controlId = control.headers.get("x-request-id");
    const controlDetail = await call("GET", `/internal/v1/requests/${controlId}`);
    expect(controlDetail).toMatchObject({
      hold: { state: "SETTLED" },
      charge: { usage: { input_tokens: "4", output_tokens: "8" } },
      diagnostics: {
        attempts: [{ finish_reasons: [{ category: "length" }], upstream_business_code: "0" }],
      },
    });
    expect(JSON.stringify(controlDetail.diagnostics)).not.toContain("provider_error");

    const rejection = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "vendor rejected" }],
        max_tokens: 8,
        stream: false,
      }),
    );
    expect(rejection.status).toBe(400);
    const rejectionDetail = await call(
      "GET",
      `/internal/v1/requests/${rejection.headers.get("x-request-id")}`,
    );
    expect(rejectionDetail).toMatchObject({
      hold: { state: "RELEASED" },
      charge: null,
      diagnostics: {
        attempts: [
          {
            upstream_status: 200,
            upstream_request_id: "upstream-request-7421",
            provider_error: { code: "7421", source: "body" },
          },
        ],
      },
    });
    expect(JSON.stringify(rejectionDetail)).not.toContain("private-provider-body");

    const sse = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "stream rejected" }],
        max_tokens: 8,
        stream: true,
      }),
    );
    expect(sse.status).toBe(200);
    expect(await sse.text()).toContain("provider_stream_error");
    await waitFor(async () => {
      const detail = await call("GET", `/internal/v1/requests/${sse.headers.get("x-request-id")}`);
      const diagnostics = detail.diagnostics as { request: unknown } | null;
      if (!diagnostics?.request) return false;
      expect(detail).toMatchObject({
        hold: { state: "UNKNOWN", reconciliationReason: "upstream_fee_unconfirmed" },
        diagnostics: {
          request: {
            outcome: "failed",
            status: 502,
            client_http_status: 200,
            client_transport: "sse",
            terminal_error_code: "provider_stream_error",
          },
          attempts: [
            {
              upstream_status: 200,
              terminal_event: "error",
              provider_error: {
                code: "vendor_stream_failure",
                type: "vendor_error",
                source: "event",
              },
            },
          ],
        },
      });
      expect(JSON.stringify(diagnostics)).not.toContain("private-stream-output");
      return true;
    });

    const large = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "oversized" }],
        max_tokens: 8,
        stream: false,
      }),
    );
    expect(large.status).toBe(502);
    const largeDetail = await call(
      "GET",
      `/internal/v1/requests/${large.headers.get("x-request-id")}`,
    );
    expect(largeDetail).toMatchObject({
      hold: { state: "UNKNOWN", reconciliationReason: "response_body_limit" },
      diagnostics: { attempts: [{ response_body_limit: { limit_bytes: 1024 } }] },
    });
    const largeDiagnostics = largeDetail.diagnostics as {
      attempts: {
        response_body_limit: { observed_bytes_at_least?: number; declared_bytes?: number };
      }[];
    };
    const byteCount = largeDiagnostics.attempts[0]!.response_body_limit;
    expect(byteCount.observed_bytes_at_least ?? byteCount.declared_bytes).toBeGreaterThan(2048);

    const rateLimited = await runtime.fetchPublic(
      chatRequest(key, model, {
        messages: [{ role: "user", content: "http rejected" }],
        max_tokens: 8,
        stream: false,
      }),
    );
    expect(rateLimited.status).toBe(429);
    const rateLimitDetail = await call(
      "GET",
      `/internal/v1/requests/${rateLimited.headers.get("x-request-id")}`,
    );
    expect(rateLimitDetail).toMatchObject({
      hold: { state: "RELEASED" },
      diagnostics: {
        attempts: [{ upstream_status: 429, provider_error: { code: "NO_API_CREDIT" } }],
      },
    });
    expect(JSON.stringify(rateLimitDetail)).not.toContain("ghp_0123456789");
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
});

test("only a platform admin can query Gateway request logs through Console", async () => {
  const harness = await createConsoleTestHarness({ enableWorker: false });
  try {
    const admin = await harness.bootstrapAdmin();
    const user = await harness.registerUser("logs-viewer@example.com");
    const response = await fetch(`${harness.gatewayPublicUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(401);
    const requestId = response.headers.get("x-request-id");
    const path = `/admin/v1/request-logs?request_id=${requestId}`;
    expect((await harness.adminApi("GET", path, user.accessToken)).status).toBe(401);
    await waitFor(async () => {
      const result = await harness.adminApi<{
        items: (InferenceRequestLog & { request_user: unknown })[];
      }>("GET", path, admin.accessToken);
      expect(result.status).toBe(200);
      const item = result.data.items.find((item) => item.request_id === requestId);
      if (!item) return false;
      expect(item).toMatchObject({
        status: 401,
        error_message: "Missing API key",
        attempts: [],
        api_key_id: null,
        request_user: null,
      });
      return true;
    });
  } finally {
    await harness.close();
  }
});

test("Console shows the personal Key owner and the enterprise Key’s bound member even before billing", async () => {
  const harness = await createConsoleTestHarness({ enableWorker: false });
  try {
    const admin = await harness.bootstrapAdmin();
    const personal = await harness.registerUser(
      "personal-log@example.test",
      "UserPassword123!",
      "Personal Caller",
    );
    const member = await harness.registerUser(
      "member-log@example.test",
      "UserPassword123!",
      "Bound Member",
    );
    const personalKey = await harness.clientApi<{ id: string; key: string }>(
      "POST",
      `/api/v1/billing-accounts/${personal.defaultBillingAccountId}/api-keys`,
      personal.accessToken,
      { name: "Personal request-log key" },
    );
    expect(personalKey.status).toBe(201);
    const applicationId = crypto.randomUUID();
    const submitted = await harness.clientApi(
      "POST",
      "/api/v1/enterprise-applications",
      member.accessToken,
      {
        id: applicationId,
        name: "Request-log enterprise",
        billing_currency: "USD",
        purpose: "Check bound member attribution",
      },
    );
    expect(submitted.status).toBe(201);
    const enterprise = await harness.adminApi<{ billing_account_id: string; status: string }>(
      "POST",
      `/admin/v1/enterprise-applications/${applicationId}/decision`,
      admin.accessToken,
      { operation_id: crypto.randomUUID(), decision: "APPROVE", reason: "Approved test account" },
    );
    expect(enterprise).toMatchObject({ status: 200, data: { status: "OPEN" } });
    const enterpriseKey = await harness.clientApi<{ id: string; key: string }>(
      "POST",
      `/api/v1/billing-accounts/${enterprise.data.billing_account_id}/api-keys`,
      member.accessToken,
      { name: "Member request-log key" },
    );
    expect(enterpriseKey.status).toBe(201);

    for (const [key, expected] of [
      [
        personalKey.data,
        {
          id: personal.user.id,
          display_name: "Personal Caller",
          email: personal.user.email,
          source: "personal_key",
        },
      ],
      [
        enterpriseKey.data,
        {
          id: member.user.id,
          display_name: "Bound Member",
          email: member.user.email,
          source: "enterprise_member",
        },
      ],
    ] as const) {
      const response = await fetch(`${harness.gatewayPublicUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key.key },
        body: "{}",
      });
      expect(response.status).toBe(400);
      const requestId = response.headers.get("x-request-id");
      const billing = await harness.gatewayInternalApi("GET", `/internal/v1/requests/${requestId}`);
      expect(billing).toMatchObject({ status: 404, data: { error: { code: "not_found" } } });
      await waitFor(async () => {
        const result = await harness.adminApi<{ items: Record<string, unknown>[] }>(
          "GET",
          `/admin/v1/request-logs?request_id=${requestId}`,
          admin.accessToken,
        );
        expect(result.status).toBe(200);
        if (!result.data.items.length) return false;
        expect(result.data.items).toMatchObject([
          { request_id: requestId, api_key_id: key.id, request_user: expected },
        ]);
        return true;
      });
    }
  } finally {
    await harness.close();
  }
});

test("a transient table lock delays a request log which is still queryable after the retry", async () => {
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const blocker = db.begin(async (tx) => {
    await tx`LOCK TABLE public.inference_request_logs IN ACCESS EXCLUSIVE MODE`;
    locked.resolve();
    await release.promise;
  });
  try {
    await Promise.race([locked.promise, blocker]);
    await runtime.start();
    const response = await runtime.fetchPublic(
      new Request("http://gateway.local/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(401);
    const requestId = response.headers.get("x-request-id");
    await waitFor(async () =>
      (await (await runtime.metricsResponse()).text()).includes(
        "gateway_inference_request_log_write_retries_total 1",
      ),
    );
    release.resolve();
    await blocker;
    await waitFor(async () => {
      const page = await internalCall(
        runtime.internalApp,
        "GET",
        `/internal/v1/request-logs?request_id=${requestId}`,
      );
      expect(page.status).toBe(200);
      return (page.data.items as InferenceRequestLog[]).some((row) => row.request_id === requestId);
    });
  } finally {
    release.resolve();
    try {
      await blocker;
    } finally {
      await runtime.close();
    }
  }
});
