import { describe, expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { expandIncomingOutboxEvents, type IncomingOutboxEvent } from "../outbox-batch.ts";

describe("expandIncomingOutboxEvents", () => {
  test("passes non-batch events through unchanged", () => {
    const events: IncomingOutboxEvent[] = [
      {
        seq: "10",
        event_id: "00000000-0000-4000-8000-000000000001",
        kind: "billing.settled",
        request_id: "00000000-0000-4000-8000-000000000011",
        billing_account_id: "00000000-0000-4000-8000-000000000021",
        payload: { customer_atoms: "100", model: "m1", operation: "chat" },
        created_at: "2026-12-20T10:00:00.000Z",
      },
      {
        seq: "11",
        event_id: "00000000-0000-4000-8000-000000000002",
        kind: "billing.refunded",
        billing_account_id: "00000000-0000-4000-8000-000000000021",
        payload: { delta_atoms: "-40" },
        created_at: "2026-12-20T10:01:00.000Z",
      },
    ];

    expect(expandIncomingOutboxEvents(events)).toEqual(events);
  });

  test("expands billing.settled_batch items into equivalent billing.settled events across multiple accounts", () => {
    const ev1Id = "10000000-0000-4000-8000-000000000001";
    const ev2Id = "10000000-0000-4000-8000-000000000002";
    const req1Id = "20000000-0000-4000-8000-000000000001";
    const req2Id = "20000000-0000-4000-8000-000000000002";
    const acct1 = "30000000-0000-4000-8000-000000000001";
    const acct2 = "30000000-0000-4000-8000-000000000002";
    const item1 = {
      event_id: ev1Id,
      charge_id: "40000000-0000-4000-8000-000000000001",
      request_id: req1Id,
      billing_account_id: acct1,
      model: "gpt-4o",
      operation: "chat",
      currency: "USD",
      customer_atoms: "250",
      supplier_cost_atoms: "80",
      usage: { input_tokens: "10", output_tokens: "5" },
      outcome: "SETTLED",
    };
    const item2 = {
      event_id: ev2Id,
      charge_id: "40000000-0000-4000-8000-000000000002",
      request_id: req2Id,
      billing_account_id: acct2,
      model: "gpt-4o-mini",
      operation: "chat",
      currency: "USD",
      customer_atoms: "120",
      supplier_cost_atoms: "30",
      usage: { input_tokens: "20", output_tokens: "10" },
      outcome: "SETTLED",
    };
    const batch: IncomingOutboxEvent = {
      seq: "42",
      event_id: ev1Id,
      kind: "billing.settled_batch",
      request_id: null,
      billing_account_id: acct1,
      payload: { version: 1, count: 2, items: [item1, item2] },
      created_at: "2026-12-20T12:00:00.000Z",
    };

    expect(expandIncomingOutboxEvents([batch])).toEqual([
      {
        seq: "42",
        event_id: ev1Id,
        kind: "billing.settled",
        request_id: req1Id,
        billing_account_id: acct1,
        payload: item1,
        created_at: "2026-12-20T12:00:00.000Z",
      },
      {
        seq: "42",
        event_id: ev2Id,
        kind: "billing.settled",
        request_id: req2Id,
        billing_account_id: acct2,
        payload: item2,
        created_at: "2026-12-20T12:00:00.000Z",
      },
    ]);
  });

  test("falls back billing_account_id on single-item batch and permits empty batch array", () => {
    const envelopeAcct = "30000000-0000-4000-8000-000000000099";
    const singleEventId = "10000000-0000-4000-8000-000000000099";
    const singleWithEnvelopeAccount: IncomingOutboxEvent = {
      seq: 7,
      event_id: singleEventId,
      kind: "billing.settled_batch",
      billing_account_id: envelopeAcct,
      payload: {
        version: 1,
        count: 1,
        items: [{ event_id: singleEventId, customer_atoms: "50", model: "m1", operation: "chat" }],
      },
      created_at: "2026-12-20T13:00:00.000Z",
    };
    const emptyBatch: IncomingOutboxEvent = {
      seq: 9,
      event_id: "10000000-0000-4000-8000-000000000077",
      kind: "billing.settled_batch",
      billing_account_id: envelopeAcct,
      payload: { version: 1, count: 0, items: [] },
    };

    expect(expandIncomingOutboxEvents([singleWithEnvelopeAccount, emptyBatch])).toEqual([
      {
        seq: 7,
        event_id: singleEventId,
        kind: "billing.settled",
        request_id: null,
        billing_account_id: envelopeAcct,
        payload: { event_id: singleEventId, customer_atoms: "50", model: "m1", operation: "chat" },
        created_at: "2026-12-20T13:00:00.000Z",
      },
    ]);
  });

  test("rejects malformed billing.settled_batch payloads instead of silently dropping items", () => {
    const acct1 = "30000000-0000-4000-8000-000000000001";
    const ev1 = "10000000-0000-4000-8000-000000000001";
    const ev2 = "10000000-0000-4000-8000-000000000002";

    const invalidCases: IncomingOutboxEvent[] = [
      {
        seq: 10,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: { version: 1 },
      },
      {
        seq: 11,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: { version: 1, count: 1, items: [null] },
      },
      {
        seq: 12,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: { version: 1, count: 1, items: [{ customer_atoms: "50" }] },
      },
      {
        seq: 13,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: { version: 1, count: 1, items: [{ event_id: "not-a-uuid" }] },
      },
      {
        seq: 14,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: {
          version: 1,
          count: 2,
          items: [
            { event_id: ev1, billing_account_id: acct1, customer_atoms: "10" },
            { event_id: ev2, customer_atoms: "20" },
          ],
        },
      },
      {
        seq: 15,
        event_id: ev1,
        kind: "billing.settled_batch",
        billing_account_id: acct1,
        payload: {
          version: 1,
          count: 1,
          items: [{ event_id: ev1, billing_account_id: "bad-acct" }],
        },
      },
    ];

    for (const malformed of invalidCases) {
      let caught: unknown;
      try {
        expandIncomingOutboxEvents([malformed]);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(GatewayError);
      expect((caught as GatewayError).status).toBe(400);
      expect((caught as GatewayError).code).toBe("invalid_outbox_batch");
    }
  });
});
