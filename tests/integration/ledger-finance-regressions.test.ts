import { expect, test } from "bun:test";
import { SQL } from "bun";
import { createLedgerQueries, migrate } from "@gateway/ledger";
import { migrateGatewayThrough, seedFixture, withLedgerDb } from "./ledger-fixture.ts";

async function fundedRequest(f: Awaited<ReturnType<typeof seedFixture>>, supplierCurrency = "USD") {
  const requestId = crypto.randomUUID();
  const attemptId = crypto.randomUUID();
  const credit = (kind: "CASH" | "GRANT", amount: string) =>
    f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: crypto.randomUUID(),
      amount_atoms: amount,
      kind,
    });
  await credit("CASH", "100");
  expect(
    await f.ledger.acquireHold({
      request_id: requestId,
      attempt_id: attemptId,
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: requestId,
      customer_atoms: "100",
      supplier_account_id: f.accountA.id,
      supplier_channel_id: f.channelA.id,
      supplier_currency: supplierCurrency,
      supplier_atoms: "100",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
  ).toMatchObject({ ok: true });
  const settle = (
    amount: string,
    selectedAttempt = attemptId,
    channel = f.channelA.id,
    price = f.costPrice,
  ) =>
    f.ledger.commitTerminal({
      request_id: requestId,
      selected_attempt_id: selectedAttempt,
      channel_id: channel,
      billing_price_id: f.flatBillingPrice.id,
      cost_version_id: price.id,
      usage: { input_tokens: amount, output_tokens: "0" },
      billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
      billing_basis: "PROVIDER_USAGE",
      supplier_pricing: { currency: supplierCurrency, rates: price.rates },
      supplier_currency: supplierCurrency,
    });
  return { credit, settle, requestId, attemptId };
}

test.each([
  { billed: "101", grant: "1", debt: "1" },
  { billed: "120", grant: "25", debt: "20" },
  { billed: "175", grant: "40", debt: "75" },
])("symptom: a grant of $grant pays outstanding cash debt of $debt", ({ billed, grant, debt }) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { credit, settle } = await fundedRequest(f);
    expect(await settle(billed)).toMatchObject({ ok: true, debt_atoms: debt });
    await credit("GRANT", grant);
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      debt_atoms: debt,
      available_atoms: grant,
    });
    expect(await f.ledger.collectAllDebts()).toBe(0);
    await credit("CASH", debt);
    expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
      debt_atoms: "0",
      available_atoms: grant,
    });
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }),
);

test.each(["RELEASE", "SETTLE"] as const)(
  "symptom: finance %s can finalize an active customer and supplier hold",
  (action) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { requestId, settle } = await fundedRequest(f);
      const release = {
        request_id: requestId,
        action: "RELEASE" as const,
        reason: "Unconfirmed",
        actor: "finance",
      };
      const attempted = await f.ledger
        .resolveRequest({
          ...release,
          action,
          billing_price_id: f.flatBillingPrice.id,
          supplier_cost_version_id: f.costPrice.id,
          supplier_cost_atoms: "50",
          usage: { input_tokens: "100", output_tokens: "0" },
        })
        .catch((error: unknown) => error);
      expect(attempted).toMatchObject({ code: "reconcile_required_conflict" });
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        reserved_atoms: "100",
      });
      expect(await f.ledger.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "100",
      });
      expect(await settle("100")).toMatchObject({
        ok: true,
        customer_atoms: "100",
        supplier_cost_atoms: "50",
      });
      const waiting = await fundedRequest(f);
      expect(await f.ledger.markUnknown(waiting.requestId)).toBe(true);
      expect(
        await f.ledger.resolveRequest({ ...release, request_id: waiting.requestId }),
      ).toMatchObject({
        replayed: false,
        state: "RELEASED",
      });
    }),
);

