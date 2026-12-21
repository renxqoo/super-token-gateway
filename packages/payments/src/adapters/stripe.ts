import { createHmac } from "node:crypto";
import * as P from "../types.ts";
import * as H from "./http.ts";

function parseStripeSig(header: string) {
  let tsRaw: string | undefined;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const [k, v] = [part.slice(0, i).trim(), part.slice(i + 1).trim()];
    if (k === "t") {
      if (tsRaw !== undefined)
        P.failPayment("INVALID_SIGNATURE", "Duplicate Stripe timestamp", 401);
      tsRaw = v;
    } else if (k === "v1" && v) v1.push(v);
  }
  if (!tsRaw || !/^\d+$/.test(tsRaw) || !v1.length)
    P.failPayment("INVALID_SIGNATURE", "Malformed Stripe-Signature header", 401);
  const ts = Number(tsRaw);
  if (!Number.isSafeInteger(ts) || ts <= 0)
    P.failPayment("INVALID_SIGNATURE", "Invalid timestamp", 401);
  return { ts, v1 };
}

const invUrl = (o: Record<string, unknown>) =>
  H.nonEmptyStr(o.invoice_pdf) ??
  H.nonEmptyStr(o.hosted_invoice_url) ??
  H.nonEmptyStr(H.asRecord(o.invoice)?.invoice_pdf) ??
  H.nonEmptyStr(H.asRecord(o.invoice)?.hosted_invoice_url);

const subIdOf = (o: Record<string, unknown>) =>
  H.nonEmptyStr(o.subscription) ??
  H.nonEmptyStr(H.asRecord(H.asRecord(o.parent)?.subscription_details)?.subscription);

const unixIso = (raw: unknown, f: string) => new Date(H.requirePosInt(raw, f) * 1000).toISOString();

