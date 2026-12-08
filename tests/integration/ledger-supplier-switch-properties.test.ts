import { expect, test } from "bun:test";
import type { PricingSnapshot, RateCard } from "@gateway/kernel";
import { migrate, type SupplierHoldEntry } from "@gateway/ledger";
import { createOutputBudgetClamper } from "../../apps/gateway/src/inference/output-clamping.ts";
import {
  migrateGatewayThrough,
  seedFixture,
  seedLegacyCashCredit,
  withLedgerDb,
} from "./ledger-fixture.ts";

function snapshot(card: RateCard): PricingSnapshot {
  return {
    version: 1,
    rated_at: "2026-01-01T00:00:00.000Z",
    side: card.side,
    currency: card.currency,
    base_currency: card.currency,
    rate_card_id: card.id,
    basis: card.basis,
    effective_card: card,
    matched_matrix_index: null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    combined_multiplier: { numerator: "1", denominator: "1" },
  };
}

test("symptom: a stale supplier switch reserves a second active attempt and can change the held model", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "stale-fallback",
      amount_atoms: "1000",
      kind: "CASH",
    });
    for (const nextAtoms of ["80", "150"]) {
      const request = crypto.randomUUID();
      const first = crypto.randomUUID();
      const active = crypto.randomUUID();
      const hold = await f.ledger.acquireHold({
        request_id: request,
        attempt_id: first,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "stale-fallback",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "30",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      });
      expect(hold.ok).toBe(true);
      const input = {
        request_id: request,
        failed_attempt_id: first,
        failed_outcome: "FAILED" as const,
        next_attempt_id: active,
        next_model: "backup",
        next_account_id: f.accountB.id,
        next_channel_id: f.channelB.id,
        next_currency: "USD",
        next_supplier_atoms: "40",
        required_customer_atoms: nextAtoms,
      };
      expect(await f.ledger.switchSupplierAttempt(input)).toMatchObject({
        ok: true,
        held_atoms: nextAtoms,
      });
      const balance = await f.ledger.getWallet(f.billingAccount.id, "PTS");
      for (const fallback of [
        { next_model: "later", required_customer_atoms: "120" },
        { failed_outcome: "FAILED" as const },
        { failed_outcome: "UNKNOWN" as const },
      ]) {
        const { next_model: _, required_customer_atoms: __, ...attempt } = input;
        const result = await f.ledger.switchSupplierAttempt({
          ...attempt,
          next_attempt_id: crypto.randomUUID(),
          next_account_id: f.accountC.id,
          next_channel_id: f.channelC.id,
          ...fallback,
        });
        expect(result).toMatchObject({ ok: false, code: "hold_not_active" });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(balance);
        expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("40");
        expect((await f.ledger.getSupplierBalance(f.accountC.id, "USD")).reserved_atoms).toBe("0");
        const [row] = await db<{ model: string; supplier_holds: SupplierHoldEntry[] }[]>`
          SELECT model, supplier_holds FROM public.billing_holds WHERE request_id = ${request}
        `;
        expect(row?.model).toBe("backup");
        expect(row?.supplier_holds.map(({ attempt_id, state }) => [attempt_id, state])).toEqual([
          [first, "RELEASED"],
          [active, "HELD"],
        ]);
      }
      expect(await f.ledger.releaseHold(request)).toBe(true);
    }
  }));

