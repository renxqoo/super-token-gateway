import { describe, expect, test } from "bun:test";
import {
  adminChargeRefundInputSchema,
  adminWalletAdjustInputSchema,
  adminWalletGrantInputSchema,
  authSessionResponseSchema,
  checkoutUrlSchema,
  createApiKeyInputSchema,
  createChannelInputSchema,
  createOrganizationInputSchema,
  createPaymentRefundInputSchema,
  createPlanInputSchema,
  createTopupOrderInputSchema,
  emailLoginInputSchema,
  emailRegisterInputSchema,
  httpUrlSchema,
  invoiceSchema,
  oauthCallbackQuerySchema,
  oauthStartQuerySchema,
  orgInvitationSchema,
  paymentOrderSchema,
  paymentRefundStatusSchema,
  pricingSyncPreviewResponseSchema,
  quickstartBootstrapInputSchema,
  redeemCodeSchema,
  referralRewardSchema,
  safeReturnToSchema,
  updateOrganizationInputSchema,
  usageChargeSchema,
  walletSummarySchema,
} from "../index.ts";

const ORG_ID = "01955555-5555-7555-8555-000000000001";
const OTHER_ORG_ID = "01955555-5555-7555-8555-000000000002";
const USER_ID = "01955555-5555-7555-8555-000000000003";
const MODEL_ID = "01955555-5555-7555-8555-000000000004";
const CHARGE_ID = "01955555-5555-7555-8555-000000000005";
const GRANT_ID = "01955555-5555-7555-8555-000000000006";
const NOW = "2026-12-21T15:00:00.000Z";

describe("v6 auth contracts", () => {
  test("email registration normalizes email and validates password length", () => {
    const parsed = emailRegisterInputSchema.parse({
      email: "  Alice.Dev@Example.COM ",
      password: "strong-password-123",
      name: "Alice",
      settlement_currency: "USD",
    });
    expect(parsed.email).toBe("alice.dev@example.com");
    expect(
      emailRegisterInputSchema.safeParse({
        email: "alice@example.com",
        password: "short",
        name: "Alice",
      }).success,
    ).toBe(false);
    expect(
      emailLoginInputSchema.parse({
        email: "ADMIN@EXAMPLE.COM",
        password: "secret",
      }).email,
    ).toBe("admin@example.com");
  });

  test("OAuth return_to blocks protocol-relative, backslash, and external redirects", () => {
    for (const allowed of ["/", "/dashboard", "/billing?tab=topup", "/models/gpt-4o"]) {
      expect(safeReturnToSchema.safeParse(allowed).success, allowed).toBe(true);
    }
    for (const blocked of [
      "//evil.com",
      "/\\evil.com",
      "https://evil.com/path",
      "javascript:alert(1)",
      "relative/path",
      "",
    ]) {
      expect(safeReturnToSchema.safeParse(blocked).success, blocked).toBe(false);
    }
    expect(oauthStartQuerySchema.parse({ return_to: "/app", referral_code: "REF123" })).toEqual({
      return_to: "/app",
      referral_code: "REF123",
    });
    expect(oauthCallbackQuerySchema.safeParse({ code: "abc", state: "short" }).success).toBe(false);
    expect(
      oauthCallbackQuerySchema.safeParse({ code: "abc", state: "0123456789abcdef" }).success,
    ).toBe(true);
  });

  test("authSessionResponseSchema validates client and admin session payloads", () => {
    const parsed = authSessionResponseSchema.parse({
      user: {
        id: USER_ID,
        email: "dev@example.com",
        email_verified: true,
        name: "Dev",
        avatar_url: null,
        role: "USER",
        disabled: false,
        created_at: NOW,
      },
      session: {
        id: CHARGE_ID,
        audience: "client",
        expires_at: NOW,
        created_at: NOW,
      },
      oauth_accounts: [
        {
          id: GRANT_ID,
          provider: "github",
          email: "dev@example.com",
          created_at: NOW,
        },
      ],
    });
    expect(parsed.oauth_accounts?.[0]?.provider).toBe("github");
  });
});

