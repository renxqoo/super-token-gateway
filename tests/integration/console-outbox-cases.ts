import { expect, test } from "bun:test";
import { extractUsage, parseProviderJson } from "@gateway/protocol";
import {
  adminAccess,
  createTeamBillingAccount,
  customerAccess,
  h,
} from "./console-billing-fixture.ts";

export function registerOutboxPropertyCases(): void {
  test.each(["17", "9007199254740993"])(
    "property: protocol usage survives Console projection for %s fresh input tokens",
    async (fresh) => {
      const id = await createTeamBillingAccount(
        "Cross protocol " + fresh,
        "cross-protocol-" + fresh,
      );
      const prompt = BigInt(fresh) + 3n;
      const bodies = [
        [
          "openai",
          `{"usage":{"prompt_tokens":${prompt},"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":3},"completion_tokens_details":{"reasoning_tokens":2}}}`,
        ],
        [
          "openai",
          `{"usage":{"input_tokens":${prompt},"output_tokens":5,"input_tokens_details":{"cached_tokens":3},"output_tokens_details":{"reasoning_tokens":2}}}`,
        ],
        [
          "gemini",
          `{"usageMetadata":{"promptTokenCount":${prompt},"cachedContentTokenCount":3,"candidatesTokenCount":3,"thoughtsTokenCount":2}}`,
        ],
        [
          "anthropic",
          `{"usage":{"input_tokens":${fresh},"output_tokens":5,"cache_read_input_tokens":3,"cache_creation_input_tokens":7,"cache_creation":{"ephemeral_5m_input_tokens":2,"ephemeral_1h_input_tokens":5}}}`,
        ],
      ] as const;
      const events = bodies.map(([dialect, body]) => ({
        kind: "billing.settled",
        billing_account_id: id,
        event_id: crypto.randomUUID(),
        created_at: "2026-03-01T16:15:00Z",
        payload: {
          model: "cross-protocol",
          operation: "chat",
          currency: "USD",
          customer_atoms: "1",
          usage: extractUsage(parseProviderJson(body), dialect),
        },
      }));
      expect(
        await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, { events }),
      ).toMatchObject({ status: 200, data: { ingested: 4 } });
      const input = fresh === "17" ? 68 : "36028797018963972";
      const expected = {
        input_tokens: input,
        cached_input_tokens: 12,
        output_tokens: 20,
        reasoning_tokens: 6,
        cache_write_tokens: 7,
        request_count: 4,
      };
      for (const endpoint of ["by-key", "by-model"]) {
        expect(
          await h.clientApi(
            "GET",
            "/api/v1/billing-accounts/" + id + "/usage/" + endpoint,
            customerAccess,
          ),
        ).toMatchObject({ status: 200, data: { items: [expected] } });
      }
    },
  );

  test.each([
    ["9007199254740991", "2"],
    ["9223372036854775808", "3"],
    ["99999999999999999999999999999999999999", "4"],
  ])("symptom: projecting %s plus %s tokens loses usage or overflows", async (large, small) => {
    const id = await createTeamBillingAccount("Exact usage " + small, "exact-usage-" + small);
    const counts = [large, small];
    const events = counts.map((count, index) => ({
      event_id: crypto.randomUUID(),
      kind: "billing.settled",
      billing_account_id: id,
      created_at: "2026-01-02T13:00:00Z",
      payload: {
        model: "exact",
        operation: "chat",
        currency: "USD",
        customer_atoms: count,
        supplier_cost_atoms: count,
        usage: {
          input_tokens: count,
          output_tokens: count,
          cached_input_tokens: count,
          reasoning_tokens: count,
          ...(index === 0
            ? { cache_write_tokens: "7", cache_write_5m_tokens: "3", cache_write_1h_tokens: "4" }
            : { cache_write_5m_tokens: "2", cache_write_1h_tokens: "5" }),
        },
      },
    }));
    const push = () => h.adminApi("POST", "/internal/outbox/events", h.outboxToken, { events });
    expect(await push()).toMatchObject({ status: 200, data: { ingested: 2 } });
    expect(await push()).toMatchObject({ status: 200, data: { ingested: 0 } });
    const total = (BigInt(large) + BigInt(small)).toString();
    const expected = {
      input_tokens: total,
      output_tokens: total,
      cached_input_tokens: total,
      reasoning_tokens: total,
      cache_write_tokens: 14,
      request_count: 2,
      customer_atoms: total,
      customer_decimal:
        (BigInt(total) / 10n ** 18n).toString() +
        "." +
        (BigInt(total) % 10n ** 18n).toString().padStart(18, "0"),
    };
    const base = "/api/v1/billing-accounts/" + id + "/usage/";
    expect(await h.clientApi("GET", base + "summary", customerAccess)).toMatchObject({
      status: 200,
      data: expected,
    });
    for (const granularity of ["hour", "day"]) {
      expect(
        await h.clientApi("GET", base + "timeseries?granularity=" + granularity, customerAccess),
      ).toMatchObject({ status: 200, data: { items: [expected] } });
      expect(
        await h.adminApi(
          "GET",
          "/admin/v1/analytics/timeseries?billing_account_id=" + id + "&granularity=" + granularity,
          adminAccess,
        ),
      ).toMatchObject({ status: 200, data: { items: [expected] } });
    }
  });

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
