import { describe, expect, test } from "bun:test";
import {
  createCipheriv,
  createHmac,
  createSign,
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import { canonicalSignString } from "../adapters/http.ts";
import {
  PaymentError,
  createAlipayAdapter,
  createStripeAdapter,
  createWechatAdapter,
} from "../index.ts";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const NOW_SEC = 1_760_000_000;
const rsaOpts = {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki" as const, format: "pem" as const },
  privateKeyEncoding: { type: "pkcs8" as const, format: "pem" as const },
};

function stripeSig(body: Uint8Array, secret: string, ts = NOW_SEC): string {
  const mac = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), body]))
    .digest("hex");
  return `t=${ts},v1=${mac}`;
}

function wechatEncrypt(apiV3Key: string, plaintext: string, nonce: string, aad: string): string {
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(apiV3Key, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  cipher.setAAD(Buffer.from(aad, "utf8"));
  return Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

function wechatSignedHeaders(body: Uint8Array, key: string, serial: string, ts = NOW_SEC): Headers {
  const nonce = "nonce_wechat_r2";
  const msg = Buffer.concat([Buffer.from(`${ts}\n${nonce}\n`), body, Buffer.from("\n")]);
  const sig = createSign("RSA-SHA256").update(msg).sign(key, "base64");
  return new Headers({
    "wechatpay-timestamp": String(ts),
    "wechatpay-nonce": nonce,
    "wechatpay-signature": sig,
    "wechatpay-serial": serial,
  });
}

async function expectPaymentErr(fn: () => Promise<unknown>, code: string, status?: number) {
  let caught: unknown;
  try {
    await fn();
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(PaymentError);
  const pe = caught as PaymentError;
  expect(pe.code).toBe(code);
  if (status !== undefined) expect(pe.statusCode).toBe(status);
}

describe("R2 adapter security regressions (C1, H3, M4)", () => {
  test("C1: Stripe extracts payment_intent, resolves cs_->pi_ on refund, handles refund.updated and unexpanded charge.refunded, validates currency", async () => {
    const secret = "whsec_r2_c1";
    const seenUrls: string[] = [];
    const seenBodies: string[] = [];
    const adapter = createStripeAdapter({
      secretKey: "sk_test_r2",
      webhookSecret: secret,
      nowSec: () => NOW_SEC,
      http: {
        fetchFn: async (url, init) => {
          seenUrls.push(`${init.method ?? "GET"} ${url.pathname}`);
          if (typeof init.body === "string") seenBodies.push(init.body);
          if (url.pathname === "/v1/checkout/sessions/cs_live_100") {
            return Response.json({ id: "cs_live_100", payment_intent: "pi_resolved_100" });
          }
          if (url.pathname === "/v1/refunds") {
            return Response.json({ id: "re_r2_100", status: "succeeded" });
          }
          return new Response("not found", { status: 404 });
        },
      },
    });

    const paidRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_paid_pi",
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_live_100",
            payment_intent: "pi_resolved_100",
            payment_status: "paid",
            amount_total: 1000,
            currency: "usd",
            metadata: { order_id: ORDER_ID },
          },
        },
      }),
    );
    const paidEv = await adapter.verifyWebhook(
      paidRaw,
      new Headers({ "stripe-signature": stripeSig(paidRaw, secret) }),
    );
    expect(paidEv).toMatchObject({ type: "order.paid", externalId: "pi_resolved_100" });

    const refunded = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "cs_live_100",
      refundRequestId: "idem-cs-resolve",
      fiatCurrency: "USD",
      fiatCents: 400,
      totalFiatCents: 1000,
    });
    expect(refunded).toEqual({ externalRefundId: "re_r2_100", status: "SUCCEEDED" });
    expect(seenUrls).toEqual(["GET /v1/checkout/sessions/cs_live_100", "POST /v1/refunds"]);
    expect(seenBodies[0]).toContain("payment_intent=pi_resolved_100");

    const pendingRefundRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_ref_pend",
        type: "refund.updated",
        data: {
          object: {
            id: "re_pend",
            status: "pending",
            amount: 300,
            currency: "usd",
            payment_intent: "pi_resolved_100",
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        pendingRefundRaw,
        new Headers({ "stripe-signature": stripeSig(pendingRefundRaw, secret) }),
      ),
    ).toBeNull();

    const okRefundRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_ref_ok",
        type: "refund.updated",
        data: {
          object: {
            id: "re_ok_1",
            status: "succeeded",
            amount: 300,
            currency: "usd",
            payment_intent: "pi_resolved_100",
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        okRefundRaw,
        new Headers({ "stripe-signature": stripeSig(okRefundRaw, secret) }),
      ),
    ).toEqual({
      type: "order.refunded",
      provider: "stripe",
      orderId: undefined,
      externalOrderId: "pi_resolved_100",
      externalRefundId: "re_ok_1",
      fiatCents: 300,
      fiatCurrency: "USD",
    });

    const unexpandedRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_chg_unexp",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            payment_intent: "pi_resolved_100",
            currency: "usd",
            amount_refunded: 700,
          },
        },
      }),
    );
    expect(
      await adapter.verifyWebhook(
        unexpandedRaw,
        new Headers({ "stripe-signature": stripeSig(unexpandedRaw, secret) }),
      ),
    ).toEqual({
      type: "order.refunded",
      provider: "stripe",
      orderId: undefined,
      externalOrderId: "pi_resolved_100",
      externalRefundId: "evt_chg_unexp",
      fiatCents: 700,
      fiatCurrency: "USD",
      isCumulative: true,
    });

    const mismatchCurrRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_chg_badcur",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_2",
            payment_intent: "pi_resolved_100",
            currency: "usd",
            amount_refunded: 300,
            refunds: {
              data: [
                {
                  id: "re_badcur",
                  status: "succeeded",
                  amount: 300,
                  currency: "cny",
                  created: 100,
                },
              ],
            },
          },
        },
      }),
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          mismatchCurrRaw,
          new Headers({ "stripe-signature": stripeSig(mismatchCurrRaw, secret) }),
        ),
      "CURRENCY_MISMATCH",
      409,
    );
  });

  test("H3: Alipay outbound createCheckout and refund RSA2 signatures include sign_type=RSA2", async () => {
    const merchant = generateKeyPairSync("rsa", rsaOpts);
    const alipayPub = generateKeyPairSync("rsa", rsaOpts);
    let capturedRefundForm = "";
    const adapter = createAlipayAdapter({
      appId: "2026000000000001",
      sellerId: "2088000000000001",
      privateKeyPem: merchant.privateKey,
      alipayPublicKeyPem: alipayPub.publicKey,
      http: {
        fetchFn: async (_url, init) => {
          capturedRefundForm = String(init.body ?? "");
          return Response.json({ alipay_trade_refund_response: { code: "10000", msg: "Success" } });
        },
      },
    });

    const ck = await adapter.createCheckout({
      orderId: ORDER_ID,
      organizationId: ORG_ID,
      kind: "TOPUP",
      fiatCurrency: "CNY",
      fiatAmountCents: 5000,
      description: "Alipay H3 Test",
    });
    const ckParams = Object.fromEntries(new URL(ck.checkoutUrl).searchParams.entries());
    const withSignType = canonicalSignString(ckParams, true);
    const withoutSignType = canonicalSignString(ckParams, false);
    expect(withSignType).toContain("sign_type=RSA2");
    expect(withoutSignType).not.toContain("sign_type=RSA2");
    expect(
      createVerify("RSA-SHA256")
        .update(withSignType, "utf8")
        .verify(merchant.publicKey, ckParams.sign!, "base64"),
    ).toBe(true);
    expect(
      createVerify("RSA-SHA256")
        .update(withoutSignType, "utf8")
        .verify(merchant.publicKey, ckParams.sign!, "base64"),
    ).toBe(false);

    await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "202612210001",
      refundRequestId: "ref_h3_001",
      fiatCurrency: "CNY",
      fiatCents: 1000,
      totalFiatCents: 5000,
    });
    const refParams = Object.fromEntries(new URLSearchParams(capturedRefundForm).entries());
    expect(
      createVerify("RSA-SHA256")
        .update(canonicalSignString(refParams, true), "utf8")
        .verify(merchant.publicKey, refParams.sign!, "base64"),
    ).toBe(true);
  });

  test("M4: WeChat REFUND.SUCCESS fails closed on missing mchid and throttles refreshPlatformKeys with single-flight and cooldown", async () => {
    const merchant = generateKeyPairSync("rsa", rsaOpts);
    const platV1 = generateKeyPairSync("rsa", rsaOpts);
    const apiV3Key = "0123456789abcdef0123456789abcdef";
    let now = NOW_SEC;
    let refreshCount = 0;
    const adapter = createWechatAdapter({
      appId: "wx_r2",
      mchId: "1900000109",
      merchantSerialNo: "MERCH_1",
      merchantPrivateKeyPem: merchant.privateKey,
      apiV3Key,
      platformPublicKeys: { PLAT_V1: platV1.publicKey },
      nowSec: () => now,
      refreshCooldownSec: 60,
      refreshPlatformKeys: async () => {
        refreshCount += 1;
        await Bun.sleep(20);
        return { PLAT_V1: platV1.publicKey };
      },
    });

    const missingMchidBody = new TextEncoder().encode(
      JSON.stringify({
        event_type: "REFUND.SUCCESS",
        resource: {
          algorithm: "AEAD_AES_256_GCM",
          nonce: "nonce12bytes",
          associated_data: "refund",
          ciphertext: wechatEncrypt(
            apiV3Key,
            JSON.stringify({
              out_trade_no: ORDER_ID,
              refund_id: "re_no_mchid",
              refund_status: "SUCCESS",
              amount: { refund: 100 },
            }),
            "nonce12bytes",
            "refund",
          ),
        },
      }),
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          missingMchidBody,
          wechatSignedHeaders(missingMchidBody, platV1.privateKey, "PLAT_V1", now),
        ),
      "MERCHANT_MISMATCH",
      400,
    );

    const probeBody = new TextEncoder().encode('{"event_type":"PING","resource":{}}');
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        adapter.verifyWebhook(
          probeBody,
          wechatSignedHeaders(probeBody, platV1.privateKey, "UNKNOWN_SERIAL", now),
        ),
      ),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    expect(refreshCount).toBe(1);

    now += 30;
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          probeBody,
          wechatSignedHeaders(probeBody, platV1.privateKey, "UNKNOWN_SERIAL_2", now),
        ),
      "UNKNOWN_PLATFORM_SERIAL",
      401,
    );
    expect(refreshCount).toBe(1);

    now += 31;
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          probeBody,
          wechatSignedHeaders(probeBody, platV1.privateKey, "UNKNOWN_SERIAL_3", now),
        ),
      "UNKNOWN_PLATFORM_SERIAL",
      401,
    );
    expect(refreshCount).toBe(2);
  });
});