describe("v6 organization & API key contracts", () => {
  test("organization create and update accept dynamic uppercase currency codes and reject malformed codes", () => {
    const created = createOrganizationInputSchema.parse({
      name: "Acme AI",
      settlement_currency: "POINTS",
    });
    expect(created.kind).toBe("TEAM");
    expect(created.settlement_currency).toBe("POINTS");
    expect(
      createOrganizationInputSchema.parse({
        name: "CNY Org",
        settlement_currency: "CNY",
      }).settlement_currency,
    ).toBe("CNY");
    expect(
      createOrganizationInputSchema.parse({
        name: "EUR Org",
        settlement_currency: "EUR",
      }).settlement_currency,
    ).toBe("EUR");
    for (const badCurrency of ["eur", "US", "TOOLONGCODE", "US1", ""]) {
      expect(
        createOrganizationInputSchema.safeParse({
          name: "Bad Currency",
          settlement_currency: badCurrency,
        }).success,
        badCurrency,
      ).toBe(false);
    }
    expect(
      updateOrganizationInputSchema.safeParse({
        name: "Renamed",
        settlement_currency: "CNY",
      }).success,
    ).toBe(true);
    expect(
      updateOrganizationInputSchema.safeParse({
        name: "Renamed",
        settlement_currency: "bad",
      }).success,
    ).toBe(false);
    expect(
      updateOrganizationInputSchema.safeParse({
        name: "Renamed",
        max_concurrency: 50,
      }).success,
    ).toBe(true);
  });

  test("invitation requires invited_by_user_id and API key requires window when spend_limit_atoms is set", () => {
    expect(
      orgInvitationSchema.safeParse({
        id: CHARGE_ID,
        organization_id: ORG_ID,
        invited_by_user_id: USER_ID,
        email: "member@example.com",
        role: "MEMBER",
        expires_at: NOW,
        accepted_at: null,
        created_at: NOW,
      }).success,
    ).toBe(true);
    expect(
      createApiKeyInputSchema.safeParse({
        name: "prod",
        spend_limit_atoms: "1000000000",
      }).success,
    ).toBe(false);
    const key = createApiKeyInputSchema.parse({
      name: "prod",
      allowed_models: ["gpt-4o", "claude-sonnet-4-6"],
      rpm_limit: 120,
      tpm_limit: 500_000,
      max_concurrency: 10,
      spend_limit_atoms: "1000000000",
      spend_limit_window: "DAILY",
    });
    expect(key.spend_limit_window).toBe("DAILY");
  });
});

describe("v6 catalog, pricing sync & quickstart contracts", () => {
  test("channel soft budget enforces paired window and quickstart validates full wizard payload", () => {
    expect(
      createChannelInputSchema.safeParse({
        name: "OpenAI Main",
        provider_preset: "openai",
        base_url: "https://api.openai.com",
        soft_budget_usd_atoms: "50000000000",
      }).success,
    ).toBe(false);
    expect(
      createChannelInputSchema.safeParse({
        name: "OpenAI Main",
        provider_preset: "openai",
        base_url: "https://api.openai.com",
        soft_budget_usd_atoms: "50000000000",
        soft_budget_window: "DAILY",
      }).success,
    ).toBe(true);
    const quickstart = quickstartBootstrapInputSchema.parse({
      channel_name: "Primary OpenAI",
      provider_preset: "openai",
      api_key: "sk-test-secret",
      models: [
        {
          public_id: "gpt-4o",
          upstream_model_id: "gpt-4o",
          supplier_rates_usd: { input: "2.5", output: "10", cache_read: "1.25" },
        },
      ],
    });
    expect(quickstart.create_demo_api_key).toBe(true);
    expect(quickstart.key_label).toBe("primary");
  });

  test("pricingSyncPreviewResponseSchema supports sub-$0.001/1M and exact rationals", () => {
    const preview = pricingSyncPreviewResponseSchema.parse({
      source: "openrouter",
      fetched_at: NOW,
      summary: { added: 1, updated: 0, unchanged: 0, skipped: 0 },
      items: [
        {
          public_id: "meta-llama/llama-3.1-8b-instruct",
          model_id: MODEL_ID,
          status: "added",
          current_supplier_rates_usd: null,
          proposed_supplier_rates_usd: {
            input: "0.0005",
            output: "1/2000",
          },
          proposed_customer_rates_usd: {
            input: "0.0006",
            output: "0.0006",
          },
          context_window: 131072,
        },
      ],
    });
    expect(preview.items).toHaveLength(1);
  });
});

