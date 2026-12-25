import { createHash } from "node:crypto";
import type * as P from "../types.ts";
import { failPayment as fail } from "../types.ts";
import * as H from "./http.ts";

const signEpay = (p: Readonly<Record<string, string>>, key: string) =>
  createHash("md5")
    .update(`${H.canonicalSignString(p)}${key}`, "utf8")
    .digest("hex");

export function createEpayAdapter(cfg: P.EpayAdapterConfig): P.PaymentAdapter {
  const apiBase = cfg.apiBaseUrl.replace(/\/+$/, "");

  return {
    provider: "epay",
    ackResponse: { status: 200, contentType: "text/plain; charset=utf-8", body: "success" },

    async createCheckout(i: P.CreateCheckoutInput) {
      if (i.fiatCurrency !== "CNY") fail("UNSUPPORTED_FIAT_CURRENCY", "EPay only supports CNY");
      const p: Record<string, string> = {
        pid: cfg.merchantId,
        out_trade_no: i.orderId,
        name: i.description,
        money: H.formatCentsToDecimal(i.fiatAmountCents),
      };
      if (cfg.paymentType) p.type = cfg.paymentType;
      const [n, r] = [i.notifyUrl ?? cfg.notifyUrl, i.returnUrl ?? cfg.returnUrl];
      if (n) p.notify_url = n;
      if (r) p.return_url = r;
      p.sign = signEpay(p, cfg.merchantKey);
      p.sign_type = "MD5";
      return { externalId: null, checkoutUrl: H.buildSignedUrl(`${apiBase}/submit.php`, p) };
    },

    async verifyWebhook(rawBody: Uint8Array): Promise<P.VerifiedWebhookEvent | null> {
      const p = H.parseUrlEncodedBody(rawBody);
      const [sign, signType] = [H.nonEmptyStr(p.sign), H.nonEmptyStr(p.sign_type)];
      if (!sign || (signType && signType.toUpperCase() !== "MD5"))
        fail("INVALID_SIGNATURE", "Missing EPay MD5 sign", 401);
      if (!H.timingSafeHexEqual(signEpay(p, cfg.merchantKey), sign.toLowerCase()))
        fail("INVALID_SIGNATURE", "EPay MD5 mismatch", 401);
      if (p.pid !== cfg.merchantId) fail("MERCHANT_MISMATCH", "EPay pid mismatch");
      if (p.trade_status !== "TRADE_SUCCESS")
        fail("PAYMENT_NOT_COMPLETED", "EPay trade not successful");
      const [orderId, externalId] = [
        H.requireNonEmptyStr(p.out_trade_no, "out_trade_no"),
        H.requireNonEmptyStr(p.trade_no, "trade_no"),
      ];
      const fiatAmountCents = H.parseFiatDecimalToCents(H.requireNonEmptyStr(p.money, "money"));
      const qUrl = new URL(`${apiBase}/api.php`);
      qUrl.search = new URLSearchParams({
        act: "order",
        pid: cfg.merchantId,
        key: cfg.merchantKey,
        out_trade_no: orderId,
      }).toString();
      const res = await H.paymentFetch(qUrl, { method: "GET" }, cfg.http);
      const bodyText = await H.readBoundedText(res);
      if (!res.ok) fail("EPAY_ACTIVE_VERIFY_FAILED", `EPay query HTTP ${res.status}`, 401);
      const v = H.parseJsonRecord(bodyText, "epay verify");
      let moneyOk = false;
      try {
        moneyOk = H.parseFiatDecimalToCents(String(v.money ?? "")) === fiatAmountCents;
      } catch {
        moneyOk = false;
      }
      if (
        Number(v.code) !== 1 ||
        (v.status !== 1 && v.status !== "1") ||
        String(v.out_trade_no ?? "") !== orderId ||
        String(v.trade_no ?? "") !== externalId ||
        !moneyOk
      )
        fail("EPAY_ACTIVE_VERIFY_FAILED", "EPay active verification rejected callback", 401);
      return {
        type: "order.paid",
        provider: "epay",
        orderId,
        externalId,
        fiatCurrency: "CNY",
        fiatAmountCents,
      };
    },

    async refund(i: P.RefundCheckoutInput) {
      if (i.fiatCurrency !== "CNY") fail("UNSUPPORTED_FIAT_CURRENCY", "EPay only supports CNY");
      const body = new URLSearchParams({
        pid: cfg.merchantId,
        key: cfg.merchantKey,
        trade_no: i.externalOrderId,
        out_trade_no: i.orderId,
        out_refund_no: i.refundRequestId,
        money: H.formatCentsToDecimal(i.fiatCents),
      }).toString();
      const init = {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
        body,
      };
      const res = await H.paymentFetch(new URL(`${apiBase}/api.php?act=refund`), init, cfg.http);
      const bodyText = await H.readBoundedText(res);
      if (!res.ok)
        fail("EPAY_API_ERROR", `EPay refund HTTP ${res.status}`, H.upstreamErrorStatus(res.status));
      const d = H.parseJsonRecord(bodyText, "epay refund");
      if (Number(d.code) !== 1)
        fail("EPAY_REFUND_FAILED", `EPay refund rejected: ${String(d.msg ?? "err")}`, 502);
      return { externalRefundId: i.refundRequestId, status: "SUCCEEDED" };
    },
  };
}
