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

test.each([
  ["body", "supplier-bill-id"],
  ["header", "header-bill-id"],
  ["stream", "supplier-bill-id"],
  ["prelude-timeout", "supplier-bill-id"],
  ["rounded-number", null],
  ["large-integer", "9007199254740993"],
  ["settlement-after-id-write-failure", "supplier-bill-id"],
] as const)(
  "symptom: an explicitly mapped ID is lost before supplier reconciliation (%s)",
  async (mode, providerId) => {
    const withHeader = mode === "header";
    const timedOut = mode === "prelude-timeout";
    const stream = mode === "stream" || timedOut;
    const settles = mode === "settlement-after-id-write-failure";
    const upstream = startMockUpstream("body-correlation", () => {
      const metadata = { receipt_id: "supplier-bill-id" };
      if (stream) {
        const chunk = {
          id: "generation-id",
          object: "chat.completion.chunk",
          model: "fixture",
          metadata,
          choices: [
            timedOut
              ? { index: 0, delta: { role: "assistant" }, finish_reason: null }
              : { index: 0, delta: { content: "OK" }, finish_reason: "stop" },
          ],
        };
        if (timedOut) {
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (mode === "rounded-number" || mode === "large-integer") {
        const numericId = mode === "rounded-number" ? "123.00000000000000001" : "9007199254740993";
        return new Response(
          `{"id":"generation-id","metadata":{"receipt_id":${numericId}},"choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}]}`,
          { headers: { "content-type": "application/json" } },
        );
      }
      return Response.json(
        {
          id: "generation-id",
          object: "chat.completion",
          metadata,
          choices: [
            { index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" },
          ],
          ...(settles && { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
        },
        withHeader ? { headers: { "x-provider-request-id": "header-bill-id" } } : {},
      );
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig({ streamEstimatedSettlement: false }),
      db: fx.db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      if (settles) {
        runtime.ledger.rememberProviderRequestId = async () => {
          throw new Error("Injected early provider ID write failure");
        };
      }
      const { request } = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 1,
          supplierPricing: tokenPrice("1", "1", "1"),
          retryPolicy: { max_attempts: 1, ...(timedOut && { first_content_timeout_ms: 1000 }) },
          adapterOverrides: {
            reconciliation_response_id_path: "metadata.receipt_id",
            ...(withHeader ? { reconciliation_response_id_header: "x-provider-request-id" } : {}),
          },
        },
      ]);
      const response = await request({ stream }, {});
      const wire = await response.text();
      expect(response.status, wire).toBe(timedOut ? 504 : stream || settles ? 200 : 502);
      if (!settles)
        expect(wire).toContain(timedOut ? "upstream_timeout" : "invalid_upstream_usage");
      const requestId = response.headers.get("x-request-id")!;
      const { hold, charge } = await runtime.queries.getRequestBilling(requestId);
      expect(hold?.state).toBe(settles ? "SETTLED" : "UNKNOWN");
      const attempt = hold?.supplierHolds[0];
      expect(attempt?.provider_request_id ?? null).toBe(providerId);
      if (settles) {
        expect(charge?.supplierCostAtoms).toBe("15");
        return;
      }
      expect(charge).toBeNull();
      const claimed = await runtime.ledger.claimReconciliationPoll(
        {
          account_id: attempt!.account_id,
          channel_id: attempt!.channel_id,
          currency: attempt!.currency,
        },
        1000,
        5000,
      );
      expect(claimed).toEqual(
        providerId === null
          ? null
          : {
              request_id: requestId,
              attempt_id: attempt!.attempt_id,
              provider_request_id: providerId,
            },
      );
    } finally {
      await runtime.close();
      await upstream.stop();
    }
  },
);
