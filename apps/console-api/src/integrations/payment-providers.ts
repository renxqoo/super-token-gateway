import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError } from "@gateway/contracts";
import type { SystemSettingsStore } from "./settings-store.ts";

export const stripeSubMethods = [
  "card",
  "wechat_pay",
  "alipay",
  "google_pay",
  "apple_pay",
  "paypal",
] as const;
export type StripeSubMethod = (typeof stripeSubMethods)[number];
export type PaymentProviderId = "stripe" | "nowpayments";
export type CheckoutMethodId = StripeSubMethod | "crypto";

export type PaymentCapabilitiesPayload = {
  recharge_enabled: boolean;
  stripe: {
    enabled: boolean;
    mode: "test" | "live";
    publishable_key: string;
    methods: Record<StripeSubMethod, boolean>;
    currencies: string[];
    min_amount_minor: number;
    max_amount_minor: number;
    step_minor: number;
    fee_mode: "merchant_absorbs" | "customer_pays";
    fee_bps: number;
    fixed_fee_minor: number;
  };
  nowpayments: {
    enabled: boolean;
    sandbox: boolean;
    currencies: string[];
    min_amount_minor: number;
    max_amount_minor: number;
    fee_mode: "merchant_absorbs" | "customer_pays";
    credit_basis: "gross_order" | "net_settlement";
  };
  methods: Array<{
    id: CheckoutMethodId;
    provider: PaymentProviderId;
    enabled: boolean;
    currencies: string[];
    min_amount_minor: number;
    max_amount_minor: number;
  }>;
};

export type PaymentQuotePreview = {
  provider: PaymentProviderId;
  method: CheckoutMethodId;
  currency: string;
  base_amount_minor: number;
  fee_minor: number;
  checkout_amount_minor: number;
  fee_mode: "merchant_absorbs" | "customer_pays";
  pay_currency?: string | undefined;
  estimated_pay_amount?: string | undefined;
};

function computeFeeMinor(
  amountMinor: number,
  feeMode: "merchant_absorbs" | "customer_pays",
  feeBps: number,
  fixedFeeMinor: number,
): number {
  if (feeMode === "merchant_absorbs") return 0;
  return Math.ceil((amountMinor * feeBps) / 10_000) + fixedFeeMinor;
}

function canonicalSortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSortJson);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = canonicalSortJson((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

function constantTimeHexEquals(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), "utf8");
  const right = Buffer.from(b.toLowerCase(), "utf8");
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

export function createPaymentProviderRegistry(
  settings: SystemSettingsStore,
  fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
) {
  async function getCapabilities(): Promise<PaymentCapabilitiesPayload> {
    const [stripeSetting, nowSetting] = await Promise.all([
      settings.get("payment/stripe"),
      settings.get("payment/nowpayments"),
    ]);
    const stripeReady =
      stripeSetting.enabled &&
      Boolean(stripeSetting.secrets.secret_key && stripeSetting.secrets.webhook_secret);
    const nowReady =
      nowSetting.enabled && Boolean(nowSetting.secrets.api_key && nowSetting.secrets.ipn_secret);

    const methods: PaymentCapabilitiesPayload["methods"] = [];
    if (stripeReady) {
      for (const method of stripeSubMethods) {
        if (stripeSetting.config.methods[method]) {
          methods.push({
            id: method,
            provider: "stripe",
            enabled: true,
            currencies: stripeSetting.config.currencies,
            min_amount_minor: stripeSetting.config.min_amount_minor,
            max_amount_minor: stripeSetting.config.max_amount_minor,
          });
        }
      }
    }
    if (nowReady) {
      methods.push({
        id: "crypto",
        provider: "nowpayments",
        enabled: true,
        currencies: nowSetting.config.currencies,
        min_amount_minor: nowSetting.config.min_amount_minor,
        max_amount_minor: nowSetting.config.max_amount_minor,
      });
    }

    return {
      recharge_enabled: methods.length > 0,
      stripe: {
        enabled: stripeReady,
        mode: stripeSetting.config.mode,
        publishable_key: stripeSetting.config.publishable_key,
        methods: stripeSetting.config.methods,
        currencies: stripeSetting.config.currencies,
        min_amount_minor: stripeSetting.config.min_amount_minor,
        max_amount_minor: stripeSetting.config.max_amount_minor,
        step_minor: stripeSetting.config.step_minor,
        fee_mode: stripeSetting.config.fee_mode,
        fee_bps: stripeSetting.config.fee_bps,
        fixed_fee_minor: stripeSetting.config.fixed_fee_minor,
      },
      nowpayments: {
        enabled: nowReady,
        sandbox: nowSetting.config.sandbox,
        currencies: nowSetting.config.currencies,
        min_amount_minor: nowSetting.config.min_amount_minor,
        max_amount_minor: nowSetting.config.max_amount_minor,
        fee_mode: nowSetting.config.fee_mode,
        credit_basis: nowSetting.config.credit_basis,
      },
      methods,
    };
  }

  async function preview(input: {
    provider: PaymentProviderId;
    method: CheckoutMethodId;
    amountMinor: number;
    currency: string;
    payCurrency?: string | undefined;
  }): Promise<PaymentQuotePreview> {
    if (input.provider === "stripe") {
      const s = await settings.get("payment/stripe");
      if (!s.enabled || !s.secrets.secret_key) {
        throw new GatewayError(403, "payment_provider_disabled", "Stripe checkout is disabled");
      }
      if (input.method === "crypto" || !s.config.methods[input.method]) {
        throw new GatewayError(
          403,
          "payment_method_disabled",
          "Requested Stripe payment method is disabled",
        );
      }
      if (
        input.amountMinor < s.config.min_amount_minor ||
        input.amountMinor > s.config.max_amount_minor
      ) {
        throw new GatewayError(
          400,
          "amount_out_of_range",
          `Amount must be between ${s.config.min_amount_minor} and ${s.config.max_amount_minor} minor units`,
        );
      }
      const feeMinor = computeFeeMinor(
        input.amountMinor,
        s.config.fee_mode,
        s.config.fee_bps,
        s.config.fixed_fee_minor,
      );
      return {
        provider: "stripe",
        method: input.method,
        currency: input.currency,
        base_amount_minor: input.amountMinor,
        fee_minor: feeMinor,
        checkout_amount_minor: input.amountMinor + feeMinor,
        fee_mode: s.config.fee_mode,
      };
    }

    const s = await settings.get("payment/nowpayments");
    if (!s.enabled || !s.secrets.api_key) {
      throw new GatewayError(403, "payment_provider_disabled", "NOWPayments checkout is disabled");
    }
    const payCurrency = (input.payCurrency ?? s.config.currencies[0] ?? "usdttrc20").toLowerCase();
    if (!s.config.currencies.map((c) => c.toLowerCase()).includes(payCurrency)) {
      throw new GatewayError(
        400,
        "unsupported_pay_currency",
        "Selected crypto currency is not enabled",
      );
    }
    if (
      input.amountMinor < s.config.min_amount_minor ||
      input.amountMinor > s.config.max_amount_minor
    ) {
      throw new GatewayError(
        400,
        "amount_out_of_range",
        `Amount must be between ${s.config.min_amount_minor} and ${s.config.max_amount_minor} minor units`,
      );
    }
    const amountDecimal = (input.amountMinor / 100).toFixed(2);
    let estimatedPayAmount = amountDecimal;
    try {
      const base = s.config.sandbox
        ? "https://api-sandbox.nowpayments.io"
        : "https://api.nowpayments.io";
      const res = await fetchImpl(
        `${base}/v1/estimate?amount=${encodeURIComponent(amountDecimal)}&currency_from=${encodeURIComponent(input.currency.toLowerCase())}&currency_to=${encodeURIComponent(payCurrency)}`,
        {
          headers: { "x-api-key": s.secrets.api_key },
          signal: AbortSignal.timeout(8_000),
        },
      );
      if (res.ok) {
        const data = (await res.json()) as { estimated_amount?: number | string };
        if (data.estimated_amount !== undefined) estimatedPayAmount = String(data.estimated_amount);
      } else {
        await res.body?.cancel();
      }
    } catch {
      estimatedPayAmount = amountDecimal;
    }
    return {
      provider: "nowpayments",
      method: "crypto",
      currency: input.currency,
      base_amount_minor: input.amountMinor,
      fee_minor: 0,
      checkout_amount_minor: input.amountMinor,
      fee_mode: s.config.fee_mode,
      pay_currency: payCurrency,
      estimated_pay_amount: estimatedPayAmount,
    };
  }

  async function createStripeCheckoutSession(input: {
    orderId: string;
    method: StripeSubMethod;
    currency: string;
    amountMinor: number;
    feeMinor: number;
    productName: string;
    customerEmail: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{
    providerCheckoutId: string;
    checkoutUrl: string;
    expiresAt: Date | null;
    rawMeta: Record<string, unknown>;
  }> {
    const s = await settings.get("payment/stripe");
    if (!s.enabled || !s.secrets.secret_key || !s.config.methods[input.method]) {
      throw new GatewayError(403, "payment_method_disabled", "Stripe payment method is disabled");
    }
    const form = new URLSearchParams();
    form.set("mode", "payment");
    form.set("client_reference_id", input.orderId);
    form.set("customer_email", input.customerEmail);
    form.set("success_url", input.successUrl);
    form.set("cancel_url", input.cancelUrl);
    form.set("metadata[point_order_id]", input.orderId);
    form.set("metadata[payment_method]", input.method);
    form.set("line_items[0][quantity]", "1");
    form.set("line_items[0][price_data][currency]", input.currency.toLowerCase());
    form.set("line_items[0][price_data][unit_amount]", String(input.amountMinor + input.feeMinor));
    form.set("line_items[0][price_data][product_data][name]", input.productName);

    const stripeMethodType =
      input.method === "google_pay" || input.method === "apple_pay" ? "card" : input.method;
    form.set("payment_method_types[0]", stripeMethodType);
    if (stripeMethodType === "wechat_pay") {
      form.set("payment_method_options[wechat_pay][client]", "web");
    }

    const res = await fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${s.secrets.secret_key}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": `stg-checkout-${input.orderId}`,
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new GatewayError(
        502,
        "stripe_checkout_failed",
        `Stripe session failed (${res.status}): ${errText.slice(0, 200)}`,
      );
    }
    const session = (await res.json()) as {
      id?: string;
      url?: string;
      expires_at?: number;
      payment_intent?: string | null;
    };
    if (!session.id || !session.url) {
      throw new GatewayError(502, "stripe_checkout_failed", "Stripe returned incomplete session");
    }
    return {
      providerCheckoutId: session.id,
      checkoutUrl: session.url,
      expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : null,
      rawMeta: { mode: s.config.mode, payment_intent: session.payment_intent ?? null },
    };
  }

  async function createNowPaymentsOrder(input: {
    orderId: string;
    currency: string;
    amountMinor: number;
    payCurrency: string;
    ipnCallbackUrl: string;
    description: string;
  }): Promise<{
    providerCheckoutId: string;
    payAddress: string;
    payAmount: string;
    payCurrency: string;
    expiresAt: Date | null;
    rawMeta: Record<string, unknown>;
  }> {
    const s = await settings.get("payment/nowpayments");
    if (!s.enabled || !s.secrets.api_key) {
      throw new GatewayError(403, "payment_provider_disabled", "NOWPayments is disabled");
    }
    const base = s.config.sandbox
      ? "https://api-sandbox.nowpayments.io"
      : "https://api.nowpayments.io";
    const res = await fetchImpl(`${base}/v1/payment`, {
      method: "POST",
      headers: {
        "x-api-key": s.secrets.api_key,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        price_amount: Number((input.amountMinor / 100).toFixed(2)),
        price_currency: input.currency.toLowerCase(),
        pay_currency: input.payCurrency.toLowerCase(),
        order_id: input.orderId,
        order_description: input.description,
        ipn_callback_url: input.ipnCallbackUrl,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new GatewayError(
        502,
        "nowpayments_create_failed",
        `NOWPayments error (${res.status}): ${errText.slice(0, 200)}`,
      );
    }
    const data = (await res.json()) as {
      payment_id?: string | number;
      pay_address?: string;
      pay_amount?: string | number;
      pay_currency?: string;
      expiration_estimate_date?: string;
    };
    if (!data.payment_id || !data.pay_address || data.pay_amount === undefined) {
      throw new GatewayError(
        502,
        "nowpayments_create_failed",
        "NOWPayments returned incomplete payment",
      );
    }
    return {
      providerCheckoutId: String(data.payment_id),
      payAddress: data.pay_address,
      payAmount: String(data.pay_amount),
      payCurrency: (data.pay_currency ?? input.payCurrency).toLowerCase(),
      expiresAt: data.expiration_estimate_date ? new Date(data.expiration_estimate_date) : null,
      rawMeta: { sandbox: s.config.sandbox },
    };
  }

  async function verifyStripeWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
  ): Promise<{
    id: string;
    type: string;
    data: { object: Record<string, unknown> };
  }> {
    const s = await settings.get("payment/stripe");
    const secret = s.secrets.webhook_secret;
    if (!secret || !signatureHeader) {
      throw new GatewayError(401, "invalid_webhook_signature", "Missing Stripe webhook signature");
    }
    const parts = Object.fromEntries(
      signatureHeader.split(",").map((kv) => {
        const idx = kv.indexOf("=");
        return idx > 0 ? [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()] : ["", ""];
      }),
    );
    const timestamp = Number(parts.t);
    const sigV1 = parts.v1;
    if (!Number.isSafeInteger(timestamp) || !sigV1) {
      throw new GatewayError(401, "invalid_webhook_signature", "Malformed Stripe-Signature header");
    }
    if (Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
      throw new GatewayError(401, "invalid_webhook_signature", "Stripe webhook timestamp expired");
    }
    const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
    if (!constantTimeHexEquals(expected, sigV1)) {
      throw new GatewayError(401, "invalid_webhook_signature", "Stripe webhook signature mismatch");
    }
    return JSON.parse(rawBody) as {
      id: string;
      type: string;
      data: { object: Record<string, unknown> };
    };
  }

  async function verifyNowPaymentsWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
  ): Promise<Record<string, unknown>> {
    const s = await settings.get("payment/nowpayments");
    const ipnSecret = s.secrets.ipn_secret;
    if (!ipnSecret || !signatureHeader) {
      throw new GatewayError(401, "invalid_webhook_signature", "Missing NOWPayments IPN signature");
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      throw new GatewayError(400, "invalid_json", "Invalid NOWPayments webhook JSON");
    }
    const canonical = JSON.stringify(canonicalSortJson(parsed));
    const expected = createHmac("sha512", ipnSecret).update(canonical).digest("hex");
    if (!constantTimeHexEquals(expected, signatureHeader.trim())) {
      throw new GatewayError(
        401,
        "invalid_webhook_signature",
        "NOWPayments IPN signature mismatch",
      );
    }
    return parsed;
  }

  return {
    getCapabilities,
    preview,
    createStripeCheckoutSession,
    createNowPaymentsOrder,
    verifyStripeWebhook,
    verifyNowPaymentsWebhook,
  };
}

export type PaymentProviderRegistry = ReturnType<typeof createPaymentProviderRegistry>;
