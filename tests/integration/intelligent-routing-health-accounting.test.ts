import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_health_accounting");

test.each(["finished", "truncated", "rejected"] as const)(
  "only a completed %s fallback contributes to successful failover health",
  async (outcome) => {
    const primary = startMockUpstream(
      "logical",
      () =>
        new Response('data: {"error":{"code":"known_failure"}}\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    const fallback = startMockUpstream("fallback", () => {
      if (outcome === "rejected")
        return Response.json({ error: { message: "bad input" } }, { status: 400 });
      const chunk =
        'data: {"id":"x","model":"m","choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}\n\n';
      const terminal =
        'data: {"id":"x","model":"m","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\ndata: [DONE]\n\n';
      return new Response(chunk + (outcome === "finished" ? terminal : ""), {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const {
        request,
        model,
        channels: [sourceId, fallbackId],
      } = await seedRoutingProperty(runtime, [
        {
          upstream: primary,
          cost: 1,
          retryPolicy: {},
          adapterOverrides: {
            error_rules: [
              {
                path: "error.code",
                equals: "known_failure",
                execution: "NOT_EXECUTED",
                retry_kind: "retryable",
              },
            ],
          },
        },
        { upstream: fallback, cost: 1, retryPolicy: {} },
      ]);
      const response = await request({ stream: true }, {});
      await response.text();
      expect([primary.calls(), fallback.calls()]).toEqual([1, 1]);
      await runtime.healthCollector.flush();
      const summary = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/health/channels/summary?model=" + encodeURIComponent(model),
      );
      expect(summary.status).toBe(200);
      const channels = summary.data.channels as Record<string, unknown>[];
      expect(channels.find((r) => r.channel_id === sourceId)).toMatchObject({
        attempts_total: 1,
        failover_out_total: 1,
        failures: { logical_stream_error: 1 },
      });
      expect(channels.find((r) => r.channel_id === fallbackId)).toMatchObject({
        attempts_total: 1,
        failover_in_success_total: outcome === "finished" ? 1 : 0,
      });
    } finally {
      await Promise.all([runtime.close(), primary.stop(), fallback.stop()]);
    }
  },
);
