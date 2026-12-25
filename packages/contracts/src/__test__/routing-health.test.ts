import { describe, expect, test } from "bun:test";
import {
  atomsSchema,
  billingProfileSchema,
  channelBalanceProbeConfigSchema,
  channelRoutingPolicySchema,
  createFxRateVersionInputSchema,
  createOrgPricingOverrideInputSchema,
  createPriceVersionInputSchema,
  createPricingModifierInputSchema,
  ipCidrStringSchema,
  nonZeroSignedAtomsSchema,
  organizationSlugSchema,
  positiveAtomsSchema,
  positiveRationalPartSchema,
  priceVersionViewSchema,
  pricingModifierMatchSchema,
  pricingRationalSchema,
  progressiveMapSchema,
  queryBooleanSchema,
  rationalNumeratorSchema,
  resolveAsyncTaskInputSchema,
  revisePriceVersionInputSchema,
  routeRetryPolicySchema,
  signedAtomsSchema,
  updateAlertRuleInputSchema,
  updateChannelInputSchema,
  updateModelInputSchema,
  updateModelRouteInputSchema,
  updateOrgPricingOverrideInputSchema,
  updatePricingModifierInputSchema,
  usageMonitorFindingsQuerySchema,
} from "../index.ts";

const ORG_ID = "01955555-5555-7555-8555-000000000001";
const OTHER_ORG_ID = "01955555-5555-7555-8555-000000000002";
const PRICE_ID = "01955555-5555-7555-8555-000000000004";
const NOW = "2026-12-24T12:00:00.000Z";

describe("routing health & strict channelRoutingPolicySchema contracts", () => {
  test("symptom: channelRoutingPolicySchema rejects unknown keys instead of passing them through", () => {
    const valid = channelRoutingPolicySchema.parse({
      zdr: true,
      region: "us-east",
      extra_headers: { "x-custom": "1" },
      data_collection: "deny",
      quantization: "fp8",
      tags: ["us-east"],
      tpm_limit: 500_000,
      timeouts: {
        connect_timeout_ms: 4000,
        first_content_timeout_ms: 60000,
        stream_idle_timeout_ms: 45000,
      },
      cache_affinity: {
        cache_ttl_ms: 60_000,
        extended_cache_ttl_ms: 300_000,
        min_cache_tokens: 1024,
      },
      health_probe: {
        enabled: true,
        interval_ms: 30000,
        mode: "models",
      },
      quarantine: {
        auth_error_ms: 60_000,
        quota_depleted_ms: 60_000,
        key_cooldown_ms: 15_000,
      },
      balance_probe: {
        path: "/api/user/self",
        format: "oneapi",
        currency: "USD",
        origin_relative: true,
        user_id: "42",
      },
    });
    expect(valid.timeouts?.first_content_timeout_ms).toBe(60000);
    expect(valid.balance_probe?.path).toBe("/api/user/self");

    expect(
      channelRoutingPolicySchema.safeParse({
        zdr: true,
        custom_flag: "should-be-rejected",
      }).success,
    ).toBe(false);
  });

  test("symptom: channelBalanceProbeConfigSchema blocks SSRF paths, traversal, and CRLF header injection", () => {
    expect(
      channelBalanceProbeConfigSchema.safeParse({
        path: "/api/v1/credits?active=1",
        format: "openrouter",
        currency: "USD",
        origin_relative: false,
        user_id: "user-42",
      }).success,
    ).toBe(true);

    for (const badPath of [
      "",
      "api/user/self",
      "//evil.example/api",
      "https://evil.example/api",
      "/api/../secret",
      "/api/%2e%2e/secret",
      "/api\\evil",
      "/api/self#frag",
      "/api/self\r\nX-Injected: 1",
      "/api/self\n",
      "/api/self\x00",
    ]) {
      expect(channelBalanceProbeConfigSchema.safeParse({ path: badPath }).success, badPath).toBe(
        false,
      );
    }

    for (const badUserId of ["42\r\nX-Evil: 1", "42\n", "42\t1", "42\x00", ""]) {
      expect(
        channelBalanceProbeConfigSchema.safeParse({
          path: "/api/user/self",
          user_id: badUserId,
        }).success,
        badUserId,
      ).toBe(false);
    }

    expect(
      channelBalanceProbeConfigSchema.safeParse({
        path: "/api/user/self",
        extra_field: true,
      }).success,
    ).toBe(false);
  });

  test("routeRetryPolicySchema validates required bounds", () => {
    const retry = routeRetryPolicySchema.parse({
      max_attempts: 3,
      first_content_timeout_ms: 90000,
      allow_final_attempt_no_abort: true,
      retry_on_ambiguous: true,
      ambiguous_retry_max_input_tokens: 32000,
      ambiguous_retry_max_cost_atoms: "50000000",
      cache_429_in_place_retry: { enabled: true, min_input_tokens: 16000, max_wait_ms: 2000 },
    });
    expect(retry.ambiguous_retry_max_input_tokens).toBe(32000);
  });
});

