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

  test("expands v2 dictionary-encoded batch with base64url UUIDs and dict.usages into byte-for-byte identical events as v1", () => {
    const b64 = (uuid: string) =>
      Buffer.from(uuid.replaceAll("-", ""), "hex").toString("base64url");
    const ev1 = "11000000-0000-4000-8000-000000000001";
    const ev2 = "11000000-0000-4000-8000-000000000002";
    const ev3 = "11000000-0000-4000-8000-000000000003";
    const chg1 = "41000000-0000-4000-8000-000000000001";
    const chg2 = "41000000-0000-4000-8000-000000000002";
    const chg3 = "41000000-0000-4000-8000-000000000003";
    const req1 = "21000000-0000-4000-8000-000000000001";
    const req2 = "21000000-0000-4000-8000-000000000002";
    const req3 = "21000000-0000-4000-8000-000000000003";
    const att1 = "51000000-0000-4000-8000-000000000001";
    const att2 = "51000000-0000-4000-8000-000000000002";
    const att3 = "51000000-0000-4000-8000-000000000003";
    const acct1 = "31000000-0000-4000-8000-000000000001";
    const acct2 = "31000000-0000-4000-8000-000000000002";
    const key1 = "61000000-0000-4000-8000-000000000001";
    const chan1 = "71000000-0000-4000-8000-000000000001";
    const chan2 = "71000000-0000-4000-8000-000000000002";
    const ov1 = "81000000-0000-4000-8000-000000000001";
    const createdAt = "2026-12-21T02:00:00.000Z";

    const v1Items = [
      {
        event_id: ev1,
        charge_id: chg1,
        request_id: req1,
        billing_account_id: acct1,
        api_key_id: key1,
        attempt_id: att1,
        channel_id: chan1,
        model: "gpt-4o",
        operation: "chat",
        currency: "USD",
        pricing_override_id: ov1,
        usage: { input_tokens: "120", output_tokens: "40" },
        customer_atoms: "2000",
        funded_atoms: "2000",
        debt_atoms: "0",
        supplier_cost_atoms: "400",
        outcome: "SETTLED",
        wallet_available_atoms: "98000",
      },
      {
        event_id: ev2,
        charge_id: chg2,
        request_id: req2,
        billing_account_id: acct2,
        api_key_id: null,
        attempt_id: att2,
        channel_id: chan2,
        model: "claude-sonnet",
        operation: "messages",
        currency: "EUR",
        pricing_override_id: null,
        usage: { input_tokens: "50", output_tokens: "25", cached_input_tokens: "10" },
        customer_atoms: "950",
        funded_atoms: "950",
        debt_atoms: "0",
        supplier_cost_atoms: "190",
        outcome: "SETTLED",
        wallet_available_atoms: "49050",
      },
      {
        event_id: ev3,
        charge_id: chg3,
        request_id: req3,
        billing_account_id: acct1,
        api_key_id: key1,
        attempt_id: att3,
        channel_id: chan1,
        model: "gpt-4o",
        operation: "chat",
        currency: "USD",
        pricing_override_id: null,
        usage: { input_tokens: "10", output_tokens: "5" },
        customer_atoms: "200",
        funded_atoms: "200",
        debt_atoms: "0",
        supplier_cost_atoms: "40",
        outcome: "SETTLED",
        wallet_available_atoms: "97800",
      },
    ];

    const v1Batch: IncomingOutboxEvent = {
      seq: "99",
      event_id: ev1,
      kind: "billing.settled_batch",
      request_id: null,
      billing_account_id: acct1,
      payload: { version: 1, count: v1Items.length, items: v1Items },
      created_at: createdAt,
    };

    const v2Batch: IncomingOutboxEvent = {
      seq: "99",
      event_id: ev1,
      kind: "billing.settled_batch",
      request_id: null,
      billing_account_id: acct1,
      payload: {
        version: 2,
        count: 3,
        dict: {
          accounts: [b64(acct1), acct2.toUpperCase()],
          keys: [b64(key1), null],
          channels: [b64(chan1), chan2.toUpperCase()],
          models: ["claude-sonnet", "gpt-4o"],
          operations: ["chat", "messages"],
          currencies: ["EUR", "USD"],
          overrides: [b64(ov1), null],
          balances: ["49050", "97800", "98000"],
          usages: [
            { input_tokens: "120", output_tokens: "40" },
            { input_tokens: "50", output_tokens: "25", cached_input_tokens: "10" },
            { input_tokens: "10", output_tokens: "5" },
          ],
        },
        rows: [
          [b64(ev1), b64(chg1), b64(req1), b64(att1), 0, 0, 0, 1, 0, 1, 0, 2, 0, "2000", "400"],
          [b64(ev2), b64(chg2), b64(req2), b64(att2), 1, 1, 1, 0, 1, 0, 1, 0, 1, "950", "190"],
          [ev3, chg3, req3, att3, 0, 0, 0, 1, 0, 1, 1, 1, 2, "200", "40"],
        ],
      },
      created_at: createdAt,
    };

    const expandedV1 = expandIncomingOutboxEvents([v1Batch]);
    const expandedV2 = expandIncomingOutboxEvents([v2Batch]);
    expect(expandedV2).toEqual(expandedV1);
    expect(JSON.stringify(expandedV2)).toBe(JSON.stringify(expandedV1));

    const allBase64V2Batch: IncomingOutboxEvent = {
      ...v2Batch,
      payload: {
        ...(v2Batch.payload as Record<string, unknown>),
        dict: {
          ...(v2Batch.payload!.dict as Record<string, unknown>),
          accounts: [b64(acct1), b64(acct2)],
          channels: [b64(chan1), b64(chan2)],
        },
      },
    };
    expect(expandIncomingOutboxEvents([allBase64V2Batch])).toEqual(expandedV1);

    const emptyV2: IncomingOutboxEvent = {
      seq: "100",
      event_id: ev1,
      kind: "billing.settled_batch",
      billing_account_id: acct1,
      payload: {
        version: 2,
        count: 0,
        dict: {
          accounts: [],
          keys: [],
          channels: [],
          models: [],
          operations: [],
          currencies: [],
          overrides: [],
          balances: [],
          usages: [],
        },
        rows: [],
      },
    };
    expect(expandIncomingOutboxEvents([emptyV2])).toEqual([]);
  });

  test("rejects malformed v2, non-canonical base64url UUIDs, and unknown-version billing.settled_batch payloads", () => {
    const b64 = (uuid: string) =>
      Buffer.from(uuid.replaceAll("-", ""), "hex").toString("base64url");
    const ev1 = "12000000-0000-4000-8000-000000000001";
    const chg1 = "42000000-0000-4000-8000-000000000001";
    const req1 = "22000000-0000-4000-8000-000000000001";
    const att1 = "52000000-0000-4000-8000-000000000001";
    const acct1 = "32000000-0000-4000-8000-000000000001";
    const key1 = "62000000-0000-4000-8000-000000000001";
    const chan1 = "72000000-0000-4000-8000-000000000001";
    const canonicalB64 = b64(ev1);
    const nonCanonicalB64 = `${canonicalB64.slice(0, 21)}${canonicalB64.endsWith("Q") ? "R" : "B"}`;
    expect(Buffer.from(nonCanonicalB64, "base64url").toString("base64url")).not.toBe(
      nonCanonicalB64,
    );

    const validDict = {
      accounts: [acct1],
      keys: [key1],
      channels: [chan1],
      models: ["gpt-4o"],
      operations: ["chat"],
      currencies: ["USD"],
      overrides: [null],
      balances: ["1000"],
      usages: [{ input_tokens: "1" }],
    };
    const validRow = [
      b64(ev1),
      b64(chg1),
      b64(req1),
      b64(att1),
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      "10",
      "2",
    ];
    const wrap = (payload: Record<string, unknown>): IncomingOutboxEvent => ({
      seq: 20,
      event_id: ev1,
      kind: "billing.settled_batch",
      billing_account_id: acct1,
      payload,
    });

    const invalidCases: IncomingOutboxEvent[] = [
      wrap({ version: 3, count: 0, items: [] }),
      wrap({ version: "2", count: 1, dict: validDict, rows: [validRow] }),
      wrap({ version: 2, count: 1, rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: [], rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: { ...validDict, balances: undefined }, rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: { ...validDict, usages: undefined }, rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: { ...validDict, usages: [[]] }, rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: validDict, rows: null }),
      wrap({ version: 2, count: 2, dict: validDict, rows: [validRow] }),
      wrap({ version: 2, count: "1", dict: validDict, rows: [validRow] }),
      wrap({ version: 2, count: 1, dict: validDict, rows: [validRow.slice(0, 14)] }),
      wrap({ version: 2, count: 1, dict: validDict, rows: [[...validRow, "extra"]] }),
      wrap({ version: 2, count: 1, dict: validDict, rows: [["not-uuid", ...validRow.slice(1)]] }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[nonCanonicalB64, ...validRow.slice(1)]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, nonCanonicalB64, ...validRow.slice(2)]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, nonCanonicalB64, ...validRow.slice(3)]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, nonCanonicalB64, ...validRow.slice(4)]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 1, 0, 0, 0, 0, 0, 0, 0, 0, "10", "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, -1, 0, 0, 0, 0, 0, 0, 0, 0, "10", "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0, "10", "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, accounts: ["bad-acct"] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, accounts: [null] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, accounts: [nonCanonicalB64] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, keys: ["bad-key"] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, keys: [nonCanonicalB64] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, channels: [null] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, channels: [nonCanonicalB64] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, overrides: ["bad-override"] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, overrides: [nonCanonicalB64] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: { ...validDict, models: [123] },
        rows: [validRow],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 0, 0, 0, 0, 0, 0, 0, 0, 1, "10", "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 0, 0, 0, 0, 0, 0, 0, 0, {}, "10", "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 10, "2"]],
      }),
      wrap({
        version: 2,
        count: 1,
        dict: validDict,
        rows: [[ev1, chg1, req1, att1, 0, 0, 0, 0, 0, 0, 0, 0, 0, "10", 2]],
      }),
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
