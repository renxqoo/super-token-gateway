import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each([
  { switching: false, limit: 16, supplierRate: 2, output: 8 },
  { switching: false, limit: 27, supplierRate: 3, output: 9 },
  { switching: true, limit: 20, supplierRate: 2, output: 10 },
  { switching: true, limit: 31, supplierRate: 3, output: 10 },
])(
  "symptom: a cap of $limit rejects the $output-token authorized supplier hold (switching $switching)",
  async ({ switching, limit, supplierRate, output }) => {
    const primary = fakeUpstream("cap-primary", { status: 503 });
    const metered = fakeUpstream("cap-metered");
    const runtime = createGatewayRuntime({
      config: makeConfig({ minClampedOutputTokens: 5 }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const price = (rate: number) => ({
        rates: { output_tokens: { numerator: String(rate), denominator: "1" } },
        ceilings: { output_tokens: "100" },
      });
      const f = await setup(runtime, switching ? [primary, metered] : [metered], {
        strategy: "WEIGHTED",
        priority: [10, 0],
        prices: { customer: price(4), supplier: price(supplierRate) },
        supplierPrices: switching ? [price(1), price(supplierRate)] : [price(supplierRate)],
        adaptiveRouting: {
          mode: "observe",
          execution_policy: "route",
          operations: ["chat"],
          first_content_target_ms: 250,
          supplier_reserve_limit: { currency: "USD", atoms: String(limit) },
        },
      });
      metered.set({
        async respond(request) {
          const outbound = (await request.json()) as {
            max_tokens?: number;
            max_completion_tokens?: number;
          };
          expect(outbound.max_tokens ?? outbound.max_completion_tokens).toBe(output);
          const [hold] = await db<{ supplier_atoms: string; held_atoms: string }[]>`
            SELECT a->>'held_atoms' AS supplier_atoms, h.held_atoms::text AS held_atoms
            FROM public.billing_holds h, jsonb_array_elements(h.supplier_holds) a
            WHERE h.billing_account_id = ${f.billingAccountId} AND h.state = 'HELD'
              AND a->>'state' = 'HELD'
          `;
          expect(hold).toEqual({
            supplier_atoms: String(output * supplierRate),
            held_atoms: String(switching ? Math.min(20, limit) * 4 : output * 4),
          });
          return Response.json({
            id: "cap-reply",
            object: "chat.completion",
            choices: [
              { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
          });
        },
      });
      const result = await f.chat();
      expect(result.status, await result.text()).toBe(200);
      expect(result.headers.get("x-gateway-clamped-max-tokens")).toBe(String(output));
      expect([primary.calls(), metered.calls()]).toEqual([switching ? 1 : 0, 1]);
      expect(await f.holdsByState()).toEqual({ SETTLED: 1 });
      const rows = await db`
        SELECT customer_atoms::text,supplier_cost_atoms::text FROM public.billing_charges
        WHERE billing_account_id = ${f.billingAccountId}
      `;
      expect([...rows]).toEqual([
        { customer_atoms: "20", supplier_cost_atoms: String(5 * supplierRate) },
      ]);
      expect(await runtime.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    } finally {
      await runtime.close();
      await Promise.all([primary.server.stop(true), metered.server.stop(true)]);
    }
  },
);
