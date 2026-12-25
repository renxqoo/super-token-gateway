import { describe, expect, test } from "bun:test";
import {
  PaymentError,
  type VerifiedWebhookEvent,
  createTopupOrder,
  handlePaymentWebhook,
  initiateOrderRefund,
  issueInvoiceInTx,
} from "../index.ts";
import { isDefinitivePreExecutionRejection } from "../order-refund.ts";
import {
  TEST_ORDER_ID,
  TEST_ORG_ID,
  createInMemoryPaymentsDb,
  makeOrder,
  makeStubAdapter,
} from "./mem-payments-db.ts";

const SUB_ORDER_ID = "33333333-3333-4333-8333-333333333333";
const PLAN_ID = "44444444-4444-4444-8444-444444444444";
const SUB_ID = "55555555-5555-4555-8555-555555555555";
const INV_ID = "66666666-6666-4666-8666-666666666666";

function makeWallet(cashAtoms: bigint) {
  return new Map([
    [
      TEST_ORG_ID,
      {
        organization_id: TEST_ORG_ID,
        currency: "USD" as const,
        cash_atoms: cashAtoms,
        balance_version: 1n,
        frozen_debt: cashAtoms < 0n,
      },
    ],
  ]);
}

describe("Order refund, webhook, checkout, and invoice hardening regressions", () => {
  test("isDefinitivePreExecutionRejection classifies 4xx pre-execution rejections vs ambiguous 5xx/timeouts", () => {
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "bad req", 400)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "unauth", 401)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "forbidden", 403)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "missing", 404)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "unprocessable", 422)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("UNSUPPORTED_FIAT_CURRENCY", "cny", 400)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("INVALID_ARGUMENT", "bad arg", 400)),
    ).toBe(true);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("MISSING_PAYMENT_INTENT", "no pi", 409)),
    ).toBe(true);

    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "timeout", 408)),
    ).toBe(false);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "conflict", 409)),
    ).toBe(false);
    expect(
      isDefinitivePreExecutionRejection(
        new PaymentError("INVALID_WEBHOOK_PAYLOAD", "bad json", 400),
      ),
    ).toBe(false);
    expect(
      isDefinitivePreExecutionRejection(
        new PaymentError("UPSTREAM_RESPONSE_TOO_LARGE", "big", 502),
      ),
    ).toBe(false);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("STRIPE_API_ERROR", "down", 502)),
    ).toBe(false);
    expect(
      isDefinitivePreExecutionRejection(new PaymentError("UPSTREAM_REQUEST_FAILED", "net", 502)),
    ).toBe(false);
    expect(isDefinitivePreExecutionRejection(new DOMException("aborted", "AbortError"))).toBe(
      false,
    );
    expect(isDefinitivePreExecutionRejection(new TypeError("network failed"))).toBe(false);
  });

  test("symptom: initiateOrderRefund blindly compensates wallet on ambiguous PSP 502/timeout instead of leaving refund PENDING", async () => {
    const { db, state } = createInMemoryPaymentsDb({
      wallets: makeWallet(10_000_000_000n),
      orders: new Map([[TEST_ORDER_ID, makeOrder()]]),
    });

    const timeoutAdapter = makeStubAdapter({
      refund: async () => {
        throw new DOMException("The operation was aborted", "AbortError");
      },
    });
    await expect(
      initiateOrderRefund(db, null, {
        paymentOrderId: TEST_ORDER_ID,
        fiatCents: 400,
        kind: "REFUND",
        reason: "timeout test",
        idempotencyKey: "req-timeout-001",
        adapter: timeoutAdapter,
      }),
    ).rejects.toMatchObject({ code: "PSP_REFUND_OUTCOME_UNKNOWN", statusCode: 502 });

    expect(state.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(6_000_000_000n);
    expect(state.orders.get(TEST_ORDER_ID)?.status).toBe("PARTIALLY_REFUNDED");
    expect(state.orders.get(TEST_ORDER_ID)?.refunded_fiat_cents).toBe(400);
    expect(state.refunds).toHaveLength(1);
    expect(state.refunds[0]?.status).toBe("PENDING");
    expect(state.refunds[0]?.external_refund_id).toBe("req-timeout-001");

    const { db: db502, state: state502 } = createInMemoryPaymentsDb({
      wallets: makeWallet(10_000_000_000n),
      orders: new Map([[TEST_ORDER_ID, makeOrder()]]),
    });
    const serverErrAdapter = makeStubAdapter({
      refund: async () => {
        throw new PaymentError("STRIPE_API_ERROR", "Stripe /v1/refunds HTTP 502", 502);
      },
    });
    await expect(
      initiateOrderRefund(db502, null, {
        paymentOrderId: TEST_ORDER_ID,
        fiatCents: 400,
        kind: "REFUND",
        reason: "502 test",
        idempotencyKey: "req-502-001",
        adapter: serverErrAdapter,
      }),
    ).rejects.toMatchObject({ code: "PSP_REFUND_OUTCOME_UNKNOWN", statusCode: 502 });
    expect(state502.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(6_000_000_000n);
    expect(state502.refunds[0]?.status).toBe("PENDING");

    const { db: db400, state: state400 } = createInMemoryPaymentsDb({
      wallets: makeWallet(10_000_000_000n),
      orders: new Map([[TEST_ORDER_ID, makeOrder()]]),
    });
    const reject400Adapter = makeStubAdapter({
      refund: async () => {
        throw new PaymentError("STRIPE_API_ERROR", "Stripe /v1/refunds HTTP 400", 400);
      },
    });
    await expect(
      initiateOrderRefund(db400, null, {
        paymentOrderId: TEST_ORDER_ID,
        fiatCents: 400,
        kind: "REFUND",
        reason: "definitive 400 test",
        idempotencyKey: "req-400-001",
        adapter: reject400Adapter,
      }),
    ).rejects.toMatchObject({ code: "STRIPE_API_ERROR", statusCode: 400 });
    expect(state400.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(10_000_000_000n);
    expect(state400.orders.get(TEST_ORDER_ID)?.status).toBe("PAID");
    expect(state400.orders.get(TEST_ORDER_ID)?.refunded_fiat_cents).toBe(0);
    expect(state400.refunds[0]?.status).toBe("FAILED");
  });

  test("symptom: concurrent CHARGEBACK webhook is blocked with 409 REFUND_IN_PROGRESS when a REFUND is PENDING, and unrelated REFUND webhook hijacks PENDING row", async () => {
    const { db, state } = createInMemoryPaymentsDb({
      wallets: makeWallet(6_000_000_000n),
      orders: new Map([
        [
          TEST_ORDER_ID,
          makeOrder({
            status: "PARTIALLY_REFUNDED",
            refunded_fiat_cents: 400,
            refunded_credit_atoms: "4000000000",
          }),
        ],
      ]),
      refunds: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          payment_order_id: TEST_ORDER_ID,
          provider: "stripe",
          external_refund_id: "req-admin-inflight-1",
          kind: "REFUND",
          fiat_cents: 400,
          credit_atoms: "4000000000",
          bonus_clawback_atoms: "0",
          status: "PENDING",
        },
      ],
      invoices: [
        {
          id: INV_ID,
          organization_id: TEST_ORG_ID,
          payment_order_id: TEST_ORDER_ID,
          invoice_number: "INV-202612-1111111111111111",
          currency: "USD",
          amount_cents: 1000,
          status: "ISSUED",
          external_pdf_url: null,
        },
      ],
    });

    let nextEvent: VerifiedWebhookEvent = {
      type: "order.refunded",
      provider: "stripe",
      orderId: TEST_ORDER_ID,
      externalOrderId: "pi_test_001",
      externalRefundId: "re_unrelated_dashboard",
      fiatCents: 400,
      fiatCurrency: "USD",
    };
    const adapter = makeStubAdapter({
      verifyWebhook: async () => nextEvent,
    });

    await expect(
      handlePaymentWebhook(db, null, adapter, new Uint8Array(), new Headers()),
    ).rejects.toMatchObject({ code: "REFUND_IN_PROGRESS", statusCode: 409 });
    expect(state.refunds[0]?.status).toBe("PENDING");
    expect(state.refunds[0]?.external_refund_id).toBe("req-admin-inflight-1");

    nextEvent = {
      type: "order.chargeback",
      provider: "stripe",
      orderId: TEST_ORDER_ID,
      externalOrderId: "pi_test_001",
      externalRefundId: "dp_concurrent_1",
      fiatCents: 600,
      fiatCurrency: "USD",
    };
    const cbRes = await handlePaymentWebhook(db, null, adapter, new Uint8Array(), new Headers());
    expect(cbRes.applied).toBe(true);
    expect(cbRes.orderStatus).toBe("CHARGEBACK");
    expect(state.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(0n);
    expect(state.invoices[0]?.status).toBe("VOID");
    expect(state.refunds).toHaveLength(2);
    expect(state.refunds[0]?.status).toBe("PENDING");
    expect(state.refunds[1]?.kind).toBe("CHARGEBACK");
    expect(state.refunds[1]?.status).toBe("SUCCEEDED");

    nextEvent = {
      type: "order.refunded",
      provider: "stripe",
      orderId: TEST_ORDER_ID,
      externalOrderId: "pi_test_001",
      externalRefundId: "re_matched_1",
      refundRequestId: "req-admin-inflight-1",
      fiatCents: 400,
      fiatCurrency: "USD",
    };
    const matchedRes = await handlePaymentWebhook(
      db,
      null,
      adapter,
      new Uint8Array(),
      new Headers(),
    );
    expect(matchedRes.applied).toBe(true);
    expect(state.refunds[0]?.status).toBe("SUCCEEDED");
    expect(state.refunds[0]?.external_refund_id).toBe("re_matched_1");
    expect(state.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(0n);
  });

  test("symptom: partial REFUND on SUBSCRIPTION order cancels entire subscription and claws back 100% allowance", async () => {
    const { db, state } = createInMemoryPaymentsDb({
      wallets: makeWallet(5_000_000_000n),
      orders: new Map([
        [
          SUB_ORDER_ID,
          makeOrder({
            id: SUB_ORDER_ID,
            kind: "SUBSCRIPTION",
            plan_id: PLAN_ID,
            fiat_amount_cents: 2000,
            credit_atoms: "0",
          }),
        ],
      ]),
      subs: new Map([
        [
          SUB_ID,
          {
            id: SUB_ID,
            organization_id: TEST_ORG_ID,
            plan_id: PLAN_ID,
            status: "ACTIVE",
            allowance_atoms: 5_000_000_000n,
            remaining_atoms: 4_000_000_000n,
            reset_interval: "MONTHLY",
            external_subscription_id: "sub_stripe_1",
            price_fiat_cents: 2000,
            price_fiat_currency: "USD",
          },
        ],
      ]),
    });

    let pspCalls = 0;
    const adapter = makeStubAdapter({
      refund: async (input) => {
        pspCalls += 1;
        return { externalRefundId: `re_${input.refundRequestId}`, status: "SUCCEEDED" };
      },
    });

    await expect(
      initiateOrderRefund(db, null, {
        paymentOrderId: SUB_ORDER_ID,
        fiatCents: 100,
        kind: "REFUND",
        reason: "$1 partial refund",
        idempotencyKey: "req-sub-partial-1",
        adapter,
      }),
    ).rejects.toMatchObject({
      code: "PARTIAL_SUBSCRIPTION_REFUND_UNSUPPORTED",
      statusCode: 400,
    });
    expect(pspCalls).toBe(0);
    expect(state.subs.get(SUB_ID)?.status).toBe("ACTIVE");
    expect(state.subs.get(SUB_ID)?.remaining_atoms).toBe(4_000_000_000n);
    expect(state.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(5_000_000_000n);

    const cbAdapter = makeStubAdapter({
      verifyWebhook: async () => ({
        type: "order.chargeback",
        provider: "stripe",
        orderId: SUB_ORDER_ID,
        externalOrderId: "pi_test_001",
        externalRefundId: "dp_sub_partial_1",
        fiatCents: 500,
        fiatCurrency: "USD",
      }),
    });
    const cbRes = await handlePaymentWebhook(db, null, cbAdapter, new Uint8Array(), new Headers());
    expect(cbRes.applied).toBe(true);
    expect(cbRes.orderStatus).toBe("CHARGEBACK");
    expect(state.subs.get(SUB_ID)?.status).toBe("CANCELLED");
    expect(state.subs.get(SUB_ID)?.remaining_atoms).toBe(0n);
    expect(state.wallets.get(TEST_ORG_ID)?.cash_atoms).toBe(4_000_000_000n);
  });

  test("symptom: finalizeCheckout overwrites live PENDING order to FAILED when post-PSP UPDATE payment_orders fails", async () => {
    const { db, state } = createInMemoryPaymentsDb({
      wallets: makeWallet(0n),
      failPostCheckoutUpdate: true,
    });

    await expect(
      createTopupOrder(db, makeStubAdapter(), {
        organizationId: TEST_ORG_ID,
        fiatCurrency: "USD",
        fiatAmountCents: 1000,
      }),
    ).rejects.toThrow("simulated post-checkout DB connection drop");
    expect(state.failedOrderStatusUpdates).toBe(0);
    expect([...state.orders.values()][0]?.status).toBe("PENDING");

    const { db: dbPspFail, state: statePspFail } = createInMemoryPaymentsDb({
      wallets: makeWallet(0n),
    });
    const failingAdapter = makeStubAdapter({
      createCheckout: async () => {
        throw new PaymentError("STRIPE_API_ERROR", "Stripe down", 502);
      },
    });
    await expect(
      createTopupOrder(dbPspFail, failingAdapter, {
        organizationId: TEST_ORG_ID,
        fiatCurrency: "USD",
        fiatAmountCents: 1000,
      }),
    ).rejects.toMatchObject({ code: "STRIPE_API_ERROR" });
    expect(statePspFail.failedOrderStatusUpdates).toBe(1);
    expect([...statePspFail.orders.values()][0]?.status).toBe("FAILED");
  });

  test("symptom: processSubscriptionRenewed drops externalInvoicePdfUrl and does not issue renewal invoice", async () => {
    const { db, state } = createInMemoryPaymentsDb({
      wallets: makeWallet(0n),
      subs: new Map([
        [
          SUB_ID,
          {
            id: SUB_ID,
            organization_id: TEST_ORG_ID,
            plan_id: PLAN_ID,
            status: "ACTIVE",
            allowance_atoms: 5_000_000_000n,
            remaining_atoms: 1_000_000_000n,
            reset_interval: "MONTHLY",
            external_subscription_id: "sub_renew_01",
            price_fiat_cents: 2000,
            price_fiat_currency: "USD",
          },
        ],
      ]),
    });

    const adapter = makeStubAdapter({
      verifyWebhook: async () => ({
        type: "subscription.renewed",
        provider: "stripe",
        externalSubscriptionId: "sub_renew_01",
        externalInvoiceId: "in_renew_pdf_01",
        periodStart: "2026-12-24T00:00:00.000Z",
        periodEnd: "2027-01-24T00:00:00.000Z",
        externalInvoicePdfUrl: "https://pay.stripe.com/invoices/in_renew_pdf_01.pdf",
      }),
    });

    const first = await handlePaymentWebhook(db, null, adapter, new Uint8Array(), new Headers());
    expect(first.applied).toBe(true);
    expect(first.subscriptionId).toBe(SUB_ID);
    expect(first.orderId).toBeTruthy();
    expect(first.invoiceId).toBeTruthy();
    expect(state.invoices).toHaveLength(1);
    expect(state.invoices[0]?.payment_order_id).toBe(first.orderId);
    expect(state.invoices[0]?.external_pdf_url).toBe(
      "https://pay.stripe.com/invoices/in_renew_pdf_01.pdf",
    );
    expect(state.invoices[0]?.amount_cents).toBe(2000);
    expect(state.invoices[0]?.currency).toBe("USD");
    expect(state.orders.get(first.orderId!)?.external_id).toBe("in_renew_pdf_01");

    const replay = await handlePaymentWebhook(db, null, adapter, new Uint8Array(), new Headers());
    expect(replay.applied).toBe(false);
    expect(state.invoices).toHaveLength(1);
  });

  test("symptom: issueInvoiceInTx collides on 8-char invoice_number prefix and aborts transaction with 23505", async () => {
    const { db, state } = createInMemoryPaymentsDb();
    const orderA = "aaaaaaaa-0000-4000-8111-111122223333";
    const orderB = "bbbbbbbb-0000-4000-8111-111122223333";

    const invA = await issueInvoiceInTx(
      db,
      { id: orderA, organization_id: TEST_ORG_ID, fiat_currency: "USD", fiat_amount_cents: 1000 },
      "202612",
      {},
      "https://pay.stripe.com/a.pdf",
    );
    const invB = await issueInvoiceInTx(
      db,
      { id: orderB, organization_id: TEST_ORG_ID, fiat_currency: "USD", fiat_amount_cents: 1000 },
      "202612",
      {},
      "https://pay.stripe.com/b.pdf",
    );

    expect(invA).not.toBe(invB);
    expect(state.invoices).toHaveLength(2);
    expect(state.invoices[0]?.invoice_number).toBe("INV-202612-8111111122223333");
    expect(state.invoices[1]?.invoice_number).toBe("INV-202612-BBBBBBBB000040008111111122223333");

    const replayA = await issueInvoiceInTx(
      db,
      { id: orderA, organization_id: TEST_ORG_ID, fiat_currency: "USD", fiat_amount_cents: 1000 },
      "202612",
    );
    expect(replayA).toBe(invA);
    expect(state.invoices).toHaveLength(2);
  });
});
