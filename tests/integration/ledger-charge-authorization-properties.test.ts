import { compileRatingPlan, resolvePricingSnapshot, type PricingSnapshot } from "@gateway/kernel";
import { expect, test } from "bun:test";
import { createLedgerQueries, createLedgerEngine } from "@gateway/ledger";
import {
  acquireChatHold,
  makeChatCommit,
  seedFixture,
  warmChatLeases,
  withLedgerDb,
} from "./ledger-fixture.ts";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
async function prepare(f: Fixture, leased: boolean) {
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  await f.ledger.creditWallet({
    billing_account_id: f.billingAccount.id,
    currency: "PTS",
    external_ref: "authorization",
    amount_atoms: "100000000",
    kind: "CASH",
  });
  if (leased) {
    await f.ledger.rechargeSupplier({
      account_id: f.accountA.id,
      currency: "USD",
      external_ref: "authorization",
      amount_atoms: "100000000",
    });
    await warmChatLeases(f.ledger, f, f.billingAccount.id, expiresAt);
  }
  return async (supplierTiers?: ReadonlyMap<string | undefined, PricingSnapshot>) => {
    const held = await acquireChatHold(f.ledger, f, f.billingAccount.id, expiresAt, {
      pricing_terms: {
        customer: f.flatBillingPrice,
        supplier: f.costPrice,
        supplier_tiers: supplierTiers,
      },
      usage_authorization: { output_tokens: "2", hosted_tools: {} },
      customer_price_version_id: f.flatBillingPrice.id,
      supplier_cost_version_id: f.costPrice.id,
    });
    expect(held.res).toMatchObject({ ok: true, replayed: false, held_atoms: "200" });
    return held;
  };
}

test.each([{ leased: false }, { leased: true }])(
  "symptom: an over-limit receipt bills the customer after a hold becomes unknown (leased=$leased)",
  ({ leased }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const next = await prepare(f, leased);
      const queries = createLedgerQueries(db);
      const worker = createLedgerEngine(db, { enableLeases: false });
      try {
        for (const output of [2, 5]) {
          const { requestId, attemptId } = await next();
          const [path] =
            await db`SELECT wallet_lease_id IS NOT NULL AND supplier_lease_id IS NOT NULL AS leased FROM public.billing_holds WHERE request_id=${requestId}`;
          expect(path?.leased).toBe(leased);
          const provider = "provider-" + attemptId;
          expect(await f.ledger.markUnknown(requestId, new Map([[attemptId, provider]]))).toBe(
            true,
          );
          const receipt = {
            request_id: requestId,
            attempt_id: attemptId,
            account_id: f.accountA.id,
            channel_id: f.channelA.id,
            provider_request_id: provider,
            currency: "USD",
            actor: "test-settlement",
            evidence_ref: "final-" + requestId,
            verdict: "FINAL" as const,
            supplier_cost_atoms: output === 2 ? "2" : "3",
            customer_usage: { input_tokens: "1", output_tokens: String(output) },
          };
          expect(await worker.submitReconciliationReceipt(receipt)).toEqual({ status: "accepted" });
          expect(await worker.processReconciliation(1)).toMatchObject({ receipts: 1 });
          expect(await worker.processReconciliation(1)).toMatchObject({ receipts: 0 });
          const [status] =
            await db`SELECT state,result FROM public.billing_reconciliation_receipts WHERE attempt_id=${attemptId}`;
          const billing = await queries.getRequestBilling(requestId);
          if (output === 2) {
            expect(status).toMatchObject({ state: "APPLIED", result: "settled" });
            expect(billing.charge).toMatchObject({ customerAtoms: "3", supplierCostAtoms: "2" });
          } else {
            expect(status).toMatchObject({
              state: "REVIEW",
              result: "customer_authorization_exceeded",
            });
            expect(billing.hold?.state).toBe("UNKNOWN");
            expect(billing.charge).toBeNull();
          }
        }
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, unknown_holds: 1 });
      } finally {
        await worker.drain();
      }
    }),
);

