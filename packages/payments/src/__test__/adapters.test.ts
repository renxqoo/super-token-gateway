import { describe, expect, test } from "bun:test";
import {
  createCipheriv,
  createHash,
  createHmac,
  createSign,
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import {
  PaymentError,
  convertReferralRewardAtoms,
  createAlipayAdapter,
  createEpayAdapter,
  createStripeAdapter,
  createWechatAdapter,
  fiatCentsToCreditAtoms,
  formatCentsToDecimal,
  parseFiatDecimalToCents,
} from "../index.ts";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const NOW_SEC = 1_760_000_000;

const alipayMerchantKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const alipayPlatformKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const wechatMerchantKeys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const wechatPlatformV1 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const wechatPlatformV2 = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function stripeSig(raw: Uint8Array, secret: string, ts: number): string {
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
  return new TextEncoder().encode(new URLSearchParams({ ...params, sign }).toString());
}

function wechatEncrypt(apiV3Key: string, plaintext: string, nonce: string, aad: string): string {
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(apiV3Key, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return ct.toString("base64");
}

function wechatSignedHeaders(
  raw: string,
  privPem: string,
  serial: string,
  ts: number,
  nonce = "nonce_123",
): Headers {
  const sig = createSign("RSA-SHA256")
    .update(`${ts}\n${nonce}\n${raw}\n`, "utf8")
    .sign(privPem, "base64");
  return new Headers({
    "wechatpay-timestamp": String(ts),
    "wechatpay-nonce": nonce,
    "wechatpay-signature": sig,
    "wechatpay-serial": serial,
  });
}

function epaySignForm(params: Record<string, string>, key: string): Uint8Array {
  const content = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${params[k]!}`)
    .join("&");
  const sign = createHash("md5").update(`${content}${key}`, "utf8").digest("hex");
  return new TextEncoder().encode(
    new URLSearchParams({ ...params, sign, sign_type: "MD5" }).toString(),
  );
}

async function expectPaymentErr(fn: () => Promise<unknown>, code: string, status: number) {
  try {
    await fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PaymentError);
    expect((e as PaymentError).code).toBe(code);
    expect((e as PaymentError).statusCode).toBe(status);
    return;
  }
  throw new Error(`Expected PaymentError ${code} (${status})`);
}

describe("Stripe payment adapter", () => {
  const secret = "whsec_test_stripe_secret";
  const adapter = createStripeAdapter({
    secretKey: "sk_test_123",
    webhookSecret: secret,
    nowSec: () => NOW_SEC,
    http: {
      fetchFn: async (url, init) => {
        if (url.pathname === "/v1/checkout/sessions") {
          expect(init.method).toBe("POST");
          return Response.json({
            id: "cs_test_001",
            url: "https://checkout.stripe.com/pay/cs_test_001",
          });
        }
        if (url.pathname === "/v1/refunds") {
          return Response.json({ id: "re_test_001", status: "succeeded" });
        }
        if (url.pathname === "/v1/invoices/in_test_001") {
          return Response.json({ invoice_pdf: "https://pay.stripe.com/invoice/in_test_001.pdf" });
        }
        return new Response("not found", { status: 404 });
      },
    },
  });

  test("verifies raw-byte HMAC-SHA256 webhooks across checkout, invoice renewal, cancellation, refund, and chargeback", async () => {
    const paidBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_paid_1",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_001",
            payment_status: "paid",
            amount_total: 2500,
            currency: "usd",
            subscription: "sub_001",
            metadata: { order_id: ORDER_ID, note: "中文UTF8🚀" },
            invoice: { invoice_pdf: "https://pay.stripe.com/inv.pdf" },
          },
        },
      }),
    );
    const paid = await adapter.verifyWebhook(
      paidBody,
      new Headers({ "stripe-signature": stripeSig(paidBody, secret, NOW_SEC - 300) }),
    );
    expect(paid).toEqual({
      type: "order.paid",
      provider: "stripe",
      orderId: ORDER_ID,
      externalId: "cs_test_001",
      fiatCurrency: "USD",
      fiatAmountCents: 2500,
      externalSubscriptionId: "sub_001",
      externalInvoicePdfUrl: "https://pay.stripe.com/inv.pdf",
    });

    const unpaidBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_unpaid",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_unpaid",
            payment_status: "unpaid",
            amount_total: 1000,
            currency: "usd",
            client_reference_id: ORDER_ID,
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        unpaidBody,
        new Headers({ "stripe-signature": stripeSig(unpaidBody, secret, NOW_SEC + 300) }),
      ),
    ).toBeNull();

    const renewBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_inv_1",
        type: "invoice.paid",
        data: {
          object: {
            id: "in_renew_1",
            billing_reason: "subscription_cycle",
            subscription: "sub_001",
            invoice_pdf: "https://pay.stripe.com/in_renew_1.pdf",
            lines: { data: [{ period: { start: 1_760_000_000, end: 1_762_678_400 } }] },
          },
        },
      }),
    );
    const renewed = await adapter.verifyWebhook(
      renewBody,
      new Headers({ "stripe-signature": stripeSig(renewBody, secret, NOW_SEC) }),
    );
    expect(renewed).toEqual({
      type: "subscription.renewed",
      provider: "stripe",
      externalSubscriptionId: "sub_001",
      externalInvoiceId: "in_renew_1",
      periodStart: new Date(1_760_000_000 * 1000).toISOString(),
      periodEnd: new Date(1_762_678_400 * 1000).toISOString(),
      externalInvoicePdfUrl: "https://pay.stripe.com/in_renew_1.pdf",
    });

    const disputeBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_disp_1",
        type: "charge.dispute.created",
        data: {
          object: {
            id: "dp_001",
            amount: 2500,
            currency: "usd",
            payment_intent: "pi_001",
            metadata: { order_id: ORDER_ID },
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        disputeBody,
        new Headers({ "stripe-signature": stripeSig(disputeBody, secret, NOW_SEC) }),
      ),
    ).toEqual({
      type: "order.chargeback",
      provider: "stripe",
      orderId: ORDER_ID,
      externalOrderId: "pi_001",
      externalRefundId: "dp_001",
      fiatCents: 2500,
      fiatCurrency: "USD",
    });

    const cancelBody = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_sub_del",
        type: "customer.subscription.deleted",
        data: { object: { id: "sub_001" } },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        cancelBody,
        new Headers({ "stripe-signature": stripeSig(cancelBody, secret, NOW_SEC) }),
      ),
    ).toEqual({
      type: "subscription.cancelled",
      provider: "stripe",
      externalSubscriptionId: "sub_001",
      eventId: "evt_sub_del",
    });
  });

  test("rejects missing, tampered, expired (>300s), and future (>300s) Stripe signatures", async () => {
    const body = new TextEncoder().encode(
      JSON.stringify({ id: "evt_1", type: "ping", data: { object: {} } }),
    );
    await expectPaymentErr(
      () => adapter.verifyWebhook(body, new Headers()),
      "INVALID_SIGNATURE",
      401,
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          body,
          new Headers({ "stripe-signature": stripeSig(body, secret, NOW_SEC - 301) }),
        ),
      "WEBHOOK_TIMESTAMP_EXPIRED",
      401,
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          body,
          new Headers({ "stripe-signature": stripeSig(body, secret, NOW_SEC + 301) }),
        ),
      "WEBHOOK_TIMESTAMP_EXPIRED",
      401,
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          body,
          new Headers({ "stripe-signature": stripeSig(body, "whsec_wrong", NOW_SEC) }),
        ),
      "INVALID_SIGNATURE",
      401,
    );
    const tampered = new TextEncoder().encode(
      JSON.stringify({ id: "evt_2", type: "ping", data: { object: {} } }),
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          tampered,
          new Headers({ "stripe-signature": stripeSig(body, secret, NOW_SEC) }),
        ),
      "INVALID_SIGNATURE",
      401,
    );
  });

  test("creates checkout, issues refund, fetches invoice URL, and blocks SSRF private URLs by default", async () => {
    const ck = await adapter.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "USD",
      fiatAmountCents: 1500,
      description: "Top-up $15",
    });
    expect(ck.externalId).toBe("cs_test_001");
    expect(ck.checkoutUrl).toContain("cs_test_001");
    expect(await adapter.getInvoiceUrl?.("in_test_001")).toBe(
      "https://pay.stripe.com/invoice/in_test_001.pdf",
    );
    const ref = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "pi_001",
      refundRequestId: "req_1",
      fiatCurrency: "USD",
      fiatCents: 1500,
      totalFiatCents: 1500,
    });
    expect(ref).toEqual({ externalRefundId: "re_test_001", status: "SUCCEEDED" });

    const ssrfAdapter = createStripeAdapter({
      secretKey: "sk_test",
      webhookSecret: secret,
      apiBaseUrl: "http://127.0.0.1:9",
    });
    await expectPaymentErr(
      () =>
        ssrfAdapter.createCheckout({
          orderId: ORDER_ID,
          organizationId: ORG_ID,
          kind: "TOPUP",
          fiatCurrency: "USD",
          fiatAmountCents: 500,
          description: "blocked",
        }),
      "UNSAFE_UPSTREAM_URL",
      400,
    );
  });
});

describe("Alipay RSA2 payment adapter", () => {
  const adapter = createAlipayAdapter({
    appId: "2026000100020003",
    sellerId: "2088100000000001",
    privateKeyPem: alipayMerchantKeys.privateKey,
    alipayPublicKeyPem: alipayPlatformKeys.publicKey,
    notifyUrl: "https://app.example.com/api/v1/webhooks/payments/alipay",
    http: {
      fetchFn: async () =>
        Response.json({ alipay_trade_refund_response: { code: "10000", msg: "Success" } }),
    },
  });

  test("verifies RSA2 webhooks, exact decimal parsing, ackResponse, and rejects tampered/mismatched callbacks", async () => {
    expect(adapter.ackResponse).toEqual({
      status: 200,
      contentType: "text/plain; charset=utf-8",
      body: "success",
    });
    const base = {
      app_id: "2026000100020003",
      seller_id: "2088100000000001",
      out_trade_no: ORDER_ID,
      trade_no: "2026122122001400001",
      trade_status: "TRADE_SUCCESS",
      total_amount: "99.90",
      empty_ignored: "",
      sign_type: "RSA2",
    };
    const raw = alipaySignForm(base, alipayPlatformKeys.privateKey);
    expect(await adapter.verifyWebhook(raw, new Headers())).toEqual({
      type: "order.paid",
      provider: "alipay",
      orderId: ORDER_ID,
      externalId: "2026122122001400001",
      fiatCurrency: "CNY",
      fiatAmountCents: 9990,
    });

    const tampered = new TextEncoder().encode(
      new TextDecoder().decode(raw).replace("99.90", "0.01"),
    );
    await expectPaymentErr(
      () => adapter.verifyWebhook(tampered, new Headers()),
      "INVALID_SIGNATURE",
      401,
    );

    const wrongSeller = alipaySignForm(
      { ...base, seller_id: "2088999999999999" },
      alipayPlatformKeys.privateKey,
    );
    await expectPaymentErr(
      () => adapter.verifyWebhook(wrongSeller, new Headers()),
      "MERCHANT_MISMATCH",
      400,
    );

    const wrongApp = alipaySignForm({ ...base, app_id: "9999" }, alipayPlatformKeys.privateKey);
    await expectPaymentErr(
      () => adapter.verifyWebhook(wrongApp, new Headers()),
      "MERCHANT_MISMATCH",
      400,
    );

    const checkout = await adapter.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 9990,
      description: "CNY Topup",
    });
    const parsedUrl = new URL(checkout.checkoutUrl);
    expect(parsedUrl.searchParams.get("sign_type")).toBe("RSA2");
    expect(parsedUrl.searchParams.get("sign")).toBeTruthy();

    const ref = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "2026122122001400001",
      refundRequestId: "rf_1",
      fiatCurrency: "CNY",
      fiatCents: 9990,
      totalFiatCents: 9990,
    });
    expect(ref.status).toBe("SUCCEEDED");
  });
});

describe("WeChat Pay v3 adapter", () => {
  const apiV3Key = "0123456789abcdef0123456789abcdef";
  let refreshCalls = 0;
  const adapter = createWechatAdapter({
    appId: "wx1234567890abcdef",
    mchId: "1900000109",
    merchantSerialNo: "MCH_SERIAL_01",
    merchantPrivateKeyPem: wechatMerchantKeys.privateKey,
    apiV3Key,
    platformPublicKeys: { PLAT_SERIAL_V1: wechatPlatformV1.publicKey },
    refreshPlatformKeys: async () => {
      refreshCalls += 1;
      return { PLAT_SERIAL_V2: wechatPlatformV2.publicKey };
    },
    notifyUrl: "https://app.example.com/api/v1/webhooks/payments/wechat",
    nowSec: () => NOW_SEC,
    http: {
      fetchFn: async (_url, init) => {
        const auth = new Headers(init.headers).get("authorization") ?? "";
        expect(auth.startsWith("WECHATPAY2-SHA256-RSA2048 ")).toBe(true);
        const m = /nonce_str="([^"]+)",signature="([^"]+)",timestamp="([^"]+)"/.exec(auth);
        expect(m).not.toBeNull();
        const verified = createVerify("RSA-SHA256")
          .update(
            `POST\n/v3/pay/transactions/native\n${m![3]}\n${m![1]}\n${String(init.body)}\n`,
            "utf8",
          )
          .verify(wechatMerchantKeys.publicKey, m![2]!, "base64");
        expect(verified).toBe(true);
        return Response.json({ code_url: "weixin://wxpay/bizpayurl?pr=mock123" });
      },
    },
  });

  test("verifies signature BEFORE decryption, handles key rotation, and decrypts AEAD-AES-256-GCM", async () => {
    expect(adapter.ackResponse.body).toBe('{"code":"SUCCESS","message":"成功"}');

    const bogusBody = JSON.stringify({
      event_type: "TRANSACTION.SUCCESS",
      resource: {
        algorithm: "AEAD_AES_256_GCM",
        ciphertext: "not_valid_base64_ct",
        nonce: "123456789012",
      },
    });
    const bogusBytes = new TextEncoder().encode(bogusBody);
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          bogusBytes,
          new Headers({
            "wechatpay-timestamp": String(NOW_SEC),
            "wechatpay-nonce": "n1",
            "wechatpay-signature": "AAAA",
            "wechatpay-serial": "PLAT_SERIAL_V1",
          }),
        ),
      "INVALID_SIGNATURE",
      401,
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          bogusBytes,
          wechatSignedHeaders(
            bogusBody,
            wechatPlatformV1.privateKey,
            "PLAT_SERIAL_V1",
            NOW_SEC - 301,
          ),
        ),
      "WEBHOOK_TIMESTAMP_EXPIRED",
      401,
    );

    const plaintext = JSON.stringify({
      appid: "wx1234567890abcdef",
      mchid: "1900000109",
      out_trade_no: ORDER_ID,
      transaction_id: "4200002400123456789",
      trade_state: "SUCCESS",
      amount: { total: 7200, currency: "CNY" },
    });
    const envelope = JSON.stringify({
      event_type: "TRANSACTION.SUCCESS",
      resource: {
        algorithm: "AEAD_AES_256_GCM",
        nonce: "nonce12bytes",
        associated_data: "transaction",
        ciphertext: wechatEncrypt(apiV3Key, plaintext, "nonce12bytes", "transaction"),
      },
    });
    const envBytes = new TextEncoder().encode(envelope);
    const ev1 = await adapter.verifyWebhook(
      envBytes,
      wechatSignedHeaders(envelope, wechatPlatformV1.privateKey, "PLAT_SERIAL_V1", NOW_SEC),
    );
    expect(ev1).toEqual({
      type: "order.paid",
      provider: "wechat",
      orderId: ORDER_ID,
      externalId: "4200002400123456789",
      fiatCurrency: "CNY",
      fiatAmountCents: 7200,
    });

    const ev2 = await adapter.verifyWebhook(
      envBytes,
      wechatSignedHeaders(envelope, wechatPlatformV2.privateKey, "PLAT_SERIAL_V2", NOW_SEC),
    );
    expect(ev2?.type).toBe("order.paid");
    await adapter.verifyWebhook(
      envBytes,
      wechatSignedHeaders(envelope, wechatPlatformV2.privateKey, "PLAT_SERIAL_V2", NOW_SEC),
    );
    expect(refreshCalls).toBe(1);

    const ck = await adapter.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 7200,
      description: "WeChat Topup",
    });
    expect(ck.checkoutUrl).toBe("weixin://wxpay/bizpayurl?pr=mock123");

    const refPlain = JSON.stringify({
      mchid: "1900000109",
      out_trade_no: ORDER_ID,
      transaction_id: "4200002400123456789",
      refund_id: "50300000001",
      refund_status: "SUCCESS",
      amount: { refund: 3600 },
    });
    const refEnv = JSON.stringify({
      event_type: "REFUND.SUCCESS",
      resource: {
        algorithm: "AEAD_AES_256_GCM",
        nonce: "nonce12bytes",
        associated_data: "refund",
        ciphertext: wechatEncrypt(apiV3Key, refPlain, "nonce12bytes", "refund"),
      },
    });
    const refEv = await adapter.verifyWebhook(
      new TextEncoder().encode(refEnv),
      wechatSignedHeaders(refEnv, wechatPlatformV1.privateKey, "PLAT_SERIAL_V1", NOW_SEC),
    );
    expect(refEv).toEqual({
      type: "order.refunded",
      provider: "wechat",
      orderId: ORDER_ID,
      externalOrderId: "4200002400123456789",
      externalRefundId: "50300000001",
      fiatCents: 3600,
      fiatCurrency: "CNY",
    });
  });
});

describe("EPay adapter with mandatory active order verification", () => {
  test("verifies MD5 signature + active act=order query and rejects spoofed unpaid or mismatched callbacks", async () => {
    let activeResponse: Record<string, unknown> = {
      code: 1,
      status: 1,
      out_trade_no: ORDER_ID,
      trade_no: "EPAY_20261221_01",
      money: "72.00",
    };
    let activeCalls = 0;
    const adapter = createEpayAdapter({
      apiBaseUrl: "https://epay.example.com",
      merchantId: "1001",
      merchantKey: "epay_secret_key_xyz",
      http: {
        fetchFn: async (url) => {
          activeCalls += 1;
          expect(url.searchParams.get("act")).toBe("order");
          expect(url.searchParams.get("out_trade_no")).toBe(ORDER_ID);
          return Response.json(activeResponse);
        },
      },
    });
    expect(adapter.ackResponse).toEqual({
      status: 200,
      contentType: "text/plain; charset=utf-8",
      body: "success",
    });

    const validBody = epaySignForm(
      {
        pid: "1001",
        trade_no: "EPAY_20261221_01",
        out_trade_no: ORDER_ID,
        trade_status: "TRADE_SUCCESS",
        money: "72.00",
      },
      "epay_secret_key_xyz",
    );
    expect(await adapter.verifyWebhook(validBody, new Headers())).toEqual({
      type: "order.paid",
      provider: "epay",
      orderId: ORDER_ID,
      externalId: "EPAY_20261221_01",
      fiatCurrency: "CNY",
      fiatAmountCents: 7200,
    });
    expect(activeCalls).toBe(1);

    const badSigBody = epaySignForm(
      {
        pid: "1001",
        trade_no: "EPAY_20261221_01",
        out_trade_no: ORDER_ID,
        trade_status: "TRADE_SUCCESS",
        money: "72.00",
      },
      "wrong_key",
    );
    await expectPaymentErr(
      () => adapter.verifyWebhook(badSigBody, new Headers()),
      "INVALID_SIGNATURE",
      401,
    );
    expect(activeCalls).toBe(1);

    activeResponse = {
      code: 1,
      status: 0,
      out_trade_no: ORDER_ID,
      trade_no: "EPAY_20261221_01",
      money: "72.00",
    };
    await expectPaymentErr(
      () => adapter.verifyWebhook(validBody, new Headers()),
      "EPAY_ACTIVE_VERIFY_FAILED",
      401,
    );

    activeResponse = {
      code: 1,
      status: 1,
      out_trade_no: ORDER_ID,
      trade_no: "EPAY_20261221_01",
      money: "0.01",
    };
    await expectPaymentErr(
      () => adapter.verifyWebhook(validBody, new Headers()),
      "EPAY_ACTIVE_VERIFY_FAILED",
      401,
    );

    activeResponse = {
      code: 1,
      status: 1,
      out_trade_no: ORDER_ID,
      trade_no: "OTHER_TRADE",
      money: "72.00",
    };
    await expectPaymentErr(
      () => adapter.verifyWebhook(validBody, new Headers()),
      "EPAY_ACTIVE_VERIFY_FAILED",
      401,
    );
  });
});

describe("Exact fiat decimal parsing and cross-currency math", () => {
  test("parses fiat decimals without floating-point inaccuracy and converts USD/CNY/POINTS accurately", () => {
    expect(parseFiatDecimalToCents("0.01")).toBe(1);
    expect(parseFiatDecimalToCents("19.99")).toBe(1999);
    expect(parseFiatDecimalToCents("100")).toBe(10000);
    expect(formatCentsToDecimal(1999)).toBe("19.99");
    expect(() => parseFiatDecimalToCents("19.999")).toThrow(PaymentError);
    expect(() => parseFiatDecimalToCents("-1.00")).toThrow(PaymentError);
    expect(() => parseFiatDecimalToCents("0.00")).toThrow(PaymentError);

    expect(
      fiatCentsToCreditAtoms("USD", 1000, "USD", { pointsPerUsd: 1000n, cnyPerUsdBps: 72000n }),
    ).toBe(10_000_000_000n);
    expect(
      fiatCentsToCreditAtoms("CNY", 7200, "USD", { pointsPerUsd: 1000n, cnyPerUsdBps: 72000n }),
    ).toBe(10_000_000_000n);
    expect(
      fiatCentsToCreditAtoms("CNY", 7200, "POINTS", { pointsPerUsd: 1000n, cnyPerUsdBps: 72000n }),
    ).toBe(10_000_000_000n);

    expect(convertReferralRewardAtoms(10_000_000_000n, "USD", "POINTS", 1000, 1000n)).toBe(
      1_000_000_000n,
    );
    expect(convertReferralRewardAtoms(10_000_000_000n, "POINTS", "USD", 1000, 1000n)).toBe(
      1_000_000_000n,
    );
    expect(convertReferralRewardAtoms(10_000_000_000n, "USD", "POINTS", 500, 2000n)).toBe(
      1_000_000_000n,
    );
  });
});
