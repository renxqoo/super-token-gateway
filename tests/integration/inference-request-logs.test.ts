import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { InferenceRequestLog } from "@gateway/ledger";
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