test.each([
  ["queued rebound", "FAILED", false, true],
  ["single rebound", "FAILED", true, true],
  ["queued ambiguous", "UNKNOWN", false, false],
  ["single new cell", "FAILED", true, false],
] as const)(
  "property: %s preserves fallback price evidence and supplier allocation",
  (_, failedOutcome, single, rebound) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "fallback-evidence",
        amount_atoms: "500",
        kind: "CASH",
      });
      const customer = snapshot({
        id: f.billingPrice.id,
        side: "CUSTOMER",
        currency: "PTS",
        basis: "PROVIDER_USAGE",
        rates: f.billingPrice.rates,
        ceilings: { input_tokens: "100" },
      });
      const supplier = snapshot({
        id: f.costPrice.id,
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: f.costPrice.rates,
        ceilings: { input_tokens: "100" },
      });
      const adjustment = { override_id: null, discount_numerator: "3", discount_denominator: "4" };
      const target = rebound ? f.channelA : f.channelB;

      for (const withPrice of [false, true]) {
        const requestId = crypto.randomUUID();
        const first = crypto.randomUUID();
        const next = crypto.randomUUID();
        expect(
          await f.ledger.acquireHold({
            request_id: requestId,
            attempt_id: first,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "supplier-switch-evidence",
            customer_atoms: "100",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "37",
            expires_at: new Date(Date.now() + 30_000).toISOString(),
          }),
        ).toMatchObject({ ok: true, held_atoms: "100" });

        const switched = await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: first,
          failed_outcome: failedOutcome,
          next_attempt_id: next,
          next_account_id: target.account_id,
          next_channel_id: target.id,
          next_currency: "USD",
          next_supplier_atoms: rebound ? "37" : "41",
          ...(single ? { required_customer_atoms: "100" } : {}),
          ...(withPrice
            ? {
                next_supplier_cost_version_id: f.costPrice.id,
                next_customer_price_version_id: f.billingPrice.id,
                next_customer_price_adjustment: adjustment,
                next_customer_pricing_snapshot: customer,
                next_supplier_pricing_snapshot: supplier,
              }
            : { next_customer_price_adjustment: adjustment }),
        });
        expect(switched).toMatchObject({ ok: true, held_atoms: "100" });
        if (!switched.ok) throw new Error(switched.code);

        const [stored] = await db<{ supplier_holds: SupplierHoldEntry[] }[]>`
          SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}
        `;
        const holds = stored!.supplier_holds;
        expect(holds).toHaveLength(2);
        expect(holds[0]).toMatchObject({
          attempt_id: first,
          state: failedOutcome === "FAILED" ? "RELEASED" : "UNKNOWN",
        });
        if (rebound) expect(holds[0]!.cell).toBe(switched.next_cell);
        expect(holds[1]).toEqual({
          attempt_id: next,
          account_id: target.account_id,
          channel_id: target.id,
          currency: "USD",
          cell: switched.next_cell,
          held_atoms: rebound ? "37" : "41",
          state: "HELD",
          ...(withPrice
            ? {
                cost_version_id: f.costPrice.id,
                customer_price_version_id: f.billingPrice.id,
                customer_price_adjustment: adjustment,
                customer_pricing_snapshot: customer,
                supplier_pricing_snapshot: supplier,
              }
            : {}),
        });
        expect(await f.ledger.releaseHold(requestId)).toBe(true);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([
  { path: "queued rebound", outcome: "FAILED", single: false, rebound: true },
  { path: "queued ambiguous", outcome: "UNKNOWN", single: false, rebound: false },
  { path: "single", outcome: "FAILED", single: true, rebound: false },
] as const)(
  "symptom: a deadlock rejects a $path supplier switch instead of retrying it",
  ({ outcome, single, rebound }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "deadlock-switch",
        amount_atoms: "500",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const first = crypto.randomUUID();
      const next = crypto.randomUUID();
      const target = rebound ? f.channelA : f.channelB;
      const nextAtoms = rebound ? "37" : "41";
      expect(
        await f.ledger.acquireHold({
          request_id: requestId,
          attempt_id: first,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "deadlock-switch",
          customer_atoms: "100",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "37",
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });

      let switching: Promise<unknown> | undefined;
      await db.begin(async (tx) => {
        await tx`SET LOCAL deadlock_timeout = '10s'`;
        await tx`
          SELECT id FROM public.upstream_accounts WHERE id = ${target.account_id} FOR UPDATE
        `;
        switching = f.ledger
          .switchSupplierAttempt({
            request_id: requestId,
            failed_attempt_id: first,
            failed_outcome: outcome,
            next_attempt_id: next,
            next_account_id: target.account_id,
            next_channel_id: target.id,
            next_currency: "USD",
            next_supplier_atoms: nextAtoms,
            ...(single ? { required_customer_atoms: "100" } : {}),
          })
          .catch((error: unknown) => error);
        const deadline = performance.now() + 900;
        for (;;) {
          const waiting = await db`
            SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%FROM public.upstream_accounts%'
          `;
          if (waiting.length > 0) break;
          if (performance.now() > deadline) throw new Error("Switch never waited for the account");
          await Bun.sleep(5);
        }
        await tx`
          SELECT request_id FROM public.billing_holds
          WHERE request_id = ${requestId} FOR NO KEY UPDATE
        `;
      });

      expect(await switching).toMatchObject({ ok: true, held_atoms: "100" });
      const [stored] = await db<{ supplier_holds: SupplierHoldEntry[] }[]>`
        SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}
      `;
      expect(
        stored!.supplier_holds.map((hold) => [hold.attempt_id, hold.state, hold.held_atoms]),
      ).toEqual([
        [first, outcome === "FAILED" ? "RELEASED" : "UNKNOWN", "37"],
        [next, "HELD", nextAtoms],
      ]);
      expect(await f.ledger.getSupplierBalance(target.account_id, "USD")).toMatchObject({
        reserved_atoms: nextAtoms,
      });
      expect(await f.ledger.releaseHold(requestId)).toBe(true);
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
    }),
);

