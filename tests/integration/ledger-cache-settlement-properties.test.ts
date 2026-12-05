import { expect, test } from "bun:test";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test.each(
  (
    [
      ["missing-short", "invalid_upstream_usage"],
      ["missing-long", "invalid_upstream_usage"],
      ["short-over-total", "usage_alias_conflict"],
      ["long-over-total", "usage_alias_conflict"],
    ] as const
  ).flatMap(([shape, code]) =>
    (
      [
        [1, 1],
        [2, 0],
        [0, 3],
        [3, 6],
      ] as const
    ).map(([short, long]) => [shape, short, long, code] as const),
  ),
)(
  "symptom: aggregate cache settlement charges malformed %s evidence for split (%d,%d)",
  (shape, short, long, code) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const customer = await f.catalog.createPriceVersion({
        side: "CUSTOMER",
        currency: "PTS",
        basis: "PROVIDER_USAGE",
        rates: { cache_write_tokens: { numerator: "3", denominator: "1" } },
      });
      const supplier = await f.catalog.createPriceVersion({
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: { cache_write_tokens: { numerator: "2", denominator: "1" } },
      });
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "aggregate-cache-write-test",
        amount_atoms: "100",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      expect(
        await f.ledger.acquireHold({
          request_id: requestId,
          attempt_id: attemptId,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "aggregate-cache-write",
          customer_atoms: "30",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "20",
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        }),
      ).toMatchObject({ ok: true, replayed: false });
      const terminal = {
        request_id: requestId,
        selected_attempt_id: attemptId,
        channel_id: f.channelA.id,
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
        billing_pricing: { currency: "PTS", rates: customer.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: supplier.rates },
        supplier_currency: "USD",
      } as const;

      const invalidUsage = {
        "missing-short": { cache_write_1h_tokens: String(long || 1) },
        "missing-long": { cache_write_5m_tokens: String(short || 1) },
        "short-over-total": {
          cache_write_tokens: String(short),
          cache_write_5m_tokens: String(short + 1),
        },
        "long-over-total": {
          cache_write_tokens: String(long),
          cache_write_1h_tokens: String(long + 1),
        },
      }[shape];
      expect(await f.ledger.commitTerminal({ ...terminal, usage: invalidUsage })).toMatchObject({
        ok: false,
        code,
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: "70",
        reserved_atoms: "30",
        spent_atoms: "0",
      });
      const complete = {
        ...terminal,
        usage: { cache_write_5m_tokens: String(short), cache_write_1h_tokens: String(long) },
      };
      expect(await f.ledger.commitTerminal(complete)).toMatchObject({
        ok: true,
        replayed: false,
        customer_atoms: String((short + long) * 3),
        supplier_cost_atoms: String((short + long) * 2),
      });
      expect(await f.ledger.commitTerminal(complete)).toMatchObject({
        ok: true,
        replayed: true,
        customer_atoms: String((short + long) * 3),
        supplier_cost_atoms: String((short + long) * 2),
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: String(100 - (short + long) * 3),
        reserved_atoms: "0",
        spent_atoms: String((short + long) * 3),
      });
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    }),
);
