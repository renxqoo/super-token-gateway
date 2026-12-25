import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type QuotaGuard,
  auditBillingConservation,
  createRedisQuotaGuard,
  grantCredit,
  settleChargeBatch,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import {
  PaymentError,
  claimRedeemCode,
  createAlipayAdapter,
  createEpayAdapter,
  createPaymentsService,
  createRedeemCode,
  createStripeAdapter,
  createWechatAdapter,
  exportInvoicesCsv,
  exportUsageChargesCsv,
  getInvoice,
  handlePaymentWebhook,
  initiateOrderRefund,
  listInvoices,
  triggerReferralReward,
} from "@gateway/payments";
import type { SQL } from "bun";
import {
  createCipheriv,
  createHash,
  createHmac,
  createSign,
  generateKeyPairSync,
} from "node:crypto";
import { registerPaymentsR2Tests, type StripeRefundMockMode } from "./v6-payments-r2-cases.ts";
import { seedBillingOrg, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let mockServer: ReturnType<typeof Bun.serve> | null = null;
let db!: SQL;
let redis!: QuotaGuard;
let modelId = "";
let mockBaseUrl = "";
let orgSeq = 0;
let stripeRefundCalls = 0;
let stripeSessionSeq = 0;
let stripeRefundMode: StripeRefundMockMode = "succeeded";

const STRIPE_WHSEC = "whsec_v6_integration_secret";
const EPAY_KEY = "epay_v6_integration_key";
const WECHAT_V3_KEY = "0123456789abcdef0123456789abcdef";
const rsaOpts = {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki" as const, format: "pem" as const },
  privateKeyEncoding: { type: "pkcs8" as const, format: "pem" as const },
};
const [alipayMerchant, alipayPlatform, wechatMerchant, wechatPlatform] = [
  generateKeyPairSync("rsa", rsaOpts),
  generateKeyPairSync("rsa", rsaOpts),
  generateKeyPairSync("rsa", rsaOpts),
  generateKeyPairSync("rsa", rsaOpts),
];
const epayActiveLedger = new Map<string, { status: number; trade_no: string; money: string }>();
const stripeChargeRefunds = new Map<string, Record<string, unknown>[]>();

function stripeEvent(id: string, type: string, object: Record<string, unknown>) {
  const raw = new TextEncoder().encode(JSON.stringify({ id, type, data: { object } }));
  const ts = Math.floor(Date.now() / 1000);
  const mac = createHmac("sha256", STRIPE_WHSEC)
    .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), raw]))
    .digest("hex");
  return { raw, headers: new Headers({ "stripe-signature": `t=${ts},v1=${mac}` }) };
}

