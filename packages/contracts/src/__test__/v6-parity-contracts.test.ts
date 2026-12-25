import { describe, expect, test } from "bun:test";
import {
  apiKeySchema,
  asyncTaskViewSchema,
  channelTestResultSchema,
  createAlertRuleInputSchema,
  createCurrencyInputSchema,
  createFxRateVersionInputSchema,
  createMemberAllocationInputSchema,
  createOrgPricingOverrideInputSchema,
  createPriceVersionInputSchema,
  createPricingModifierInputSchema,
  fallbackSubsidyPolicySchema,
  inferenceRequestLogViewSchema,
  modelOnboardingApplyInputSchema,
  sessionViewSchema,
  simulatePricingResponseSchema,
  simulatePricingSchema,
  timeWindowSchema,
  updateCurrencyInputSchema,
  updateProfilePasswordInputSchema,
  upsertChannelRuntimeOverrideInputSchema,
  upsertOrgBillingProfileInputSchema,
  upsertOrgRoutingPreferencesInputSchema,
  usageMonitorFindingsQuerySchema,
} from "../index.ts";

const ORG_ID = "01955555-5555-7555-8555-000000000001";
const USER_ID = "01955555-5555-7555-8555-000000000002";
const MODEL_ID = "01955555-5555-7555-8555-000000000003";
const PRICE_ID = "01955555-5555-7555-8555-000000000004";
const CHANNEL_ID = "01955555-5555-7555-8555-000000000005";
const NOW = "2026-12-22T03:00:00.000Z";

describe("currencies & FX contracts", () => {
  test("validates currency creation and rejects malformed codes, out-of-range decimals, and VIRTUAL fiat payments", () => {
    const eur = createCurrencyInputSchema.parse({
      code: "EUR",
      name: "Euro",
      symbol: "€",
      decimals: 9,
      minor_digits: 2,
      kind: "FIAT",
      settlement_enabled: true,
      fiat_payment_enabled: true,
    });
    expect(eur.code).toBe("EUR");

    for (const badCode of ["eur", "EU", "ABCDEFGHI", "EU1", "E-U"]) {
      expect(
        createCurrencyInputSchema.safeParse({
          code: badCode,
          name: "Bad",
          symbol: "?",
          decimals: 9,
          kind: "FIAT",
        }).success,
        badCode,
      ).toBe(false);
    }

    expect(
      createCurrencyInputSchema.safeParse({
        code: "CREDITS",
        name: "Credits",
        symbol: "cr",
        decimals: 6,
        minor_digits: 0,
        kind: "VIRTUAL",
        fiat_payment_enabled: true,
      }).success,
    ).toBe(false);

    expect(
      createCurrencyInputSchema.safeParse({
        code: "JPY",
        name: "Yen",
        symbol: "¥",
        decimals: 10,
        kind: "FIAT",
      }).success,
    ).toBe(false);
  });

  test("symptom: currencies enforce minor_digits <= decimals on create and update", () => {
    const createTooBig = createCurrencyInputSchema.safeParse({
      code: "JPY",
      name: "Japanese Yen",
      symbol: "¥",
      decimals: 2,
      minor_digits: 3,
      kind: "FIAT",
    });
    expect(createTooBig.success).toBe(false);
    if (!createTooBig.success) {
      expect(createTooBig.error.issues[0]?.path).toEqual(["minor_digits"]);
    }

    expect(
      createCurrencyInputSchema.safeParse({
        code: "KRW",
        name: "Won",
        symbol: "₩",
        decimals: 1,
        kind: "FIAT",
      }).success,
    ).toBe(false);

    expect(
      createCurrencyInputSchema.safeParse({
        code: "JPY",
        name: "Japanese Yen",
        symbol: "¥",
        decimals: 0,
        minor_digits: 0,
        kind: "FIAT",
      }).success,
    ).toBe(true);

    expect(
      createCurrencyInputSchema.safeParse({
        code: "GBP",
        name: "British Pound",
        symbol: "£",
        decimals: 2,
        minor_digits: 2,
        kind: "FIAT",
      }).success,
    ).toBe(true);

    const updateTooBig = updateCurrencyInputSchema.safeParse({
      decimals: 1,
      minor_digits: 2,
    });
    expect(updateTooBig.success).toBe(false);
    if (!updateTooBig.success) {
      expect(updateTooBig.error.issues[0]?.path).toEqual(["minor_digits"]);
    }

    expect(updateCurrencyInputSchema.safeParse({ decimals: 2, minor_digits: 2 }).success).toBe(
      true,
    );
    expect(updateCurrencyInputSchema.safeParse({ decimals: 1 }).success).toBe(true);
    expect(updateCurrencyInputSchema.safeParse({ minor_digits: 3 }).success).toBe(true);
  });

  test("FX rate version rejects same pair, POINTS base, zero/negative numerator/denominator, and inverted windows", () => {
    expect(
      createFxRateVersionInputSchema.safeParse({
        base_currency: "CNY",
        quote_currency: "POINTS",
        rate_numerator: "4000",
        rate_denominator: "29",
        effective_from: "2026-01-01T00:00:00Z",
        effective_to: "2027-01-01T00:00:00Z",
      }).success,
    ).toBe(true);

    expect(
      createFxRateVersionInputSchema.safeParse({
        base_currency: "USD",
        quote_currency: "USD",
        rate_numerator: "1",
        rate_denominator: "1",
      }).success,
    ).toBe(false);

    expect(
      createFxRateVersionInputSchema.safeParse({
        base_currency: "POINTS",
        quote_currency: "USD",
        rate_numerator: "1",
        rate_denominator: "1000",
      }).success,
    ).toBe(false);

    for (const [num, den] of [
      ["0", "1"],
      ["-5", "1"],
      ["1", "0"],
      ["1", "-2"],
    ]) {
      expect(
        createFxRateVersionInputSchema.safeParse({
          base_currency: "USD",
          quote_currency: "CNY",
          rate_numerator: num,
          rate_denominator: den,
        }).success,
      ).toBe(false);
    }

    expect(
      createFxRateVersionInputSchema.safeParse({
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "725",
        rate_denominator: "100",
        effective_from: "2026-06-01T00:00:00Z",
        effective_to: "2026-06-01T00:00:00Z",
      }).success,
    ).toBe(false);
  });
});

