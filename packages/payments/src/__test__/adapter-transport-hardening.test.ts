import { describe, expect, test } from "bun:test";
import { createSign, generateKeyPairSync } from "node:crypto";
import { readBoundedText } from "../adapters/http.ts";
import {
  PaymentError,
  createAlipayAdapter,
  createEpayAdapter,
  createStripeAdapter,
  createWechatAdapter,
} from "../index.ts";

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
const wechatMerchantKeys = generateKeyPairSync("rsa", RSA_OPTS);
const wechatPlatformV1 = generateKeyPairSync("rsa", RSA_OPTS);
const wechatPlatformV2 = generateKeyPairSync("rsa", RSA_OPTS);

function wechatSignedHeaders(raw: string, privPem: string, serial: string, ts: number): Headers {
  const nonce = "nonce_hardening";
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

describe("Bounded response reading, WeChat hardening, and EPay refund idempotency", () => {
  test("symptom: unbounded upstream response body exhausts memory across Stripe, Alipay, WeChat, and EPay adapters", async () => {
    expect(await readBoundedText(new Response("hello world"), 16)).toBe("hello world");

    await expectPaymentErr(
      () => readBoundedText(new Response("0123456789abcdefX"), 16),
      "UPSTREAM_RESPONSE_TOO_LARGE",
      502,
    );

    const hugePayload = "x".repeat(1024 * 1024 + 32);
    const hugeFetch = async () => new Response(hugePayload, { status: 200 });

    const stripe = createStripeAdapter({
      secretKey: "sk_huge",
      webhookSecret: "whsec_huge",
      returnUrl: "https://app.acme.test/ok",
      cancelUrl: "https://app.acme.test/cancel",
      http: { fetchFn: hugeFetch },
    });
    await expectPaymentErr(
      () =>
        stripe.createCheckout({
          orderId: ORDER_ID,
          organizationId: ORG_ID,
          kind: "TOPUP",
          fiatCurrency: "USD",
          fiatAmountCents: 1000,
          description: "Huge",
        }),
      "UPSTREAM_RESPONSE_TOO_LARGE",
      502,
    );

    const alipay = createAlipayAdapter({
      appId: "app_huge",
      sellerId: "seller_huge",
      privateKeyPem: alipayMerchantKeys.privateKey,
      alipayPublicKeyPem: alipayPlatformKeys.publicKey,
      http: { fetchFn: hugeFetch },
    });
    await expectPaymentErr(
      () =>
        alipay.refund({
          orderId: ORDER_ID,
          externalOrderId: "trade_huge",
          refundRequestId: "rf_huge",
          fiatCurrency: "CNY",
          fiatCents: 100,
          totalFiatCents: 100,
        }),
      "UPSTREAM_RESPONSE_TOO_LARGE",
      502,
    );

    const wechat = createWechatAdapter({
      appId: "wx_huge",
      mchId: "mch_huge",
      merchantSerialNo: "S1",
      merchantPrivateKeyPem: wechatMerchantKeys.privateKey,
      apiV3Key: "0123456789abcdef0123456789abcdef",
      platformPublicKeys: { P1: wechatPlatformV1.publicKey },
      notifyUrl: "https://app.acme.test/notify",
      http: { fetchFn: hugeFetch },
    });
    await expectPaymentErr(
      () =>
        wechat.createCheckout({
          orderId: ORDER_ID,
          organizationId: ORG_ID,
          kind: "TOPUP",
          fiatCurrency: "CNY",
          fiatAmountCents: 100,
          description: "Huge",
        }),
      "UPSTREAM_RESPONSE_TOO_LARGE",
      502,
    );

    const epay = createEpayAdapter({
      apiBaseUrl: "https://epay.example.com",
      merchantId: "1001",
      merchantKey: "epay_secret",
      http: { fetchFn: hugeFetch },
    });
    await expectPaymentErr(
      () =>
        epay.refund({
          orderId: ORDER_ID,
          externalOrderId: "ep_huge",
          refundRequestId: "rf_huge",
          fiatCurrency: "CNY",
          fiatCents: 100,
          totalFiatCents: 100,
        }),
      "UPSTREAM_RESPONSE_TOO_LARGE",
      502,
    );
  });

  test("symptom: WeChat refreshPlatformKeys transient failure locks out key refresh for full 60s cooldown", async () => {
    let now = NOW_SEC;
    let attempts = 0;
    const adapter = createWechatAdapter({
      appId: "wx_retry",
      mchId: "1900000109",
      merchantSerialNo: "MCH_1",
      merchantPrivateKeyPem: wechatMerchantKeys.privateKey,
      apiV3Key: "0123456789abcdef0123456789abcdef",
      platformPublicKeys: { PLAT_V1: wechatPlatformV1.publicKey },
      refreshCooldownSec: 60,
      nowSec: () => now,
      refreshPlatformKeys: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("transient network error");
        return { PLAT_V2: wechatPlatformV2.publicKey };
      },
    });

    const rawStr = JSON.stringify({
      event_type: "IGNORED.EVENT",
      resource: { algorithm: "AEAD_AES_256_GCM", ciphertext: "AAAA", nonce: "123456789012" },
    });
    const rawBytes = new TextEncoder().encode(rawStr);

    await expect(
      adapter.verifyWebhook(
        rawBytes,
        wechatSignedHeaders(rawStr, wechatPlatformV2.privateKey, "PLAT_V2", now),
      ),
    ).rejects.toThrow("transient network error");
    expect(attempts).toBe(1);

    now += 3;
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          rawBytes,
          wechatSignedHeaders(rawStr, wechatPlatformV2.privateKey, "PLAT_V2", now),
        ),
      "UNKNOWN_PLATFORM_SERIAL",
      401,
    );
    expect(attempts).toBe(1);

    now += 2;
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          rawBytes,
          wechatSignedHeaders(rawStr, wechatPlatformV2.privateKey, "PLAT_V2", now),
        ),
      "INVALID_WEBHOOK_PAYLOAD",
      400,
    );
    expect(attempts).toBe(2);

    now += 10;
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          rawBytes,
          wechatSignedHeaders(rawStr, wechatPlatformV2.privateKey, "PLAT_V3_MISSING", now),
        ),
      "UNKNOWN_PLATFORM_SERIAL",
      401,
    );
    expect(attempts).toBe(2);
  });

  test("symptom: WeChat H5 checkout hardcodes payer_client_ip to 127.0.0.1 instead of using payerClientIp or defaultPayerClientIp", async () => {
    const sentPayloads: Record<string, unknown>[] = [];
    const fetchFn = async (_url: URL, init: RequestInit) => {
      sentPayloads.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
      return Response.json({ h5_url: "https://wx.tenpay.com/cgi-bin/mmpayweb-bin/checkmweb" });
    };

    const adapterWithDefault = createWechatAdapter({
      appId: "wx_h5",
      mchId: "1900000109",
      merchantSerialNo: "MCH_1",
      merchantPrivateKeyPem: wechatMerchantKeys.privateKey,
      apiV3Key: "0123456789abcdef0123456789abcdef",
      platformPublicKeys: { PLAT_V1: wechatPlatformV1.publicKey },
      notifyUrl: "https://app.acme.test/notify",
      tradeType: "h5",
      defaultPayerClientIp: "203.0.113.10",
      http: { fetchFn },
    });

    await adapterWithDefault.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 1000,
      description: "Explicit IP",
      payerClientIp: "198.51.100.42",
    });
    expect(
      (sentPayloads[0]?.scene_info as Record<string, unknown> | undefined)?.payer_client_ip,
    ).toBe("198.51.100.42");

    await adapterWithDefault.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 1000,
      description: "Config default IP",
    });
    expect(
      (sentPayloads[1]?.scene_info as Record<string, unknown> | undefined)?.payer_client_ip,
    ).toBe("203.0.113.10");

    const adapterFallback = createWechatAdapter({
      appId: "wx_h5",
      mchId: "1900000109",
      merchantSerialNo: "MCH_1",
      merchantPrivateKeyPem: wechatMerchantKeys.privateKey,
      apiV3Key: "0123456789abcdef0123456789abcdef",
      platformPublicKeys: { PLAT_V1: wechatPlatformV1.publicKey },
      notifyUrl: "https://app.acme.test/notify",
      tradeType: "h5",
      http: { fetchFn },
    });
    await adapterFallback.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 1000,
      description: "Fallback IP",
    });
    expect(
      (sentPayloads[2]?.scene_info as Record<string, unknown> | undefined)?.payer_client_ip,
    ).toBe("127.0.0.1");
  });

  test("symptom: EPay refund omits out_refund_no idempotency key from POST body", async () => {
    let capturedBody = "";
    let capturedMethod = "";
    const adapter = createEpayAdapter({
      apiBaseUrl: "https://epay.example.com",
      merchantId: "1001",
      merchantKey: "epay_secret_key",
      http: {
        fetchFn: async (_url, init) => {
          capturedMethod = init.method ?? "";
          capturedBody = String(init.body ?? "");
          return Response.json({ code: 1, msg: "ok" });
        },
      },
    });

    const result = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "EPAY_TX_999",
      refundRequestId: "epay_ref_idem_01",
      fiatCurrency: "CNY",
      fiatCents: 2500,
      totalFiatCents: 5000,
    });
    expect(result).toEqual({ externalRefundId: "epay_ref_idem_01", status: "SUCCEEDED" });
    expect(capturedMethod).toBe("POST");
    const form = new URLSearchParams(capturedBody);
    expect(form.get("out_refund_no")).toBe("epay_ref_idem_01");
    expect(form.get("out_trade_no")).toBe(ORDER_ID);
    expect(form.get("trade_no")).toBe("EPAY_TX_999");
    expect(form.get("money")).toBe("25.00");
    expect(form.get("key")).toBe("epay_secret_key");
  });
});