export function createStripeAdapter(cfg: P.StripeAdapterConfig): P.PaymentAdapter {
  const apiBase = (cfg.apiBaseUrl ?? "https://api.stripe.com").replace(/\/+$/, "");
  const tol = cfg.toleranceSec ?? 300;

  async function postForm(path: string, p: URLSearchParams, idem: string) {
    const res = await H.paymentFetch(
      new URL(`${apiBase}${path}`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${cfg.secretKey}`,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": idem,
        },
        body: p.toString(),
      },
      cfg.http,
    );
    const body = await res.text();
    if (!res.ok) P.failPayment("STRIPE_API_ERROR", `Stripe ${path} HTTP ${res.status}`, 502);
    return H.parseJsonRecord(body, `stripe ${path}`);
  }

  return {
    provider: "stripe",
    ackResponse: {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: '{"received":true}',
    },

    async createCheckout(i: P.CreateCheckoutInput) {
      const isSub = i.kind === "SUBSCRIPTION";
      const mp = isSub ? "subscription_data" : "payment_intent_data";
      const p = new URLSearchParams({
        mode: isSub ? "subscription" : "payment",
        client_reference_id: i.orderId,
        "metadata[order_id]": i.orderId,
        "metadata[organization_id]": i.organizationId,
        [`${mp}[metadata][order_id]`]: i.orderId,
        [`${mp}[metadata][organization_id]`]: i.organizationId,
        success_url: i.returnUrl ?? "https://app.example.com/billing?status=paid",
        cancel_url: i.cancelUrl ?? "https://app.example.com/billing?status=cancel",
        "line_items[0][quantity]": "1",
      });
      if (isSub && i.plan?.stripePriceId) p.set("line_items[0][price]", i.plan.stripePriceId);
      else {
        p.set("line_items[0][price_data][currency]", i.fiatCurrency.toLowerCase());
        p.set("line_items[0][price_data][unit_amount]", String(i.fiatAmountCents));
        p.set("line_items[0][price_data][product_data][name]", i.description);
        if (isSub)
          p.set(
            "line_items[0][price_data][recurring][interval]",
            i.plan?.billingCycle === "YEARLY" ? "year" : "month",
          );
      }
      const d = await postForm("/v1/checkout/sessions", p, `checkout_${i.orderId}`);
      return {
        externalId: H.requireNonEmptyStr(d.id, "session.id"),
        checkoutUrl: H.requireNonEmptyStr(d.url, "session.url"),
        raw: d,
      };
    },

    async verifyWebhook(
      rawBody: Uint8Array,
      headers: Headers,
    ): Promise<P.VerifiedWebhookEvent | null> {
      const sigHeader = headers.get("stripe-signature");
      if (!sigHeader) P.failPayment("INVALID_SIGNATURE", "Missing Stripe-Signature", 401);
      const { ts, v1 } = parseStripeSig(sigHeader);
      const nowSec = cfg.nowSec ? cfg.nowSec() : Math.floor(Date.now() / 1000);
      if (Math.abs(nowSec - ts) > tol)
        P.failPayment("WEBHOOK_TIMESTAMP_EXPIRED", "Stripe timestamp expired", 401);
      const exp = createHmac("sha256", cfg.webhookSecret)
        .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), rawBody]))
        .digest("hex");
      let ok = false;
      for (const s of v1) if (H.timingSafeHexEqual(exp, s)) ok = true;
      if (!ok) P.failPayment("INVALID_SIGNATURE", "Stripe signature mismatch", 401);

      const payload = H.parseJsonRecord(new TextDecoder().decode(rawBody), "stripe webhook");
      const [eventId, type] = [
        H.requireNonEmptyStr(payload.id, "event.id"),
        H.requireNonEmptyStr(payload.type, "event.type"),
      ];
      const obj = H.asRecord(H.asRecord(payload.data)?.object);
      if (!obj) P.failPayment("INVALID_WEBHOOK_PAYLOAD", "Missing Stripe event.data.object");
      const meta = H.asRecord(obj.metadata);

      if (type === "checkout.session.completed") {
        if (obj.payment_status !== "paid") return null;
        return {
          type: "order.paid",
          provider: "stripe",
          orderId: H.requireNonEmptyStr(
            H.nonEmptyStr(meta?.order_id) ?? H.nonEmptyStr(obj.client_reference_id),
            "order_id",
          ),
          externalId: H.requireNonEmptyStr(obj.id, "session.id"),
          fiatCurrency: H.normalizeFiatCurrency(obj.currency),
          fiatAmountCents: H.requirePosInt(obj.amount_total, "amount_total"),
          externalSubscriptionId: H.nonEmptyStr(obj.subscription),
          externalInvoicePdfUrl: invUrl(obj),
        };
      }
      if (type === "checkout.session.expired" || type === "checkout.session.async_payment_failed") {
        const orderId = H.nonEmptyStr(meta?.order_id) ?? H.nonEmptyStr(obj.client_reference_id);
        return orderId
          ? {
              type: "order.failed",
              provider: "stripe",
              orderId,
              externalId: H.nonEmptyStr(obj.id),
              reason: type,
            }
          : null;
      }
      if (type === "invoice.paid") {
        if (obj.billing_reason === "subscription_create") return null;
        const externalSubscriptionId = subIdOf(obj);
        if (!externalSubscriptionId) return null;
        const lines = H.asRecord(obj.lines);
        const per = H.asRecord(
          Array.isArray(lines?.data) ? H.asRecord(lines.data[0])?.period : undefined,
        );
        const [periodStart, periodEnd] = [
          unixIso(per?.start ?? obj.period_start, "period.start"),
          unixIso(per?.end ?? obj.period_end, "period.end"),
        ];
        if (periodEnd <= periodStart)
          P.failPayment("INVALID_WEBHOOK_PAYLOAD", "Invalid invoice period");
        return {
          type: "subscription.renewed",
          provider: "stripe",
          externalSubscriptionId,
          externalInvoiceId: H.requireNonEmptyStr(obj.id, "invoice.id"),
          periodStart,
          periodEnd,
          externalInvoicePdfUrl: invUrl(obj),
        };
      }
      if (type === "customer.subscription.deleted") {
        return {
          type: "subscription.cancelled",
          provider: "stripe",
          externalSubscriptionId: H.requireNonEmptyStr(obj.id, "subscription.id"),
          eventId,
        };
      }
      if (type === "invoice.payment_failed") {
        const externalSubscriptionId = subIdOf(obj);
        return externalSubscriptionId
          ? {
              type: "subscription.payment_failed",
              provider: "stripe",
              externalSubscriptionId,
              eventId,
            }
          : null;
      }
      if (type === "charge.refunded" || type === "charge.dispute.created") {
        const isD = type === "charge.dispute.created";
        const refs = H.asRecord(obj.refunds);
        const latest = !isD && Array.isArray(refs?.data) ? H.asRecord(refs.data[0]) : undefined;
        return {
          type: isD ? "order.chargeback" : "order.refunded",
          provider: "stripe",
          orderId: H.nonEmptyStr(meta?.order_id),
          externalOrderId:
            H.nonEmptyStr(obj.payment_intent) ?? H.nonEmptyStr(isD ? obj.charge : obj.id),
          externalRefundId: H.nonEmptyStr(isD ? obj.id : latest?.id) ?? eventId,
          fiatCents: H.requirePosInt(
            isD ? obj.amount : (latest?.amount ?? obj.amount_refunded),
            "refund.amount",
          ),
        };
      }
      return null;
    },

    async refund(i: P.RefundCheckoutInput) {
      const p = new URLSearchParams({
        [i.externalOrderId.startsWith("ch_") ? "charge" : "payment_intent"]: i.externalOrderId,
        amount: String(i.fiatCents),
        "metadata[order_id]": i.orderId,
      });
      const d = await postForm("/v1/refunds", p, `refund_${i.refundRequestId}`);
      return {
        externalRefundId: H.requireNonEmptyStr(d.id, "refund.id"),
        status: d.status === "succeeded" ? "SUCCEEDED" : "PENDING",
      };
    },

    async getInvoiceUrl(externalId: string) {
      const res = await H.paymentFetch(
        new URL(`${apiBase}/v1/invoices/${encodeURIComponent(externalId)}`),
        { method: "GET", headers: { authorization: `Bearer ${cfg.secretKey}` } },
        cfg.http,
      );
      if (!res.ok) P.failPayment("STRIPE_API_ERROR", `Stripe invoice HTTP ${res.status}`, 502);
      return invUrl(H.parseJsonRecord(await res.text(), "stripe invoice")) ?? null;
    },
  };
}
