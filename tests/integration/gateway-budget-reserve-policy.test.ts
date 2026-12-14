import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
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
      const [chosen] = await db`SELECT details FROM public.inference_attempt_diagnostics
        WHERE request_id = ${result.headers.get("x-request-id")} AND details->>'upstream_status' = '200'`;
      expect(chosen?.details.reservation_policy).toMatchObject({
        clamp_reasons: ["SUPPLIER_RESERVE_LIMIT"],
        customer_quote: {
          amount_atoms: String(4 * output),
          worst_case_usage: { output_tokens: String(output) },
        },
        supplier_quote: {
          amount_atoms: String(supplierRate * output),
          worst_case_usage: { output_tokens: String(output) },
        },
      });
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

test.each(["SUPPLIER", "CUSTOMER"] as const)(
  "symptom: a customer clamp overrides the backup's %s policy when switching a live hold",
  async (trigger) => {
    const primary = fakeUpstream("primary", { status: 503 });
    const backup = fakeUpstream("backup");
    const runtime = createGatewayRuntime({
      config: makeConfig({ minClampedOutputTokens: 5 }),
      db,
      wasmExecutor: null,
    });
    try {
      await runtime.start();
      const price = (rate: string) => ({
        rates: { output_tokens: { numerator: rate, denominator: "1" } },
        ceilings: { output_tokens: "20" },
      });
      const f = await setup(runtime, [primary, backup], {
        strategy: "WEIGHTED",
        priority: [10, 0],
        prices: { customer: price("100000000"), supplier: price("2") },
      });
      const path = "/internal/v1/request-reservation-policy";
      const current = await internalCall(runtime.internalApp, "GET", path);
      expect(current.status).toBe(200);
      const published = await internalCall(runtime.internalApp, "PUT", path, {
        expected_revision: current.data.revision,
        reason: "Verify policy on channel switch",
        dry_run: false,
        default_policy: { mode: "REGULAR", trigger: "CUSTOMER" },
        rules: [
          {
            id: crypto.randomUUID(),
            name: "backup funding",
            scope: { channel_id: f.channels[1]!.id },
            policy: { mode: "REGULAR", trigger, max_clamped_output_tokens: 7 },
          },
        ],
      });
      expect(published.status, JSON.stringify(published.data)).toBe(200);
      const result = await f.chat();
      const allowed = trigger === "CUSTOMER";
      expect(result.status, await result.text()).toBe(allowed ? 200 : 402);
      expect([primary.calls(), backup.calls()]).toEqual([1, allowed ? 1 : 0]);
      expect(await f.wallet()).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: allowed ? "500000000" : "0",
      });
      const holds = await db`
        SELECT h.state,h.supplier_holds->0->'usage_authorization'->>'output_tokens' AS initial,
          h.supplier_holds->1->'usage_authorization'->>'output_tokens' AS next_limit,
          c.supplier_cost_atoms::text AS cost
        FROM public.billing_holds h LEFT JOIN public.billing_charges c USING (request_id)
        WHERE h.billing_account_id = ${f.billingAccountId}
      `;
      expect([...holds]).toEqual([
        {
          state: allowed ? "SETTLED" : "RELEASED",
          initial: "10",
          next_limit: allowed ? "7" : null,
          cost: allowed ? "10" : null,
        },
      ]);
      expect(await runtime.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });
    } finally {
      await runtime.close();
      await Promise.all([primary.server.stop(true), backup.server.stop(true)]);
    }
  },
);

test.each([false, true])(
  "a rejected first reservation records the limiting budget at admission without creating another hold (key=%s)",
  async (key) => {
    const runtime = createGatewayRuntime({
      config: makeConfig({ minClampedOutputTokens: 5 }),
      db,
      wasmExecutor: null,
    });
    const upstream = fakeUpstream("budget-rejection");
    let requestId: string;
    try {
      await runtime.start();
      function price(rate: number) {
        return {
          rates: { output_tokens: { numerator: String(rate), denominator: "1" } },
          ceilings: { output_tokens: "100" },
        };
      }
      const f = await setup(runtime, [upstream], {
        prices: { customer: price(key ? 12 : 250000000), supplier: price(1) },
      });
      if (key)
        await db`UPDATE public.api_keys SET spend_limit_atoms=50 WHERE billing_account_id=${f.billingAccountId}`;
      const res = await f.chat(false);
      expect(res.status, await res.clone().text()).toBe(402);
      expect(await res.json()).toMatchObject({
        error: { code: key ? "key_spend_limit_exceeded" : "insufficient_balance" },
      });
      expect(upstream.calls()).toBe(0);
      expect(await f.holdsByState()).toEqual({});
      requestId = res.headers.get("x-request-id")!;
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
    const [row] =
      await db`SELECT diagnostics FROM public.inference_request_logs WHERE request_id=${requestId}`;
    expect(row?.diagnostics).toMatchObject({
      budget_rejection: {
        currency: "USD",
        available_atoms: key ? "50" : "1000000000",
        requested_atoms: key ? "240" : "5000000000",
        minimum_atoms: key ? "60" : "1250000000",
        affordable_output_tokens: 4,
        minimum_output_tokens: 5,
        requested_output_tokens: 20,
      },
    });
  },
);
