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
  test("C1 & R2b-1/2: Stripe extracts payment_intent, resolves cs_->pi_/invoice->pi_/ch_ on refund, resolves canonical re_ list for charge.refunded, validates currency", async () => {
    const secret = "whsec_r2_c1";
    const seenUrls: string[] = [];
    const seenBodies: string[] = [];
    const chargeRefundLists = new Map<string, unknown[]>([
      [
        "ch_1",
        [
          { id: "re_unexp_2", status: "succeeded", amount: 400, currency: "usd", created: 200 },
          { id: "re_unexp_pend", status: "pending", amount: 100, currency: "usd", created: 250 },
          { id: "re_unexp_1", status: "succeeded", amount: 300, currency: "usd", created: 100 },
        ],
      ],
    ]);
    const adapter = createStripeAdapter({
      secretKey: "sk_test_r2",
      webhookSecret: secret,
      nowSec: () => NOW_SEC,
      http: {
        fetchFn: async (url, init) => {
          seenUrls.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
          if (typeof init.body === "string") seenBodies.push(init.body);
          if (url.pathname === "/v1/checkout/sessions/cs_live_100") {
            return Response.json({ id: "cs_live_100", payment_intent: "pi_resolved_100" });
          }
          if (url.pathname === "/v1/checkout/sessions/cs_sub_pi") {
            return Response.json({ id: "cs_sub_pi", payment_intent: null, invoice: "in_sub_pi" });
          }
          if (url.pathname === "/v1/invoices/in_sub_pi") {
            return Response.json({ id: "in_sub_pi", payment_intent: "pi_sub_1" });
          }
          if (url.pathname === "/v1/checkout/sessions/cs_sub_ch") {
            return Response.json({ id: "cs_sub_ch", payment_intent: null, invoice: "in_sub_ch" });
          }
          if (url.pathname === "/v1/invoices/in_sub_ch") {
            return Response.json({ id: "in_sub_ch", payment_intent: null, charge: "ch_sub_2" });
          }
          if (url.pathname === "/v1/checkout/sessions/cs_sub_none") {
            return Response.json({
              id: "cs_sub_none",
              payment_intent: null,
              invoice: "in_sub_none",
            });
          }
          if (url.pathname === "/v1/invoices/in_sub_none") {
            return Response.json({ id: "in_sub_none", payment_intent: null, charge: null });
          }
          if (url.pathname === "/v1/refunds" && (init.method ?? "GET") === "GET") {
            const ch = url.searchParams.get("charge") ?? "";
            if (ch === "ch_err") return new Response("stripe down", { status: 500 });
            return Response.json({ object: "list", data: chargeRefundLists.get(ch) ?? [] });
          }
          if (url.pathname === "/v1/refunds" && init.method === "POST") {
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

    const subPiRef = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "cs_sub_pi",
      refundRequestId: "idem-cs-sub-pi",
      fiatCurrency: "USD",
      fiatCents: 2000,
      totalFiatCents: 2000,
    });
    expect(subPiRef).toEqual({ externalRefundId: "re_r2_100", status: "SUCCEEDED" });
    expect(seenBodies.at(-1)).toContain("payment_intent=pi_sub_1");

    const subChRef = await adapter.refund({
      orderId: ORDER_ID,
      externalOrderId: "cs_sub_ch",
      refundRequestId: "idem-cs-sub-ch",
      fiatCurrency: "USD",
      fiatCents: 2000,
      totalFiatCents: 2000,
    });
    expect(subChRef).toEqual({ externalRefundId: "re_r2_100", status: "SUCCEEDED" });
    expect(seenBodies.at(-1)).toContain("charge=ch_sub_2");

    await expectPaymentErr(
      () =>
        adapter.refund({
          orderId: ORDER_ID,
          externalOrderId: "cs_sub_none",
          refundRequestId: "idem-cs-sub-none",
          fiatCurrency: "USD",
          fiatCents: 2000,
          totalFiatCents: 2000,
        }),
      "MISSING_PAYMENT_INTENT",
      409,
    );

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
      externalRefundId: "re_unexp_2",
      fiatCents: 400,
      fiatCurrency: "USD",
      refundItems: [
        { externalRefundId: "re_unexp_1", fiatCents: 300 },
        { externalRefundId: "re_unexp_2", fiatCents: 400 },
      ],
    });
    expect(seenUrls).toContain("GET /v1/refunds?charge=ch_1&limit=100");

    const failedListRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_chg_err",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_err",
            payment_intent: "pi_resolved_100",
            currency: "usd",
            amount_refunded: 400,
          },
        },
      }),
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          failedListRaw,
          new Headers({ "stripe-signature": stripeSig(failedListRaw, secret) }),
        ),
      "STRIPE_API_ERROR",
      502,
    );

    const missingChargeRaw = new TextEncoder().encode(
      JSON.stringify({
        id: "evt_chg_noid",
        type: "charge.refunded",
        data: {
          object: {
            payment_intent: "pi_resolved_100",
            currency: "usd",
            amount_refunded: 400,
          },
        },
      }),
    );
    await expectPaymentErr(
      () =>
        adapter.verifyWebhook(
          missingChargeRaw,
          new Headers({ "stripe-signature": stripeSig(missingChargeRaw, secret) }),
        ),
      "INVALID_WEBHOOK_PAYLOAD",
      400,
    );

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
