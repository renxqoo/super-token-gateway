import { createDecipheriv, createSign, createVerify, randomBytes } from "node:crypto";
import type * as P from "../types.ts";
import { failPayment as fail } from "../types.ts";
import * as H from "./http.ts";

const [rec, str, reqStr, posInt] = [
  H.asRecord,
  H.nonEmptyStr,
  H.requireNonEmptyStr,
  H.requirePosInt,
];

function decryptWechat(apiV3Key: string, ct: string, nonce: string, aad?: string) {
  const keyBuf = Buffer.from(apiV3Key, "utf8");
  if (keyBuf.length !== 32) fail("INVALID_CONFIG", "WeChat apiV3Key must be 32 bytes", 500);
  const buf = Buffer.from(ct, "base64");
  if (buf.length < 16) fail("INVALID_WEBHOOK_PAYLOAD", "WeChat ciphertext too short");
  try {
    const dec = createDecipheriv("aes-256-gcm", keyBuf, Buffer.from(nonce, "utf8"));
    if (aad) dec.setAAD(Buffer.from(aad, "utf8"));
    dec.setAuthTag(buf.subarray(-16));
    return Buffer.concat([dec.update(buf.subarray(0, -16)), dec.final()]).toString("utf8");
  } catch (e) {
    fail("WECHAT_DECRYPT_FAILED", "Failed to decrypt WeChat resource", 400, e);
  }
}