test.each(
  [1, 4, 37, 99].flatMap(
    (amount) =>
      [
        [amount, -amount],
        [-amount, amount],
      ] as const,
  ),
)("symptom: charge adjustment %i then %i succeeds under one external reference", (first, second) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { settle, requestId } = await fundedRequest(f);
    const charge = await settle("100");
    expect(charge).toMatchObject({ ok: true });
    if (!charge.ok) throw new Error("Expected a charge");
    const input = {
      charge_id: charge.charge_id!,
      external_ref: "adjust-one",
      reason: "Correction",
    };
    const applied = await f.ledger.adjustCharge({ ...input, delta_atoms: String(first) });
    expect(applied).toMatchObject({ replayed: false, delta_atoms: String(first) });
    await expect(
      f.ledger.adjustCharge({ ...input, delta_atoms: String(second) }),
    ).rejects.toMatchObject({
      code: "adjustment_conflict",
    });
    expect(await f.ledger.adjustCharge({ ...input, delta_atoms: String(first) })).toMatchObject({
      operation_id: applied.operation_id,
      replayed: true,
      delta_atoms: String(first),
    });
    expect((await createLedgerQueries(db).getRequestBilling(requestId)).charge).toMatchObject({
      customerAtoms: String(100 + Math.max(0, first)),
      refundedAtoms: String(Math.max(0, -first)),
    });
  }),
);

test("a standalone refund keeps its operation reference separate from a positive adjustment", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const { settle, requestId } = await fundedRequest(f);
    const charge = await settle("100");
    if (!charge.ok) throw new Error("Expected a charge");
    const input = {
      charge_id: charge.charge_id!,
      external_ref: "refund-and-adjust",
      reason: "Correction",
    };
    expect(await f.ledger.refundCharge({ ...input, amount_atoms: "4" })).toMatchObject({
      replayed: false,
      refunded_atoms: "4",
    });
    expect(await f.ledger.adjustCharge({ ...input, delta_atoms: "7" })).toMatchObject({
      replayed: false,
      delta_atoms: "7",
    });
    await expect(f.ledger.adjustCharge({ ...input, delta_atoms: "-4" })).rejects.toMatchObject({
      code: "adjustment_conflict",
    });
    expect((await createLedgerQueries(db).getRequestBilling(requestId)).charge).toMatchObject({
      customerAtoms: "107",
      refundedAtoms: "4",
    });
  }));

test.each([
  [1, -37],
  [4, -4],
  [-19, 73],
] as const)(
  "symptom: opposite charge adjustments %i and %i both win under one reference",
  (first, second) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle, requestId } = await fundedRequest(f);
      const charge = await settle("100");
      expect(charge).toMatchObject({ ok: true });
      if (!charge.ok) throw new Error("Expected a charge");
      const input = {
        charge_id: charge.charge_id!,
        external_ref: "racing-adjustment",
        reason: "Correction",
      };
      const [a, b] = await Promise.allSettled([
        f.ledger.adjustCharge({ ...input, delta_atoms: String(first) }),
        f.ledger.adjustCharge({ ...input, delta_atoms: String(second) }),
      ]);
      expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
      const rejected = a.status === "rejected" ? a : b;
      expect(rejected).toMatchObject({ reason: { code: "adjustment_conflict" } });
      const winner = a.status === "fulfilled" ? first : second;
      const receipt =
        a.status === "fulfilled" ? a.value : b.status === "fulfilled" ? b.value : null;
      expect(receipt).not.toBeNull();
      expect(await f.ledger.adjustCharge({ ...input, delta_atoms: String(winner) })).toMatchObject({
        operation_id: receipt!.operation_id,
        replayed: true,
      });
      expect((await createLedgerQueries(db).getRequestBilling(requestId)).charge).toMatchObject({
        customerAtoms: String(100 + Math.max(0, winner)),
        refundedAtoms: String(Math.max(0, -winner)),
      });
    }),
);