describe("standard pricing, modifiers, overrides, and simulation contracts", () => {
  test("timeWindowSchema accepts [30, 510) and split [1320, 1440) and rejects invalid IANA TZ, empty range, and bad days", () => {
    expect(
      timeWindowSchema.safeParse({
        timezone: "Asia/Shanghai",
        days_of_week: [5],
        start_minute: 1320,
        end_minute: 1440,
      }).success,
    ).toBe(true);

    expect(
      timeWindowSchema.safeParse({
        timezone: "Mars/Olympus",
        start_minute: 0,
        end_minute: 60,
      }).success,
    ).toBe(false);

    expect(
      timeWindowSchema.safeParse({
        timezone: "UTC",
        start_minute: 60,
        end_minute: 60,
      }).success,
    ).toBe(false);

    expect(
      timeWindowSchema.safeParse({
        timezone: "UTC",
        days_of_week: [7],
        start_minute: 0,
        end_minute: 60,
      }).success,
    ).toBe(false);

    expect(
      timeWindowSchema.safeParse({
        timezone: "UTC",
        start_minute: 1440,
        end_minute: 60,
      }).success,
    ).toBe(false);
  });

  test("price_versions validates full multimodal pricing_spec and enforces kernel RateCard invariants", () => {
    const valid = createPriceVersionInputSchema.safeParse({
      model_id: MODEL_ID,
      operation: "videos",
      side: "CUSTOMER",
      currency: "CNY",
      basis: "PROVIDER_USAGE",
      rates: {},
      ceilings: { video_seconds: "60" },
      pricing_spec: {
        matrix: [
          {
            match: { resolution: "1080p", has_audio: true },
            rates: { video_seconds: { numerator: "1500000000", denominator: "1" } },
            quantizers: { video_seconds: { min_units: "5", step: "1" } },
          },
        ],
        min_charge_atoms: "5000000",
        max_charge_atoms: "50000000000",
      },
    });
    expect(valid.success).toBe(true);

    expect(
      createPriceVersionInputSchema.safeParse({
        model_id: MODEL_ID,
        operation: "chat",
        side: "SUPPLIER",
        currency: "POINTS",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
      }).success,
    ).toBe(false);

    expect(
      createPriceVersionInputSchema.safeParse({
        model_id: MODEL_ID,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
        pricing_spec: {
          cliff: {
            driver: ["input_tokens"],
            tiers: [{ min_driver: "100", rates: {} }],
          },
        },
      }).success,
    ).toBe(false);
  });

  test("pricing_modifiers and org_pricing_overrides reject contradictory payloads", () => {
    expect(
      createPricingModifierInputSchema.safeParse({
        name: "DeepSeek Off-Peak",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        time_windows: [{ timezone: "Asia/Shanghai", start_minute: 30, end_minute: 510 }],
        match: { model: "deepseek-flash" },
        multiplier_numerator: "1",
        multiplier_denominator: "2",
      }).success,
    ).toBe(true);

    expect(
      createPricingModifierInputSchema.safeParse({
        name: "Bad exact stacking",
        layer: "COMMERCIAL",
        kind: "EXACT_RATE_CARD",
        stacking: "BEST_FOR_CUSTOMER",
        rate_card_price_version_id: PRICE_ID,
      }).success,
    ).toBe(false);

    expect(
      createPricingModifierInputSchema.safeParse({
        name: "Zero multiplier",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        multiplier_numerator: "0",
        multiplier_denominator: "2",
      }).success,
    ).toBe(false);

    expect(
      createOrgPricingOverrideInputSchema.safeParse({
        organization_id: ORG_ID,
        model_id: null,
        override_kind: "EXACT_PRICE",
        price_version_id: PRICE_ID,
      }).success,
    ).toBe(false);

    expect(
      createOrgPricingOverrideInputSchema.safeParse({
        organization_id: ORG_ID,
        model_id: null,
        override_kind: "MULTIPLIER",
        multiplier_numerator: "7",
        multiplier_denominator: "10",
      }).success,
    ).toBe(true);
  });

  test("simulatePricingSchema accepts dynamic currencies and offset timestamps, and response schema validates breakdown + margin", () => {
    const req = simulatePricingSchema.parse({
      model: "deepseek-flash",
      operation: "chat",
      currency: "EUR",
      rated_at: "2026-06-15T00:30:00+08:00",
      usage: { input_tokens: "100000", output_tokens: "25000" },
    });
    expect(req.currency).toBe("EUR");

    const resp = simulatePricingResponseSchema.safeParse({
      rated_at: "2026-06-15T00:30:00+08:00",
      customer: {
        currency: "USD",
        base_currency: "CNY",
        rate_card_id: PRICE_ID,
        matched_matrix_index: null,
        matched_cliff_tier_index: null,
        fx_version_id: "fx-cny-usd",
        fx_rate: { numerator: "100", denominator: "725" },
        atom_fx_rate: { numerator: "4", denominator: "29" },
        combined_multiplier: { numerator: "4", denominator: "29" },
        applied_modifiers: [],
        components: [
          {
            dimension: "input_tokens",
            curve: "FLAT",
            raw_quantity: "100000",
            quantized_quantity: "100000",
            numerator: "200000000",
            denominator: "1",
          },
        ],
        raw_atoms: "100000000",
        clamped_by: null,
        total_atoms: "100000000",
      },
      supplier: null,
      margin: {
        comparable: true,
        customer_currency: "USD",
        supplier_currency: "CNY",
        customer_atoms: "100000000",
        supplier_atoms: "402000000",
        normalized_supplier_atoms: "55448276",
        gross_margin_atoms: "44551724",
        margin_bps: "4455",
        is_negative_margin: false,
        allowed: true,
        reason: null,
      },
    });
    expect(resp.success).toBe(true);
  });
});

