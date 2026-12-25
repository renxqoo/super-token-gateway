import { describe, expect, test } from "bun:test";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { PaymentError, createAlipayAdapter, createStripeAdapter } from "../index.ts";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const NOW_SEC = 1_760_000_000;
const RSA_OPTS = {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki" as const, format: "pem" as const },
  privateKeyEncoding: { type: "pkcs8" as const, format: "pem" as const },
};

const alipayMerchantKeys = generateKeyPairSync("rsa", RSA_OPTS);
const alipayPlatformKeys = generateKeyPairSync("rsa", RSA_OPTS);

function stripeSig(raw: Uint8Array, secret: string, ts = NOW_SEC): string {
  const mac = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), raw]))
    .digest("hex");
  return `t=${ts},v1=${mac}`;
}

function alipaySignForm(params: Record<string, string>, privPem: string): Uint8Array {
  const content = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${params[k]!}`)
    .join("&");
  const sign = createSign("RSA-SHA256").update(content, "utf8").sign(privPem, "base64");
  return new TextEncoder().encode(
    new URLSearchParams({ ...params, sign, sign_type: "RSA2" }).toString(),
  );
}

async function expectPaymentErr(fn: () => Promise<unknown>, code: string, status: number) {
  let caught: unknown;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(PaymentError);
  const pe = caught as PaymentError;
  expect(pe.code).toBe(code);
  expect(pe.statusCode).toBe(status);
}

describe("Stripe adapter hardening regressions", () => {
  const secret = "whsec_hardening_stripe";

  test("symptom: Stripe checkout.session.async_payment_succeeded webhook returns null instead of order.paid", async () => {
    const adapter = createStripeAdapter({
      secretKey: "sk_test_async",
      webhookSecret: secret,
      nowSec: () => NOW_SEC,
    });

    const asyncPaidBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_async_paid_1",
        type: "checkout.session.async_payment_succeeded",
        data: {
          object: {
            id: "cs_async_001",
            payment_intent: "pi_async_001",
            payment_status: "paid",
            amount_total: 4200,
            currency: "eur",
            metadata: { order_id: ORDER_ID },
            invoice: { invoice_pdf: "https://pay.stripe.com/async_001.pdf" },
          },
        },
      }),
    );
    const ev = await adapter.verifyWebhook(
      asyncPaidBody,
      new Headers({ "stripe-signature": stripeSig(asyncPaidBody, secret) }),
    );
    expect(ev).toEqual({
      type: "order.paid",
      provider: "stripe",
      orderId: ORDER_ID,
      externalId: "pi_async_001",
      fiatCurrency: "EUR",
      fiatAmountCents: 4200,
      externalSubscriptionId: undefined,
      externalInvoicePdfUrl: "https://pay.stripe.com/async_001.pdf",
    });

    const asyncOmittedStatusBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_async_paid_2",
        type: "checkout.session.async_payment_succeeded",
        data: {
          object: {
            id: "cs_async_002",
            payment_intent: "pi_async_002",
            amount_total: 1900,
            currency: "usd",
            client_reference_id: ORDER_ID,
          },
        },
      }),
    );
    const ev2 = await adapter.verifyWebhook(
      asyncOmittedStatusBody,
      new Headers({ "stripe-signature": stripeSig(asyncOmittedStatusBody, secret) }),
    );
    expect(ev2).toEqual({
      type: "order.paid",
      provider: "stripe",
      orderId: ORDER_ID,
      externalId: "pi_async_002",
      fiatCurrency: "USD",
      fiatAmountCents: 1900,
      externalSubscriptionId: undefined,
      externalInvoicePdfUrl: undefined,
    });

    const asyncUnpaidBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_async_unpaid",
        type: "checkout.session.async_payment_succeeded",
        data: {
          object: {
            id: "cs_async_003",
            payment_status: "unpaid",
            amount_total: 1900,
            currency: "usd",
            metadata: { order_id: ORDER_ID },
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        asyncUnpaidBody,
        new Headers({ "stripe-signature": stripeSig(asyncUnpaidBody, secret) }),
      ),
    ).toBeNull();
  });

  test("symptom: Stripe createCheckout falls back to hardcoded example.com URLs instead of requiring returnUrl and cancelUrl", async () => {
    const capturedForms: URLSearchParams[] = [];
    const fetchFn = async (_url: URL, init: RequestInit) => {
      capturedForms.push(new URLSearchParams(String(init.body ?? "")));
      return Response.json({ id: "cs_cfg_1", url: "https://checkout.stripe.com/pay/cs_cfg_1" });
    };

    const bareAdapter = createStripeAdapter({
      secretKey: "sk_test_urls",
      webhookSecret: secret,
      http: { fetchFn },
    });
    await expectPaymentErr(
      () =>
        bareAdapter.createCheckout({
          orderId: ORDER_ID,
          organizationId: ORG_ID,
          kind: "TOPUP",
          fiatCurrency: "USD",
          fiatAmountCents: 1000,
          description: "Missing both",
        }),
      "INVALID_ARGUMENT",
      400,
    );
    await expectPaymentErr(
      () =>
        bareAdapter.createCheckout({
          orderId: ORDER_ID,
          organizationId: ORG_ID,
          kind: "TOPUP",
          fiatCurrency: "USD",
          fiatAmountCents: 1000,
          description: "Missing cancelUrl",
          returnUrl: "https://portal.acme.test/paid",
        }),
      "INVALID_ARGUMENT",
      400,
    );
    expect(capturedForms).toHaveLength(0);

    const configuredAdapter = createStripeAdapter({
      secretKey: "sk_test_urls",
      webhookSecret: secret,
      returnUrl: "https://portal.acme.test/default-paid",
      cancelUrl: "https://portal.acme.test/default-cancel",
      http: { fetchFn },
    });
    await configuredAdapter.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      description: "Uses config defaults",
    });
    expect(capturedForms[0]?.get("success_url")).toBe("https://portal.acme.test/default-paid");
    expect(capturedForms[0]?.get("cancel_url")).toBe("https://portal.acme.test/default-cancel");
  });

  test("symptom: Stripe refund omits metadata[reason] and metadata[refund_request_id] and webhook ignores refund_request_id", async () => {
    const capturedForms: URLSearchParams[] = [];
    let responseStatus = 200;
    const adapter = createStripeAdapter({
      secretKey: "sk_test_ref_meta",
      webhookSecret: secret,
      nowSec: () => NOW_SEC,
      http: {
        fetchFn: async (_url, init) => {
          capturedForms.push(new URLSearchParams(String(init.body ?? "")));
          if (responseStatus !== 200) {
            return new Response('{"error":{"message":"rejected"}}', { status: responseStatus });
          }
          return Response.json({ id: "re_meta_1", status: "succeeded" });
        },
      },
    });

    await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "pi_meta_1",
      refundRequestId: "req_meta_001",
      fiatCurrency: "USD",
      fiatCents: 500,
      totalFiatCents: 1000,
      reason: "Customer requested cancellation",
    });
    expect(capturedForms[0]?.get("metadata[order_id]")).toBe(ORDER_ID);
    expect(capturedForms[0]?.get("metadata[refund_request_id]")).toBe("req_meta_001");
    expect(capturedForms[0]?.get("metadata[reason]")).toBe("Customer requested cancellation");

    await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "pi_meta_1",
      refundRequestId: "req_meta_002",
      fiatCurrency: "USD",
      fiatCents: 500,
      totalFiatCents: 1000,
      reason: "   ",
    });
    expect(capturedForms[1]?.get("metadata[refund_request_id]")).toBe("req_meta_002");
    expect(capturedForms[1]?.has("metadata[reason]")).toBe(false);

    responseStatus = 400;
    await expectPaymentErr(
      () =>
        adapter.refund({
          orderId: ORDER_ID,
          externalOrderId: "pi_meta_1",
          refundRequestId: "req_meta_400",
          fiatCurrency: "USD",
          fiatCents: 500,
          totalFiatCents: 1000,
        }),
      "STRIPE_API_ERROR",
      400,
    );

    responseStatus = 408;
    await expectPaymentErr(
      () =>
        adapter.refund({
          orderId: ORDER_ID,
          externalOrderId: "pi_meta_1",
          refundRequestId: "req_meta_408",
          fiatCurrency: "USD",
          fiatCents: 500,
          totalFiatCents: 1000,
        }),
      "STRIPE_API_ERROR",
      502,
    );

    const refUpdatedBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_ref_meta_1",
        type: "refund.updated",
        data: {
          object: {
            id: "re_meta_1",
            status: "succeeded",
            amount: 500,
            currency: "usd",
            payment_intent: "pi_meta_1",
            metadata: { order_id: ORDER_ID, refund_request_id: "req_meta_001" },
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        refUpdatedBody,
        new Headers({ "stripe-signature": stripeSig(refUpdatedBody, secret) }),
      ),
    ).toEqual({
      type: "order.refunded",
      provider: "stripe",
      orderId: ORDER_ID,
      externalOrderId: "pi_meta_1",
      externalRefundId: "re_meta_1",
      refundRequestId: "req_meta_001",
      fiatCents: 500,
      fiatCurrency: "USD",
    });

    const chargeRefundedBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_chg_meta_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_meta_1",
            payment_intent: "pi_meta_1",
            currency: "usd",
            refunds: {
              has_more: false,
              data: [
                {
                  id: "re_meta_1",
                  status: "succeeded",
                  amount: 500,
                  currency: "usd",
                  created: 100,
                  metadata: { refund_request_id: "req_meta_001" },
                },
              ],
            },
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        chargeRefundedBody,
        new Headers({ "stripe-signature": stripeSig(chargeRefundedBody, secret) }),
      ),
    ).toEqual({
      type: "order.refunded",
      provider: "stripe",
      orderId: undefined,
      externalOrderId: "pi_meta_1",
      externalRefundId: "re_meta_1",
      refundRequestId: "req_meta_001",
      fiatCents: 500,
      fiatCurrency: "USD",
      refundItems: [
        { externalRefundId: "re_meta_1", fiatCents: 500, refundRequestId: "req_meta_001" },
      ],
    });
  });
});

describe("Alipay refund webhook regressions", () => {
  let refundResponseBody: Record<string, unknown> = {
    alipay_trade_refund_response: { code: "10000", msg: "Success" },
  };
  const adapter = createAlipayAdapter({
    appId: "2026000100020003",
    sellerId: "2088100000000001",
    privateKeyPem: alipayMerchantKeys.privateKey,
    alipayPublicKeyPem: alipayPlatformKeys.publicKey,
    http: {
      fetchFn: async () => Response.json(refundResponseBody),
    },
  });

  const baseParams = {
    app_id: "2026000100020003",
    seller_id: "2088100000000001",
    out_trade_no: ORDER_ID,
    trade_no: "2026122422001400099",
    total_amount: "100.00",
  };

  test("symptom: Alipay full refund webhook (TRADE_CLOSED + refund_fee) is misclassified as order.failed", async () => {
    const fullRefundWithGmt = alipaySignForm(
      {
        ...baseParams,
        trade_status: "TRADE_CLOSED",
        refund_fee: "100.00",
        gmt_refund: "2026-12-24 12:30:45.123",
      },
      alipayPlatformKeys.privateKey,
    );
    expect(await adapter.verifyWebhook(fullRefundWithGmt, new Headers())).toEqual({
      type: "order.refunded",
      provider: "alipay",
      orderId: ORDER_ID,
      externalOrderId: "2026122422001400099",
      externalRefundId: "2026122422001400099:refund:2026-12-24 12:30:45.123",
      fiatCents: 10000,
      fiatCurrency: "CNY",
    });

    const fullRefundClosedOnly = alipaySignForm(
      {
        ...baseParams,
        trade_status: "TRADE_CLOSED",
        refund_fee: "100.00",
      },
      alipayPlatformKeys.privateKey,
    );
    expect(await adapter.verifyWebhook(fullRefundClosedOnly, new Headers())).toEqual({
      type: "order.refunded",
      provider: "alipay",
      orderId: ORDER_ID,
      externalOrderId: "2026122422001400099",
      externalRefundId: "2026122422001400099:refund:100.00",
      fiatCents: 10000,
      fiatCurrency: "CNY",
    });

    const expiredUnpaid = alipaySignForm(
      {
        ...baseParams,
        trade_status: "TRADE_CLOSED",
      },
      alipayPlatformKeys.privateKey,
    );
    expect(await adapter.verifyWebhook(expiredUnpaid, new Headers())).toEqual({
      type: "order.failed",
      provider: "alipay",
      orderId: ORDER_ID,
      externalId: "2026122422001400099",
      reason: "TRADE_CLOSED",
    });
  });

  test("symptom: Alipay partial refund webhook (TRADE_SUCCESS + refund_fee + out_biz_no) is misclassified as order.paid", async () => {
    const partialRefund = alipaySignForm(
      {
        ...baseParams,
        trade_status: "TRADE_SUCCESS",
        refund_fee: "35.50",
        out_biz_no: "HZ01RF001",
        gmt_refund: "2026-12-24 12:31:00.000",
      },
      alipayPlatformKeys.privateKey,
    );
    expect(await adapter.verifyWebhook(partialRefund, new Headers())).toEqual({
      type: "order.refunded",
      provider: "alipay",
      orderId: ORDER_ID,
      externalOrderId: "2026122422001400099",
      externalRefundId: "HZ01RF001",
      refundRequestId: "HZ01RF001",
      fiatCents: 3550,
      fiatCurrency: "CNY",
    });

    const paidWithZeroRefundFee = alipaySignForm(
      {
        ...baseParams,
        trade_status: "TRADE_SUCCESS",
        refund_fee: "0.00",
      },
      alipayPlatformKeys.privateKey,
    );
    expect(await adapter.verifyWebhook(paidWithZeroRefundFee, new Headers())).toEqual({
      type: "order.paid",
      provider: "alipay",
      orderId: ORDER_ID,
      externalId: "2026122422001400099",
      fiatCurrency: "CNY",
      fiatAmountCents: 10000,
    });

    refundResponseBody = {
      alipay_trade_refund_response: {
        code: "40004",
        msg: "Business Failed",
        sub_code: "ACQ.REFUND_AMT_NOT_EQUAL_TOTAL",
      },
    };
    await expectPaymentErr(
      () =>
        adapter.refund({
          orderId: ORDER_ID,
          externalOrderId: "2026122422001400099",
          refundRequestId: "rf_40004",
          fiatCurrency: "CNY",
          fiatCents: 3550,
          totalFiatCents: 10000,
        }),
      "ALIPAY_REFUND_FAILED",
      400,
    );

    refundResponseBody = {
      alipay_trade_refund_response: {
        code: "20000",
        msg: "Service Currently Unavailable",
      },
    };
    await expectPaymentErr(
      () =>
        adapter.refund({
          orderId: ORDER_ID,
          externalOrderId: "2026122422001400099",
          refundRequestId: "rf_20000",
          fiatCurrency: "CNY",
          fiatCents: 3550,
          totalFiatCents: 10000,
        }),
      "ALIPAY_REFUND_FAILED",
      502,
    );
  });
});