test.each([1, 49, 50, 51, 80])(
  "symptom: financial summary omits %i atoms from a separately settled supplier attempt",
  (separateCost) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      for (const accountId of [f.accountA.id, f.accountB.id]) {
        await f.ledger.rechargeSupplier({
          account_id: accountId,
          currency: "PTS",
          amount_atoms: "1000000",
          external_ref: crypto.randomUUID(),
        });
      }
      const price = await f.catalog.createPriceVersion({
        side: "SUPPLIER",
        currency: "PTS",
        basis: "PROVIDER_USAGE",
        rates: f.costPrice.rates,
      });
      const { requestId, attemptId, settle } = await fundedRequest(f, "PTS");
      const nextAttemptId = crypto.randomUUID();
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: attemptId,
          failed_outcome: "UNKNOWN",
          next_attempt_id: nextAttemptId,
          next_account_id: f.accountB.id,
          next_channel_id: f.channelB.id,
          next_currency: "PTS",
          next_supplier_atoms: "60",
          next_supplier_cost_version_id: price.id,
        }),
      ).toMatchObject({ ok: true });
      expect(await settle("100", nextAttemptId, f.channelB.id, price)).toMatchObject({
        ok: true,
        supplier_cost_atoms: "50",
      });
      const resolution = {
        request_id: requestId,
        attempt_id: attemptId,
        action: "SETTLE" as const,
        supplier_cost_atoms: String(separateCost),
        evidence_ref: `invoice-${separateCost}`,
        reason: "Supplier invoice",
        actor: "finance",
      };
      expect(await f.ledger.resolveSupplierAttempt(resolution)).toMatchObject({
        ok: true,
        replayed: false,
      });
      expect(await f.ledger.resolveSupplierAttempt(resolution)).toMatchObject({
        ok: true,
        replayed: true,
      });
      const summary = await createLedgerQueries(db).getFinanceSummary({
        billing_account_id: f.billingAccount.id,
      });
      const totalCost = String(50 + separateCost);
      const margin = String(50 - separateCost);
      expect(summary.by_currency).toEqual([
        expect.objectContaining({
          currency: "PTS",
          charge_count: 1,
          customer_billed_atoms: "100",
          supplier_cost_atoms: totalCost,
          gross_margin_atoms: margin,
        }),
      ]);
      expect(summary.by_model).toMatchObject([
        { key: "gpt-4o", supplier_cost_atoms: totalCost, gross_margin_atoms: margin },
      ]);
      expect(summary.by_billing_account).toMatchObject([
        { key: f.billingAccount.id, supplier_cost_atoms: totalCost, gross_margin_atoms: margin },
      ]);
      expect(summary.by_channel).toHaveLength(2);
      expect(summary.by_channel).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: f.channelA.id,
            charge_count: 0,
            supplier_cost_atoms: String(separateCost),
            gross_margin_atoms: String(-separateCost),
          }),
          expect.objectContaining({
            key: f.channelB.id,
            charge_count: 1,
            supplier_cost_atoms: "50",
            gross_margin_atoms: "50",
          }),
        ]),
      );
    }),
);

test.each([
  ["100", "50"],
  ["80", "40"],
])(
  "symptom: a supplier cost without an FX rate is reported as zero",
  (customerAmount, supplierAmount) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle } = await fundedRequest(f);
      expect(await settle(customerAmount)).toMatchObject({
        ok: true,
        supplier_cost_atoms: supplierAmount,
      });
      const report = () =>
        createLedgerQueries(db).getFinanceSummary({ billing_account_id: f.billingAccount.id });
      const before = await report();
      const unknown = {
        supplier_cost_atoms: null,
        gross_margin_atoms: null,
        unconverted_supplier_currencies: ["USD"],
      };
      for (const rows of [
        before.by_currency,
        before.by_model,
        before.by_billing_account,
        before.by_channel,
      ])
        expect(rows).toMatchObject([unknown]);
      await f.catalog.createFxRateVersion({
        base_currency: "USD",
        quote_currency: "PTS",
        effective_from: new Date(Date.now() - 60_000).toISOString(),
        rate_numerator: "3",
        rate_denominator: "1",
      });
      const resolved = await report();
      expect(resolved.by_currency).toMatchObject([
        {
          supplier_cost_atoms: String(3n * BigInt(supplierAmount)),
          gross_margin_atoms: String(-BigInt(supplierAmount)),
          unconverted_supplier_currencies: [],
        },
      ]);
    }),
);

