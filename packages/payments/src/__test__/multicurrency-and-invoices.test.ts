import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import type { SQL } from "bun";
import {
  PAYMENT_PROVIDER_CATALOG,
  PaymentError,
  createEpayAdapter,
  createStripeAdapter,
  exportInvoicesCsv,
  formatMinorUnitsToDecimal,
  listInvoices,
  normalizeFiatCurrency,
} from "../index.ts";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const INV_ID = "33333333-3333-4333-8333-333333333333";
const NOW_SEC = 1_760_000_000;

function stripeSig(raw: Uint8Array, secret: string, ts = NOW_SEC): string {
  const mac = createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(`${ts}.`, "utf8"), raw]))
    .digest("hex");
  return `t=${ts},v1=${mac}`;
}

describe("Multi-currency Stripe webhooks, invoice minor_digits, and microsecond cursors", () => {
  test("symptom: Stripe webhooks reject EUR/GBP/HKD/JPY/SGD currencies when normalizeFiatCurrency hardcodes USD/CNY", async () => {
    const secret = "whsec_multicurrency";
    const adapter = createStripeAdapter({
      secretKey: "sk_test_mc",
      webhookSecret: secret,
      nowSec: () => NOW_SEC,
    });

    for (const [wire, expected, amount] of [
      ["eur", "EUR", 1500],
      ["gbp", "GBP", 2000],
      ["hkd", "HKD", 8800],
      ["jpy", "JPY", 1000],
      ["sgd", "SGD", 3500],
    ] as const) {
      const body = new TextEncoder().encode(
        JSON.stringify({
          id: `evt_${wire}`,
          type: "checkout.session.completed",
          data: {
            object: {
              id: `cs_${wire}`,
              payment_intent: `pi_${wire}`,
              payment_status: "paid",
              amount_total: amount,
              currency: wire,
              metadata: { order_id: ORDER_ID },
            },
          },
        }),
      );
      const ev = await adapter.verifyWebhook(
        body,
        new Headers({ "stripe-signature": stripeSig(body, secret) }),
      );
      expect(ev).toEqual({
        type: "order.paid",
        provider: "stripe",
        orderId: ORDER_ID,
        externalId: `pi_${wire}`,
        fiatCurrency: expected,
        fiatAmountCents: amount,
        externalSubscriptionId: undefined,
        externalInvoicePdfUrl: undefined,
      });
    }

    expect(() => normalizeFiatCurrency("US")).toThrow(PaymentError);
    expect(() => normalizeFiatCurrency("US1")).toThrow(PaymentError);
    expect(() => normalizeFiatCurrency("")).toThrow(PaymentError);
    expect(() => normalizeFiatCurrency(null)).toThrow(PaymentError);
  });

  test("single-source PAYMENT_PROVIDER_CATALOG matches adapter currency support and formatMinorUnitsToDecimal respects minor_digits", async () => {
    const byId = new Map(PAYMENT_PROVIDER_CATALOG.map((p) => [p.id, p]));
    expect(byId.get("stripe")?.supported_fiat_currencies).toEqual([
      "USD",
      "CNY",
      "EUR",
      "GBP",
      "HKD",
      "JPY",
      "SGD",
    ]);
    expect(byId.get("alipay")?.supported_fiat_currencies).toEqual(["CNY"]);
    expect(byId.get("wechat")?.supported_fiat_currencies).toEqual(["CNY"]);
    expect(byId.get("epay")?.supported_fiat_currencies).toEqual(["CNY"]);

    const epay = createEpayAdapter({
      apiBaseUrl: "https://epay.example.com",
      merchantId: "1001",
      merchantKey: "secret",
    });
    await expect(
      epay.createCheckout({
        orderId: ORDER_ID,
        organizationId: ORG_ID,
        kind: "TOPUP",
        fiatCurrency: "USD",
        fiatAmountCents: 1000,
        description: "USD rejected by epay",
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FIAT_CURRENCY" });

    expect(formatMinorUnitsToDecimal(1000, 0)).toBe("1000");
    expect(formatMinorUnitsToDecimal(0, 0)).toBe("0");
    expect(formatMinorUnitsToDecimal(1000, 2)).toBe("10.00");
    expect(formatMinorUnitsToDecimal(5, 2)).toBe("0.05");
    expect(formatMinorUnitsToDecimal(0, 2)).toBe("0.00");
    expect(formatMinorUnitsToDecimal(1005, 3)).toBe("1.005");
    expect(() => formatMinorUnitsToDecimal(-1, 2)).toThrow(PaymentError);
    expect(() => formatMinorUnitsToDecimal(100, -1)).toThrow(PaymentError);
  });

  test("symptom: exportInvoicesCsv formats zero-decimal JPY as 10.00 instead of respecting currencies.minor_digits", async () => {
    const queries: string[] = [];
    const fakeDb = {
      unsafe: async (q: string) => {
        queries.push(q);
        return [
          {
            id: INV_ID,
            organization_id: ORG_ID,
            payment_order_id: ORDER_ID,
            invoice_number: "INV-202612-JPY00001",
            currency: "JPY",
            amount_cents: 1000,
            minor_digits: 0,
            status: "ISSUED",
            billing_profile: { legal_name: "Tokyo Corp", country: "JP" },
            external_pdf_url: null,
            issued_at: "2026-12-21T10:20:30.123456Z",
          },
          {
            id: "44444444-4444-4444-8444-444444444444",
            organization_id: ORG_ID,
            payment_order_id: "55555555-5555-4555-8555-555555555555",
            invoice_number: "INV-202612-USD00002",
            currency: "USD",
            amount_cents: 1000,
            minor_digits: 2,
            status: "ISSUED",
            billing_profile: { legal_name: "US Corp", country: "US" },
            external_pdf_url: null,
            issued_at: "2026-12-21T10:20:30.654321Z",
          },
          {
            id: "66666666-6666-4666-8666-666666666666",
            organization_id: ORG_ID,
            payment_order_id: "77777777-7777-4777-8777-777777777777",
            invoice_number: "INV-202612-KWD00003",
            currency: "KWD",
            amount_cents: 1005,
            minor_digits: 3,
            status: "ISSUED",
            billing_profile: { legal_name: "Kuwait Corp", country: "KW" },
            external_pdf_url: null,
            issued_at: "2026-12-21T10:20:30.000001Z",
          },
        ];
      },
    } as unknown as SQL;

    const csv = await exportInvoicesCsv(fakeDb, { organizationId: ORG_ID });
    expect(queries[0]).toContain("public.currencies");
    expect(queries[0]).toContain("minor_digits");
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain(",JPY,1000,1000,2026-12-21T10:20:30.123456Z,");
    expect(lines[2]).toContain(",USD,1000,10.00,2026-12-21T10:20:30.654321Z,");
    expect(lines[3]).toContain(",KWD,1005,1.005,2026-12-21T10:20:30.000001Z,");
  });

  test("symptom: listInvoices truncates microsecond issued_at and beforeIssuedAt cursor to milliseconds", async () => {
    const capturedQueries: string[] = [];
    const capturedArgs: unknown[][] = [];
    const fakeDb = {
      unsafe: async (q: string, args: unknown[]) => {
        capturedQueries.push(q);
        capturedArgs.push(args);
        return [];
      },
    } as unknown as SQL;

    const cursorTs = "2026-12-21T10:20:30.123456Z";
    await listInvoices(fakeDb, {
      organizationId: ORG_ID,
      beforeIssuedAt: cursorTs,
      beforeId: INV_ID,
    });

    expect(capturedQueries[0]).toContain('YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
    expect(capturedArgs[0]?.[4]).toBe(cursorTs);
  });
});
