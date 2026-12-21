import { createDecipheriv, createSign, createVerify, randomBytes } from "node:crypto";
import * as P from "../types.ts";
import * as H from "./http.ts";

function decryptWechat(
  apiV3Key: string,
  res: { ciphertext: string; nonce: string; associated_data?: string | undefined },
): string {
  const keyBuf = Buffer.from(apiV3Key, "utf8");
  if (keyBuf.length !== 32)
    P.failPayment("INVALID_CONFIG", "WeChat apiV3Key must be 32 bytes", 500);
  const cipherBuf = Buffer.from(res.ciphertext, "base64");
  if (cipherBuf.length < 16)
    P.failPayment("INVALID_WEBHOOK_PAYLOAD", "WeChat ciphertext too short");
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyBuf, Buffer.from(res.nonce, "utf8"));
    if (res.associated_data) decipher.setAAD(Buffer.from(res.associated_data, "utf8"));
    decipher.setAuthTag(cipherBuf.subarray(-16));
    return Buffer.concat([decipher.update(cipherBuf.subarray(0, -16)), decipher.final()]).toString(
      "utf8",
    );
  } catch (e) {
    P.failPayment("WECHAT_DECRYPT_FAILED", "Failed to decrypt WeChat resource", 400, e);
  }
}

export function createWechatAdapter(cfg: P.WechatAdapterConfig): P.PaymentAdapter {
  const apiBase = (cfg.apiBaseUrl ?? "https://api.mch.weixin.qq.com").replace(/\/+$/, "");
  const tol = cfg.toleranceSec ?? 300;
  const keyCache = new Map<string, string>(Object.entries(cfg.platformPublicKeys));

  async function resolveKey(serial: string): Promise<string> {
    const hit = keyCache.get(serial);
    if (hit) return hit;
    if (cfg.refreshPlatformKeys) {
      for (const [k, v] of Object.entries(await cfg.refreshPlatformKeys())) keyCache.set(k, v);
      const after = keyCache.get(serial);
      if (after) return after;
    }
    P.failPayment("UNKNOWN_PLATFORM_SERIAL", `Unknown WeChat platform serial: ${serial}`, 401);
  }

  async function postJson(path: string, payload: Record<string, unknown>, label: string) {
    const body = JSON.stringify(payload);
    const ts = String(cfg.nowSec ? cfg.nowSec() : Math.floor(Date.now() / 1000));
    const nonce = randomBytes(16).toString("hex");
    const sig = createSign("RSA-SHA256")
      .update(`POST\n${path}\n${ts}\n${nonce}\n${body}\n`, "utf8")
      .sign(cfg.merchantPrivateKeyPem, "base64");
    const res = await H.paymentFetch(
      new URL(`${apiBase}${path}`),
      {
        method: "POST",
        headers: {
          authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${cfg.mchId}",nonce_str="${nonce}",signature="${sig}",timestamp="${ts}",serial_no="${cfg.merchantSerialNo}"`,
          "content-type": "application/json; charset=utf-8",
          accept: "application/json",
        },
        body,
      },
      cfg.http,
    );
    const text = await res.text();
    if (!res.ok) P.failPayment("WECHAT_API_ERROR", `WeChat ${path} HTTP ${res.status}`, 502);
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
        P.failPayment("UNSUPPORTED_FIAT_CURRENCY", "WeChat Pay only supports CNY");
      const tradeType = cfg.tradeType ?? "native";
      const notifyUrl = i.notifyUrl ?? cfg.notifyUrl;
      if (!notifyUrl) P.failPayment("MISSING_NOTIFY_URL", "WeChat Pay requires notifyUrl");
      const data = await postJson(
        `/v3/pay/transactions/${tradeType}`,
        {
          appid: cfg.appId,
          mchid: cfg.mchId,
          description: i.description,
          out_trade_no: i.orderId,
          notify_url: notifyUrl,
          amount: { total: i.fiatAmountCents, currency: "CNY" },
          ...(tradeType === "h5"
            ? { scene_info: { payer_client_ip: "127.0.0.1", h5_info: { type: "Wap" } } }
            : {}),
        },
        "wechat checkout",
      );
      const field = tradeType === "h5" ? "h5_url" : "code_url";
      return { externalId: null, checkoutUrl: H.requireNonEmptyStr(data[field], field), raw: data };
    },

    async verifyWebhook(
      rawBody: Uint8Array,
      headers: Headers,
    ): Promise<P.VerifiedWebhookEvent | null> {
      const [tsH, nonce, sig, serial] = [
        headers.get("wechatpay-timestamp")?.trim() ?? "",
        headers.get("wechatpay-nonce")?.trim() ?? "",
        headers.get("wechatpay-signature")?.trim() ?? "",
        headers.get("wechatpay-serial")?.trim() ?? "",
      ];
      if (!tsH || !nonce || !sig || !serial || !/^\d+$/.test(tsH))
        P.failPayment("INVALID_SIGNATURE", "Missing or malformed WeChat headers", 401);
      const ts = Number(tsH);
      const nowSec = cfg.nowSec ? cfg.nowSec() : Math.floor(Date.now() / 1000);
      if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > tol)
        P.failPayment("WEBHOOK_TIMESTAMP_EXPIRED", "WeChat webhook timestamp expired", 401);

      const platformKey = await resolveKey(serial);
      const rawText = new TextDecoder().decode(rawBody);
      let ok = false;
      try {
        ok = createVerify("RSA-SHA256")
          .update(`${tsH}\n${nonce}\n${rawText}\n`, "utf8")
          .verify(platformKey, sig, "base64");
      } catch {
        ok = false;
      }
      if (!ok) P.failPayment("INVALID_SIGNATURE", "WeChat RSA-SHA256 signature mismatch", 401);

      const env = H.parseJsonRecord(rawText, "wechat webhook");
      const eventType = H.requireNonEmptyStr(env.event_type, "event_type");
      const res = H.asRecord(env.resource);
      if (!res || res.algorithm !== "AEAD_AES_256_GCM")
        P.failPayment("INVALID_WEBHOOK_PAYLOAD", "Invalid WeChat resource");
      const d = H.parseJsonRecord(
        decryptWechat(cfg.apiV3Key, {
          ciphertext: H.requireNonEmptyStr(res.ciphertext, "resource.ciphertext"),
          nonce: H.requireNonEmptyStr(res.nonce, "resource.nonce"),
          associated_data: H.nonEmptyStr(res.associated_data),
        }),
        "wechat resource",
      );

      if (eventType === "TRANSACTION.SUCCESS") {
        if (d.appid !== cfg.appId || d.mchid !== cfg.mchId)
          P.failPayment("MERCHANT_MISMATCH", "WeChat appid/mchid mismatch");
        if (d.trade_state !== "SUCCESS")
          P.failPayment("PAYMENT_NOT_COMPLETED", "WeChat trade_state is not SUCCESS");
        const amt = H.asRecord(d.amount);
        if (!amt || amt.currency !== "CNY")
          P.failPayment("UNSUPPORTED_FIAT_CURRENCY", "WeChat amount must be CNY");
        return {
          type: "order.paid",
          provider: "wechat",
          orderId: H.requireNonEmptyStr(d.out_trade_no, "out_trade_no"),
          externalId: H.requireNonEmptyStr(d.transaction_id, "transaction_id"),
          fiatCurrency: "CNY",
          fiatAmountCents: H.requirePosInt(amt.total, "amount.total"),
        };
      }
      if (eventType === "REFUND.SUCCESS") {
        if (d.mchid !== undefined && d.mchid !== cfg.mchId)
          P.failPayment("MERCHANT_MISMATCH", "WeChat refund mchid mismatch");
        if (d.refund_status !== "SUCCESS") return null;
        return {
          type: "order.refunded",
          provider: "wechat",
          orderId: H.nonEmptyStr(d.out_trade_no),
          externalOrderId: H.nonEmptyStr(d.transaction_id),
          externalRefundId: H.requireNonEmptyStr(
            H.nonEmptyStr(d.refund_id) ?? H.nonEmptyStr(d.out_refund_no),
            "refund_id",
          ),
          fiatCents: H.requirePosInt(H.asRecord(d.amount)?.refund, "amount.refund"),
        };
      }
      return null;
    },

    async refund(i: P.RefundCheckoutInput) {
      if (i.fiatCurrency !== "CNY")
        P.failPayment("UNSUPPORTED_FIAT_CURRENCY", "WeChat Pay only supports CNY");
      const d = await postJson(
        "/v3/refund/domestic/refunds",
        {
          transaction_id: i.externalOrderId,
          out_refund_no: i.refundRequestId,
          ...(i.reason ? { reason: i.reason } : {}),
          amount: { refund: i.fiatCents, total: i.totalFiatCents, currency: "CNY" },
        },
        "wechat refund",
      );
      return {
        externalRefundId: H.nonEmptyStr(d.refund_id) ?? i.refundRequestId,
        status: d.status === "SUCCESS" ? "SUCCEEDED" : "PENDING",
      };
    },
  };
}