test.each([
  ["4", "7", "3"],
  ["8", "3", "-5"],
])(
  "symptom: negative charge adjustments are omitted from the net adjustment report",
  (negative, positive, net) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle } = await fundedRequest(f);
      const charge = await settle("100");
      if (!charge.ok) throw new Error("Expected a charge");
      const input = { charge_id: charge.charge_id!, reason: "Correction" };
      await f.ledger.adjustCharge({ ...input, external_ref: "plus", delta_atoms: positive });
      await f.ledger.adjustCharge({ ...input, external_ref: "minus", delta_atoms: "-" + negative });
      await f.ledger.refundCharge({ ...input, external_ref: "separate", amount_atoms: "23" });
      const summary = await createLedgerQueries(db).getFinanceSummary({
        billing_account_id: f.billingAccount.id,
      });
      expect(summary.by_currency).toMatchObject([{ customer_adjustment_net_atoms: net }]);
    }),
);

test.each(["1", "20"])(
  "symptom: refunding the whole debt of %s leaves the charge in DEBT status",
  (debt) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle, requestId } = await fundedRequest(f);
      const charge = await settle(String(100n + BigInt(debt)));
      expect(charge).toMatchObject({ ok: true, outcome: "DEBT", debt_atoms: debt });
      if (!charge.ok) throw new Error("Expected a charge");
      await f.ledger.refundCharge({
        charge_id: charge.charge_id!,
        external_ref: "waive",
        amount_atoms: debt,
        reason: "Waive unpaid debt",
      });
      expect((await createLedgerQueries(db).getRequestBilling(requestId)).charge).toMatchObject({
        outcome: "SETTLED",
        debtAtoms: "0",
        fundedAtoms: "100",
        refundedAtoms: debt,
      });
    }),
);

test("a concurrent finance report projects one committed prefix across all grouping dimensions", () =>
  withLedgerDb(async (db, dbUrl) => {
    const f = await seedFixture(db);
    await f.catalog.createFxRateVersion({
      base_currency: "USD",
      quote_currency: "PTS",
      rate_numerator: "2",
      rate_denominator: "1",
      effective_from: "2025-01-01T00:00:00Z",
    });
    const [opening, first, second] = await Promise.all([
      fundedRequest(f),
      fundedRequest({ ...f, accountA: f.accountB, channelA: f.channelB }),
      fundedRequest({ ...f, accountA: f.accountC, channelA: f.channelC }),
    ]);
    expect(await opening.settle("31")).toMatchObject({
      ok: true,
      customer_atoms: "31",
      supplier_cost_atoms: "16",
    });
    await using reportDb = new SQL(dbUrl, { max: 1 });
    const [reader] = await reportDb<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    const report = () =>
      createLedgerQueries(reportDb).getFinanceSummary({ billing_account_id: f.billingAccount.id });
    const signature = (result: Awaited<ReturnType<typeof report>>) => {
      const amounts = (row: {
        charge_count: number;
        customer_billed_atoms: string;
        supplier_cost_atoms: string | null;
      }) => [row.charge_count, row.customer_billed_atoms, row.supplier_cost_atoms] as const;
      return {
        currency: result.by_currency.map(amounts),
        model: result.by_model.map(amounts),
        account: result.by_billing_account.map(amounts),
        channels: result.by_channel
          .map((row) => [row.key, amounts(row)] as const)
          .sort((a, b) => a[0].localeCompare(b[0])),
      };
    };
    const channelTotals = [
      [f.channelA.id, [1, "31", "32"]],
      [f.channelB.id, [1, "69", "70"]],
      [f.channelC.id, [1, "39", "40"]],
    ] as const;
    const prefixes: ReturnType<typeof signature>[] = (
      [
        [1, "31", "32"],
        [2, "100", "102"],
        [3, "139", "142"],
      ] as const
    ).map((totals, index) => ({
      currency: [totals],
      model: [totals],
      account: [totals],
      channels: channelTotals.slice(0, index + 1).sort((a, b) => a[0].localeCompare(b[0])),
    }));
    expect(signature(await report())).toEqual(prefixes[0]!);
    const locked = Promise.withResolvers<number>();
    const unlock = Promise.withResolvers<void>();
    const blocker = db.begin(async (tx) => {
      await tx`LOCK TABLE public.funding_operations IN ACCESS EXCLUSIVE MODE`;
      const [writer] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      locked.resolve(writer!.pid);
      await unlock.promise;
    });
    let inProgress: ReturnType<typeof report> | undefined;
    try {
      const writerPid = await Promise.race([locked.promise, blocker]);
      inProgress = report();
      const deadline = performance.now() + 4000;
      while (true) {
        const [waiting] = await db`
          SELECT 1 WHERE ${writerPid} = ANY(pg_blocking_pids(${reader!.pid}))
        `;
        if (waiting) break;
        if (performance.now() >= deadline)
          throw new Error("Finance report did not reach the funding read");
        await Bun.sleep(15);
      }
      expect(await first.settle("69")).toMatchObject({
        ok: true,
        customer_atoms: "69",
        supplier_cost_atoms: "35",
      });
      expect(await second.settle("39")).toMatchObject({
        ok: true,
        customer_atoms: "39",
        supplier_cost_atoms: "20",
      });
      unlock.resolve();
      await blocker;
      expect(prefixes).toContainEqual(signature(await inProgress));
      expect(signature(await report())).toEqual(prefixes[2]!);
    } finally {
      unlock.resolve();
      await Promise.all([blocker, inProgress?.catch(() => undefined)]);
    }
  }));

