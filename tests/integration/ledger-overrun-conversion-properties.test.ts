import { expect, test } from "bun:test";
import { createLedgerQueries } from "@gateway/ledger";
import { withLedgerDb } from "./ledger-fixture.ts";

const CASES = [
  {
    label: "cross-currency confirmed overrun higher than raw",
    customerCurrency: "JPY",
    supplierCurrency: "EUR",
    fxNum: 165n,
    fxDen: 1n,
    rawSupplierCost: 100n,
    confirmedCost: 145n,
    customerAtoms: 50_000n,
  },
  {
    label: "cross-currency confirmed overrun lower than raw with fractional FX",
    customerCurrency: "GBP",
    supplierCurrency: "EUR",
    fxNum: 85n,
    fxDen: 100n,
    rawSupplierCost: 200n,
    confirmedCost: 160n,
    customerAtoms: 1_000n,
  },
  {
    label: "same-currency confirmed overrun higher than raw",
    customerCurrency: "CAD",
    supplierCurrency: "CAD",
    fxNum: 1n,
    fxDen: 1n,
    rawSupplierCost: 120n,
    confirmedCost: 175n,
    customerAtoms: 500n,
  },
  {
    label: "cross-currency confirmed cost equal to raw",
    customerCurrency: "CHF",
    supplierCurrency: "SGD",
    fxNum: 67n,
    fxDen: 100n,
    rawSupplierCost: 300n,
    confirmedCost: 300n,
    customerAtoms: 1_000n,
  },
] as const;

test("property: symptom listCharges, getRequestBilling, and getFinanceSummary diverged on reviewed supplier overrun", () =>
  withLedgerDb(async (db) => {
    const queries = createLedgerQueries(db);
    for (const c of CASES) {
      const accountId = crypto.randomUUID();
      const walletId = crypto.randomUUID();
      const requestId = crypto.randomUUID();
      const chargeId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      const model = `overrun-prop-${c.customerCurrency.toLowerCase()}-${c.supplierCurrency.toLowerCase()}`;

      await db`
        INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency)
        VALUES (${accountId}, ${model}, ${c.customerCurrency}, 6000, 10000000, 1000)
      `;
      await db`
        INSERT INTO public.wallets (id, billing_account_id, currency)
        VALUES (${walletId}, ${accountId}, ${c.customerCurrency})
      `;
      if (c.customerCurrency !== c.supplierCurrency) {
        await db`
          INSERT INTO public.fx_rate_versions (
            id, base_currency, quote_currency, rate_numerator, rate_denominator,
            effective_from, source_digest
          ) VALUES (
            ${crypto.randomUUID()}, ${c.supplierCurrency}, ${c.customerCurrency},
            ${c.fxNum.toString()}, ${c.fxDen.toString()}, now() - interval '1 hour', ${`fx-${model}`}
          )
        `;
      }
      const supplierHolds = [
        {
          attempt_id: attemptId,
          account_id: crypto.randomUUID(),
          channel_id: crypto.randomUUID(),
          currency: c.supplierCurrency,
          cell_index: 0,
          held_atoms: "50",
          state: "SETTLED",
          overrun: {
            state: "REVIEWED",
            supplier_cost_atoms: c.rawSupplierCost.toString(),
            excess_atoms: (c.rawSupplierCost - 50n).toString(),
            confirmed_cost_atoms: c.confirmedCost.toString(),
            evidence_ref: "invoice-prop-1",
            reason: "Reconciled supplier invoice",
            actor: "admin-prop",
            reviewed_at: new Date().toISOString(),
          },
        },
      ];
      await db`
        INSERT INTO public.billing_holds (
          request_id, billing_account_id, wallet_id, operation, model, fingerprint,
          held_atoms, supplier_holds, state, expires_at
        ) VALUES (
          ${requestId}, ${accountId}, ${walletId}, 'chat', ${model}, 'overrun-prop',
          ${c.customerAtoms.toString()}, ${supplierHolds}::jsonb, 'SETTLED', now() + interval '1 hour'
        )
      `;
      await db`
        INSERT INTO public.billing_charges (
          id, request_id, billing_account_id, wallet_id, selected_attempt_id,
          model, operation, currency, usage_digest, customer_atoms, funded_atoms,
          debt_atoms, refunded_atoms, supplier_currency, supplier_cost_atoms, outcome, pricing_snapshot
        ) VALUES (
          ${chargeId}, ${requestId}, ${accountId}, ${walletId}, ${attemptId},
          ${model}, 'chat', ${c.customerCurrency}, ${"b".repeat(64)},
          ${c.customerAtoms.toString()}, ${c.customerAtoms.toString()}, 0, 0,
          ${c.supplierCurrency}, ${c.rawSupplierCost.toString()}, 'SETTLED', '{}'::jsonb
        )
      `;

      const expectedConverted =
        c.customerCurrency === c.supplierCurrency
          ? c.confirmedCost
          : (c.confirmedCost * c.fxNum + c.fxDen - 1n) / c.fxDen;
      const expectedMargin = c.customerAtoms - expectedConverted;

      const [listRes, reqRes, summaryRes] = await Promise.all([
        queries.listCharges({ request_id: requestId }),
        queries.getRequestBilling(requestId),
        queries.getFinanceSummary({ billing_account_id: accountId }),
      ]);

      expect(listRes.items, c.label).toHaveLength(1);
      expect(listRes.items[0]!.convertedSupplierCostAtoms, c.label).toBe(
        expectedConverted.toString(),
      );
      expect(reqRes.charge?.convertedSupplierCostAtoms, c.label).toBe(expectedConverted.toString());
      const bucket = summaryRes.by_currency.find((row) => row.currency === c.customerCurrency);
      expect(bucket, c.label).toBeDefined();
      expect(bucket!.supplier_cost_atoms, c.label).toBe(expectedConverted.toString());
      expect(bucket!.gross_margin_atoms, c.label).toBe(expectedMargin.toString());
      expect(
        BigInt(listRes.items[0]!.customerAtoms) -
          BigInt(listRes.items[0]!.convertedSupplierCostAtoms!),
        c.label,
      ).toBe(expectedMargin);
    }
  }));