describe("ops-parity contracts", () => {
  test("validates async tasks, request logs, channel overrides/tests, onboarding, org preferences, allocations, alerts, and profile security", () => {
    expect(
      asyncTaskViewSchema.safeParse({
        id: ORG_ID,
        request_id: USER_ID,
        charge_id: null,
        organization_id: ORG_ID,
        api_key_id: null,
        channel_id: CHANNEL_ID,
        channel_key_id: null,
        model_public_id: "sora-2",
        operation: "videos",
        upstream_task_id: "vid_123",
        status: "FAILED",
        user_cancelled: false,
        upstream_billed: false,
        failure_category: "UPSTREAM_SYSTEM",
        refund_eligibility: "AUTO_REFUNDED",
        refund_tx_id: null,
        result_json: null,
        created_at: NOW,
        updated_at: NOW,
        completed_at: NOW,
      }).success,
    ).toBe(true);

    expect(
      inferenceRequestLogViewSchema.safeParse({
        request_id: USER_ID,
        started_at: NOW,
        charge_id: null,
        organization_id: ORG_ID,
        api_key_id: null,
        operation: "chat",
        model_public_id: "deepseek-flash",
        channel_id: CHANNEL_ID,
        http_status: 200,
        duration_ms: 145,
        ttft_ms: 48,
        error_code: null,
        error_message: null,
        response_id: "chatcmpl-1",
        app_referer: "https://app.example.com",
        app_title: "Cursor",
        tags: ["prod"],
        attempts: [
          {
            channel_id: CHANNEL_ID,
            channel_key_hint: "sk-...ab",
            upstream_model: "deepseek-chat",
            status: 200,
            latency_ms: 140,
            ttft_ms: 48,
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      upsertChannelRuntimeOverrideInputSchema.safeParse({
        forced_status: "DRAINING",
        expires_at: NOW,
        reason: "maintenance",
      }).success,
    ).toBe(true);

    expect(
      channelTestResultSchema.safeParse({
        ok: true,
        http_status: 200,
        latency_ms: 52,
        error_code: null,
        error_message: null,
        tested_at: NOW,
      }).success,
    ).toBe(true);

    expect(
      fallbackSubsidyPolicySchema.safeParse({
        enabled: true,
      }).success,
    ).toBe(false);
    expect(
      fallbackSubsidyPolicySchema.safeParse({
        enabled: true,
        max_subsidy_per_request_atoms: "200000000",
        max_subsidy_per_hour_atoms: "900000000",
      }).success,
    ).toBe(true);

    expect(
      modelOnboardingApplyInputSchema.safeParse({
        channel_id: CHANNEL_ID,
        items: [
          {
            upstream_model_id: "deepseek-chat",
            public_id: "deepseek-flash",
            display_name: "DeepSeek Flash",
            provider_family: "deepseek",
          },
        ],
      }).success,
    ).toBe(true);

    expect(
      upsertOrgRoutingPreferencesInputSchema.safeParse({
        default_provider_sort: "price",
        ignored_providers: ["ch-a"],
        zdr_only: true,
      }).success,
    ).toBe(true);

    expect(
      upsertOrgBillingProfileInputSchema.safeParse({
        legal_name: "Acme Corp",
        billing_email: "BILLING@ACME.COM",
        country: "CN",
      }).success,
    ).toBe(true);

    expect(
      createMemberAllocationInputSchema.safeParse({
        user_id: USER_ID,
        allocated_atoms: "1000000000",
      }).success,
    ).toBe(true);

    expect(
      createAlertRuleInputSchema.safeParse({
        kind: "LOW_BALANCE",
        threshold_atoms: "5000000000",
      }).success,
    ).toBe(false);
    expect(
      createAlertRuleInputSchema.safeParse({
        kind: "ERROR_RATE",
        threshold_atoms: "10001",
        notify_email: "ops@example.com",
      }).success,
    ).toBe(false);
    expect(
      createAlertRuleInputSchema.safeParse({
        kind: "LOW_BALANCE",
        threshold_atoms: "5000000000",
        webhook_url: "https://hooks.example.com/alert",
        cooldown_seconds: 3600,
      }).success,
    ).toBe(true);

    expect(updateProfilePasswordInputSchema.safeParse({}).success).toBe(false);
    expect(
      updateProfilePasswordInputSchema.safeParse({
        revoke_other_sessions: true,
      }).success,
    ).toBe(false);
    expect(
      updateProfilePasswordInputSchema.safeParse({
        new_password: "new-password-123",
      }).success,
    ).toBe(true);
    expect(
      updateProfilePasswordInputSchema.safeParse({
        current_password: "old-password-123",
        new_password: "new-password-123",
        revoke_other_sessions: true,
      }).success,
    ).toBe(true);

    expect(
      sessionViewSchema.safeParse({
        id: ORG_ID,
        audience: "client",
        ip: "127.0.0.1",
        user_agent: "Mozilla/5.0",
        current: true,
        expires_at: NOW,
        created_at: NOW,
      }).success,
    ).toBe(true);
  });

  test("usageMonitorFindingsQuerySchema requires paired keyset cursor fields and apiKeySchema accepts revoked_at and organization_currency", () => {
    expect(usageMonitorFindingsQuerySchema.safeParse({ limit: 25 }).success).toBe(true);
    expect(
      usageMonitorFindingsQuerySchema.safeParse({
        before_created_at: NOW,
        before_id: ORG_ID,
      }).success,
    ).toBe(true);
    expect(
      usageMonitorFindingsQuerySchema.safeParse({
        before_created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      usageMonitorFindingsQuerySchema.safeParse({
        before_id: ORG_ID,
      }).success,
    ).toBe(false);

    expect(
      apiKeySchema.safeParse({
        id: ORG_ID,
        organization_id: ORG_ID,
        organization_currency: "CNY",
        created_by_user_id: USER_ID,
        member_user_id: null,
        name: "prod-key",
        key_prefix: "stg_live",
        allowed_models: null,
        tags: [],
        rpm_limit: null,
        tpm_limit: null,
        max_concurrency: null,
        spend_limit_atoms: null,
        spend_limit_window: null,
        enabled: false,
        disabled_by_admin: true,
        disabled_by_platform_admin: true,
        revoked_at: NOW,
        expires_at: null,
        last_used_at: null,
        created_at: NOW,
      }).success,
    ).toBe(true);
    expect(
      apiKeySchema.safeParse({
        id: ORG_ID,
        organization_id: ORG_ID,
        organization_currency: "USD",
        created_by_user_id: USER_ID,
        member_user_id: null,
        name: "prod-key",
        key_prefix: "stg_live",
        allowed_models: null,
        tags: [],
        rpm_limit: null,
        tpm_limit: null,
        max_concurrency: null,
        spend_limit_atoms: null,
        spend_limit_window: null,
        enabled: false,
        disabled_by_platform_admin: "yes",
        revoked_at: null,
        expires_at: null,
        last_used_at: null,
        created_at: NOW,
      }).success,
    ).toBe(false);
    expect(
      apiKeySchema.safeParse({
        id: ORG_ID,
        organization_id: ORG_ID,
        organization_currency: "bad",
        created_by_user_id: null,
        member_user_id: null,
        name: "prod-key",
        key_prefix: "stg_live",
        allowed_models: null,
        tags: [],
        rpm_limit: null,
        tpm_limit: null,
        max_concurrency: null,
        spend_limit_atoms: null,
        spend_limit_window: null,
        enabled: true,
        revoked_at: null,
        expires_at: null,
        last_used_at: null,
        created_at: NOW,
      }).success,
    ).toBe(false);
  });
});