test.each([
  { state: "settled debt", held: 512n, debt: 1n },
  { state: "settled debt", held: 4096n, debt: 37n },
  { state: "historical pure credit", held: 1024n, debt: 0n },
] as const)(
  "symptom: $state prevents same-model failover clamped to the original $held-atom hold",
  ({ state, held, debt }) => {
    const legacy = state === "historical pure credit";
    return withLedgerDb(
      async (db) => {
        const f = await seedFixture(db);
        const billing = { billing_account_id: f.billingAccount.id, currency: "PTS" };
        await f.ledger.creditWallet({
          ...billing,
          external_ref: "fallback-funding",
          amount_atoms: String(held),
          kind: legacy ? "GRANT" : "CASH",
          ...(legacy ? { models: ["unrelated-model"] } : {}),
        });
        await f.ledger.configureWalletCredit({
          ...billing,
          expected_version: "0",
          credit_limit_atoms: String(legacy ? held : debt),
        });

        const acquire = (customerAtoms: bigint) => {
          const input = {
            ...billing,
            request_id: crypto.randomUUID(),
            attempt_id: crypto.randomUUID(),
            operation: "chat" as const,
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "fallback-funding",
            customer_atoms: String(customerAtoms),
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "50",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          };
          return { input, result: f.ledger.acquireHold(input) };
        };
        const original = acquire(legacy ? 0n : held);
        expect(await original.result).toMatchObject({ ok: true });
        if (legacy) {
          await db.begin(async (tx) => {
            await tx`UPDATE public.billing_holds SET held_atoms = ${String(held)}::numeric,
            credit_atoms = ${String(held)}::numeric WHERE request_id = ${original.input.request_id}`;
            await tx`UPDATE public.wallets SET credit_reserved_atoms = ${String(held)}::numeric
            WHERE billing_account_id = ${f.billingAccount.id} AND currency = 'PTS'`;
          });
          await migrate(db);
        } else {
          const debtor = acquire(0n);
          expect(await debtor.result).toMatchObject({ ok: true });
          expect(
            await f.ledger.commitTerminal({
              request_id: debtor.input.request_id,
              billing_account_id: f.billingAccount.id,
              selected_attempt_id: debtor.input.attempt_id,
              channel_id: f.channelA.id,
              billing_price_id: f.flatBillingPrice.id,
              cost_version_id: f.costPrice.id,
              usage: { input_tokens: String(debt), output_tokens: "0" },
              billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
              billing_basis: "PROVIDER_USAGE",
              supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
              supplier_currency: "USD",
            }),
          ).toMatchObject({ ok: true, customer_atoms: String(debt), debt_atoms: String(debt) });
        }

        const before = await f.ledger.getWallet(f.billingAccount.id, "PTS");
        expect(before).toMatchObject({
          reserved_atoms: String(legacy ? 0n : held),
          credit_reserved_atoms: String(legacy ? held : 0n),
          debt_atoms: String(debt),
          freeze_reason: null,
        });
        const fallback = {
          request_id: original.input.request_id,
          failed_attempt_id: original.input.attempt_id,
          failed_outcome: "FAILED" as const,
          next_account_id: f.accountB.id,
          next_channel_id: f.channelB.id,
          next_currency: "USD",
          next_supplier_atoms: "100",
          required_customer_atoms: String(held + 1n),
        };
        expect(
          await f.ledger.switchSupplierAttempt({
            ...fallback,
            next_attempt_id: crypto.randomUUID(),
          }),
        ).toMatchObject({ ok: false, code: "insufficient_balance" });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(before);
        expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("0");

        expect(
          await f.ledger.switchSupplierAttempt({
            ...fallback,
            next_attempt_id: crypto.randomUUID(),
            clamp_to_budget: createOutputBudgetClamper({
              operation: "chat",
              body: { max_tokens: Number(held + 1n) },
              requestedOutputBound: Number(held + 1n),
              minClampedOutputTokens: 512,
              originalSupplierAtoms: 100n,
              quoteForBound: (bound) => ({
                customerAtoms: String(bound),
                supplierAtoms: BigInt(bound) > held ? "100" : "73",
              }),
            })!,
          }),
        ).toMatchObject({
          ok: true,
          held_atoms: String(held),
          effective_output_bound: Number(held),
        });
        expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(before);
        expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).reserved_atoms).toBe("0");
        expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("73");
        expect(await f.ledger.releaseHold(original.input.request_id)).toBe(true);
        expect(await f.ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      },
      legacy ? (db) => migrateGatewayThrough(db, 2026120503) : migrate,
    );
  },
);