function canonicalParams(params: Record<string, string>) {
  return Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${params[k]!}`)
    .join("&");
}

function signAlipayForm(params: Record<string, string>): Uint8Array {
  const sign = createSign("RSA-SHA256")
    .update(canonicalParams(params), "utf8")
    .sign(alipayPlatform.privateKey, "base64");
  return new TextEncoder().encode(
    new URLSearchParams({ ...params, sign, sign_type: "RSA2" }).toString(),
  );
}

function signWechat(plaintextObj: Record<string, unknown>, eventType = "TRANSACTION.SUCCESS") {
  const [nonce, aad] = ["v6nonce12byt", "transaction"];
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(WECHAT_V3_KEY, "utf8"),
    Buffer.from(nonce, "utf8"),
  );
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ct = Buffer.concat([
    cipher.update(JSON.stringify(plaintextObj), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  const body = JSON.stringify({
    event_type: eventType,
    resource: { algorithm: "AEAD_AES_256_GCM", nonce, associated_data: aad, ciphertext: ct },
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createSign("RSA-SHA256")
    .update(`${ts}\n${nonce}\n${body}\n`, "utf8")
    .sign(wechatPlatform.privateKey, "base64");
  return {
    rawBody: new TextEncoder().encode(body),
    headers: new Headers({
      "wechatpay-timestamp": ts,
      "wechatpay-nonce": nonce,
      "wechatpay-signature": sig,
      "wechatpay-serial": "WECHAT_PLAT_1",
    }),
  };
}

function signEpayForm(params: Record<string, string>): Uint8Array {
  const sign = createHash("md5")
    .update(`${canonicalParams(params)}${EPAY_KEY}`, "utf8")
    .digest("hex");
  return new TextEncoder().encode(
    new URLSearchParams({ ...params, sign, sign_type: "MD5" }).toString(),
  );
}

async function seedOrg(currency: SettlementCurrency, referredByOrgId?: string) {
  const seeded = await seedBillingOrg(db, ++orgSeq, currency);
  if (referredByOrgId) {
    await db`UPDATE public.organizations SET referred_by_org_id = ${referredByOrgId}::uuid WHERE id = ${seeded.orgId}::uuid`;
  }
  return seeded;
}

async function settleOne(orgId: string, apiKeyId: string, costAtoms: bigint, op = "chat") {
  const res = await settleChargeBatch(db, [
    {
      requestId: fastUuidV7(),
      organizationId: orgId,
      apiKeyId,
      modelId,
      operation: op,
      status: "SETTLED",
      customerCurrency: "USD",
      customerCostAtoms: costAtoms,
    },
  ]);
  await redis.syncBalance(res.orgSnapshots.get(orgId)!);
  return res.items[0]!;
}

async function assertConserved() {
  const report = await auditBillingConservation(db, redis);
  expect(report.violations).toEqual([]);
  expect(report.ok).toBe(true);
}

function buildService() {
  const http = { allowPrivate: true };
  return createPaymentsService({
    db,
    quotaGuard: redis,
    adapters: {
      stripe: createStripeAdapter({
        secretKey: "sk_test_live",
        webhookSecret: STRIPE_WHSEC,
        apiBaseUrl: mockBaseUrl,
        returnUrl: "https://app.example.com/billing?stripe=success",
        cancelUrl: "https://app.example.com/billing?stripe=cancel",
        http,
      }),
      alipay: createAlipayAdapter({
        appId: "2026000100020003",
        sellerId: "2088100000000001",
        privateKeyPem: alipayMerchant.privateKey,
        alipayPublicKeyPem: alipayPlatform.publicKey,
        gatewayUrl: `${mockBaseUrl}/alipay`,
        http,
      }),
      wechat: createWechatAdapter({
        appId: "wx1234567890abcdef",
        mchId: "1900000109",
        merchantSerialNo: "MCH_1",
        merchantPrivateKeyPem: wechatMerchant.privateKey,
        apiV3Key: WECHAT_V3_KEY,
        platformPublicKeys: { WECHAT_PLAT_1: wechatPlatform.publicKey },
        apiBaseUrl: mockBaseUrl,
        notifyUrl: "https://app.example.com/api/v1/webhooks/payments/wechat",
        http,
      }),
      epay: createEpayAdapter({
        apiBaseUrl: mockBaseUrl,
        merchantId: "1001",
        merchantKey: EPAY_KEY,
        http,
      }),
    },
  });
}

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-payments-",
    pgUser: "v6_pay_pg",
    dbName: "stg_v6_payments_growth",
  });
  db = infra.db;
  modelId = fastUuidV7();
  await db`INSERT INTO public.models (id, public_id, display_name, provider_family) VALUES (${modelId}::uuid, 'gpt-pay-test', 'GPT Pay Test', 'openai')`;
  await db`UPDATE public.platform_settings SET value = '1000'::jsonb WHERE key = 'points_per_usd'`;
  await db`UPDATE public.platform_settings SET value = '1000'::jsonb WHERE key = 'referral_rate_bps'`;

  redis = createRedisQuotaGuard(infra.redisUrl, { keyPrefix: "stg_pay", defaultGwId: "gw-pay" });
  await waitFor(async () => ((await redis.ping()) ? true : null), 3_000);

  mockServer = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/v1/checkout/sessions") {
        const id = `cs_live_${++stripeSessionSeq}`;
        return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}` });
      }
      if (url.pathname.startsWith("/v1/checkout/sessions/")) {
        const sid = url.pathname.split("/").pop()!;
        return Response.json({ id: sid, payment_intent: `pi_${sid}` });
      }
      if (url.pathname === "/v1/refunds") {
        if (req.method === "GET") {
          const data = stripeChargeRefunds.get(url.searchParams.get("charge") ?? "") ?? [];
          return Response.json({ object: "list", data });
        }
        stripeRefundCalls += 1;
        if (stripeRefundMode === "fail")
          return new Response("invalid refund request", { status: 400 });
        if (stripeRefundMode === "slow_succeeded") await Bun.sleep(60);
        const st = stripeRefundMode === "pending" ? "pending" : "succeeded";
        return Response.json({ id: `re_live_${stripeRefundCalls}`, status: st });
      }
      if (url.pathname.startsWith("/v1/invoices/")) {
        return Response.json({
          invoice_pdf: `https://pay.stripe.com/inv/${url.pathname.split("/").pop()}.pdf`,
        });
      }
      if (url.pathname === "/v3/pay/transactions/native") {
        const body = (await req.json()) as { out_trade_no: string };
        return Response.json({ code_url: `weixin://wxpay/bizpayurl?pr=${body.out_trade_no}` });
      }
      if (url.pathname === "/api.php" && url.searchParams.get("act") === "order") {
        const out = url.searchParams.get("out_trade_no") ?? "";
        const entry = epayActiveLedger.get(out);
        return entry
          ? Response.json({ code: 1, out_trade_no: out, ...entry })
          : Response.json({ code: -1, msg: "not found" });
      }
      return new Response("not found", { status: 404 });
    },
  });
  mockBaseUrl = `http://127.0.0.1:${mockServer.port}`;
});

