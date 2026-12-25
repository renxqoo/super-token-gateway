import { createHmac } from "node:crypto";
import type * as P from "../types.ts";
import { failPayment as fail } from "../types.ts";
import * as H from "./http.ts";

const { asRecord: rec, nonEmptyStr: str, requireNonEmptyStr: reqStr } = H;
const { requirePosInt: posInt, normalizeFiatCurrency: fiat } = H;

function parseStripeSig(header: string) {
  let tsRaw: string | undefined;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const [k, v] = [part.slice(0, i).trim(), part.slice(i + 1).trim()];
    if (k === "t") {
      if (tsRaw !== undefined) fail("INVALID_SIGNATURE", "Duplicate Stripe timestamp", 401);
      tsRaw = v;
    } else if (k === "v1" && v) v1.push(v);
  }
  const ts = tsRaw && /^\d+$/.test(tsRaw) ? Number(tsRaw) : 0;
  if (!v1.length || !Number.isSafeInteger(ts) || ts <= 0)
    fail("INVALID_SIGNATURE", "Malformed Stripe-Signature", 401);
  return { ts, v1 };
}

const enc = encodeURIComponent;
const idOf = (v: unknown) => str(v) ?? str(rec(v)?.id);
const invUrl = (o: Record<string, unknown>) =>
  H.sanitizeHttpUrl(
    str(o.invoice_pdf) ??
      str(o.hosted_invoice_url) ??
      str(rec(o.invoice)?.invoice_pdf) ??
      str(rec(o.invoice)?.hosted_invoice_url),
  );
const subIdOf = (o: Record<string, unknown>) =>
  str(o.subscription) ?? str(rec(rec(o.parent)?.subscription_details)?.subscription);
const unixIso = (raw: unknown, f: string) => new Date(posInt(raw, f) * 1000).toISOString();

