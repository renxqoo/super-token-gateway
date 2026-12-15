import { Hono } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { requireBillingAccountAccess } from "../auth.ts";
import { listPointAnchors } from "../point-anchors.ts";
import { selectActiveAnchor } from "../point-billing-policy.ts";
import { listPointPackages } from "../point-packages.ts";
import { confirmPointPayment, describePointOrder, orderNotFound } from "../point-purchases.ts";
import {
  stripeSubMethods,
  type CheckoutMethodId,
  type PaymentProviderId,
} from "../integrations/payment-providers.ts";
import {
  parseJsonBody,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const checkoutSchema = z.strictObject({
  provider: z.enum(["stripe", "nowpayments"]),
  method: z.enum([...stripeSubMethods, "crypto"]),
  pay_currency: z.string().trim().min(2).max(32).optional(),
  success_url: z.url().max(512).optional(),
  cancel_url: z.url().max(512).optional(),
});

type CheckoutRow = {
  order_id: string;
  provider: PaymentProviderId;
  method: CheckoutMethodId;
  provider_checkout_id: string | null;
  pay_currency: string;
  pay_amount: string | null;
  pay_address: string | null;
  checkout_url: string | null;
  fee_minor: string;
  status: string;
  expires_at: Date | null;
  raw_meta: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
};

export async function readOrderCheckout(
  deps: ConsoleDeps,
  orderId: string,
): Promise<CheckoutRow | null> {
  const [row] = await deps.db<CheckoutRow[]>`
    SELECT order_id, provider, method, provider_checkout_id, pay_currency, pay_amount,
           pay_address, checkout_url, fee_minor::text, status, expires_at, raw_meta,
           created_at, updated_at
    FROM public.point_order_checkouts
    WHERE order_id = ${orderId}
    LIMIT 1
  `;
  return row ?? null;
}

export function createPaymentCheckoutRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.get("/billing/payment-capabilities", auth, async (c) => {
    const [capabilities, packages, anchors] = await Promise.all([
      deps.payments.getCapabilities(),
      listPointPackages(deps, true),
      listPointAnchors(deps, true).catch(() => []),
    ]);
    const now = Date.now();
    const activeAnchors: Record<
      string,
      { fx_rate_id: string; points_numerator: string; points_denominator: string }
    > = {};
    for (const currency of new Set(anchors.map((a) => a.base_currency))) {
      const active = selectActiveAnchor(anchors, currency, now);
      if (active) {
        activeAnchors[currency] = {
          fx_rate_id: active.id,
          points_numerator: active.rate_numerator,
          points_denominator: active.rate_denominator,
        };
      }
    }
    return c.json({
      ...capabilities,
      packages,
      point_anchors: activeAnchors,
    });
  });

  app.get("/billing/preview", auth, async (c) => {
    const provider = c.req.query("provider") as PaymentProviderId | undefined;
    const method = (c.req.query("method") ??
      (provider === "nowpayments" ? "crypto" : "card")) as CheckoutMethodId;
    const rawAmount = c.req.query("amount_minor") ?? c.req.query("amount_usd_cents") ?? "";
    const currency = (c.req.query("currency") ?? "USD").toUpperCase();
    const payCurrency = c.req.query("pay_currency");
    if (
      (provider !== "stripe" && provider !== "nowpayments") ||
      !/^[1-9]\d{0,9}$/.test(rawAmount)
    ) {
      throw new GatewayError(400, "validation_error", "Invalid provider or amount_minor");
    }
    const quote = await deps.payments.preview({
      provider,
      method,
      amountMinor: Number(rawAmount),
      currency,
      payCurrency,
    });
    const anchors = await listPointAnchors(deps, true).catch(() => []);
    const active = selectActiveAnchor(anchors, currency, Date.now());
    return c.json({
      ...quote,
      point_anchor: active
        ? {
            fx_rate_id: active.id,
            points_numerator: active.rate_numerator,
            points_denominator: active.rate_denominator,
          }
        : null,
    });
  });

  app.get("/billing-accounts/:billingAccountId/point-orders/:orderId", auth, async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const orderId = parseUuid(c.req.param("orderId"), "orderId");
    await requireBillingAccountAccess(deps.orm, c.get("user").id, billingAccountId, [
      "OWNER",
      "FINANCE",
    ]);
    const [order, checkout] = await Promise.all([
      describePointOrder(deps, orderId, { checkoutBase: deps.config.pointsCheckoutUrl }),
      readOrderCheckout(deps, orderId),
    ]);
    if (order.billing_account_id !== billingAccountId) {
      throw orderNotFound();
    }
    return c.json({
      ...order,
      checkout: checkout
        ? {
            provider: checkout.provider,
            method: checkout.method,
            provider_checkout_id: checkout.provider_checkout_id,
            pay_currency: checkout.pay_currency,
            pay_amount: checkout.pay_amount,
            pay_address: checkout.pay_address,
            checkout_url: checkout.checkout_url,
            fee_minor: checkout.fee_minor,
            status: checkout.status,
            expires_at: checkout.expires_at,
          }
        : null,
    });
  });

  app.post(
    "/billing-accounts/:billingAccountId/point-orders/:orderId/checkout",
    auth,
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const orderId = parseUuid(c.req.param("orderId"), "orderId");
      await requireBillingAccountAccess(deps.orm, user.id, billingAccountId, ["OWNER", "FINANCE"]);
      const body = await parseJsonBody(c, checkoutSchema);
      const order = await describePointOrder(deps, orderId, {
        checkoutBase: deps.config.pointsCheckoutUrl,
      });
      if (order.billing_account_id !== billingAccountId) {
        throw orderNotFound();
      }
      if (order.state !== "PENDING") {
        throw new GatewayError(
          409,
          "order_not_pending",
          `Order is already in ${order.state} state`,
        );
      }
      const existing = await readOrderCheckout(deps, orderId);
      if (existing) {
        if (existing.provider !== body.provider || existing.method !== body.method) {
          throw new GatewayError(
            409,
            "checkout_exists",
            "Checkout already initialized with another payment method",
          );
        }
        return c.json({ order_id: orderId, reused: true, checkout: existing }, 200);
      }

      const amountMinor = Number(order.payment_minor);
      const quote = await deps.payments.preview({
        provider: body.provider,
        method: body.method,
        amountMinor,
        currency: order.payment_currency,
        payCurrency: body.pay_currency,
      });

      const requestOrigin = new URL(c.req.url).origin;
      const mailCfg = await deps.settings.resolveRuntimeMail();
      const portalOrigin = mailCfg?.portalUrl || requestOrigin;

      let inserted: CheckoutRow;
      if (body.provider === "stripe") {
        if (body.method === "crypto") {
          throw new GatewayError(400, "validation_error", "Stripe does not support crypto method");
        }
        const created = await deps.payments.createStripeCheckoutSession({
          orderId,
          method: body.method,
          currency: order.payment_currency,
          amountMinor,
          feeMinor: quote.fee_minor,
          productName: order.package_name || "Service Points Top-Up",
          customerEmail: user.email,
          successUrl:
            body.success_url ??
            `${portalOrigin}/console/billing?tab=orders&order=${orderId}&status=success`,
          cancelUrl:
            body.cancel_url ??
            `${portalOrigin}/console/billing?tab=topup&order=${orderId}&status=cancel`,
        });
        const [row] = await deps.db<CheckoutRow[]>`
        INSERT INTO public.point_order_checkouts (
          order_id, provider, method, provider_checkout_id, pay_currency,
          checkout_url, fee_minor, status, expires_at, raw_meta
        )
        VALUES (
          ${orderId}, 'stripe', ${body.method}, ${created.providerCheckoutId},
          ${order.payment_currency.toLowerCase()}, ${created.checkoutUrl},
          ${quote.fee_minor}, 'PENDING', ${created.expiresAt}, ${JSON.stringify(created.rawMeta)}::text::jsonb
        )
        ON CONFLICT (order_id) DO UPDATE SET updated_at = clock_timestamp()
        RETURNING order_id, provider, method, provider_checkout_id, pay_currency, pay_amount,
                  pay_address, checkout_url, fee_minor::text, status, expires_at, raw_meta,
                  created_at, updated_at
      `;
        inserted = row!;
      } else {
        const payCurrency = quote.pay_currency ?? "usdttrc20";
        const created = await deps.payments.createNowPaymentsOrder({
          orderId,
          currency: order.payment_currency,
          amountMinor,
          payCurrency,
          ipnCallbackUrl: `${requestOrigin}/api/v1/integrations/payments/nowpayments/webhook`,
          description: order.package_name || "Service Points Top-Up",
        });
        const [row] = await deps.db<CheckoutRow[]>`
        INSERT INTO public.point_order_checkouts (
          order_id, provider, method, provider_checkout_id, pay_currency,
          pay_amount, pay_address, fee_minor, status, expires_at, raw_meta
        )
        VALUES (
          ${orderId}, 'nowpayments', 'crypto', ${created.providerCheckoutId},
          ${created.payCurrency}, ${created.payAmount}, ${created.payAddress},
          ${quote.fee_minor}, 'WAITING', ${created.expiresAt}, ${JSON.stringify(created.rawMeta)}::text::jsonb
        )
        ON CONFLICT (order_id) DO UPDATE SET updated_at = clock_timestamp()
        RETURNING order_id, provider, method, provider_checkout_id, pay_currency, pay_amount,
                  pay_address, checkout_url, fee_minor::text, status, expires_at, raw_meta,
                  created_at, updated_at
      `;
        inserted = row!;
      }

      return c.json({ order_id: orderId, reused: false, checkout: inserted }, 201);
    },
  );

  app.post("/integrations/payments/stripe/webhook", async (c) => {
    const rawBody = await c.req.text();
    const event = await deps.payments.verifyStripeWebhook(
      rawBody,
      c.req.header("stripe-signature"),
    );
    const obj = event.data.object;
    const metadata = (obj.metadata ?? {}) as Record<string, unknown>;
    const orderId =
      typeof metadata.point_order_id === "string"
        ? metadata.point_order_id
        : typeof obj.client_reference_id === "string"
          ? obj.client_reference_id
          : null;
    if (!orderId) {
      return c.json({ ok: true, ignored: true });
    }
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      if (event.type === "checkout.session.completed" && obj.payment_status !== "paid") {
        return c.json({ ok: true, pending_async: true });
      }
      const order = await describePointOrder(deps, orderId);
      const paymentRef = `stripe:${String(obj.payment_intent ?? obj.id ?? event.id)}`;
      await confirmPointPayment(deps, orderId, {
        payment_ref: paymentRef,
        payment_currency: order.payment_currency,
        payment_minor: order.payment_minor,
        paid_at: new Date().toISOString(),
      });
      await deps.db`
        UPDATE public.point_order_checkouts
        SET status = 'COMPLETED', updated_at = clock_timestamp()
        WHERE order_id = ${orderId}
      `;
    } else if (event.type === "checkout.session.expired") {
      await deps.db`
        UPDATE public.point_order_checkouts
        SET status = 'EXPIRED', updated_at = clock_timestamp()
        WHERE order_id = ${orderId} AND status = 'PENDING'
      `;
    }
    return c.json({ ok: true });
  });

  app.post("/integrations/payments/nowpayments/webhook", async (c) => {
    const rawBody = await c.req.text();
    const payload = await deps.payments.verifyNowPaymentsWebhook(
      rawBody,
      c.req.header("x-nowpayments-sig"),
    );
    const orderId = typeof payload.order_id === "string" ? payload.order_id : null;
    const paymentStatus =
      typeof payload.payment_status === "string" ? payload.payment_status.toLowerCase() : "";
    if (!orderId) return c.json({ ok: true, ignored: true });
    const statusMap: Record<string, string> = {
      waiting: "WAITING",
      confirming: "CONFIRMING",
      confirmed: "CONFIRMED",
      sending: "CONFIRMING",
      finished: "COMPLETED",
      partially_paid: "PARTIALLY_PAID",
      failed: "FAILED",
      expired: "EXPIRED",
    };
    const nextStatus = statusMap[paymentStatus] ?? "WAITING";
    await deps.db`
      UPDATE public.point_order_checkouts
      SET status = ${nextStatus}, updated_at = clock_timestamp()
      WHERE order_id = ${orderId}
    `;
    if (paymentStatus === "finished") {
      const order = await describePointOrder(deps, orderId);
      const paymentRef = `nowpayments:${String(payload.payment_id ?? orderId)}`;
      await confirmPointPayment(deps, orderId, {
        payment_ref: paymentRef,
        payment_currency: order.payment_currency,
        payment_minor: order.payment_minor,
        paid_at: new Date().toISOString(),
      });
    }
    return c.json({ ok: true });
  });

  return app;
}