describe("BIGINT atoms bounds, -0 rejection, NUMERIC(38,0) rationals, and 2-char org slugs", () => {
  test("symptom: atoms schemas enforce PostgreSQL BIGINT bounds and signedAtomsSchema rejects -0", () => {
    expect(atomsSchema.safeParse("0").success).toBe(true);
    expect(atomsSchema.safeParse("9223372036854775807").success).toBe(true);
    expect(atomsSchema.safeParse("9223372036854775808").success).toBe(false);
    expect(atomsSchema.safeParse("10000000000000000000").success).toBe(false);
    expect(atomsSchema.safeParse("-0").success).toBe(false);
    expect(atomsSchema.safeParse("-1").success).toBe(false);

    expect(positiveAtomsSchema.safeParse("1").success).toBe(true);
    expect(positiveAtomsSchema.safeParse("9223372036854775807").success).toBe(true);
    expect(positiveAtomsSchema.safeParse("0").success).toBe(false);
    expect(positiveAtomsSchema.safeParse("9223372036854775808").success).toBe(false);

    expect(signedAtomsSchema.safeParse("0").success).toBe(true);
    expect(signedAtomsSchema.safeParse("-1").success).toBe(true);
    expect(signedAtomsSchema.safeParse("-9223372036854775808").success).toBe(true);
    expect(signedAtomsSchema.safeParse("9223372036854775807").success).toBe(true);
    expect(signedAtomsSchema.safeParse("-0").success).toBe(false);
    expect(signedAtomsSchema.safeParse("-9223372036854775809").success).toBe(false);
    expect(signedAtomsSchema.safeParse("9223372036854775808").success).toBe(false);

    expect(nonZeroSignedAtomsSchema.safeParse("1").success).toBe(true);
    expect(nonZeroSignedAtomsSchema.safeParse("-1").success).toBe(true);
    expect(nonZeroSignedAtomsSchema.safeParse("-9223372036854775808").success).toBe(true);
    expect(nonZeroSignedAtomsSchema.safeParse("9223372036854775807").success).toBe(true);
    expect(nonZeroSignedAtomsSchema.safeParse("0").success).toBe(false);
    expect(nonZeroSignedAtomsSchema.safeParse("-0").success).toBe(false);
    expect(nonZeroSignedAtomsSchema.safeParse("-9223372036854775809").success).toBe(false);
    expect(nonZeroSignedAtomsSchema.safeParse("9223372036854775808").success).toBe(false);
  });

  test("NUMERIC(38,0) rational schemas allow >64-bit exact rationals across FX, rates, modifiers, and overrides", () => {
    const big38 = "99999999999999999999999999999999999999";
    const big39 = "100000000000000000000000000000000000000";

    expect(rationalNumeratorSchema.safeParse("0").success).toBe(true);
    expect(rationalNumeratorSchema.safeParse(big38).success).toBe(true);
    expect(rationalNumeratorSchema.safeParse(big39).success).toBe(false);
    expect(positiveRationalPartSchema.safeParse("0").success).toBe(false);
    expect(positiveRationalPartSchema.safeParse(big38).success).toBe(true);
    expect(positiveRationalPartSchema.safeParse(big39).success).toBe(false);

    expect(pricingRationalSchema.safeParse({ numerator: big38, denominator: big38 }).success).toBe(
      true,
    );
    expect(
      createFxRateVersionInputSchema.safeParse({
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "72500000000000000000000",
        rate_denominator: "10000000000000000000000",
      }).success,
    ).toBe(true);
    expect(
      createPricingModifierInputSchema.safeParse({
        name: "Exact big ratio",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        multiplier_numerator: "99999999999999999999999",
        multiplier_denominator: "100000000000000000000000",
      }).success,
    ).toBe(true);
    expect(
      createOrgPricingOverrideInputSchema.safeParse({
        organization_id: ORG_ID,
        override_kind: "MULTIPLIER",
        multiplier_numerator: "99999999999999999999999",
        multiplier_denominator: "100000000000000000000000",
      }).success,
    ).toBe(true);
  });

  test("symptom: organizationSlugSchema accepts 2-character slugs like ai, io, and go", () => {
    for (const slug of ["a", "ai", "io", "go", " AI ", "a-b", `${"a".repeat(63)}`]) {
      expect(organizationSlugSchema.safeParse(slug).success, slug).toBe(true);
    }
    expect(organizationSlugSchema.parse(" AI ")).toBe("ai");
    for (const bad of ["", "-a", "a-", "--", "a_b", `${"a".repeat(64)}`]) {
      expect(organizationSlugSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe("tightened pricing, commerce, ops, catalog, and CIDR contracts", () => {
  test("pricing versions support is_dedicated and reject removed confirm_negative_margin", () => {
    const created = createPriceVersionInputSchema.parse({
      model_id: ORG_ID,
      operation: "chat",
      side: "CUSTOMER",
      currency: "USD",
      rates: { input_tokens: { numerator: "1", denominator: "1" } },
      is_dedicated: true,
      allow_negative_margin: true,
    });
    expect(created.is_dedicated).toBe(true);

    expect(
      createPriceVersionInputSchema.safeParse({
        model_id: ORG_ID,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
        confirm_negative_margin: true,
      }).success,
    ).toBe(false);

    expect(
      revisePriceVersionInputSchema.safeParse({
        confirm_negative_margin: true,
      }).success,
    ).toBe(false);

    expect(
      priceVersionViewSchema.safeParse({
        id: PRICE_ID,
        model_id: ORG_ID,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
        ceilings: {},
        pricing_spec: {},
        version: 1,
        effective_from: NOW,
        effective_to: null,
        cancelled_at: null,
        lifecycle_status: "ACTIVE",
        is_dedicated: true,
        source: "MANUAL",
        source_digest: "a".repeat(64),
        created_at: NOW,
      }).success,
    ).toBe(true);
  });

  test("pricingModifierMatchSchema, progressiveMapSchema, and pricing update schemas enforce invariants", () => {
    expect(pricingModifierMatchSchema.safeParse({ organization_id: ORG_ID }).success).toBe(true);
    expect(pricingModifierMatchSchema.safeParse({ billing_account_id: ORG_ID }).success).toBe(true);
    expect(
      pricingModifierMatchSchema.safeParse({
        organization_id: ORG_ID,
        billing_account_id: OTHER_ORG_ID,
      }).success,
    ).toBe(false);

    const rate = { numerator: "1", denominator: "1" };
    expect(
      progressiveMapSchema.safeParse({
        input_tokens: [
          { up_to: "10", rate },
          { up_to: "10.000000000000000001", rate },
          { up_to: null, rate },
        ],
      }).success,
    ).toBe(true);
    expect(
      progressiveMapSchema.safeParse({
        input_tokens: [
          { up_to: "10", rate },
          { up_to: "10.0", rate },
          { up_to: null, rate },
        ],
      }).success,
    ).toBe(false);
    expect(
      progressiveMapSchema.safeParse({
        input_tokens: [
          { up_to: "20", rate },
          { up_to: "10", rate },
          { up_to: null, rate },
        ],
      }).success,
    ).toBe(false);

    expect(updatePricingModifierInputSchema.safeParse({}).success).toBe(false);
    expect(
      updatePricingModifierInputSchema.safeParse({
        multiplier_numerator: "1",
        multiplier_denominator: "2",
        rate_card_price_version_id: PRICE_ID,
      }).success,
    ).toBe(false);
    expect(
      updatePricingModifierInputSchema.safeParse({
        multiplier_numerator: "1",
        multiplier_denominator: null,
      }).success,
    ).toBe(false);

    expect(updateOrgPricingOverrideInputSchema.safeParse({}).success).toBe(false);
    expect(
      updateOrgPricingOverrideInputSchema.safeParse({
        multiplier_numerator: "1",
        multiplier_denominator: "2",
        price_version_id: PRICE_ID,
      }).success,
    ).toBe(false);
  });

  test("billingProfileSchema, resolveAsyncTaskInputSchema, updateAlertRuleInputSchema, catalog updates, queryBooleanSchema, and ipCidrStringSchema", () => {
    expect(
      billingProfileSchema.safeParse({
        legal_name: "Acme AI Ltd.",
        tax_id: "91310000MA1FL0000X",
        billing_email: "billing@acme.example",
        email: "billing@acme.example",
        address_line1: "100 Main St",
        city: "Shanghai",
        country: "CN",
      }).success,
    ).toBe(true);
    expect(
      billingProfileSchema.safeParse({
        legal_name: "Acme AI Ltd.",
        unexpected_field: "blocked",
      }).success,
    ).toBe(false);

    expect(resolveAsyncTaskInputSchema.safeParse({ action: "REFUND", reason: "ok" }).success).toBe(
      true,
    );
    expect(resolveAsyncTaskInputSchema.safeParse({ action: "DENY", reason: "no" }).success).toBe(
      true,
    );
    expect(
      resolveAsyncTaskInputSchema.safeParse({ action: "APPROVE_REFUND", reason: "old" }).success,
    ).toBe(false);
    expect(
      resolveAsyncTaskInputSchema.safeParse({ action: "DENY_REFUND", reason: "old" }).success,
    ).toBe(false);

    expect(updateAlertRuleInputSchema.safeParse({}).success).toBe(false);
    expect(
      updateAlertRuleInputSchema.safeParse({ webhook_url: null, notify_email: null }).success,
    ).toBe(false);
    expect(updateAlertRuleInputSchema.safeParse({ enabled: false }).success).toBe(true);

    expect(updateChannelInputSchema.safeParse({}).success).toBe(false);
    expect(updateModelInputSchema.safeParse({}).success).toBe(false);
    expect(updateModelRouteInputSchema.safeParse({}).success).toBe(false);

    expect(queryBooleanSchema.parse("true")).toBe(true);
    expect(queryBooleanSchema.parse("false")).toBe(false);
    expect(queryBooleanSchema.parse("1")).toBe(true);
    expect(queryBooleanSchema.parse("0")).toBe(false);
    expect(queryBooleanSchema.safeParse("yes").success).toBe(false);
    expect(
      usageMonitorFindingsQuerySchema.parse({ include_internal: "true" }).include_internal,
    ).toBe(true);
    expect(
      usageMonitorFindingsQuerySchema.parse({ include_internal: "false" }).include_internal,
    ).toBe(false);

    for (const validCidr of [
      "10.0.0.0/8",
      "192.168.1.1",
      "0.0.0.0/0",
      "203.0.113.10/32",
      "2001:db8::/32",
      "::1",
      "::1/128",
      "::/0",
      "fe80::1",
      "::ffff:192.0.2.1",
      "2001:db8:85a3:0:0:8a2e:370:7334/64",
    ]) {
      expect(ipCidrStringSchema.safeParse(validCidr).success, validCidr).toBe(true);
    }
    for (const badCidr of [
      "",
      "not-an-ip",
      "10.0.0.0/33",
      "10.0.0.0/-1",
      "10.0.0.0/",
      "10.0.0.0/8/16",
      "192.168.1.256/24",
      "01.2.3.4/8",
      "2001:db8::/129",
      "1::2::3",
      ":::1",
      ":1:2:3:4:5:6:7",
      "1:2:3:4:5:6:7:",
      "gggg::1",
      "1:2:3:4:5:6:7",
      "1:2:3:4:5:6:7:8:9",
    ]) {
      expect(ipCidrStringSchema.safeParse(badCidr).success, badCidr).toBe(false);
    }
  });

  test("console-types subpath exports exclusively type declarations with zero runtime side effects", async () => {
    const source = await Bun.file(new URL("../console-types.ts", import.meta.url)).text();
    const statements = source
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    expect(statements.length).toBeGreaterThan(10);
    for (const stmt of statements) {
      expect(stmt.startsWith("export type {")).toBe(true);
    }
    const mod = await import("../console-types.ts");
    expect(Object.keys(mod)).toEqual([]);
  });
});