test.each(
  [true, false].flatMap((leased) =>
    (
      [
        "customer price",
        "supplier price",
        "output limit",
        "account",
        "API key",
        "customer rate",
        "supplier rate",
        "customer basis",
        "supplier override",
      ] as const
    ).map((field) => ({
      leased,
      field,
    })),
  ),
)("symptom: online settlement ignores the frozen $field (leased=$leased)", ({ leased, field }) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const next = await prepare(f, leased);
    const { requestId, attemptId } = await next();
    const original = makeChatCommit(f, requestId, attemptId, f.billingAccount.id, "4", "2");
    const mismatches = {
      "customer price": {
        billing_price_id: f.billingPrice.id,
        billing_pricing: { currency: "PTS", rates: f.billingPrice.rates },
      },
      "supplier price": { cost_version_id: crypto.randomUUID() },
      "output limit": { usage: { input_tokens: "4", output_tokens: "3" } },
      account: { billing_account_id: crypto.randomUUID() },
      "API key": { api_key_id: crypto.randomUUID() },
      "customer rate": { billing_pricing: { currency: "PTS", rates: f.billingPrice.rates } },
      "supplier rate": { supplier_pricing: { currency: "USD", rates: f.flatBillingPrice.rates } },
      "customer basis": { billing_basis: "REQUEST_COMPLETION" as const },
      "supplier override": { supplier_cost_atoms_override: "0" },
    };
    const wrong = { ...original, ...mismatches[field] };
    const queries = createLedgerQueries(db);
    expect(await f.ledger.commitTerminal(wrong)).toMatchObject({
      ok: false,
      code: "invalid_state",
    });
    const pending = await queries.getRequestBilling(requestId);
    expect(pending.hold?.state).toBe("HELD");
    expect(pending.charge).toBeNull();
    expect(await f.ledger.commitTerminal(original)).toMatchObject({
      ok: true,
      replayed: false,
      customer_atoms: "6",
      supplier_cost_atoms: "3",
    });
    expect(await f.ledger.commitTerminal(original)).toMatchObject({
      ok: true,
      replayed: true,
      customer_atoms: "6",
      supplier_cost_atoms: "3",
    });
    expect(await f.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  }),
);

