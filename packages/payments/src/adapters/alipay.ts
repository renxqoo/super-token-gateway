import { createSign, createVerify } from "node:crypto";
import * as P from "../types.ts";
import * as H from "./http.ts";

const signRsa2 = (p: Readonly<Record<string, string>>, pem: string) =>
  createSign("RSA-SHA256").update(H.canonicalSignString(p), "utf8").sign(pem, "base64");

function verifyRsa2(p: Readonly<Record<string, string>>, sig: string, pem: string): boolean {
  try {
    return createVerify("RSA-SHA256")
      .update(H.canonicalSignString(p), "utf8")
      .verify(pem, sig, "base64");
  } catch {
    return false;
  }
}

function alipayTs(date = new Date()): string {
  const d = new Date(date.getTime() + 8 * 3_600_000);
  const f = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${f(d.getUTCMonth() + 1)}-${f(d.getUTCDate())} ${f(d.getUTCHours())}:${f(d.getUTCMinutes())}:${f(d.getUTCSeconds())}`;
}

export function createAlipayAdapter(cfg: P.AlipayAdapterConfig): P.PaymentAdapter {
  const gw = cfg.gatewayUrl ?? "https://openapi.alipay.com/gateway.do";
  const baseParams = (method: string, biz: Record<string, unknown>): Record<string, string> => ({
    app_id: cfg.appId,
    method,
    format: "JSON",
    charset: "utf-8",
    sign_type: "RSA2",
    timestamp: alipayTs(),
    version: "1.0",
    biz_content: JSON.stringify(biz),
  });

  return {
    provider: "alipay",
    ackResponse: { status: 200, contentType: "text/plain; charset=utf-8", body: "success" },

    async createCheckout(i: P.CreateCheckoutInput) {
      if (i.fiatCurrency !== "CNY")
        P.failPayment("UNSUPPORTED_FIAT_CURRENCY", "Alipay only supports CNY");
      const params = baseParams("alipay.trade.page.pay", {
        out_trade_no: i.orderId,
        product_code: "FAST_INSTANT_TRADE_PAY",
        total_amount: H.formatCentsToDecimal(i.fiatAmountCents),
        subject: i.description,
      });
      if (i.notifyUrl ?? cfg.notifyUrl) params.notify_url = (i.notifyUrl ?? cfg.notifyUrl)!;
      if (i.returnUrl ?? cfg.returnUrl) params.return_url = (i.returnUrl ?? cfg.returnUrl)!;
      params.sign = signRsa2(params, cfg.privateKeyPem);
      return { externalId: null, checkoutUrl: H.buildSignedUrl(gw, params) };
    },

    async verifyWebhook(rawBody: Uint8Array): Promise<P.VerifiedWebhookEvent | null> {
      const p = H.parseUrlEncodedBody(rawBody);
      const [sign, signType] = [H.nonEmptyStr(p.sign), H.nonEmptyStr(p.sign_type)];
      if (!sign || signType !== "RSA2" || !verifyRsa2(p, sign, cfg.alipayPublicKeyPem))
        P.failPayment("INVALID_SIGNATURE", "Invalid Alipay RSA2 signature", 401);
      if (p.app_id !== cfg.appId || p.seller_id !== cfg.sellerId)
        P.failPayment("MERCHANT_MISMATCH", "Alipay app_id or seller_id mismatch");
      const [orderId, tradeNo, status] = [
        H.requireNonEmptyStr(p.out_trade_no, "out_trade_no"),
        H.requireNonEmptyStr(p.trade_no, "trade_no"),
        H.requireNonEmptyStr(p.trade_status, "trade_status"),
      ];
      if (status === "TRADE_SUCCESS" || status === "TRADE_FINISHED") {
        return {
          type: "order.paid",
          provider: "alipay",
          orderId,
          externalId: tradeNo,
          fiatCurrency: "CNY",
          fiatAmountCents: H.parseFiatDecimalToCents(
            H.requireNonEmptyStr(p.total_amount, "total_amount"),
          ),
        };
      }
      if (status === "TRADE_CLOSED")
        return {
          type: "order.failed",
          provider: "alipay",
          orderId,
          externalId: tradeNo,
          reason: status,
        };
      if (status === "WAIT_BUYER_PAY") return null;
      P.failPayment("INVALID_TRADE_STATUS", `Unexpected Alipay trade_status: ${status}`);
    },

    async refund(i: P.RefundCheckoutInput) {
      if (i.fiatCurrency !== "CNY")
        P.failPayment("UNSUPPORTED_FIAT_CURRENCY", "Alipay only supports CNY");
      const params = baseParams("alipay.trade.refund", {
        out_trade_no: i.orderId,
        trade_no: i.externalOrderId,
        refund_amount: H.formatCentsToDecimal(i.fiatCents),
        out_request_no: i.refundRequestId,
        ...(i.reason ? { refund_reason: i.reason } : {}),
      });
      params.sign = signRsa2(params, cfg.privateKeyPem);
      const res = await H.paymentFetch(
        new URL(gw),
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
          body: new URLSearchParams(params).toString(),
        },
        cfg.http,
      );
      const text = await res.text();
      if (!res.ok) P.failPayment("ALIPAY_API_ERROR", `Alipay refund HTTP ${res.status}`, 502);
      const resp = H.asRecord(
        H.parseJsonRecord(text, "alipay refund").alipay_trade_refund_response,
      );
      if (!resp || resp.code !== "10000")
        P.failPayment(
          "ALIPAY_REFUND_FAILED",
          `Alipay refund rejected: ${String(resp?.msg ?? "err")}`,
          502,
        );
      return { externalRefundId: i.refundRequestId, status: "SUCCEEDED" };
    },
  };
}
