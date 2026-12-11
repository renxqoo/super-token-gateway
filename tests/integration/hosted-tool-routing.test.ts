import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { db, makeConfig, registerBillingFixture, seed } from "./adversarial-billing-fixture.ts";

registerBillingFixture();

test.each([
  { main: "both", backup: "both", allowFallbacks: true, winner: "main" },
  { main: "customer", backup: "both", allowFallbacks: true, winner: "backup" },
  { main: "supplier", backup: "both", allowFallbacks: true, winner: "backup" },
  { main: "neither", backup: "both", allowFallbacks: true, winner: "backup" },
  { main: "neither", backup: "both", allowFallbacks: false, winner: null },
  { main: "customer", backup: "supplier", allowFallbacks: true, winner: null },
  { main: "both", backup: "neither", allowFallbacks: true, winner: "main" },
] as const)(
  "hosted tool rates must cover both sides of the same candidate ($main/$backup, fallbacks $allowFallbacks)",
  async ({ main, backup, allowFallbacks, winner }) => {
    const dispatched: string[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { model: string };
        dispatched.push(body.model);
        return Response.json({
          id: "metered-tool-fixture",
          object: "response",
          status: "completed",
          output: [
            { type: "web_search_call", status: "completed" },
            { type: "web_search_call", status: "completed" },
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "found" }],
            },
          ],
          usage: { input_tokens: 100, output_tokens: 20 },
        });
      },
    });
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const fixture = await seed(runtime, upstream.url.origin);
      const model = `tool-rates-${crypto.randomUUID()}`;
      await fixture.call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["responses"],
        max_output_tokens: 100,
      });
      const channel = runtime.snapshot.get().channels.get(String(fixture.channel.id))!;
      const second = await fixture.call("PUT", "/internal/v1/channels", {
        account_id: channel.account_id,
        name: `backup-${model}`,
        adapter_version_id: builtinAdapterVersionId("openai"),
        api_key: "mock-only",
        base_url: `${upstream.url.origin}/openai`,
      });
      for (const [name, offered, channelId, toolRates] of [
        ["main", main, fixture.channel.id, [11, 3]],
        ["backup", backup, second.id, [29, 7]],
      ] as const) {
        const createPrice = (side: "customer" | "supplier", rate: number) => {
          const metered = offered === side || offered === "both";
          return fixture.call("POST", "/internal/v1/prices", {
            currency: "USD",
            side: side.toUpperCase(),
            rates: {
              input_tokens: { numerator: "1", denominator: "1" },
              output_tokens: { numerator: "1", denominator: "1" },
              ...(metered
                ? { web_search_calls: { numerator: String(rate), denominator: "1" } }
                : {}),
            },
            ceilings: {
              input_tokens: "1000",
              output_tokens: "100",
              ...(metered ? { web_search_calls: "5" } : {}),
            },
          });
        };
        const [cust, sup] = await Promise.all([
          createPrice("customer", toolRates[0]),
          createPrice("supplier", toolRates[1]),
        ]);
        await fixture.call("PUT", "/internal/v1/routes", {
          model_name: model,
          channel_id: channelId,
          upstream_model: name,
          operation_allowlist: ["responses"],
          priority: name === "main" ? 10 : 0,
          billing_price_id: cust.id,
          cost_version_id: sup.id,
        });
      }
      const response = await runtime.publicApp.fetch(
        new Request("http://gateway.local/v1/responses", {
          method: "POST",
          headers: { authorization: `Bearer ${fixture.key}`, "content-type": "application/json" },
          body: JSON.stringify({
            model,
            input: "search once",
            tools: [{ type: "web_search" }],
            max_output_tokens: 50,
            provider: { allow_fallbacks: allowFallbacks },
          }),
        }),
      );
      const body = await response.json();
      expect(dispatched).toEqual(winner ? [winner] : []);
      const billing = await runtime.queries.getRequestBilling(
        response.headers.get("x-request-id")!,
      );
      if (winner) {
        expect(response.status, JSON.stringify(body)).toBe(200);
        expect(billing).toMatchObject({
          hold: { state: "SETTLED" },
          charge: {
            customerAtoms: winner === "main" ? "142" : "178",
            supplierCostAtoms: winner === "main" ? "126" : "134",
            usage: { web_search_calls: "2" },
          },
        });
      } else {
        expect(response.status, JSON.stringify(body)).toBe(422);
        expect(body).toMatchObject({ error: { code: "unmetered_tool" } });
        expect(billing).toMatchObject({ hold: null, charge: null });
      }
    } finally {
      await runtime.close();
      await upstream.stop(true);
    }
  },
);