test.each([{ alternate: false }, { alternate: true }])(
  "symptom: supplier tier settlement accepts a changed multiplier or refuses a frozen alternate price (alternate=$alternate)",
  ({ alternate }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const next = await prepare(f, false);
      const card = {
        ...f.costPrice,
        id: alternate ? crypto.randomUUID() : f.costPrice.id,
        ceilings: { input_tokens: "100", output_tokens: "100" },
      };
      const tier = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
        model: "test",
        operation: "chat",
        rated_at: "2026-12-12T00:00:00Z",
        side: "SUPPLIER",
        currency: "USD",
      });
      const { requestId, attemptId } = await next(new Map([["priority", tier]]));
      const original = makeChatCommit(f, requestId, attemptId, f.billingAccount.id, "4", "2", {
        cost_version_id: card.id,
        supplier_pricing_snapshot: tier,
        diagnostics: {
          request_id: requestId,
          attempt_id: attemptId,
          write_version: 1,
          details: { order: 1, channel: "test", upstream_service_tier: "priority" },
        },
      });
      const wrong = {
        ...original,
        supplier_pricing_snapshot: {
          ...tier,
          combined_multiplier: { numerator: "2", denominator: "1" },
        },
      };
      expect(await f.ledger.commitTerminal(wrong)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
      expect(await f.ledger.commitTerminal(original)).toMatchObject({
        ok: true,
        replayed: false,
        customer_atoms: "6",
        supplier_cost_atoms: "3",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([{ leased: true }, { leased: false }])(
  "property: a retry on the same supplier uses only the new attempt's rate and output limit (leased=$leased)",
  ({ leased }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const next = await prepare(f, leased);
      const { requestId, attemptId } = await next();
      const retryId = crypto.randomUUID();
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: attemptId,
          failed_outcome: "FAILED",
          next_attempt_id: retryId,
          next_account_id: f.accountA.id,
          next_channel_id: f.channelA.id,
          next_currency: "USD",
          next_supplier_atoms: "100",
          next_supplier_cost_version_id: f.costPrice.id,
          next_customer_price_version_id: f.billingPrice.id,
          next_pricing_terms: { customer: f.billingPrice, supplier: f.costPrice },
          next_usage_authorization: { output_tokens: "3", hosted_tools: {} },
        }),
      ).toMatchObject({ ok: true });
      const stale = makeChatCommit(f, requestId, retryId, f.billingAccount.id, "4", "2");
      const fresh = makeChatCommit(f, requestId, retryId, f.billingAccount.id, "4", "3", {
        billing_price_id: f.billingPrice.id,
        billing_pricing: { currency: "PTS", rates: f.billingPrice.rates },
      });
      const queries = createLedgerQueries(db);
      expect(await f.ledger.commitTerminal(stale)).toMatchObject({
        ok: false,
        code: "invalid_state",
      });
      expect((await queries.getRequestBilling(requestId)).charge).toBeNull();
      expect(await f.ledger.commitTerminal(fresh)).toMatchObject({
        ok: true,
        replayed: false,
        customer_atoms: "3",
        supplier_cost_atoms: "4",
      });
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([{ leased: false }, { leased: true }])(
  "symptom: no-output review books the reserved supplier price after measuring an authorized alternate tier (leased=$leased)",
  ({ leased }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const next = await prepare(f, leased);
      const card = await f.catalog.createPriceVersion({
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        ceilings: { input_tokens: "100", output_tokens: "100" },
        rates: {
          input_tokens: { numerator: "2", denominator: "1" },
          output_tokens: { numerator: "2", denominator: "1" },
        },
      });
      const tier = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
        model: "test",
        operation: "chat",
        rated_at: "2026-12-12T00:00:00Z",
        side: "SUPPLIER",
        currency: "USD",
      });
      const { requestId, attemptId } = await next(new Map([["priority", tier]]));
      const measured = makeChatCommit(f, requestId, attemptId, f.billingAccount.id, "4", "2", {
        cost_version_id: card.id,
        supplier_pricing_snapshot: tier,
        diagnostics: {
          request_id: requestId,
          attempt_id: attemptId,
          write_version: 1,
          details: { order: 1, channel: "test", upstream_service_tier: "priority" },
        },
      });
      const noOutput = (snapshot: PricingSnapshot) =>
        f.ledger.markUnknown(requestId, undefined, undefined, undefined, undefined, {
          reason: "NO_OUTPUT",
          measured: { ...measured, supplier_pricing_snapshot: snapshot },
        });
      await expect(
        noOutput({ ...tier, combined_multiplier: { numerator: "3", denominator: "1" } }),
      ).rejects.toThrow("Delivery review does not match the authorized attempt");
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("0");
      expect(await noOutput(tier)).toBe(true);
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("12");
      const decision = {
        request_id: requestId,
        action: "SETTLE" as const,
        billing_price_id: f.flatBillingPrice.id,
        usage: measured.usage,
        supplier_cost_atoms: "12",
        actor: "finance",
        reason: "confirmed delivery",
      };
      expect(
        await f.ledger.resolveRequest({
          ...decision,
          ...(leased ? { supplier_cost_version_id: card.id } : {}),
        }),
      ).toMatchObject({ replayed: false, state: "UNKNOWN_RESOLVED" });
      expect(
        await db`SELECT customer_atoms::text,supplier_cost_atoms::text,cost_version_id,
         pricing_snapshot->'supplier'->>'rate_card_id' AS tier_id
         FROM public.billing_charges WHERE request_id=${requestId}::uuid`,
      ).toEqual([
        {
          customer_atoms: "6",
          supplier_cost_atoms: "12",
          cost_version_id: card.id,
          tier_id: card.id,
        },
      ]);
      expect(
        await f.ledger.resolveRequest({ ...decision, supplier_cost_version_id: card.id }),
      ).toMatchObject({ replayed: true });
      await expect(
        f.ledger.resolveRequest({ ...decision, supplier_cost_version_id: f.costPrice.id }),
      ).rejects.toMatchObject({ code: "reconcile_required_conflict" });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe("12");
    }),
);
