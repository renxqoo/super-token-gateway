import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { auditBillingConservation } from "@gateway/billing";
import {
  expectJson,
  extractCookie,
  rat,
  startConsoleGatewayHarness,
  type ConsoleGatewayHarness,
} from "./v6-console-test-harness.ts";
import { waitFor } from "./v6-test-infra.ts";

let h!: ConsoleGatewayHarness;

beforeAll(async () => {
  h = await startConsoleGatewayHarness({
    prefix: "/tmp/stg-v6-cp-",
    pgUser: "stg_cp_pg",
    dbName: "stg_cp_test",
    redisPrefix: "stg_cp",
  });
});

afterAll(async () => {
  await h?.stop();
});

describe("T6.3a Console API: Currencies, FX, Zero-Tx Switch, Pricing CRUD & Simulator", () => {
  test("V1-7, V1-8, V1-9: currencies CRUD, FX CRUD/cancel, zero-tx switch, and 10/10 409 currency_locked", async () => {
    const pubCur = await expectJson<{ items: { code: string }[] }>(
      await h.clientReq("GET", "/api/v1/currencies"),
      200,
    );
    expect(pubCur.items.map((c) => c.code)).toEqual(["CNY", "POINTS", "USD"]);

    const delCny = await expectJson<{ error: { code: string } }>(
      await h.adminReq("DELETE", "/admin/v1/currencies/CNY"),
      409,
    );
    expect(delCny.error.code).toBe("currency_in_use");

    const badDecPatch = await expectJson<{ error: { code: string } }>(
      await h.adminReq("PATCH", "/admin/v1/currencies/CNY", { decimals: 6 }),
      409,
    );
    expect(badDecPatch.error.code).toBe("currency_in_use");

    await expectJson(
      await h.adminReq("POST", "/admin/v1/currencies", {
        code: "EUR",
        name: "Euro",
        symbol: "€",
        decimals: 9,
        minor_digits: 2,
        kind: "FIAT",
        settlement_enabled: true,
        fiat_payment_enabled: true,
      }),
      201,
    );

    const dupEur = await expectJson<{ error: { code: string } }>(
      await h.adminReq("POST", "/admin/v1/currencies", {
        code: "EUR",
        name: "Euro Dup",
        symbol: "€",
        decimals: 9,
        minor_digits: 2,
        kind: "FIAT",
      }),
      409,
    );
    expect(dupEur.error.code).toBe("currency_exists");

    await expectJson(
      await h.adminReq("POST", "/admin/v1/currencies", {
        code: "GBP",
        name: "British Pound",
        symbol: "£",
        decimals: 9,
        minor_digits: 2,
        kind: "FIAT",
      }),
      201,
    );

    const patchedGbp = await expectJson<{ currency: { decimals: number } }>(
      await h.adminReq("PATCH", "/admin/v1/currencies/GBP", {
        decimals: 8,
        name: "Pound Sterling",
      }),
      200,
    );
    expect(patchedGbp.currency.decimals).toBe(8);

    const delGbp = await expectJson<{ deleted: boolean }>(
      await h.adminReq("DELETE", "/admin/v1/currencies/GBP"),
      200,
    );
    expect(delGbp.deleted).toBe(true);

    await expectJson(
      await h.adminReq("POST", "/admin/v1/fx-rates", {
        base_currency: "CNY",
        quote_currency: "EUR",
        rate_numerator: "128",
        rate_denominator: "1000",
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    const fxPts = await expectJson<{ fx_rate: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/fx-rates", {
        base_currency: "USD",
        quote_currency: "POINTS",
        rate_numerator: "2000",
        rate_denominator: "1",
        effective_from: "2026-02-01T00:00:00Z",
      }),
      201,
    );
    const fxPtsId = fxPts.fx_rate.id;

    const settingsAfterFx = await expectJson<{ settings: { points_per_usd: number } }>(
      await h.adminReq("GET", "/admin/v1/settings"),
      200,
    );
    expect(settingsAfterFx.settings.points_per_usd).toBe(2000);

    await expectJson(
      await h.adminReq("POST", `/admin/v1/fx-rates/${fxPtsId}/cancel`, {
        reason: "rollback test rate",
      }),
      200,
    );
    await expectJson(await h.adminReq("POST", `/admin/v1/fx-rates/${fxPtsId}/cancel`), 409);

    const activeFx = await expectJson<{ items: { id: string }[] }>(
      await h.adminReq(
        "GET",
        "/admin/v1/fx-rates?base_currency=USD&quote_currency=POINTS&include_cancelled=false",
      ),
      200,
    );
    expect(activeFx.items.some((r) => r.id === fxPtsId)).toBe(false);

    const allFx = await expectJson<{ items: { id: string; cancelled_at: string | null }[] }>(
      await h.adminReq(
        "GET",
        "/admin/v1/fx-rates?base_currency=USD&quote_currency=POINTS&include_cancelled=true",
      ),
      200,
    );
    expect(allFx.items.find((r) => r.id === fxPtsId)?.cancelled_at).toBeTruthy();

    await expectJson(
      await h.adminReq("PATCH", "/admin/v1/settings", { points_per_usd: 1000 }),
      200,
    );

    const regRes = await h.clientReq("POST", "/api/v1/auth/register", undefined, {
      email: "switcher@example.com",
      password: "SwitcherPassword123!",
      name: "Switcher",
      settlement_currency: "USD",
    });
    expect(regRes.status).toBe(201);
    const devCookie = extractCookie(regRes, "stg_client_session");
    const orgId = ((await regRes.json()) as { organization: { id: string } }).organization.id;

    const toEur = await expectJson<{ organization: { settlement_currency: string } }>(
      await h.clientReq("PATCH", `/api/v1/orgs/${orgId}`, devCookie, {
        settlement_currency: "EUR",
      }),
      200,
    );
    expect(toEur.organization.settlement_currency).toBe("EUR");

    await expectJson(
      await h.adminReq("PATCH", `/admin/v1/orgs/${orgId}`, { settlement_currency: "CNY" }),
      200,
    );
    const [walletRow] = await h.db<{ currency: string }[]>`
      SELECT currency FROM public.wallets WHERE organization_id = ${orgId}::uuid
    `;
    expect(walletRow?.currency).toBe("CNY");

    await expectJson(
      await h.adminReq("POST", `/admin/v1/orgs/${orgId}/wallet/grant`, {
        amount_atoms: "1",
        reason: "lock org currency",
        idempotency_key: `lock-org-${orgId}`,
      }),
      200,
    );

    let locked409Count = 0;
    for (let i = 0; i < 5; i++) {
      const cLocked = await expectJson<{ error: { code: string } }>(
        await h.clientReq("PATCH", `/api/v1/orgs/${orgId}`, devCookie, {
          settlement_currency: "USD",
        }),
        409,
      );
      expect(cLocked.error.code).toBe("currency_locked");
      locked409Count += 1;

      const aLocked = await expectJson<{ error: { code: string } }>(
        await h.adminReq("PATCH", `/admin/v1/orgs/${orgId}`, { settlement_currency: "POINTS" }),
        409,
      );
      expect(aLocked.error.code).toBe("currency_locked");
      locked409Count += 1;
    }
    expect(locked409Count).toBe(10);
  });

  test("V2-7, V3 & CRUD: pricing versions, 422 negative-margin guardrail, simulator 0-drift vs gateway, modifiers & overrides", async () => {
    const modelCreated = await expectJson<{ model: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/models", {
        public_id: "deepseek-v27",
        display_name: "DeepSeek V27",
        provider_family: "deepseek",
        capabilities: ["chat"],
        context_window: 1_000_000,
        max_output_tokens: 65_536,
      }),
      201,
    );
    const modelId = modelCreated.model.id;

    await expectJson(
      await h.adminReq("POST", "/admin/v1/routes", {
        model_id: modelId,
        channel_id: h.channelId,
        upstream_model_id: "deepseek-v27",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "SUPPLIER",
        currency: "CNY",
        rates: {
          input_tokens: rat("2000"),
          cached_input_tokens: rat("40"),
          output_tokens: rat("8000"),
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: rat("800"),
          cached_input_tokens: rat("0"),
          output_tokens: rat("800"),
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    const simUsage = {
      input_tokens: "100000",
      cached_input_tokens: "50000",
      output_tokens: "25000",
    };
    const sim = await expectJson<{
      customer: { total_atoms: string };
      supplier: { total_atoms: string; currency: string };
      margin: {
        normalized_supplier_atoms: string;
        supplier_usd_atoms: string;
        gross_margin_atoms: string;
        is_negative_margin: boolean;
      };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "USD",
        rated_at: "2026-06-15T12:00:00Z",
        usage: simUsage,
      }),
      200,
    );
    expect(sim.customer.total_atoms).toBe("100000000");
    expect(sim.supplier.currency).toBe("CNY");
    expect(sim.supplier.total_atoms).toBe("402000000");
    expect(sim.margin.normalized_supplier_atoms).toBe("55448276");
    expect(sim.margin.supplier_usd_atoms).toBe("55448276");
    expect(sim.margin.gross_margin_atoms).toBe("44551724");
    expect(sim.margin.is_negative_margin).toBe(false);

    const regUsd = await h.clientReq("POST", "/api/v1/auth/register", undefined, {
      email: "v27-usd@example.com",
      password: "V27Password123!",
      name: "V27 USD",
      settlement_currency: "USD",
    });
    expect(regUsd.status).toBe(201);
    const usdCookie = extractCookie(regUsd, "stg_client_session");
    const usdOrgId = ((await regUsd.json()) as { organization: { id: string } }).organization.id;

    await expectJson(
      await h.adminReq("POST", `/admin/v1/orgs/${usdOrgId}/wallet/grant`, {
        amount_atoms: "50000000000",
        reason: "v27 test credit",
        idempotency_key: `v27-grant-${usdOrgId}`,
      }),
      200,
    );
    const keyCreated = await expectJson<{ secret_key: string }>(
      await h.clientReq("POST", `/api/v1/orgs/${usdOrgId}/api-keys`, usdCookie, {
        name: "v27-key",
      }),
      201,
    );

    await h.gateway.deps.snapshotStore.reload();
    const gwRes = await fetch(`${h.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${keyCreated.secret_key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "deepseek-v27",
        messages: [{ role: "user", content: "v2-7 parity check" }],
      }),
    });
    expect(gwRes.status).toBe(200);
    await gwRes.arrayBuffer();
    const requestId = gwRes.headers.get("x-request-id")!;
    const charge = await waitFor(async () => {
      const [row] = await h.db<
        {
          customer_cost_atoms: string;
          supplier_cost_atoms: string;
          supplier_cost_usd_atoms: string;
        }[]
      >`
        SELECT customer_cost_atoms::text, supplier_cost_atoms::text, supplier_cost_usd_atoms::text
        FROM public.usage_charges
        WHERE request_id = ${requestId}::uuid
      `;
      return row ?? null;
    }, 5_000);
    expect(charge.customer_cost_atoms).toBe(sim.customer.total_atoms);
    expect(charge.supplier_cost_atoms).toBe(sim.supplier.total_atoms);
    expect(charge.supplier_cost_usd_atoms).toBe(sim.margin.supplier_usd_atoms);

    const blockedBody = await expectJson<{
      error: {
        code: string;
        details: {
          is_negative_margin: boolean;
          supplier_usd_atoms: string;
          gross_margin_atoms: string;
        };
      };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: rat("200"),
          cached_input_tokens: rat("0"),
          output_tokens: rat("800"),
        },
        effective_from: "2026-01-02T00:00:00Z",
      }),
      422,
    );
    expect(blockedBody.error.code).toBe("negative_margin_detected");
    expect(blockedBody.error.details.is_negative_margin).toBe(true);
    expect(blockedBody.error.details.supplier_usd_atoms).toBe("55448276");
    expect(blockedBody.error.details.gross_margin_atoms).toBe("-15448276");

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: rat("200"),
          cached_input_tokens: rat("0"),
          output_tokens: rat("800"),
        },
        effective_from: "2026-01-02T00:00:00Z",
        allow_negative_margin: true,
      }),
      201,
    );

    const simInverted = await expectJson<{
      customer: { total_atoms: string };
      margin: {
        supplier_usd_atoms: string;
        gross_margin_atoms: string;
        is_negative_margin: boolean;
      };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "USD",
        rated_at: "2026-06-15T12:00:00Z",
        usage: simUsage,
      }),
      200,
    );
    expect(simInverted.customer.total_atoms).toBe("40000000");
    expect(simInverted.margin.supplier_usd_atoms).toBe("55448276");
    expect(simInverted.margin.gross_margin_atoms).toBe("-15448276");
    expect(simInverted.margin.is_negative_margin).toBe(true);

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "CNY",
        rates: {
          input_tokens: rat("2000"),
          cached_input_tokens: rat("40"),
          output_tokens: rat("8000"),
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    const modCreated = await expectJson<{ modifier: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/modifiers", {
        name: "DeepSeek Off-Peak 50%",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        priority: 10,
        time_windows: [{ timezone: "Asia/Shanghai", start_minute: 30, end_minute: 510 }],
        match: { side: "CUSTOMER", model: "deepseek-v27" },
        multiplier_numerator: "1",
        multiplier_denominator: "2",
      }),
      201,
    );
    const modId = modCreated.modifier.id;

    const peakSim = await expectJson<{
      customer: { total_atoms: string; applied_modifiers: { name?: string }[] };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "CNY",
        rated_at: "2026-06-15T00:29:59+08:00",
        usage: simUsage,
      }),
      200,
    );
    expect(peakSim.customer.total_atoms).toBe("402000000");
    expect(peakSim.customer.applied_modifiers).toHaveLength(0);

    const offPeakSim = await expectJson<{
      customer: { total_atoms: string; applied_modifiers: { name?: string }[] };
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "CNY",
        rated_at: "2026-06-15T00:30:00+08:00",
        usage: simUsage,
      }),
      200,
    );
    expect(offPeakSim.customer.total_atoms).toBe("201000000");
    expect(offPeakSim.customer.applied_modifiers[0]?.name).toBe("DeepSeek Off-Peak 50%");

    await expectJson(
      await h.adminReq("PATCH", `/admin/v1/pricing/modifiers/${modId}`, {
        multiplier_numerator: "3",
        multiplier_denominator: "4",
      }),
      200,
    );
    const patchedSim = await expectJson<{ customer: { total_atoms: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "CNY",
        rated_at: "2026-06-15T02:00:00+08:00",
        usage: simUsage,
      }),
      200,
    );
    expect(patchedSim.customer.total_atoms).toBe("301500000");

    await expectJson(await h.adminReq("DELETE", `/admin/v1/pricing/modifiers/${modId}`), 200);

    const ovCreated = await expectJson<{ override: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/overrides", {
        organization_id: usdOrgId,
        model_id: modelId,
        operation: "*",
        override_kind: "MULTIPLIER",
        multiplier_numerator: "7",
        multiplier_denominator: "10",
      }),
      201,
    );
    const ovId = ovCreated.override.id;

    const simWithOv = await expectJson<{ customer: { total_atoms: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "deepseek-v27",
        operation: "chat",
        currency: "CNY",
        organization_id: usdOrgId,
        rated_at: "2026-06-15T12:00:00Z",
        usage: simUsage,
      }),
      200,
    );
    expect(simWithOv.customer.total_atoms).toBe("281400000");

    await expectJson(
      await h.adminReq("PATCH", `/admin/v1/pricing/overrides/${ovId}`, { enabled: false }),
      200,
    );

    const overrideCard = await expectJson<{ price_version: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "CNY",
        rates: { input_tokens: rat("1000"), output_tokens: rat("4000") },
        allow_negative_margin: true,
        effective_from: "2026-01-05T00:00:00Z",
      }),
      201,
    );
    const overrideCardId = overrideCard.price_version.id;

    const exactOv = await expectJson<{ override: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/pricing/overrides", {
        organization_id: usdOrgId,
        model_id: modelId,
        operation: "*",
        override_kind: "EXACT_PRICE",
        price_version_id: overrideCardId,
      }),
      201,
    );

    const latestStd = await expectJson<{ items: { id: string }[] }>(
      await h.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${modelId}&side=CUSTOMER&currency=CNY&latest_only=true`,
      ),
      200,
    );
    expect(latestStd.items.some((item) => item.id === overrideCardId)).toBe(false);

    const latestWithOv = await expectJson<{ items: { id: string }[] }>(
      await h.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${modelId}&side=CUSTOMER&currency=CNY&latest_only=true&include_override_cards=true`,
      ),
      200,
    );
    expect(latestWithOv.items.some((item) => item.id === overrideCardId)).toBe(true);

    await expectJson(
      await h.adminReq("DELETE", `/admin/v1/pricing/overrides/${exactOv.override.id}`),
      200,
    );
    await expectJson(await h.adminReq("DELETE", `/admin/v1/pricing/overrides/${ovId}`), 200);

    const audit = await auditBillingConservation(h.db, h.quotaGuard);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
  });
});