test.each(["reserved", "available"] as const)(
  "symptom: fallback beyond the wallet's 38-digit %s limit aborts in PostgreSQL",
  (field) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const max = 10n ** 38n - 1n;
      const crossModel = field === "available";
      const wallet = { billing_account_id: f.billingAccount.id, currency: "PTS" };
      await f.ledger.creditWallet({
        ...wallet,
        external_ref: "reservation-near-limit",
        amount_atoms: String(max - 20n),
        kind: "CASH",
      });
      const acquire = async (amount: bigint) => {
        const request = crypto.randomUUID();
        const attempt = crypto.randomUUID();
        expect(
          await f.ledger.acquireHold({
            ...wallet,
            request_id: request,
            attempt_id: attempt,
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "reservation-near-limit",
            customer_atoms: String(amount),
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "50",
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true, held_atoms: String(amount) });
        return { request, attempt };
      };
      if (!crossModel) await acquire(max - 80n);
      const { request, attempt } = await acquire(60n);
      await seedLegacyCashCredit(
        db,
        wallet.billing_account_id,
        wallet.currency,
        crossModel ? 80n : 70n,
      );
      if (!crossModel) {
        await f.ledger.configureWalletCredit({
          ...wallet,
          expected_version: "0",
          credit_limit_atoms: "100",
        });
      }

      const before = await f.ledger.getWallet(f.billingAccount.id, "PTS");
      expect(before).toMatchObject({
        available_atoms: crossModel ? String(max) : "70",
        reserved_atoms: crossModel ? "60" : String(max - 20n),
      });
      const switchTo = (amount: string, clamp = false) =>
        f.ledger.switchSupplierAttempt({
          request_id: request,
          failed_attempt_id: attempt,
          failed_outcome: "FAILED",
          next_attempt_id: crypto.randomUUID(),
          next_account_id: f.accountB.id,
          next_channel_id: f.channelB.id,
          next_currency: "USD",
          next_supplier_atoms: "73",
          required_customer_atoms: amount,
          ...(clamp
            ? {
                clamp_to_budget: createOutputBudgetClamper({
                  operation: "chat",
                  body: { max_tokens: Number(amount) },
                  requestedOutputBound: Number(amount),
                  minClampedOutputTokens: 1,
                  originalSupplierAtoms: 73n,
                  quoteForBound: (bound) => ({ customerAtoms: String(bound), supplierAtoms: "73" }),
                })!,
              }
            : {}),
          ...(crossModel ? { next_model: "backup" } : {}),
        });
      expect(await switchTo(String(max + 1n))).toMatchObject({ ok: false, code: "invalid_amount" });
      expect(await switchTo(crossModel ? "59" : "81")).toMatchObject({
        ok: false,
        code: "invalid_amount",
      });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toEqual(before);
      expect((await f.ledger.getSupplierBalance(f.accountB.id, "USD")).reserved_atoms).toBe("0");
      if (crossModel) {
        expect(await switchTo("59", true)).toMatchObject({ ok: false, code: "invalid_amount" });
        expect(await switchTo("60")).toMatchObject({ ok: true, held_atoms: "60" });
      } else {
        expect(await switchTo("81", true)).toMatchObject({
          ok: true,
          held_atoms: "80",
          effective_output_bound: 80,
        });
      }
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: crossModel ? String(max) : "50",
        reserved_atoms: crossModel ? "60" : String(max),
      });
      expect(await f.ledger.auditConservation()).toMatchObject({
        ok: true,
        open_holds: crossModel ? 1 : 2,
      });
    }),
);