describe("v6 billing & commerce contracts", () => {
  test("walletSummarySchema enforces frozen_debt and debt_atoms consistency with cash_atoms", () => {
    const healthy = walletSummarySchema.parse({
      organization_id: ORG_ID,
      currency: "USD",
      cash_atoms: "5000000000",
      grant_remaining_atoms: "1000000000",
      subscription_remaining_atoms: "0",
      available_atoms: "6000000000",
      reserved_atoms: "0",
      frozen_debt: false,
      debt_atoms: "0",
      balance_version: "4",
      updated_at: NOW,
    });
    expect(healthy.frozen_debt).toBe(false);

    const indebted = walletSummarySchema.parse({
      organization_id: ORG_ID,
      currency: "USD",
      cash_atoms: "-250000000",
      grant_remaining_atoms: "0",
      subscription_remaining_atoms: "0",
      available_atoms: "0",
      reserved_atoms: "0",
      frozen_debt: true,
      debt_atoms: "250000000",
      balance_version: "5",
      updated_at: NOW,
    });
    expect(indebted.frozen_debt).toBe(true);
    expect(indebted.debt_atoms).toBe("250000000");

    expect(
      walletSummarySchema.safeParse({
        ...indebted,
        frozen_debt: false,
      }).success,
    ).toBe(false);
    expect(
      walletSummarySchema.safeParse({
        ...indebted,
        debt_atoms: "0",
      }).success,
    ).toBe(false);
  });

  test("usageChargeSchema enforces cost decomposition and refund bounds", () => {
    const valid = {
      id: CHARGE_ID,
      request_id: USER_ID,
      created_at: NOW,
      organization_id: ORG_ID,
      api_key_id: null,
      model_id: MODEL_ID,
      channel_id: null,
      channel_key_id: null,
      operation: "chat" as const,
      status: "SETTLED" as const,
      input_tokens: "100",
      output_tokens: "50",
      cache_read_tokens: "0",
      cache_write_5m_tokens: "0",
      cache_write_1h_tokens: "0",
      reasoning_tokens: "0",
      media_units: "0",
      customer_currency: "USD" as const,
      customer_cost_atoms: "1500",
      sub_deducted_atoms: "500",
      grant_deducted_atoms: "300",
      cash_deducted_atoms: "700",
      refunded_atoms: "500",
      supplier_cost_usd_atoms: "900",
      fx_rate_snapshot: null,
      latency_ms: 120,
      ttft_ms: 45,
      error_code: null,
    };
    expect(usageChargeSchema.safeParse(valid).success).toBe(true);
    expect(usageChargeSchema.safeParse({ ...valid, cash_deducted_atoms: "701" }).success).toBe(
      false,
    );
    expect(usageChargeSchema.safeParse({ ...valid, refunded_atoms: "1501" }).success).toBe(false);
  });

  test("admin billing actions reject zero deltas and commerce enforces refund/self-referral bounds", () => {
    expect(
      adminWalletAdjustInputSchema.safeParse({
        organization_id: ORG_ID,
        cash_delta_atoms: "0",
        reason: "noop",
        idempotency_key: "adj-1",
      }).success,
    ).toBe(false);
    expect(
      adminWalletAdjustInputSchema.safeParse({
        organization_id: ORG_ID,
        cash_delta_atoms: "-1000",
        reason: "correction",
        idempotency_key: "adj-2",
      }).success,
    ).toBe(true);
    expect(
      adminChargeRefundInputSchema.safeParse({
        charge_id: CHARGE_ID,
        amount_atoms: "500",
        reason: "overcharge",
        idempotency_key: "ref-1",
      }).success,
    ).toBe(true);
    expect(
      adminWalletGrantInputSchema.safeParse({
        organization_id: ORG_ID,
        amount_atoms: "1000000",
        reason: "promo",
        idempotency_key: "grant-1",
      }).success,
    ).toBe(true);

    expect(
      createPlanInputSchema.safeParse({
        code: "pro_monthly",
        name: "Pro Monthly",
        currency: "USD",
        billing_cycle: "MONTHLY",
        price_fiat_cents: 2900,
        price_fiat_currency: "USD",
        allowance_atoms: "50000000000",
        reset_interval: "MONTHLY",
      }).success,
    ).toBe(true);
    expect(
      createTopupOrderInputSchema.safeParse({
        provider: "alipay",
        fiat_currency: "CNY",
        fiat_amount_cents: 10000,
      }).success,
    ).toBe(true);
    expect(
      paymentOrderSchema.safeParse({
        id: CHARGE_ID,
        organization_id: ORG_ID,
        kind: "TOPUP",
        plan_id: null,
        provider: "stripe",
        external_id: "cs_test_123",
        fiat_currency: "USD",
        fiat_amount_cents: 1000,
        credit_currency: "USD",
        credit_atoms: "10000000000",
        bonus_atoms: "0",
        refunded_fiat_cents: 1001,
        refunded_credit_atoms: "0",
        status: "REFUNDED",
        checkout_url: null,
        paid_at: NOW,
        created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      paymentOrderSchema.safeParse({
        id: CHARGE_ID,
        organization_id: ORG_ID,
        kind: "SUBSCRIPTION",
        plan_id: null,
        provider: "stripe",
        external_id: "cs_sub_123",
        fiat_currency: "USD",
        fiat_amount_cents: 2900,
        credit_currency: "USD",
        credit_atoms: "0",
        bonus_atoms: "0",
        refunded_fiat_cents: 0,
        refunded_credit_atoms: "0",
        status: "PENDING",
        checkout_url: null,
        paid_at: null,
        created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      paymentOrderSchema.safeParse({
        id: CHARGE_ID,
        organization_id: ORG_ID,
        kind: "SUBSCRIPTION",
        plan_id: MODEL_ID,
        provider: "stripe",
        external_id: "cs_sub_123",
        fiat_currency: "USD",
        fiat_amount_cents: 2900,
        credit_currency: "USD",
        credit_atoms: "0",
        bonus_atoms: "0",
        refunded_fiat_cents: 0,
        refunded_credit_atoms: "0",
        status: "PENDING",
        checkout_url: null,
        paid_at: null,
        created_at: NOW,
      }).success,
    ).toBe(true);
    expect(
      redeemCodeSchema.safeParse({
        id: CHARGE_ID,
        code_prefix: "PROMO-",
        currency: "POINTS",
        grant_atoms: "1000000",
        expires_at: null,
        max_uses: 5,
        used_count: 6,
        created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      referralRewardSchema.safeParse({
        id: CHARGE_ID,
        referrer_org_id: ORG_ID,
        referee_org_id: ORG_ID,
        trigger_type: "FIRST_TOPUP",
        trigger_id: "ord_1",
        currency: "USD",
        reward_atoms: "1000",
        clawed_back_atoms: "0",
        wallet_grant_id: GRANT_ID,
        created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      referralRewardSchema.safeParse({
        id: CHARGE_ID,
        referrer_org_id: ORG_ID,
        referee_org_id: OTHER_ORG_ID,
        trigger_type: "FIRST_TOPUP",
        trigger_id: "ord_1",
        currency: "USD",
        reward_atoms: "1000",
        clawed_back_atoms: "500",
        wallet_grant_id: GRANT_ID,
        created_at: NOW,
      }).success,
    ).toBe(true);
  });

  test("R2 security regressions: control-char return_to (H1), unsafe URL schemes (H4), and refund PENDING + idempotency_key (C3)", () => {
    for (const bad of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/foo\x00bar"]) {
      expect(safeReturnToSchema.safeParse(bad).success, bad).toBe(false);
    }
    for (const badUrl of [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "https://example.com/\nfoo",
    ]) {
      expect(httpUrlSchema.safeParse(badUrl).success, badUrl).toBe(false);
      expect(checkoutUrlSchema.safeParse(badUrl).success, badUrl).toBe(false);
    }
    expect(httpUrlSchema.safeParse("https://example.com/ok").success).toBe(true);
    expect(httpUrlSchema.safeParse("weixin://wxpay/bizpayurl?pr=123").success).toBe(false);
    expect(checkoutUrlSchema.safeParse("weixin://wxpay/bizpayurl?pr=123").success).toBe(true);
    expect(
      createTopupOrderInputSchema.safeParse({
        provider: "stripe",
        fiat_currency: "USD",
        fiat_amount_cents: 1000,
        return_url: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      invoiceSchema.safeParse({
        id: CHARGE_ID,
        organization_id: ORG_ID,
        payment_order_id: GRANT_ID,
        invoice_number: "INV-202612-ABCDEF01",
        currency: "USD",
        amount_cents: 1000,
        status: "ISSUED",
        billing_profile: {},
        external_pdf_url: "javascript:alert(1)",
        issued_at: NOW,
      }).success,
    ).toBe(false);
    expect(paymentRefundStatusSchema.safeParse("PENDING").success).toBe(true);
    expect(
      createPaymentRefundInputSchema.safeParse({
        payment_order_id: CHARGE_ID,
        fiat_cents: 500,
        kind: "REFUND",
        reason: "duplicate charge",
      }).success,
    ).toBe(false);
    expect(
      createPaymentRefundInputSchema.safeParse({
        payment_order_id: CHARGE_ID,
        fiat_cents: 500,
        kind: "REFUND",
        reason: "duplicate charge",
        idempotency_key: "refund-idem-key-1234",
      }).success,
    ).toBe(true);
  });
});