test.each(["refund first", "adjustment first", "concurrent"] as const)(
  "symptom: an independent refund and a negative adjustment share a receipt (%s)",
  (order) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle, requestId } = await fundedRequest(f);
      const charge = await settle("100");
      if (!charge.ok) throw new Error(charge.message);
      for (const amount of ["1", "4", "17"]) {
        const input = { charge_id: charge.charge_id!, external_ref: amount, reason: "Correction" };
        const refund = () => f.ledger.refundCharge({ ...input, amount_atoms: amount });
        const adjust = () => f.ledger.adjustCharge({ ...input, delta_atoms: "-" + amount });
        const [a, b] =
          order === "concurrent"
            ? await Promise.all([refund(), adjust()])
            : order === "refund first"
              ? [await refund(), await adjust()]
              : [await adjust(), await refund()];
        expect(a.replayed || b.replayed).toBe(false);
        expect(a.operation_id).not.toBe(b.operation_id);
        const [r, j] = await Promise.all([refund(), adjust()]);
        expect(r.replayed && j.replayed).toBe(true);
        expect([r.operation_id, j.operation_id].sort()).toEqual(
          [a.operation_id, b.operation_id].sort(),
        );
        await expect(
          f.ledger.adjustCharge({ ...input, delta_atoms: amount }),
        ).rejects.toMatchObject({ code: "adjustment_conflict" });
      }
      const queries = createLedgerQueries(db);
      expect((await queries.getRequestBilling(requestId)).charge).toMatchObject({
        refundedAtoms: "44",
      });
      expect(
        (await queries.getFinanceSummary({ billing_account_id: f.billingAccount.id })).by_currency,
      ).toMatchObject([{ customer_adjustment_net_atoms: "-22", net_customer_revenue_atoms: "56" }]);
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    }),
);

test.each([
  ["2", "3"],
  ["7", "2"],
])(
  "symptom: a flat price switches FX from %s to %s while awaiting settlement",
  (oldRate, newRate) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle, requestId } = await fundedRequest(f);
      const cutover = "2025-01-02T00:00:00Z";
      await db`UPDATE public.billing_holds SET created_at='2025-01-01T12:00:00Z' WHERE request_id=${requestId}`;
      const pair = { base_currency: "USD", quote_currency: "PTS", rate_denominator: "3" };
      await f.catalog.createFxRateVersion({
        ...pair,
        effective_from: "2025-01-01T00:00:00Z",
        effective_to: cutover,
        rate_numerator: oldRate,
      });
      await f.catalog.createFxRateVersion({
        ...pair,
        effective_from: cutover,
        rate_numerator: newRate,
      });
      expect(await settle("100")).toMatchObject({ ok: true, supplier_cost_atoms: "50" });
      const queries = createLedgerQueries(db);
      const filter = { billing_account_id: f.billingAccount.id };
      const report = await queries.getFinanceSummary({ ...filter, from: cutover });
      const expectedCost = oldRate === "2" ? "34" : "117";
      for (const rows of [
        report.by_currency,
        report.by_model,
        report.by_channel,
        report.by_billing_account,
      ]) {
        expect(rows).toMatchObject([
          {
            customer_billed_atoms: "100",
            supplier_cost_atoms: expectedCost,
            gross_margin_atoms: String(100n - BigInt(expectedCost)),
          },
        ]);
      }
      expect((await queries.getFinanceSummary({ ...filter, to: cutover })).by_model).toEqual([]);
    }),
);