afterAll(async () => {
  mockServer?.stop(true);
  await redis?.close().catch(() => undefined);
  await infra?.stop();
});

describe("v6 E3 & B5: Unified Payment SPI, Concurrency Idempotency, Growth & Conservation", () => {
  test("E3: all 4 payment adapters execute end-to-end with amount-mismatch, forged-EPay, and CSV safety checks", async () => {
    const svc = buildService();
    const { orgId } = await seedOrg("USD");

    const stripeOrd = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 2_000_000_000n,
    });
    const wrongAmt = stripeEvent("evt_wrong_amt", "checkout.session.completed", {
      id: stripeOrd.order.external_id,
      payment_status: "paid",
      amount_total: 999,
      currency: "usd",
      metadata: { order_id: stripeOrd.order.id },
    });
    await expect(svc.handleWebhook("stripe", wrongAmt.raw, wrongAmt.headers)).rejects.toMatchObject(
      {
        code: "ORDER_MISMATCH",
      },
    );

    const sEv = stripeEvent("evt_e3_stripe", "checkout.session.completed", {
      id: stripeOrd.order.external_id,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: stripeOrd.order.id },
      invoice_pdf: "https://pay.stripe.com/e3_stripe.pdf",
    });
    const sRes = await svc.handleWebhook("stripe", sEv.raw, sEv.headers, {
      billingProfile: { legal_name: '=CMD|" /C calc"!A0', country: "US" },
    });
    expect(sRes.applied).toBe(true);
    expect(sRes.orderStatus).toBe("PAID");

    const expiredOrd = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 500,
    });
    const expEv = stripeEvent("evt_exp", "checkout.session.expired", {
      id: expiredOrd.order.external_id,
      metadata: { order_id: expiredOrd.order.id },
    });
    const expRes = await svc.handleWebhook("stripe", expEv.raw, expEv.headers);
    expect(expRes.applied).toBe(true);
    expect(expRes.orderStatus).toBe("FAILED");

    const alipayOrd = await svc.createTopupOrder("alipay", {
      organizationId: orgId,
      fiatCurrency: "CNY",
      fiatAmountCents: 7250,
    });
    const aRes = await svc.handleWebhook(
      "alipay",
      signAlipayForm({
        app_id: "2026000100020003",
        seller_id: "2088100000000001",
        out_trade_no: alipayOrd.order.id,
        trade_no: "ALI_TRADE_001",
        trade_status: "TRADE_SUCCESS",
        total_amount: "72.50",
      }),
      new Headers(),
    );
    expect(aRes.applied).toBe(true);
    expect(aRes.ack.body).toBe("success");

    const wechatOrd = await svc.createTopupOrder("wechat", {
      organizationId: orgId,
      fiatCurrency: "CNY",
      fiatAmountCents: 7250,
    });
    const wc = signWechat({
      appid: "wx1234567890abcdef",
      mchid: "1900000109",
      out_trade_no: wechatOrd.order.id,
      transaction_id: "WX_TX_001",
      trade_state: "SUCCESS",
      amount: { total: 7250, currency: "CNY" },
    });
    const wRes = await svc.handleWebhook("wechat", wc.rawBody, wc.headers);
    expect(wRes.applied).toBe(true);
    expect(wRes.ack.body).toBe('{"code":"SUCCESS","message":"成功"}');

    const epayOrd = await svc.createTopupOrder("epay", {
      organizationId: orgId,
      fiatCurrency: "CNY",
      fiatAmountCents: 7250,
    });
    epayActiveLedger.set(epayOrd.order.id, { status: 0, trade_no: "EPAY_TX_001", money: "72.50" });
    const epayRaw = signEpayForm({
      pid: "1001",
      trade_no: "EPAY_TX_001",
      out_trade_no: epayOrd.order.id,
      trade_status: "TRADE_SUCCESS",
      money: "72.50",
    });
    await expect(svc.handleWebhook("epay", epayRaw, new Headers())).rejects.toThrow(PaymentError);

    epayActiveLedger.set(epayOrd.order.id, { status: 1, trade_no: "EPAY_TX_001", money: "72.50" });
    const eRes = await svc.handleWebhook("epay", epayRaw, new Headers());
    expect(eRes.applied).toBe(true);
    expect(eRes.ack.body).toBe("success");

    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(42_000_000_000n);
    expect(await listInvoices(db, { organizationId: orgId })).toHaveLength(4);
    expect(
      (await getInvoice(db, { invoiceId: sRes.invoiceId!, organizationId: orgId })).invoice_number,
    ).toMatch(/^INV-\d{6}-[0-9A-F]{16}$/);
    const csv = await exportInvoicesCsv(db, { organizationId: orgId });
    expect(csv).toContain(`"'=CMD|"" /C calc""!A0"`);
    expect(csv).toContain("https://pay.stripe.com/e3_stripe.pdf");
    await expect(
      exportUsageChargesCsv(db, {
        organizationId: orgId,
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-12-31T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ code: "INVALID_DATE_RANGE" });
    await assertConserved();
  });

  test("B5: 50-way concurrent webhook replay credits exactly once with 1 invoice, 1 referral reward, and 0 deadlocks", async () => {
    const svc = buildService();
    const referrer = await seedOrg("USD");
    const referee = await seedOrg("USD", referrer.orgId);

    const { order } = await svc.createTopupOrder("stripe", {
      organizationId: referee.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 2000,
    });
    const ev = stripeEvent("evt_replay_50", "checkout.session.completed", {
      id: order.external_id,
      payment_status: "paid",
      amount_total: 2000,
      currency: "usd",
      metadata: { order_id: order.id },
    });
    const results = await Promise.all(
      Array.from({ length: 50 }, () => svc.handleWebhook("stripe", ev.raw, ev.headers)),
    );
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(results.filter((r) => !r.applied)).toHaveLength(49);

    const [invCnt] = await db<
      { c: string }[]
    >`SELECT count(*)::text AS c FROM public.invoices WHERE payment_order_id = ${order.id}::uuid`;
    const [refCnt] = await db<
      { c: string }[]
    >`SELECT count(*)::text AS c FROM public.referral_rewards WHERE trigger_id = ${order.id}`;
    expect(Number(invCnt!.c)).toBe(1);
    expect(Number(refCnt!.c)).toBe(1);
    expect((await redis.inspectOrgState(referee.orgId))?.availAtoms).toBe(20_000_000_000n);
    expect((await redis.inspectOrgState(referrer.orgId))?.availAtoms).toBe(2_000_000_000n);
    await assertConserved();
  });

  test("B5: 50-way concurrent redeem claims enforce single/multi-use caps and reject expired & wrong-currency codes", async () => {
    const sameOrg = await seedOrg("USD");
    const { code: multi } = await createRedeemCode(db, {
      currency: "USD",
      grantAtoms: 1_000_000_000n,
      maxUses: 5,
    });
    const sameRes = await Promise.allSettled(
      Array.from({ length: 50 }, () =>
        claimRedeemCode(db, redis, { organizationId: sameOrg.orgId, code: multi }),
      ),
    );
    expect(sameRes.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const orgs50 = await Promise.all(Array.from({ length: 50 }, () => seedOrg("USD")));
    const { code: single } = await createRedeemCode(db, {
      currency: "USD",
      grantAtoms: 500_000_000n,
      maxUses: 1,
    });
    const race50 = await Promise.allSettled(
      orgs50.map((o) => claimRedeemCode(db, redis, { organizationId: o.orgId, code: single })),
    );
    expect(race50.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(race50.filter((r) => r.status === "rejected")).toHaveLength(49);

    const { code: cap3 } = await createRedeemCode(db, {
      currency: "USD",
      grantAtoms: 250_000_000n,
      maxUses: 3,
    });
    const race10 = await Promise.allSettled(
      orgs50
        .slice(0, 10)
        .map((o) => claimRedeemCode(db, redis, { organizationId: o.orgId, code: cap3 })),
    );
    expect(race10.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(race10.filter((r) => r.status === "rejected")).toHaveLength(7);

    const { code: expired } = await createRedeemCode(db, {
      currency: "USD",
      grantAtoms: 100_000_000n,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await expect(
      claimRedeemCode(db, redis, { organizationId: sameOrg.orgId, code: expired }),
    ).rejects.toMatchObject({
      code: "REDEEM_CODE_EXPIRED",
    });

    const { code: pts } = await createRedeemCode(db, {
      currency: "POINTS",
      grantAtoms: 100_000_000n,
    });
    await expect(
      claimRedeemCode(db, redis, { organizationId: sameOrg.orgId, code: pts }),
    ).rejects.toMatchObject({
      code: "CURRENCY_MISMATCH",
    });
    await assertConserved();
  });

  test("B5: 20-way concurrent referral trigger, anti-self-referral, and USD<->POINTS cross-currency conversion", async () => {
    const usdReferrer = await seedOrg("USD");
    const pointsReferrer = await seedOrg("POINTS");
    const usdReferee = await seedOrg("USD", pointsReferrer.orgId);
    const pointsReferee = await seedOrg("POINTS", usdReferrer.orgId);
    const orphanOrg = await seedOrg("USD");

    await expect(
      triggerReferralReward(db, redis, {
        refereeOrgId: usdReferee.orgId,
        referrerOrgId: usdReferee.orgId,
        triggerType: "USAGE",
        triggerId: "self-1",
        baseAtoms: 1_000_000_000n,
      }),
    ).rejects.toMatchObject({ code: "SELF_REFERRAL_FORBIDDEN" });

    await expect(
      triggerReferralReward(db, redis, {
        refereeOrgId: orphanOrg.orgId,
        triggerType: "USAGE",
        triggerId: "orphan-1",
        baseAtoms: 1_000_000_000n,
      }),
    ).rejects.toMatchObject({ code: "NO_REFERRER" });

    const r20 = await Promise.all(
      Array.from({ length: 20 }, () =>
        triggerReferralReward(db, redis, {
          refereeOrgId: usdReferee.orgId,
          triggerType: "USAGE",
          triggerId: "usage-batch-001",
          baseAtoms: 10_000_000_000n,
        }),
      ),
    );
    expect(r20.filter((r) => r.applied)).toHaveLength(1);
    expect(r20[0]!.currency).toBe("POINTS");
    expect(r20[0]!.rewardAtoms).toBe(1_000_000_000n);
    expect((await redis.inspectOrgState(pointsReferrer.orgId))?.availAtoms).toBe(1_000_000_000n);

    const rev = await triggerReferralReward(db, redis, {
      refereeOrgId: pointsReferee.orgId,
      triggerType: "USAGE",
      triggerId: "usage-batch-002",
      baseAtoms: 10_000_000_000n,
    });
    expect(rev.applied).toBe(true);
    expect(rev.currency).toBe("USD");
    expect(rev.rewardAtoms).toBe(1_000_000_000n);
    expect((await redis.inspectOrgState(usdReferrer.orgId))?.availAtoms).toBe(1_000_000_000n);
    await assertConserved();
  });

  test("B5: voluntary REFUND (partial & full) vs involuntary CHARGEBACK cross-org clawback with 0 deadlocks", async () => {
    const svc = buildService();
    const referrer = await seedOrg("USD");
    const refereeVol = await seedOrg("USD", referrer.orgId);

    const volOrd = await svc.createTopupOrder("stripe", {
      organizationId: refereeVol.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 2_000_000_000n,
    });
    const volEv = stripeEvent("evt_vol_paid", "checkout.session.completed", {
      id: volOrd.order.external_id,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: volOrd.order.id },
    });
    await svc.handleWebhook("stripe", volEv.raw, volEv.headers);
    await settleOne(refereeVol.orgId, refereeVol.keyId, 5_000_000_000n);

    const callsBefore = stripeRefundCalls;
    await expect(
      initiateOrderRefund(db, redis, {
        paymentOrderId: volOrd.order.id,
        fiatCents: 1000,
        kind: "REFUND",
        reason: "insufficient cash",
        adapter: svc.getAdapter("stripe"),
      }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_CASH_FOR_REFUND" });
    expect(stripeRefundCalls).toBe(callsBefore);

    const refereeFull = await seedOrg("USD", referrer.orgId);
    const fullOrd = await svc.createTopupOrder("stripe", {
      organizationId: refereeFull.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 2_000_000_000n,
    });
    const fullEv = stripeEvent("evt_full_paid", "checkout.session.completed", {
      id: fullOrd.order.external_id,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: fullOrd.order.id },
    });
    const fullPaid = await svc.handleWebhook("stripe", fullEv.raw, fullEv.headers);

    const partRef = await initiateOrderRefund(db, redis, {
      paymentOrderId: fullOrd.order.id,
      fiatCents: 400,
      kind: "REFUND",
      reason: "partial",
      adapter: svc.getAdapter("stripe"),
    });
    expect(partRef.orderStatus).toBe("PARTIALLY_REFUNDED");
    expect(partRef.invoiceVoided).toBe(false);
    expect((await getInvoice(db, { invoiceId: fullPaid.invoiceId! })).status).toBe("ISSUED");

    const remRef = await initiateOrderRefund(db, redis, {
      paymentOrderId: fullOrd.order.id,
      fiatCents: 600,
      kind: "REFUND",
      reason: "remainder",
      adapter: svc.getAdapter("stripe"),
    });
    expect(remRef.orderStatus).toBe("REFUNDED");
    expect(remRef.invoiceVoided).toBe(true);
    expect(partRef.bonusClawbackAtoms + remRef.bonusClawbackAtoms).toBe(2_000_000_000n);
    expect(partRef.referralClawbackAtoms + remRef.referralClawbackAtoms).toBe(1_000_000_000n);
    expect((await getInvoice(db, { invoiceId: fullPaid.invoiceId! })).status).toBe("VOID");

    const refereeCb = await seedOrg("USD", referrer.orgId);
    const cbOrd = await svc.createTopupOrder("stripe", {
      organizationId: refereeCb.orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
      bonusAtoms: 2_000_000_000n,
    });
    const cbEv = stripeEvent("evt_cb_paid", "checkout.session.completed", {
      id: cbOrd.order.external_id,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: cbOrd.order.id },
    });
    const cbPaid = await svc.handleWebhook("stripe", cbEv.raw, cbEv.headers);
    await settleOne(refereeCb.orgId, refereeCb.keyId, 11_000_000_000n);

    const disp = stripeEvent("evt_cb_dispute", "charge.dispute.created", {
      id: "dp_cb_001",
      amount: 1000,
      currency: "usd",
      metadata: { order_id: cbOrd.order.id },
    });
    const [cbResult] = await Promise.all([
      svc.handleWebhook("stripe", disp.raw, disp.headers),
      ...Array.from({ length: 5 }, (_, idx) =>
        grantCredit(db, redis, {
          organizationId: referrer.orgId,
          source: "ADMIN_GRANT",
          amountAtoms: 100_000_000n,
          idempotencyKey: `cb-conc-grant-${idx}`,
        }),
      ),
    ]);
    expect(cbResult.applied).toBe(true);
    expect(cbResult.orderStatus).toBe("CHARGEBACK");
    expect((await redis.inspectOrgState(refereeCb.orgId))?.frozenDebt).toBe(true);
    expect((await getInvoice(db, { invoiceId: cbPaid.invoiceId! })).status).toBe("VOID");

    const replayCb = await svc.handleWebhook("stripe", disp.raw, disp.headers);
    expect(replayCb.applied).toBe(false);
    await assertConserved();
  });

  test("E3: subscription webhook + 3-tier deduction (sub -> earliest grant -> cash) + renewal, past_due, cancellation & usage CSV", async () => {
    const svc = buildService();
    const { orgId, keyId } = await seedOrg("USD");
    const planId = fastUuidV7();
    await db`INSERT INTO public.plans (id, code, name, currency, billing_cycle, price_fiat_cents, price_fiat_currency, allowance_atoms, reset_interval) VALUES (${planId}::uuid, 'pro-sub-e3', 'Pro E3', 'USD', 'MONTHLY', 2000, 'USD', 5000000000, 'MONTHLY')`;

    const subOrd = await svc.createSubscriptionOrder("stripe", { organizationId: orgId, planId });
    expect(subOrd.order.plan_id).toBe(planId);
    const subPaidEv = stripeEvent("evt_sub_paid", "checkout.session.completed", {
      id: subOrd.order.external_id,
      payment_status: "paid",
      amount_total: 2000,
      currency: "usd",
      subscription: "sub_stripe_e3",
      metadata: { order_id: subOrd.order.id },
    });
    const subPaid = await svc.handleWebhook("stripe", subPaidEv.raw, subPaidEv.headers);
    expect(subPaid.applied).toBe(true);
    expect(subPaid.subscriptionId).toBeTruthy();

    const gEarly = await grantCredit(db, redis, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 3_000_000_000n,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      idempotencyKey: "sub-e3-early",
    });
    const gLate = await grantCredit(db, redis, {
      organizationId: orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 4_000_000_000n,
      expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      idempotencyKey: "sub-e3-late",
    });
    const topup = await svc.createTopupOrder("stripe", {
      organizationId: orgId,
      fiatCurrency: "USD",
      fiatAmountCents: 1000,
    });
    const topEv = stripeEvent("evt_sub_cash", "checkout.session.completed", {
      id: topup.order.external_id,
      payment_status: "paid",
      amount_total: 1000,
      currency: "usd",
      metadata: { order_id: topup.order.id },
    });
    await svc.handleWebhook("stripe", topEv.raw, topEv.headers);

    const step1 = await settleOne(orgId, keyId, 6_500_000_000n, "messages");
    expect(step1.subDeductedAtoms).toBe(5_000_000_000n);
    expect(step1.grantDeductedAtoms).toBe(1_500_000_000n);
    expect(step1.cashDeductedAtoms).toBe(0n);

    const [earlyAfter1] = await db<
      { rem: string }[]
    >`SELECT remaining_atoms::text AS rem FROM public.wallet_grants WHERE id = ${gEarly.grantId}::uuid`;
    const [lateAfter1] = await db<
      { rem: string }[]
    >`SELECT remaining_atoms::text AS rem FROM public.wallet_grants WHERE id = ${gLate.grantId}::uuid`;
    expect(BigInt(earlyAfter1!.rem)).toBe(1_500_000_000n);
    expect(BigInt(lateAfter1!.rem)).toBe(4_000_000_000n);

    const step2 = await settleOne(orgId, keyId, 8_500_000_000n, "messages");
    expect(step2.subDeductedAtoms).toBe(0n);
    expect(step2.grantDeductedAtoms).toBe(5_500_000_000n);
    expect(step2.cashDeductedAtoms).toBe(3_000_000_000n);

    const nowSec = Math.floor(Date.now() / 1000);
    const renEv = stripeEvent("evt_sub_renew_1", "invoice.paid", {
      id: "in_sub_renew_1",
      billing_reason: "subscription_cycle",
      subscription: "sub_stripe_e3",
      lines: { data: [{ period: { start: nowSec, end: nowSec + 2_592_000 } }] },
    });
    expect((await svc.handleWebhook("stripe", renEv.raw, renEv.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(12_000_000_000n);

    const failEv = stripeEvent("evt_sub_past_due", "invoice.payment_failed", {
      id: "in_fail_1",
      subscription: "sub_stripe_e3",
    });
    expect(
      (await handlePaymentWebhook(db, redis, svc.getAdapter("stripe"), failEv.raw, failEv.headers))
        .applied,
    ).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(7_000_000_000n);
    await assertConserved();

    const reactEv = stripeEvent("evt_sub_renew_2", "invoice.paid", {
      id: "in_sub_renew_2",
      billing_reason: "subscription_cycle",
      subscription: "sub_stripe_e3",
      lines: { data: [{ period: { start: nowSec + 10, end: nowSec + 2_600_000 } }] },
    });
    expect((await svc.handleWebhook("stripe", reactEv.raw, reactEv.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(12_000_000_000n);

    const cancelEv = stripeEvent("evt_sub_cancel", "customer.subscription.deleted", {
      id: "sub_stripe_e3",
    });
    expect((await svc.handleWebhook("stripe", cancelEv.raw, cancelEv.headers)).applied).toBe(true);
    expect((await redis.inspectOrgState(orgId))?.availAtoms).toBe(7_000_000_000n);

    const usageCsv = await exportUsageChargesCsv(db, {
      organizationId: orgId,
      from: new Date(Date.now() - 3_600_000).toISOString(),
      to: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(usageCsv).toContain("6500000000");
    expect(usageCsv).toContain("8500000000");
    await assertConserved();
  });

  registerPaymentsR2Tests(() => ({
    db,
    redis,
    buildService,
    seedOrg,
    settleOne,
    stripeEvent,
    assertConserved,
    getStripeRefundCalls: () => stripeRefundCalls,
    setStripeRefundMode: (m) => {
      stripeRefundMode = m;
    },
    setStripeChargeRefunds: (ch, list) => {
      stripeChargeRefunds.set(ch, list);
    },
  }));
});
