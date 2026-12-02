import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import type { InferenceRequestLog } from "@gateway/ledger";
import {
  db,
  makeConfig,
  registerBillingFixture,
  seed,
  waitFor,
  wallet,
} from "./adversarial-billing-fixture.ts";

registerBillingFixture();

const upstreamMessage =
  "claude-opus-5-5 requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort";

test("KIE adaptive thinking rejection tells the caller how to fix the request and remains searchable after release", async () => {
  const received: Record<string, unknown>[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      received.push(body);
      const thinking = body.thinking as { type?: string } | undefined;
      if (thinking?.type === "disabled") {
        return Response.json(
          { type: "error", error: { type: "api_error", message: upstreamMessage } },
          { status: 400 },
        );
      }
      return Response.json({
        id: "msg_kie_fixture",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: "OK" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 12, output_tokens: 3 },
      });
    },
  });
  const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await runtime.start();
    const { call, billingAccountId, customer, supplier, channel, key } = await seed(
      runtime,
      upstream.url.origin,
    );
    const model = "opus-kie-fixture";
    const provider = await call("PUT", "/internal/v1/plugins", {
      name: "kie_anthropic",
      version: "1.0.0",
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      provider_config: {
        base_dialect: "anthropic_messages",
        usage_dialect: "anthropic",
        stream_framing: "sse",
        auth: { scheme: "bearer" },
        extra_headers: { "anthropic-version": "2023-06-01" },
        endpoints: { messages: { path: "/anthropic/v1/messages" } },
      },
    });
    await call("POST", "/internal/v1/plugin-releases", {
      id: crypto.randomUUID(),
      expected_epoch: runtime.snapshot.get().epoch,
      targets: [{ plugin_id: provider.id }],
      samples: {},
    });
    const kie = await call("PUT", "/internal/v1/channels", {
      account_id: channel.account_id,
      kind: "kie_anthropic",
      name: "kie-anthropic",
      provider_plugin_id: provider.id,
      base_url: upstream.url.origin,
      api_key: "kie-fixture",
    });
    await call("PUT", "/internal/v1/models", { name: model, operations: ["messages"] });
    await call("PUT", "/internal/v1/routes", {
      model_name: model,
      channel_id: kie.id,
      upstream_model: "claude-opus-5-5",
      operations: ["messages"],
      billing_price_id: customer.id,
      cost_version_id: supplier.id,
    });
    const invoke = (extra: Record<string, unknown>) =>
      runtime.fetchPublic(
        new Request("http://gateway.local/v1/messages?beta=true", {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": key },
          body: JSON.stringify({
            model,
            max_tokens: 1200,
            messages: [{ role: "user", content: "Reply only with OK." }],
            ...extra,
          }),
        }),
      );

    const balanceBefore = await wallet(runtime, billingAccountId);
    const rejected = { thinking: { type: "disabled" }, stream: true };
    const failed = await invoke(rejected);
    const failedId = failed.headers.get("x-request-id");
    expect(failed.status).toBe(400);
    const failure = await failed.json();
    expect(await call("GET", `/internal/v1/requests/${failedId}`)).toMatchObject({
      hold: { state: "RELEASED" },
      charge: null,
    });
    expect(await wallet(runtime, billingAccountId)).toEqual(balanceBefore);
    await waitFor(async () => {
      const list = await call(
        "GET",
        `/internal/v1/request-logs?request_id=${failedId}&outcome=failed`,
      );
      const items = list.items as InferenceRequestLog[];
      if (items.length === 0) return false;
      expect(items).toMatchObject([
        {
          request_id: failedId,
          channel: "kie-anthropic",
          status: 400,
          error_message: upstreamMessage,
          attempts: [
            {
              status: 400,
              error_code: "adaptive_thinking_required",
              error_message: upstreamMessage,
            },
          ],
        },
      ]);
      return true;
    });

    expect(received[0]).toMatchObject(rejected);
    expect(failure).toMatchObject({
      error: {
        code: "upstream_client_error",
        message:
          "This model requires adaptive thinking. Omit thinking or use thinking.type=adaptive and output_config.effort.",
        request_id: failedId,
      },
    });

    const adaptive = { thinking: { type: "adaptive" }, output_config: { effort: "low" } };
    const success = await invoke(adaptive);
    expect(success.status).toBe(200);
    expect(await success.json()).toMatchObject({ content: [{ type: "text", text: "OK" }] });
    expect(received).toHaveLength(2);
    expect(received[1]).toMatchObject(adaptive);
  } finally {
    await runtime.close();
    upstream.stop(true);
  }
});