test.each(["CASH", "GRANT"] as const)(
  "symptom: replay of a %s credit replaces its receipt with the current balance",
  (kind) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const input = {
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind,
        external_ref: "primary",
        amount_atoms: "83",
        reason: "Award",
      };
      const receipt = await f.ledger.creditWallet(input);
      await f.ledger.creditWallet({ ...input, external_ref: "other", amount_atoms: "17" });
      expect(await f.ledger.creditWallet(input)).toEqual({ ...receipt, replayed: true });
      for (const changed of [{ reason: "Different award" }, { amount_atoms: "84" }]) {
        await expect(f.ledger.creditWallet({ ...input, ...changed })).rejects.toMatchObject({
          code: "credit_external_ref_conflict",
        });
      }
      expect(await f.ledger.getWallet(input.billing_account_id, input.currency)).toMatchObject({
        available_atoms: "100",
      });
    }),
);

test("symptom: upgrading a historical negative adjustment can refund the charge a second time", () =>
  withLedgerDb(
    async (db) => {
      const f = await seedFixture(db);
      const { settle, requestId } = await fundedRequest(f);
      const charge = await settle("100");
      if (!charge.ok) throw new Error(charge.message);
      const inputs = ["marked", "unclassified", "auto-refund:async-task:manual-1"].map(
        (external_ref) => ({
          charge_id: charge.charge_id!,
          external_ref,
          reason: "Correction",
        }),
      );
      const receipts = [];
      for (const input of inputs) {
        const refund = await f.ledger.refundCharge({ ...input, amount_atoms: "4" });
        if (input.external_ref === "marked") {
          await db`UPDATE public.funding_operations SET payload='{"charge_adjustment":true}' WHERE id=${refund.operation_id}`;
        }
        receipts.push(refund.operation_id);
      }
      const oldPositive = await f.ledger.adjustCharge({ ...inputs[1]!, delta_atoms: "3" });
      await migrate(db);
      expect(await f.ledger.adjustCharge({ ...inputs[1]!, delta_atoms: "3" })).toMatchObject({
        replayed: true,
        operation_id: oldPositive.operation_id,
      });
      for (const [i, input] of inputs.entries()) {
        expect(await f.ledger.adjustCharge({ ...input, delta_atoms: "-4" })).toMatchObject({
          operation_id: receipts[i],
          replayed: true,
        });
        await expect(f.ledger.adjustCharge({ ...input, delta_atoms: "4" })).rejects.toMatchObject({
          code: "adjustment_conflict",
        });
      }
      expect(await f.ledger.refundCharge({ ...inputs[0]!, amount_atoms: "4" })).toMatchObject({
        replayed: false,
      });
      expect((await createLedgerQueries(db).getRequestBilling(requestId)).charge).toMatchObject({
        refundedAtoms: "16",
      });
      expect(
        (
          await createLedgerQueries(db).getFinanceSummary({
            billing_account_id: f.billingAccount.id,
          })
        ).by_currency,
      ).toMatchObject([{ customer_adjustment_net_atoms: "-1" }]);
    },
    (db) => migrateGatewayThrough(db, 2026120502),
  ));

test.each(["1", "23"])(
  "symptom: replay of a credit that paid %s of debt loses its collection receipt",
  (debt) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const { settle } = await fundedRequest(f);
      expect(await settle(String(100n + BigInt(debt)))).toMatchObject({
        ok: true,
        debt_atoms: debt,
      });
      const input = {
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH" as const,
        amount_atoms: String(BigInt(debt) + 2n),
        external_ref: "collect",
      };
      const receipt = await f.ledger.creditWallet(input);
      expect(receipt).toMatchObject({ debt_collected_charges: 1, available_atoms: "2" });
      await f.ledger.creditWallet({ ...input, external_ref: "other", amount_atoms: "5" });
      expect(await f.ledger.creditWallet(input)).toEqual({ ...receipt, replayed: true });
      expect(await f.ledger.getWallet(input.billing_account_id, input.currency)).toMatchObject({
        debt_atoms: "0",
        available_atoms: "7",
      });
    }),
);