export function createWechatAdapter(cfg: P.WechatAdapterConfig): P.PaymentAdapter {
  const apiBase = (cfg.apiBaseUrl ?? "https://api.mch.weixin.qq.com").replace(/\/+$/, "");
  const [tol, cooldown] = [cfg.toleranceSec ?? 300, cfg.refreshCooldownSec ?? 60];
  const failureBackoffSec = Math.min(5, cooldown);
  const keyCache = new Map<string, string>(Object.entries(cfg.platformPublicKeys));
  let inflight: Promise<void> | null = null;
  let lastRefreshSec = -Infinity;
  let lastFailureSec = -Infinity;
  const nowSec = () => (cfg.nowSec ? cfg.nowSec() : Math.floor(Date.now() / 1000));

  async function resolveKey(serial: string): Promise<string> {
    const hit = keyCache.get(serial);
    if (hit) return hit;
    if (cfg.refreshPlatformKeys) {
      const now = nowSec();
      if (
        !inflight &&
        now - lastRefreshSec >= cooldown &&
        now - lastFailureSec >= failureBackoffSec
      ) {
        inflight = cfg
          .refreshPlatformKeys()
          .then((f) => {
            for (const [k, v] of Object.entries(f)) keyCache.set(k, v);
            lastRefreshSec = nowSec();
            lastFailureSec = -Infinity;
          })
          .catch((error: unknown) => {
            lastFailureSec = nowSec();
            throw error;
          })
          .finally(() => {
            inflight = null;
          });
      }
      if (inflight) await inflight;
      const after = keyCache.get(serial);
      if (after) return after;
    }
    fail("UNKNOWN_PLATFORM_SERIAL", `Unknown WeChat platform serial: ${serial}`, 401);
  }

  async function postJson(path: string, payload: Record<string, unknown>, label: string) {
    const [body, ts, nonce] = [
      JSON.stringify(payload),
      String(nowSec()),
      randomBytes(16).toString("hex"),
    ];
    const sig = createSign("RSA-SHA256")
      .update(`POST\n${path}\n${ts}\n${nonce}\n${body}\n`, "utf8")
      .sign(cfg.merchantPrivateKeyPem, "base64");
    const headers = {
      authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${cfg.mchId}",nonce_str="${nonce}",signature="${sig}",timestamp="${ts}",serial_no="${cfg.merchantSerialNo}"`,
      "content-type": "application/json; charset=utf-8",
      accept: "application/json",
    };
    const res = await H.paymentFetch(
      new URL(`${apiBase}${path}`),
      { method: "POST", headers, body },
      cfg.http,
    );
    const text = await H.readBoundedText(res);
    if (!res.ok)
      fail(
        "WECHAT_API_ERROR",
        `WeChat ${path} HTTP ${res.status}`,
        H.upstreamErrorStatus(res.status),
      );
    return H.parseJsonRecord(text, label);
  }

  return {
    provider: "wechat",
    ackResponse: {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: '{"code":"SUCCESS","message":"成功"}',
    },

    async createCheckout(i: P.CreateCheckoutInput) {
      if (i.fiatCurrency !== "CNY")
        fail("UNSUPPORTED_FIAT_CURRENCY", "WeChat Pay only supports CNY");
      const [tt, notifyUrl] = [cfg.tradeType ?? "native", i.notifyUrl ?? cfg.notifyUrl];
      if (!notifyUrl) fail("MISSING_NOTIFY_URL", "WeChat Pay requires notifyUrl");
      const payerClientIp = str(i.payerClientIp) ?? str(cfg.defaultPayerClientIp) ?? "127.0.0.1";
      const h5 =
        tt === "h5"
          ? { scene_info: { payer_client_ip: payerClientIp, h5_info: { type: "Wap" } } }
          : {};
      const body = {
        appid: cfg.appId,
        mchid: cfg.mchId,
        description: i.description,
        out_trade_no: i.orderId,
        notify_url: notifyUrl,
        amount: { total: i.fiatAmountCents, currency: "CNY" },
        ...h5,
      };
      const data = await postJson(`/v3/pay/transactions/${tt}`, body, "wechat checkout");
      const field = tt === "h5" ? "h5_url" : "code_url";
      return { externalId: null, checkoutUrl: reqStr(data[field], field), raw: data };
    },

    async verifyWebhook(
      rawBody: Uint8Array,
      headers: Headers,
    ): Promise<P.VerifiedWebhookEvent | null> {
      const [tsH, nonce, sig, serial] = ["timestamp", "nonce", "signature", "serial"].map(
        (k) => headers.get(`wechatpay-${k}`)?.trim() ?? "",
      ) as [string, string, string, string];
      const ts = /^\d+$/.test(tsH) ? Number(tsH) : 0;
      if (!ts || !nonce || !sig || !serial)
        fail("INVALID_SIGNATURE", "Missing WeChat headers", 401);
      if (!Number.isSafeInteger(ts) || Math.abs(nowSec() - ts) > tol)
        fail("WEBHOOK_TIMESTAMP_EXPIRED", "WeChat timestamp expired", 401);
      const platformKey = await resolveKey(serial);
      let ok = false;
      try {
        const msg = Buffer.concat([Buffer.from(`${tsH}\n${nonce}\n`), rawBody, Buffer.from("\n")]);
        ok = createVerify("RSA-SHA256").update(msg).verify(platformKey, sig, "base64");
      } catch {}
      if (!ok) fail("INVALID_SIGNATURE", "WeChat RSA-SHA256 signature mismatch", 401);
      const env = H.parseJsonRecord(new TextDecoder().decode(rawBody), "wechat webhook");
      const [eventType, res] = [reqStr(env.event_type, "event_type"), rec(env.resource)];
      if (!res || res.algorithm !== "AEAD_AES_256_GCM")
        fail("INVALID_WEBHOOK_PAYLOAD", "Invalid WeChat resource");
      const ct = reqStr(res.ciphertext, "resource.ciphertext");
      const d = H.parseJsonRecord(
        decryptWechat(
          cfg.apiV3Key,
          ct,
          reqStr(res.nonce, "resource.nonce"),
          str(res.associated_data),
        ),
        "wechat resource",
      );
      if (eventType === "TRANSACTION.SUCCESS") {
        if (d.appid !== cfg.appId || d.mchid !== cfg.mchId)
          fail("MERCHANT_MISMATCH", "WeChat appid/mchid mismatch");
        if (d.trade_state !== "SUCCESS")
          fail("PAYMENT_NOT_COMPLETED", "WeChat trade_state is not SUCCESS");
        const amt = rec(d.amount);
        if (!amt || amt.currency !== "CNY")
          fail("UNSUPPORTED_FIAT_CURRENCY", "WeChat amount must be CNY");
        return {
          type: "order.paid",
          provider: "wechat",
          orderId: reqStr(d.out_trade_no, "out_trade_no"),
          externalId: reqStr(d.transaction_id, "transaction_id"),
          fiatCurrency: "CNY",
          fiatAmountCents: posInt(amt.total, "amount.total"),
        };
      }
      if (eventType === "REFUND.SUCCESS") {
        if (d.mchid !== cfg.mchId) fail("MERCHANT_MISMATCH", "WeChat refund mchid mismatch");
        if (d.refund_status !== "SUCCESS") return null;
        const amt = rec(d.amount);
        if (amt?.currency !== undefined && amt.currency !== "CNY")
          fail("UNSUPPORTED_FIAT_CURRENCY", "WeChat refund currency must be CNY");
        const outRefundNo = str(d.out_refund_no);
        return {
          type: "order.refunded",
          provider: "wechat",
          orderId: str(d.out_trade_no),
          externalOrderId: str(d.transaction_id),
          externalRefundId: reqStr(str(d.refund_id) ?? outRefundNo, "refund_id"),
          fiatCents: posInt(amt?.refund, "amount.refund"),
          fiatCurrency: "CNY",
          ...(outRefundNo ? { refundRequestId: outRefundNo } : {}),
        };
      }
      return null;
    },

    async refund(i: P.RefundCheckoutInput) {
      if (i.fiatCurrency !== "CNY")
        fail("UNSUPPORTED_FIAT_CURRENCY", "WeChat Pay only supports CNY");
      const body = {
        transaction_id: i.externalOrderId,
        out_refund_no: i.refundRequestId,
        ...(i.reason ? { reason: i.reason } : {}),
        amount: { refund: i.fiatCents, total: i.totalFiatCents, currency: "CNY" },
      };
      const d = await postJson("/v3/refund/domestic/refunds", body, "wechat refund");
      return {
        externalRefundId: str(d.refund_id) ?? i.refundRequestId,
        status: d.status === "SUCCESS" ? "SUCCEEDED" : "PENDING",
      };
    },
  };
}