test.each([
  { sameSupplier: true, outcome: "FAILED", storedId: undefined },
  { sameSupplier: false, outcome: "FAILED", storedId: undefined },
  { sameSupplier: false, outcome: "UNKNOWN", storedId: "recorded-id" },
] as const)(
  "supplier switch preserves the previous provider ID for $outcome with same supplier=$sameSupplier",
  ({ sameSupplier, outcome, storedId }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "fallback-provider-id",
        amount_atoms: "1000",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const first = crypto.randomUUID();
      const next = crypto.randomUUID();
      expect(
        await f.ledger.acquireHold({
          request_id: requestId,
          attempt_id: first,
          billing_account_id: f.billingAccount.id,
          currency: "PTS",
          operation: "chat",
          model: "gpt-4o",
          idempotency_key: null,
          fingerprint: "",
          customer_atoms: "100",
          supplier_account_id: f.accountA.id,
          supplier_channel_id: f.channelA.id,
          supplier_currency: "USD",
          supplier_atoms: "30",
          expires_at: new Date(Date.now() + 30_000).toISOString(),
        }),
      ).toMatchObject({ ok: true });
      if (storedId) await f.ledger.rememberProviderRequestId(requestId, first, storedId);
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: first,
          failed_outcome: outcome,
          failed_provider_request_id: "switch-id",
          next_attempt_id: next,
          next_account_id: sameSupplier ? f.accountA.id : f.accountB.id,
          next_channel_id: sameSupplier ? f.channelA.id : f.channelB.id,
          next_currency: "USD",
          next_supplier_atoms: "30",
        }),
      ).toMatchObject({ ok: true });
      const [row] = await db<{ supplier_holds: SupplierHoldEntry[] }[]>`
        SELECT supplier_holds FROM public.billing_holds WHERE request_id = ${requestId}
      `;
      expect(row?.supplier_holds).toMatchObject([
        {
          attempt_id: first,
          state: outcome === "FAILED" ? "RELEASED" : "UNKNOWN",
          provider_request_id: storedId ?? "switch-id",
        },
        { attempt_id: next, state: "HELD" },
      ]);
    }),
);
