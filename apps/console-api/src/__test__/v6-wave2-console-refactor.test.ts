import { describe, expect, test } from "bun:test";
import { DEFAULT_CURRENCY_DECIMALS } from "@gateway/kernel";
import { mapAllocationRow, withAllocationOverspent } from "../allocations.ts";
import { createSqlUpdateBuilder } from "../http.ts";
import { createOrgWithWalletInTx } from "../org-provisioning.ts";
import {
  convertLegacyRatesToPriceVersionPayload,
  convertSignedAtomsByActiveFx,
  extractLegacyRatesFromPriceVersion,
  type ActiveFxRow,
} from "../pricing-compiler.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
} from "./mock-sql.ts";

const ORG_ID = "01960000-0000-7000-8000-000000009101";
const USER_ADMIN = "01960000-0000-7000-8000-000000009201";
const CHANNEL_ID = "01960000-0000-7000-8000-000000009301";
const MODIFIER_ID = "01960000-0000-7000-8000-000000009401";
const PV_ID = "01960000-0000-7000-8000-000000009501";
const TS_ISO = "2026-12-24T12:00:00.000Z";

function adminJsonReq(
  app: { request(path: string, init?: RequestInit): Response | Promise<Response> },
  method: string,
  path: string,
  body?: unknown,
) {
  return app.request(path, {
    method,
    headers: {
      cookie: "stg_admin_session=tok",
      origin: TEST_ADMIN_ORIGIN,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function makeAdminSession() {
  return [
    makeSessionRow({
      userId: USER_ADMIN,
      email: "admin@example.com",
      audience: "admin",
    }),
  ];
}

describe("console-api SQL update builder, shared allocations, and kernel FX delegation", () => {
  test("createSqlUpdateBuilder tracks positional parameters, casts, raw expressions, and empty state", () => {
    const empty = createSqlUpdateBuilder();
    expect(empty.isEmpty()).toBe(true);
    expect(empty.toSetClause()).toBe("");
    expect(empty.params).toEqual([]);

    const update = createSqlUpdateBuilder();
    update
      .set("name", "Alpha")
      .set("tpm_limit", "50000", "::bigint")
      .set("member_user_id", USER_ADMIN, "uuid")
      .setRaw("updated_at = now()");
    const idParam = update.addParam(ORG_ID);
    const codeParam = update.addParam("USD");

    expect(update.isEmpty()).toBe(false);
    expect(update.toSetClause()).toBe(
      "name = $1, tpm_limit = $2::bigint, member_user_id = $3::uuid, updated_at = now()",
    );
    expect(idParam).toBe("$4");
    expect(codeParam).toBe("$5");
    expect(update.params).toEqual(["Alpha", "50000", USER_ADMIN, ORG_ID, "USD"]);
  });

  test("mapAllocationRow and withAllocationOverspent compute exact remaining and overspent atoms", () => {
    const underBudget = mapAllocationRow({
      id: "a1",
      organization_id: ORG_ID,
      user_id: USER_ADMIN,
      user_email: "u@example.com",
      user_name: "U",
      currency: "USD",
      allocated_atoms: "1000",
      spent_atoms: "400",
      expires_at: null,
      revoked_at: null,
      revoked_by_user_id: null,
      reason: "monthly",
      allocation_version: "1",
      created_at: TS_ISO,
    });
    expect(underBudget.remaining_atoms).toBe("600");
    expect(underBudget.overspent_atoms).toBe("0");

    const overspent = mapAllocationRow({
      ...underBudget,
      allocated_atoms: "1000",
      spent_atoms: "1350",
    });
    expect(overspent.remaining_atoms).toBe("0");
    expect(overspent.overspent_atoms).toBe("350");

    expect(
      withAllocationOverspent({ id: "a2", allocated_atoms: "500", spent_atoms: "500" }),
    ).toEqual({
      id: "a2",
      allocated_atoms: "500",
      spent_atoms: "500",
      overspent_atoms: "0",
    });
    expect(
      withAllocationOverspent({ id: "a3", allocated_atoms: "500", spent_atoms: "800" }),
    ).toEqual({
      id: "a3",
      allocated_atoms: "500",
      spent_atoms: "800",
      overspent_atoms: "300",
    });
  });

  test("pricing-compiler delegates signed FX conversion and legacy rate round-trip to @gateway/kernel", () => {
    const activeFxRows: ActiveFxRow[] = [
      {
        id: "fx-usd-cny",
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "725",
        rate_denominator: "100",
        effective_from: "2026-01-01T00:00:00.000000Z",
        effective_to: null,
      },
      {
        id: "fx-usd-eur",
        base_currency: "USD",
        quote_currency: "EUR",
        rate_numerator: "90",
        rate_denominator: "100",
        effective_from: "2026-01-01T00:00:00.000000Z",
        effective_to: null,
      },
    ];
    const decimals = { ...DEFAULT_CURRENCY_DECIMALS, CNY: 9, EUR: 9 };

    expect(
      convertSignedAtomsByActiveFx({
        atoms: -7_250_000_000n,
        fromCurrency: "CNY",
        toCurrency: "EUR",
        activeFxRows,
        currencyDecimals: decimals,
        pointsPerUsdFallback: 1000n,
      }),
    ).toBe(-900_000_000n);

    expect(
      convertSignedAtomsByActiveFx({
        atoms: 2_000_000_000n,
        fromCurrency: "USD",
        toCurrency: "POINTS",
        activeFxRows: [],
        currencyDecimals: decimals,
        pointsPerUsdFallback: 1500n,
      }),
    ).toBe(3_000_000_000n);

    expect(
      convertSignedAtomsByActiveFx({
        atoms: 1_000_000_000n,
        fromCurrency: "CNY",
        toCurrency: "GBP",
        activeFxRows,
        currencyDecimals: { ...decimals, GBP: 9 },
        pointsPerUsdFallback: 1000n,
      }),
    ).toBeNull();

    const converted = convertLegacyRatesToPriceVersionPayload(
      { input: "1.25", output: "5.5", image: "0.04", reasoning: "2.5" },
      "USD",
      decimals,
    );
    expect(
      extractLegacyRatesFromPriceVersion(converted.rates, converted.pricingSpec, "USD", decimals),
    ).toEqual({
      input: "1.25",
      output: "5.5",
      image: "0.04",
      reasoning: "2.5",
    });
  });

  test("org-provisioning resolves default_min_balance_atoms via a single fx_rate_versions query supporting direct, inverse, and USD-pivot conversion", async () => {
    let fxQueryCount = 0;
    let insertedMinBalance: unknown = null;
    const tx = createMockSql((q, vals) => {
      if (q.includes("SELECT code, settlement_enabled FROM public.currencies")) {
        return [{ code: "EUR", settlement_enabled: true }];
      }
      if (q.includes("FROM public.platform_settings")) {
        return [
          { key: "default_min_balance_atoms", value: "7250000000" },
          { key: "default_settlement_currency", value: "CNY" },
        ];
      }
      if (q.includes("SELECT code, decimals FROM public.currencies")) {
        return [
          { code: "CNY", decimals: 9 },
          { code: "EUR", decimals: 9 },
        ];
      }
      if (q.includes("FROM public.fx_rate_versions")) {
        fxQueryCount += 1;
        return [
          {
            base_currency: "USD",
            quote_currency: "CNY",
            rate_numerator: "725",
            rate_denominator: "100",
          },
          {
            base_currency: "USD",
            quote_currency: "EUR",
            rate_numerator: "90",
            rate_denominator: "100",
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.organizations")) {
        insertedMinBalance = vals[8];
        return [];
      }
      return [];
    });

    await createOrgWithWalletInTx(tx, {
      ownerUserId: USER_ADMIN,
      name: "Euro Pivot Org",
      kind: "TEAM",
      settlementCurrency: "EUR",
    });

    expect(fxQueryCount).toBe(1);
    expect(insertedMinBalance).toBe("900000000");
  });
});

describe("PATCH validation regressions and admin-enterprise allocation expiry", () => {
  test("symptom: PATCH /admin/v1/channels/:id skips cross-field soft_budget_usd_atoms/soft_budget_window check and hits DB constraint", async () => {
    let currentChannel: {
      id: string;
      soft_budget_usd_atoms: string | null;
      soft_budget_window: "DAILY" | "MONTHLY" | null;
    } = {
      id: CHANNEL_ID,
      soft_budget_usd_atoms: null,
      soft_budget_window: null,
    };
    let updateExecutions = 0;

    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) return makeAdminSession();
      if (q.includes("SELECT id, soft_budget_usd_atoms::text, soft_budget_window")) {
        return [currentChannel];
      }
      if (q.startsWith("UPDATE public.channels SET")) {
        updateExecutions += 1;
        return [
          {
            id: CHANNEL_ID,
            name: "Primary",
            provider_preset: "openai",
            base_url: "https://api.openai.com/v1",
            routing_policy: {},
            cost_multiplier_bps: 10000,
            soft_budget_usd_atoms: "5000000000",
            soft_budget_currency: "USD",
            soft_budget_window: "DAILY",
            upstream_balance_snapshot: null,
            priority: 100,
            weight: 100,
            enabled: true,
            auto_disabled_reason: null,
            created_at: TS_ISO,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const missingWindow = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/channels/${CHANNEL_ID}`,
      {
        soft_budget_usd_atoms: "5000000000",
      },
    );
    expect(missingWindow.status).toBe(400);
    expect(((await missingWindow.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    expect(updateExecutions).toBe(0);

    currentChannel = {
      id: CHANNEL_ID,
      soft_budget_usd_atoms: "5000000000",
      soft_budget_window: "DAILY",
    };
    const clearWindowWhileBudgetSet = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/channels/${CHANNEL_ID}`,
      { soft_budget_window: null },
    );
    expect(clearWindowWhileBudgetSet.status).toBe(400);
    expect(
      ((await clearWindowWhileBudgetSet.json()) as { error: { code: string } }).error.code,
    ).toBe("validation_error");
    expect(updateExecutions).toBe(0);

    const validPatch = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/channels/${CHANNEL_ID}`,
      {
        soft_budget_usd_atoms: "5000000000",
        soft_budget_window: "DAILY",
      },
    );
    expect(validPatch.status).toBe(200);
    expect(updateExecutions).toBe(1);
    await apps.close();
  });

  test("symptom: PATCH /admin/v1/pricing/modifiers/:id silently discards mismatched kind fields instead of returning 400 validation_error", async () => {
    let existingKind: "MULTIPLIER" | "EXACT_RATE_CARD" = "MULTIPLIER";
    let updateExecutions = 0;

    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) return makeAdminSession();
      if (q.includes("FROM public.pricing_modifiers WHERE id = $1::uuid FOR UPDATE")) {
        return [
          {
            id: MODIFIER_ID,
            name: "Night Discount",
            layer: "PRODUCT",
            kind: existingKind,
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER" },
            multiplier_numerator: existingKind === "MULTIPLIER" ? "1" : null,
            multiplier_denominator: existingKind === "MULTIPLIER" ? "2" : null,
            rate_card_price_version_id: existingKind === "EXACT_RATE_CARD" ? PV_ID : null,
            created_at: TS_ISO,
            updated_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("UPDATE public.pricing_modifiers SET")) {
        updateExecutions += 1;
        return [
          {
            id: MODIFIER_ID,
            name: "Updated Name",
            layer: "PRODUCT",
            kind: existingKind,
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            effective_from: null,
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER" },
            multiplier_numerator: "3",
            multiplier_denominator: "4",
            rate_card_price_version_id: null,
            created_at: TS_ISO,
            updated_at: TS_ISO,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);

    const multWithCard = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/pricing/modifiers/${MODIFIER_ID}`,
      { rate_card_price_version_id: PV_ID },
    );
    expect(multWithCard.status).toBe(400);
    expect(((await multWithCard.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    expect(updateExecutions).toBe(0);

    const multClearingNum = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/pricing/modifiers/${MODIFIER_ID}`,
      { multiplier_numerator: null },
    );
    expect(multClearingNum.status).toBe(400);
    expect(((await multClearingNum.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    expect(updateExecutions).toBe(0);

    existingKind = "EXACT_RATE_CARD";
    const cardWithMult = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/pricing/modifiers/${MODIFIER_ID}`,
      { multiplier_numerator: "3", multiplier_denominator: "4" },
    );
    expect(cardWithMult.status).toBe(400);
    expect(((await cardWithMult.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    expect(updateExecutions).toBe(0);

    const cardClearingId = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/pricing/modifiers/${MODIFIER_ID}`,
      { rate_card_price_version_id: null },
    );
    expect(cardClearingId.status).toBe(400);
    expect(((await cardClearingId.json()) as { error: { code: string } }).error.code).toBe(
      "validation_error",
    );
    expect(updateExecutions).toBe(0);

    existingKind = "MULTIPLIER";
    const validUpdate = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/pricing/modifiers/${MODIFIER_ID}`,
      { name: "Updated Name", multiplier_numerator: "3", multiplier_denominator: "4" },
    );
    expect(validUpdate.status).toBe(200);
    expect(updateExecutions).toBe(1);
    await apps.close();
  });

  test("symptom: GET /admin/v1/orgs/:orgId/members joins expired enterprise_member_allocations", async () => {
    let membersSql = "";
    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) return makeAdminSession();
      if (q.includes("SELECT id FROM public.organizations WHERE id =")) return [{ id: ORG_ID }];
      if (q.includes("LEFT JOIN public.enterprise_member_allocations a")) {
        membersSql = q;
        return [];
      }
      if (q.includes("org_level_count")) return [{ org_level_count: "0" }];
      return [];
    });

    const apps = createTestConsoleApps(db);
    const res = await adminJsonReq(apps.adminApp, "GET", `/admin/v1/orgs/${ORG_ID}/members`);
    expect(res.status).toBe(200);
    expect(membersSql).toContain(
      "AND a.revoked_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > now())",
    );
    await apps.close();
  });

  test("PATCH /admin/v1/channels/:channelId/keys/:keyId builds safe positional params with clear_cooldown raw expressions", async () => {
    const KEY_ID = "01960000-0000-7000-8000-000000009601";
    let capturedSql = "";
    let capturedParams: unknown[] = [];

    const db = createMockSql((q, vals) => {
      if (q.includes("FROM public.sessions s")) return makeAdminSession();
      if (q.startsWith("UPDATE public.channel_keys SET")) {
        capturedSql = q;
        capturedParams = vals;
        return [
          {
            id: KEY_ID,
            channel_id: CHANNEL_ID,
            label: "Rotated",
            secret_hint: "sk-...1234",
            weight: 80,
            enabled: true,
            cooldown_until: null,
            consecutive_failures: 0,
            last_error_code: null,
            created_at: TS_ISO,
          },
        ];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    const res = await adminJsonReq(
      apps.adminApp,
      "PATCH",
      `/admin/v1/channels/${CHANNEL_ID}/keys/${KEY_ID}`,
      { label: "Rotated", weight: 80, clear_cooldown: true },
    );
    expect(res.status).toBe(200);
    expect(capturedSql).toContain(
      "SET label = $1, weight = $2, cooldown_until = NULL, consecutive_failures = 0, last_error_code = NULL WHERE id = $3::uuid AND channel_id = $4::uuid",
    );
    expect(capturedParams).toEqual(["Rotated", 80, KEY_ID, CHANNEL_ID]);
    await apps.close();
  });
});