export function createStripeAdapter(cfg: P.StripeAdapterConfig): P.PaymentAdapter {
  const apiBase = (cfg.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
  const [tol, auth] = [cfg.toleranceSec ?? 300, { authorization: `Bearer ${cfg.secretKey}` }];
  const reqJson = async (path: string, init: RequestInit, label: string) => {
    const res = await H.paymentFetch(new URL(`${apiBase}${path}`), init, cfg.http);
    const body = await H.readBoundedText(res);
    if (!res.ok)
      fail(
        "STRIPE_API_ERROR",
        `Stripe ${label} HTTP ${res.status}`,
        H.upstreamErrorStatus(res.status),
      );
    return H.parseJsonRecord(body, `stripe ${label}`);
  };
  const getJson = (path: string, label: string) =>
    reqJson(path, { method: "GET", headers: auth }, label);
  const postForm = (path: string, p: URLSearchParams, idem: string) => {
    const headers = {
      ...auth,
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": idem,
    };
    return reqJson(path, { method: "POST", headers, body: p.toString() }, path);
  };

  return {
    provider: "stripe",
    ackResponse: {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: '{"received":true}',
    },

    async createCheckout(i: P.CreateCheckoutInput) {
      const returnUrl = str(i.returnUrl) ?? str(cfg.returnUrl);
      const cancelUrl = str(i.cancelUrl) ?? str(cfg.cancelUrl);
      if (!returnUrl || !cancelUrl) {
        fail("INVALID_ARGUMENT", "Stripe checkout requires returnUrl and cancelUrl");
      }
      H.assertSafeUrl(returnUrl);
      H.assertSafeUrl(cancelUrl);
      const isSub = i.kind === "SUBSCRIPTION";
      const mp = isSub ? "subscription_data" : "payment_intent_data";
      const p = new URLSearchParams({
        mode: isSub ? "subscription" : "payment",
        client_reference_id: i.orderId,
        "metadata[order_id]": i.orderId,
        "metadata[organization_id]": i.organizationId,
        [`${mp}[metadata][order_id]`]: i.orderId,
        [`${mp}[metadata][organization_id]`]: i.organizationId,
        success_url: returnUrl,
        cancel_url: cancelUrl,
        "line_items[0][quantity]": "1",
      });
      if (isSub && i.plan?.stripePriceId) p.set("line_items[0][price]", i.plan.stripePriceId);
      else {
        const pre = "line_items[0][price_data]";
        p.set(`${pre}[currency]`, i.fiatCurrency.toLowerCase());
        p.set(`${pre}[unit_amount]`, String(i.fiatAmountCents));
        p.set(`${pre}[product_data][name]`, i.description);
        if (isSub)
          p.set(
            `${pre}[recurring][interval]`,
            i.plan?.billingCycle === "YEARLY" ? "year" : "month",
          );
      }
      const d = await postForm("/v1/checkout/sessions", p, `checkout_${i.orderId}`);
      const [externalId, checkoutUrl] = [reqStr(d.id, "session.id"), reqStr(d.url, "session.url")];
      return { externalId, checkoutUrl, raw: d };
    },

    async verifyWebhook(
      rawBody: Uint8Array,
      headers: Headers,
    ): Promise<P.VerifiedWebhookEvent | null> {
      const sigHeader = headers.get("stripe-signature");
      if (!sigHeader) fail("INVALID_SIGNATURE", "Missing Stripe-Signature", 401);
      const { ts, v1 } = parseStripeSig(sigHeader);
      const nowSec = cfg.nowSec ? cfg.nowSec() : Math.floor(Date.now() / 1000);
      if (Math.abs(nowSec - ts) > tol)
        fail("WEBHOOK_TIMESTAMP_EXPIRED", "Stripe timestamp expired", 401);
      const exp = createHmac("sha256", cfg.webhookSecret)
        .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), rawBody]))
        .digest("hex");
      if (!v1.some((s) => H.timingSafeHexEqual(exp, s)))
        fail("INVALID_SIGNATURE", "Stripe signature mismatch", 401);
      const payload = H.parseJsonRecord(new TextDecoder().decode(rawBody), "stripe webhook");
      const [eventId, type] = [reqStr(payload.id, "event.id"), reqStr(payload.type, "event.type")];
      const obj = rec(rec(payload.data)?.object);
      if (!obj) fail("INVALID_WEBHOOK_PAYLOAD", "Missing Stripe event.data.object");
      const orderId = str(rec(obj.metadata)?.order_id);

      if (
        type === "checkout.session.completed" ||
        type === "checkout.session.async_payment_succeeded"
      ) {
        if (type === "checkout.session.completed" && obj.payment_status !== "paid") return null;
        if (
          type === "checkout.session.async_payment_succeeded" &&
          obj.payment_status !== undefined &&
          obj.payment_status !== "paid"
        ) {
          return null;
        }
        return {
          type: "order.paid",
          provider: "stripe",
          orderId: reqStr(orderId ?? str(obj.client_reference_id), "order_id"),
          externalId: idOf(obj.payment_intent) ?? reqStr(obj.id, "session.id"),
          fiatCurrency: fiat(obj.currency),
          fiatAmountCents: posInt(obj.amount_total, "amount_total"),
          externalSubscriptionId: str(obj.subscription),
          externalInvoicePdfUrl: invUrl(obj),
        };
      }
      if (type === "checkout.session.expired" || type === "checkout.session.async_payment_failed") {
        const oid = orderId ?? str(obj.client_reference_id);
        return oid
          ? {
              type: "order.failed",
              provider: "stripe",
              orderId: oid,
              externalId: str(obj.id),
              reason: type,
            }
          : null;
      }
      if (type === "invoice.paid") {
        if (obj.billing_reason === "subscription_create") return null;
        const externalSubscriptionId = subIdOf(obj);
        if (!externalSubscriptionId) return null;
        const lines = rec(obj.lines);
        const per = rec(Array.isArray(lines?.data) ? rec(lines.data[0])?.period : undefined);
        const [periodStart, periodEnd] = [
          unixIso(per?.start ?? obj.period_start, "period.start"),
          unixIso(per?.end ?? obj.period_end, "period.end"),
        ];
        if (periodEnd <= periodStart) fail("INVALID_WEBHOOK_PAYLOAD", "Invalid invoice period");
        return {
          type: "subscription.renewed",
          provider: "stripe",
          externalSubscriptionId,
          externalInvoiceId: reqStr(obj.id, "invoice.id"),
          periodStart,
          periodEnd,
          externalInvoicePdfUrl: invUrl(obj),
        };
      }
      if (type === "customer.subscription.deleted" || type === "invoice.payment_failed") {
        const failEv = type === "invoice.payment_failed";
        const externalSubscriptionId = failEv ? subIdOf(obj) : reqStr(obj.id, "subscription.id");
        if (!externalSubscriptionId) return null;
        return {
          type: failEv ? "subscription.payment_failed" : "subscription.cancelled",
          provider: "stripe",
          externalSubscriptionId,
          eventId,
        };
      }
      const mkRef = (
        t: "order.refunded" | "order.chargeback",
        eo: string | undefined,
        er: string,
        fiatCents: number,
        fiatCurrency: ReturnType<typeof fiat>,
        refundRequestId?: string,
        refundItems?: readonly {
          externalRefundId: string;
          fiatCents: number;
          refundRequestId?: string | undefined;
        }[],
      ): P.VerifiedWebhookEvent => ({
        type: t,
        provider: "stripe",
        orderId,
        externalOrderId: eo,
        externalRefundId: er,
        fiatCents,
        fiatCurrency,
        ...(refundRequestId ? { refundRequestId } : {}),
        ...(refundItems ? { refundItems } : {}),
      });
      if (
        type === "refund.created" ||
        type === "refund.updated" ||
        type === "charge.dispute.created"
      ) {
        const isDisp = type === "charge.dispute.created";
        if (!isDisp && obj.status !== "succeeded") return null;
        const lbl = isDisp ? "dispute" : "refund";
        const refundRequestId = isDisp ? undefined : str(rec(obj.metadata)?.refund_request_id);
        return mkRef(
          isDisp ? "order.chargeback" : "order.refunded",
          idOf(obj.payment_intent) ?? idOf(obj.charge),
          reqStr(obj.id, `${lbl}.id`),
          posInt(obj.amount, `${lbl}.amount`),
          fiat(obj.currency),
          refundRequestId,
        );
      }
      if (type === "charge.refunded") {
        const [cur, ext, refs] = [
          fiat(obj.currency),
          idOf(obj.payment_intent) ?? str(obj.id),
          rec(obj.refunds),
        ];
        let list =
          Array.isArray(refs?.data) && refs.data.length && refs.has_more !== true
            ? refs.data
            : undefined;
        if (!list) {
          const ch = str(obj.id) ?? fail("INVALID_WEBHOOK_PAYLOAD", "Missing charge.id");
          const ls = await getJson(`/v1/refunds?charge=${enc(ch)}&limit=100`, "refunds");
          if (!Array.isArray(ls.data))
            fail("STRIPE_API_ERROR", "Malformed Stripe refunds list", 502);
          list = ls.data;
        }
        const ok = list
          .map((item, idx) => ({ r: rec(item), idx }))
          .filter(
            (x): x is { r: Record<string, unknown>; idx: number } => x.r?.status === "succeeded",
          )
          .sort((a, b) =>
            typeof a.r.created === "number" &&
            typeof b.r.created === "number" &&
            a.r.created !== b.r.created
              ? a.r.created - b.r.created
              : b.idx - a.idx,
          );
        if (!ok.length) return null;
        const items = ok.map(({ r }) => {
          if (r.currency !== undefined && fiat(r.currency) !== cur)
            fail("CURRENCY_MISMATCH", "Refund currency mismatch", 409);
          const refundRequestId = str(rec(r.metadata)?.refund_request_id);
          return {
            externalRefundId: reqStr(r.id, "refund.id"),
            fiatCents: posInt(r.amount, "refund.amount"),
            ...(refundRequestId ? { refundRequestId } : {}),
          };
        });
        const lt = items.at(-1)!;
        return mkRef(
          "order.refunded",
          ext,
          lt.externalRefundId,
          lt.fiatCents,
          cur,
          lt.refundRequestId,
          items,
        );
      }
      return null;
    },

    async refund(i: P.RefundCheckoutInput) {
      let target = i.externalOrderId;
      if (target.startsWith("cs_")) {
        const s = await getJson(`/v1/checkout/sessions/${enc(target)}`, "session");
        let resolved = idOf(s.payment_intent);
        const invId = !resolved ? idOf(s.invoice) : undefined;
        if (invId) {
          const inv = await getJson(`/v1/invoices/${enc(invId)}`, "invoice");
          resolved = idOf(inv.payment_intent) ?? idOf(inv.charge);
        }
        target =
          resolved ?? fail("MISSING_PAYMENT_INTENT", "Stripe session missing payment_intent", 409);
      }
      const p = new URLSearchParams({
        [target.startsWith("ch_") ? "charge" : "payment_intent"]: target,
        amount: String(i.fiatCents),
        "metadata[order_id]": i.orderId,
        "metadata[refund_request_id]": i.refundRequestId,
      });
      const reason = str(i.reason);
      if (reason) p.set("metadata[reason]", reason);
      const d = await postForm("/v1/refunds", p, `refund_${i.refundRequestId}`);
      const status = d.status === "succeeded" ? "SUCCEEDED" : "PENDING";
      return { externalRefundId: reqStr(d.id, "refund.id"), status };
    },

    async getInvoiceUrl(externalId: string) {
      const d = await getJson(`/v1/invoices/${enc(externalId)}`, "invoice");
      return invUrl(d) ?? null;
    },
  };
}
