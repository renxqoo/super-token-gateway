import { expect, test } from "bun:test";
import { createTeamBillingAccount, h } from "./console-billing-fixture.ts";

export function registerOutboxPropertyCases(): void {
  test("property: UUID spelling, event order, batch partition and replay do not change Console billing projections", async () => {
    const billingAccountId = await createTeamBillingAccount(
      "Outbox Properties",
      "outbox-properties",
    );
    const permutations = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ] as const;
    const createdAt = "2026-01-02T13:15:00.000Z";

    for (const [caseIndex, order] of permutations.entries()) {
      const model = `billing-uuid-property-${caseIndex}`;
      const payload = {
        billing_account_id: billingAccountId,
        model,
        operation: "chat",
        currency: "USD",
      };
      const events = [
        {
          kind: "billing.settled",
          payload: {
            ...payload,
            customer_atoms: "17",
            supplier_cost_atoms: "13",
            usage: { input_tokens: "23", output_tokens: "29" },
          },
        },
        { kind: "billing.adjusted", payload: { ...payload, delta_atoms: "7" } },
        { kind: "billing.refunded", payload: { ...payload, delta_atoms: "-5" } },
      ].map((event, index) => ({
        ...event,
        billing_account_id: billingAccountId,
        event_id: `abcdefab-0123-4567-89ab-${String(caseIndex * 3 + index).padStart(12, "0")}`,
        created_at: createdAt,
      }));
      const first = order.map((index) => ({
        ...events[index]!,
        event_id: events[index]!.event_id.toUpperCase(),
      }));
      const push = (batch: typeof first) =>
        h.adminApi<{ ingested: number }>("POST", "/internal/outbox/events", h.outboxToken, {
          events: batch,
        });

      const splitAfter = 1 + (caseIndex % 3);
      const leading = first.slice(0, splitAfter);
      const trailing = first.slice(splitAfter);
      for (const batch of [leading, trailing]) {
        if (batch.length) {
          expect(await push(batch), model).toMatchObject({
            status: 200,
            data: { ingested: batch.length },
          });
        }
      }
      const mixedCase = events.map((event) => ({
        ...event,
        event_id: event.event_id.replace("abcdefab", "aBcDeFaB"),
      }));
      for (const replay of await Promise.all([push(events), push(mixedCase.reverse())])) {
        expect(replay, model).toMatchObject({ status: 200, data: { ingested: 0 } });
      }

      const receipts = await h.conDb`
        SELECT event_id::text AS id FROM public.usage_events
        WHERE billing_account_id = ${billingAccountId}::uuid AND model = ${model}
        ORDER BY event_id
      `;
      expect(receipts, model).toEqual(events.map((event) => ({ id: event.event_id })));
      const values = await h.conDb`
        SELECT 'hour' AS granularity, request_count::text, customer_atoms::text, supplier_cost_atoms::text,
          input_tokens::text, output_tokens::text
        FROM public.usage_hourly_rollups WHERE billing_account_id = ${billingAccountId}::uuid AND model = ${model}
        UNION ALL
        SELECT 'day' AS granularity, request_count::text, customer_atoms::text, supplier_cost_atoms::text,
          input_tokens::text, output_tokens::text
        FROM public.usage_daily_rollups WHERE billing_account_id = ${billingAccountId}::uuid AND model = ${model}
        ORDER BY granularity
      `;
      const expected = {
        request_count: "1",
        customer_atoms: "19",
        supplier_cost_atoms: "13",
        input_tokens: "23",
        output_tokens: "29",
      };
      expect(values, model).toEqual([
        { granularity: "day", ...expected },
        { granularity: "hour", ...expected },
      ]);
    }
  });
}
