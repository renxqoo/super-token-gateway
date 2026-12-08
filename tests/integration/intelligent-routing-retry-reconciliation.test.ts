import { expect, test } from "bun:test";
import { createGatewayRuntime } from "../../apps/gateway/src/index.ts";
import {
  CACHE_429_NOT_EXECUTED_FIXTURE,
  createIntelligentRoutingFixture,
  seedRoutingProperty,
  startMockUpstream,
  tokenPrice,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("ir_retry_recon");
test.each(["retry-unconfirmed", null])(
  "same-channel retry persists only its own supplier reconciliation ID (%s)",
  async (retryProviderId) => {
    const upstream = startMockUpstream("attempt-identifiers", (_request, call) => {
      if (call === 1)
        return Response.json(
          { error: { code: CACHE_429_NOT_EXECUTED_FIXTURE.equals } },
          {
            status: 429,
            headers: { "retry-after": "0.2", "x-provider-request-id": "first-known-rejected" },
          },
        );
      const ping = new TextEncoder().encode(": ping\n\n");
      let timer: ReturnType<typeof setInterval>;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(ping);
            timer = setInterval(() => controller.enqueue(ping), 100);
          },
          cancel() {
            clearInterval(timer);
          },
        }),
        {
          headers: {
            "content-type": "text/event-stream",
            ...(retryProviderId && { "x-provider-request-id": retryProviderId }),
          },
        },
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 1,
          supplierPricing: tokenPrice("1", "1", "1"),
          retryPolicy: {
            first_content_timeout_ms: 1000,
            cache_429_in_place_retry: { enabled: true, min_input_tokens: 0, max_wait_ms: 1000 },
          },
          adapterOverrides: {
            reconciliation_response_id_header: "x-provider-request-id",
            error_rules: [CACHE_429_NOT_EXECUTED_FIXTURE],
          },
        },
      ]);
      const response = await request(
        { stream: true },
        { "x-session-id": "cache" },
        AbortSignal.timeout(3500),
      );
      const wire = await response.text();
      const requestId = response.headers.get("x-request-id");
      expect(upstream.calls(), wire).toBe(2);
      expect(wire).toContain("upstream_timeout");
      const [hold] =
        await fx.db`SELECT state, supplier_holds FROM public.billing_holds WHERE request_id=${requestId}::uuid`;
      expect(hold?.state).toBe("UNKNOWN");
      expect(hold?.supplier_holds).toHaveLength(2);
      expect(hold?.supplier_holds).toContainEqual(
        expect.objectContaining({
          state: "RELEASED",
          provider_request_id: "first-known-rejected",
        }),
      );
      const pending = hold?.supplier_holds.find(
        (entry: { state: string }) => entry.state === "UNKNOWN",
      );
      expect(pending).toBeDefined();
      expect(pending?.provider_request_id ?? null).toBe(retryProviderId);
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);
