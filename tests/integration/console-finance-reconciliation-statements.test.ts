import { expect, test } from "bun:test";
import { parseDecimalToAtoms } from "@gateway/kernel";
import {
  accountId,
  adminAccess,
  apiKeyRaw,
  billingAccountId,
  channelId,
  h,
  registerFinanceFixture,
} from "./console-finance-fixture.ts";

registerFinanceFixture();

const atoms = (decimal: string) => parseDecimalToAtoms(decimal);

async function fetchAdminCsv(
  path: string,
): Promise<{ status: number; contentType: string; text: string }> {
  const response = await fetch(`${h.adminUrlHttp}${path}`, {
    headers: { authorization: `Bearer ${adminAccess}` },
  });
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    text: await response.text(),
  };
}

test("supplier and customer period statements reconcile exact double-entry balances across periods and stream full CSV exports", async () => {
  const topup = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${billingAccountId}/topups`,
    adminAccess,
    {
      external_ref: "stmt-topup-open",
      amount_decimal: "50",
      reason: "Opening cash topup",
    },
  );
  expect(topup.status).toBe(200);

  const grant = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${billingAccountId}/grants`,
    adminAccess,
    {
      external_ref: "stmt-grant-open",
      amount_decimal: "10",
      reason: "Opening grant",
    },
  );
  expect(grant.status).toBe(200);

  await Bun.sleep(20);
  const boundary = new Date().toISOString();
  await Bun.sleep(20);

  const supRecharge = await h.adminApi(
    "POST",
    `/admin/v1/upstream-accounts/${accountId}/recharges`,
    adminAccess,
    {
      currency: "USD",
      external_ref: "stmt-sup-recharge-1",
      amount_decimal: "25",
      reason: "Period supplier recharge",
    },
  );
  expect(supRecharge.status).toBe(200);

  const supAdjust = await h.adminApi(
    "POST",
    `/admin/v1/upstream-accounts/${accountId}/adjustments`,
    adminAccess,
    {
      currency: "USD",
      external_ref: "stmt-sup-adjust-1",
      delta_decimal: "-5",
      reason: "Period supplier billing correction",
    },
  );
  expect(supAdjust.status).toBe(200);

  const chat = await fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKeyRaw}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "audit-gpt",
      messages: [{ role: "user", content: "reconciliation statement check" }],
      max_tokens: 64,
    }),
  });
  expect(chat.status).toBe(200);
  await chat.json();

  const chargesRes = await h.adminApi<{
    items: { id: string; customer_atoms: string; supplier_cost_atoms: string }[];
  }>("GET", `/admin/v1/finance/charges?billing_account_id=${billingAccountId}`, adminAccess);
  expect(chargesRes.status).toBe(200);
  expect(chargesRes.data.items.length).toBeGreaterThanOrEqual(1);
  const charge = chargesRes.data.items[0]!;
  expect(BigInt(charge.customer_atoms)).toBeGreaterThan(0n);
  expect(BigInt(charge.supplier_cost_atoms)).toBeGreaterThan(0n);

  const refund = await h.adminApi(
    "POST",
    `/admin/v1/finance/charges/${charge.id}/refunds`,
    adminAccess,
    {
      external_ref: "stmt-refund-1",
      amount_decimal: "0.001",
      reason: "Partial goodwill refund",
    },
  );
  expect(refund.status).toBe(200);

  const custAdjust = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${billingAccountId}/adjustments`,
    adminAccess,
    {
      external_ref: "stmt-cust-adjust-1",
      delta_decimal: "2",
      reason: "Period customer credit adjustment",
    },
  );
  expect(custAdjust.status).toBe(200);

  const chargeAdjust = await h.adminApi(
    "POST",
    `/admin/v1/finance/charges/${charge.id}/adjustments`,
    adminAccess,
    {
      external_ref: "stmt-charge-adjust-1",
      delta_decimal: "0.05",
      reason: "Positive charge adjustment regression test",
    },
  );
  expect(chargeAdjust.status).toBe(200);

  const supStmt = await h.adminApi<{
    items: {
      account_id: string;
      account_name: string | null;
      currency: string;
      opening_balance_atoms: string;
      period_recharge_atoms: string;
      period_cost_atoms: string;
      period_adjustment_net_atoms: string;
      closing_balance_atoms: string;
      reconciled: boolean;
    }[];
    totals_by_currency: { currency: string; reconciled: boolean; closing_balance_atoms: string }[];
  }>(
    "GET",
    `/admin/v1/finance/statements/suppliers?account_id=${accountId}&from=${encodeURIComponent(boundary)}`,
    adminAccess,
  );
  expect(supStmt.status).toBe(200);
  expect(supStmt.data.items).toHaveLength(1);
  const supRow = supStmt.data.items[0]!;
  expect(supRow.account_name).toBe("audit-sup-acc");
  expect(supRow.currency).toBe("USD");
  expect(supRow.opening_balance_atoms).toBe(atoms("100"));
  expect(supRow.period_recharge_atoms).toBe(atoms("25"));
  expect(supRow.period_cost_atoms).toBe(charge.supplier_cost_atoms);
  expect(supRow.period_adjustment_net_atoms).toBe(`-${atoms("5")}`);
  expect(supRow.reconciled).toBe(true);
  expect(BigInt(supRow.closing_balance_atoms)).toBe(
    BigInt(supRow.opening_balance_atoms) +
      BigInt(supRow.period_recharge_atoms) -
      BigInt(supRow.period_cost_atoms) +
      BigInt(supRow.period_adjustment_net_atoms),
  );
  expect(supStmt.data.totals_by_currency).toEqual([
    expect.objectContaining({
      currency: "USD",
      reconciled: true,
      closing_balance_atoms: supRow.closing_balance_atoms,
    }),
  ]);

  const custStmt = await h.adminApi<{
    items: {
      billing_account_id: string;
      billing_account_name: string | null;
      org_name: string | null;
      currency: string;
      opening_balance_atoms: string;
      opening_net_atoms: string;
      period_credit_atoms: string;
      period_consumed_atoms: string;
      period_refunded_atoms: string;
      period_expired_atoms: string;
      period_adjustment_net_atoms: string;
      closing_net_atoms: string;
      reconciled: boolean;
    }[];
    total: number;
    totals_by_currency: { currency: string; reconciled: boolean }[];
  }>(
    "GET",
    `/admin/v1/finance/statements/customers?billing_account_id=${billingAccountId}&from=${encodeURIComponent(boundary)}`,
    adminAccess,
  );
  expect(custStmt.status).toBe(200);
  expect(custStmt.data.total).toBe(1);
  const custRow = custStmt.data.items[0]!;
  expect(custRow.billing_account_id).toBe(billingAccountId);
  expect(custRow.billing_account_name).toBeTruthy();
  expect(custRow.org_name).toBeTruthy();
  expect(custRow.opening_net_atoms).toBe(atoms("60"));
  expect(custRow.period_credit_atoms).toBe("0");
  expect(custRow.period_consumed_atoms).toBe(charge.customer_atoms);
  expect(custRow.period_refunded_atoms).toBe(atoms("0.001"));
  expect(custRow.period_adjustment_net_atoms).toBe(atoms("1.95"));
  expect(custRow.reconciled).toBe(true);
  expect(BigInt(custRow.closing_net_atoms)).toBe(
    BigInt(custRow.opening_net_atoms) +
      BigInt(custRow.period_credit_atoms) -
      BigInt(custRow.period_consumed_atoms) +
      BigInt(custRow.period_refunded_atoms) -
      BigInt(custRow.period_expired_atoms) +
      BigInt(custRow.period_adjustment_net_atoms),
  );

  const invalidDate = await h.adminApi(
    "GET",
    "/admin/v1/finance/statements/suppliers?from=not-a-date",
    adminAccess,
  );
  expect(invalidDate.status).toBe(400);

  const invertedRange = await h.adminApi(
    "GET",
    `/admin/v1/finance/statements/customers?from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z`,
    adminAccess,
  );
  expect(invertedRange.status).toBe(400);

  const holdsRes = await h.adminApi<{ items: { currency?: string }[] }>(
    "GET",
    `/admin/v1/finance/holds?billing_account_id=${billingAccountId}`,
    adminAccess,
  );
  expect(holdsRes.status).toBe(200);
  expect(holdsRes.data.items.length).toBeGreaterThanOrEqual(1);
  expect(holdsRes.data.items[0]?.currency).toBe("USD");

  const chargesCsv = await fetchAdminCsv(
    `/admin/v1/finance/export?type=charges&billing_account_id=${billingAccountId}`,
  );
  expect(chargesCsv.status).toBe(200);
  expect(chargesCsv.contentType).toContain("text/csv");
  const chargeCsvLines = chargesCsv.text.trim().split("\n");
  expect(chargeCsvLines.length).toBeGreaterThanOrEqual(2);
  expect(chargeCsvLines[0]).toContain("billing_account_name");
  expect(chargeCsvLines[1]).toContain(custRow.billing_account_name!);
  expect(chargeCsvLines[1]).toContain(custRow.org_name!);
  expect(chargeCsvLines[1]).toContain("audit-openai-ch");

  const txCsv = await fetchAdminCsv(
    `/admin/v1/finance/export?type=transactions&side=SUPPLIER&account_id=${accountId}`,
  );
  expect(txCsv.status).toBe(200);
  expect(txCsv.text).toContain("audit-sup-acc");
  expect(txCsv.text).toContain("stmt-sup-recharge-1");

  const entriesCsv = await fetchAdminCsv(
    `/admin/v1/finance/export?type=ledger_entries&side=SUPPLIER`,
  );
  expect(entriesCsv.status).toBe(200);
  expect(entriesCsv.text).toContain("upstream:available");
  expect(entriesCsv.text).toContain("SUPPLIER_RECHARGE");

  const supCsv = await fetchAdminCsv(
    `/admin/v1/finance/export?type=supplier_statement&account_id=${accountId}&from=${encodeURIComponent(boundary)}`,
  );
  expect(supCsv.status).toBe(200);
  expect(supCsv.text).toContain("audit-sup-acc");
  expect(supCsv.text).toContain("TRUE");

  const custCsv = await fetchAdminCsv(
    `/admin/v1/finance/export?type=customer_statement&billing_account_id=${billingAccountId}&from=${encodeURIComponent(boundary)}`,
  );
  expect(custCsv.status).toBe(200);
  expect(custCsv.text).toContain(billingAccountId);
  expect(custCsv.text).toContain("TRUE");

  const badExport = await fetchAdminCsv("/admin/v1/finance/export?type=invalid");
  expect(badExport.status).toBe(400);
});

test("symptom: overview reconciliation_pending counted settled overruns as unknown; server-side case filtering and action-item counts stay exact", async () => {
  const [gwAccount] = await h.gwDb<{ id: string }[]>`
    SELECT id::text AS id FROM public.billing_accounts LIMIT 1
  `;
  const [wallet] = await h.gwDb<{ id: string }[]>`
    SELECT id::text AS id FROM public.wallets WHERE billing_account_id = ${gwAccount!.id}::uuid LIMIT 1
  `;

  const reqUnknown = crypto.randomUUID();
  const attUnknown = crypto.randomUUID();
  const reqOverrun = crypto.randomUUID();
  const attOverrun = crypto.randomUUID();
  const reqReview = crypto.randomUUID();
  const attReview = crypto.randomUUID();

  await h.gwDb`
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, operation, model, fingerprint,
      held_atoms, credit_atoms, supplier_holds, state, expires_at, reconciliation_reason
    ) VALUES
      (
        ${reqUnknown}::uuid, ${gwAccount!.id}::uuid, ${wallet!.id}::uuid, 'chat', 'audit-gpt', 'fp-u',
        1000000000000000000, 0,
        ${[
          {
            attempt_id: attUnknown,
            account_id: accountId,
            channel_id: channelId,
            currency: "USD",
            held_atoms: "500000000000000000",
            state: "UNKNOWN",
            cell: 0,
          },
        ]}::jsonb,
        'UNKNOWN', now() + interval '1 hour', 'usage_missing'
      ),
      (
        ${reqOverrun}::uuid, ${gwAccount!.id}::uuid, ${wallet!.id}::uuid, 'chat', 'audit-gpt', 'fp-o',
        1000000000000000000, 0,
        ${[
          {
            attempt_id: attOverrun,
            account_id: accountId,
            channel_id: channelId,
            currency: "USD",
            held_atoms: "500000000000000000",
            state: "SETTLED",
            cell: 0,
            overrun: {
              state: "PENDING",
              supplier_cost_atoms: "900000000000000000",
              excess_atoms: "400000000000000000",
            },
          },
        ]}::jsonb,
        'SETTLED', now() + interval '1 hour', NULL
      ),
      (
        ${reqReview}::uuid, ${gwAccount!.id}::uuid, ${wallet!.id}::uuid, 'chat', 'audit-gpt', 'fp-r',
        1000000000000000000, 0,
        ${[
          {
            attempt_id: attReview,
            account_id: accountId,
            channel_id: channelId,
            currency: "USD",
            held_atoms: "500000000000000000",
            state: "SETTLED",
            cell: 0,
          },
        ]}::jsonb,
        'SETTLED', now() + interval '1 hour', NULL
      )
  `;

  await h.gwDb`
    INSERT INTO public.billing_reconciliation_receipts (
      attempt_id, request_id, account_id, channel_id, currency,
      provider_request_id, evidence_ref, actor, verdict, supplier_cost_atoms, state, result
    ) VALUES (
      ${attReview}::uuid, ${reqReview}::uuid, ${accountId}::uuid, ${channelId}::uuid, 'USD',
      'prov-review-1', 'ev-review-1', 'admin-test', 'FINAL', 500000000000000000, 'REVIEW', 'incomplete_customer_usage'
    )
  `;

  const actionItems = await h.adminApi<{
    reconciliation_pending: number;
    supplier_overruns_pending: number;
    receipt_reviews_pending: number;
  }>("GET", "/admin/v1/overview/action-items", adminAccess);
  expect(actionItems.status).toBe(200);
  expect(actionItems.data.reconciliation_pending).toBe(1);
  expect(actionItems.data.supplier_overruns_pending).toBe(1);
  expect(actionItems.data.receipt_reviews_pending).toBe(1);

  const overrunCases = await h.adminApi<{
    data: {
      request_id: string;
      supplier_holds: { account_name?: string; channel_name?: string }[];
    }[];
    total: number;
    counts: { total: number; unknown: number; overrun: number; review: number };
  }>(
    "GET",
    `/admin/v1/finance/reconciliation/cases?filter=overrun&account_id=${accountId}`,
    adminAccess,
  );
  expect(overrunCases.status).toBe(200);
  expect(overrunCases.data.total).toBe(1);
  expect(overrunCases.data.data).toHaveLength(1);
  expect(overrunCases.data.data[0]?.request_id).toBe(reqOverrun);
  expect(overrunCases.data.data[0]?.supplier_holds[0]?.account_name).toBe("audit-sup-acc");
  expect(overrunCases.data.data[0]?.supplier_holds[0]?.channel_name).toBe("audit-openai-ch");
  expect(overrunCases.data.counts).toMatchObject({ total: 3, unknown: 1, overrun: 1, review: 1 });

  const unknownCases = await h.adminApi<{
    data: { request_id: string; reconciliation_reason: string | null }[];
    total: number;
  }>("GET", `/admin/v1/finance/reconciliation/cases?filter=unknown`, adminAccess);
  expect(unknownCases.status).toBe(200);
  expect(unknownCases.data.total).toBe(1);
  expect(unknownCases.data.data[0]?.request_id).toBe(reqUnknown);
  expect(unknownCases.data.data[0]?.reconciliation_reason).toBe("usage_missing");

  const reviewCases = await h.adminApi<{
    data: { request_id: string }[];
    total: number;
  }>("GET", `/admin/v1/finance/reconciliation/cases?filter=review`, adminAccess);
  expect(reviewCases.status).toBe(200);
  expect(reviewCases.data.total).toBe(1);
  expect(reviewCases.data.data[0]?.request_id).toBe(reqReview);

  const page2 = await h.adminApi<{
    data: { request_id: string }[];
    total: number;
    limit: number;
    offset: number;
  }>("GET", "/admin/v1/finance/reconciliation/cases?limit=2&offset=2", adminAccess);
  expect(page2.status).toBe(200);
  expect(page2.data.total).toBe(3);
  expect(page2.data.data).toHaveLength(1);
  expect(page2.data.offset).toBe(2);

  const supRiskStmt = await h.adminApi<{
    items: {
      unknown_attempt_count: number;
      unknown_reserved_atoms: string;
      pending_overrun_count: number;
      pending_overrun_excess_atoms: string;
    }[];
  }>("GET", `/admin/v1/finance/statements/suppliers?account_id=${accountId}`, adminAccess);
  expect(supRiskStmt.status).toBe(200);
  expect(supRiskStmt.data.items[0]).toMatchObject({
    unknown_attempt_count: 1,
    unknown_reserved_atoms: "500000000000000000",
    pending_overrun_count: 1,
    pending_overrun_excess_atoms: "400000000000000000",
  });

  const confirmAtomic = await h.adminApi<{ replayed: boolean; state: string }>(
    "POST",
    `/admin/v1/finance/requests/${reqOverrun}/attempts/${attOverrun}/resolve`,
    adminAccess,
    {
      action: "CONFIRM_OVERRUN",
      supplier_cost_atoms: "700000000000000000",
      auto_adjust: true,
      evidence_ref: "vendor-bill-atomic-1",
      reason: "Vendor billed 0.7 USD instead of 0.9 USD",
    },
  );
  expect(confirmAtomic.status).toBe(200);
  expect(confirmAtomic.data).toEqual({ replayed: false, state: "SETTLED" });

  const overrunAdjTx = await h.adminApi<{
    items: { external_ref: string; amount_atoms: string }[];
  }>(
    "GET",
    `/admin/v1/finance/transactions?side=SUPPLIER&account_id=${accountId}&kind=SUPPLIER_ADJUST`,
    adminAccess,
  );
  expect(overrunAdjTx.status).toBe(200);
  expect(overrunAdjTx.data.items).toContainEqual(
    expect.objectContaining({
      external_ref: `supplier-overrun:${reqOverrun}:${attOverrun}`,
      amount_atoms: "200000000000000000",
    }),
  );

  const afterConfirmItems = await h.adminApi<{
    reconciliation_pending: number;
    supplier_overruns_pending: number;
  }>("GET", "/admin/v1/overview/action-items", adminAccess);
  expect(afterConfirmItems.status).toBe(200);
  expect(afterConfirmItems.data.supplier_overruns_pending).toBe(0);
  expect(afterConfirmItems.data.reconciliation_pending).toBe(1);
});
