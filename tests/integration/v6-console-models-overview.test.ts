import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { auditBillingConservation, drainUsageDailyRollups } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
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
    prefix: "/tmp/stg-v6-cmo-",
    pgUser: "stg_cmo_pg",
    dbName: "stg_cmo_test",
    redisPrefix: "stg_cmo",
  });
});

afterAll(async () => {
  await h?.stop();
});

describe("T6.3a Console API: Multimodal /api/v1/models, Sync & Multi-Currency Overview", () => {
  test("GET /api/v1/models multimodal pricing, sync/apply, multi-currency settings & overview", async () => {
    await expectJson(
      await h.adminReq("POST", "/admin/v1/currencies", {
        code: "EUR",
        name: "Euro",
        symbol: "€",
        decimals: 9,
        minor_digits: 2,
        kind: "FIAT",
      }),
      201,
    );

    const mmModel = await expectJson<{ model: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/models", {
        public_id: "omni-media-v6",
        display_name: "Omni Media V6",
        provider_family: "openai",
        capabilities: ["chat", "images", "videos"],
      }),
      201,
    );
    const mmModelId = mmModel.model.id;

    await expectJson(
      await h.adminReq("POST", "/admin/v1/routes", {
        model_id: mmModelId,
        channel_id: h.channelId,
        upstream_model_id: "omni-media-v6",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: mmModelId,
        operation: "images",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        ceilings: { images: "10" },
        pricing_spec: {
          matrix: [
            {
              match: { size: "1024x1024", quality: "high" },
              rates: { images: rat("167000000") },
            },
          ],
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: mmModelId,
        operation: "videos",
        side: "CUSTOMER",
        currency: "CNY",
        rates: {},
        ceilings: { video_seconds: "60" },
        pricing_spec: {
          matrix: [
            {
              match: { resolution: "1080p", has_audio: true },
              rates: { video_seconds: rat("1500000000") },
              quantizers: { video_seconds: { min_units: "5", step: "1" } },
            },
          ],
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/modifiers", {
        name: "Public Night Discount",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        time_windows: [{ timezone: "UTC", start_minute: 0, end_minute: 1440 }],
        match: { side: "CUSTOMER", model: "omni-media-v6" },
        multiplier_numerator: "4",
        multiplier_denominator: "5",
      }),
      201,
    );

    await expectJson(
      await h.adminReq("POST", "/admin/v1/pricing/modifiers", {
        name: "Private VIP Discount",
        layer: "COMMERCIAL",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        time_windows: [{ timezone: "UTC", start_minute: 0, end_minute: 1440 }],
        match: { side: "CUSTOMER", model: "omni-media-v6", organization_id: fastUuidV7() },
        multiplier_numerator: "1",
        multiplier_denominator: "2",
      }),
      201,
    );

    const syncPreview = await expectJson<{
      summary: { added: number; updated: number; unchanged: number; skipped: number };
      items: { public_id: string; status: string }[];
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/sync/preview", {
        source: "openrouter",
        catalog_url: `${h.upstreamOrigin}/openrouter-catalog`,
        markup_bps: 10000,
        model_ids: ["omni-media-v6"],
      }),
      200,
    );
    expect(syncPreview.items.find((item) => item.public_id === "omni-media-v6")?.status).toBe(
      "added",
    );

    const syncApply = await expectJson<{
      applied_count: number;
      price_versions: { side: string; currency: string }[];
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/sync/apply", {
        source: "openrouter",
        markup_bps: 10000,
        entries: [
          {
            model_id: mmModelId,
            supplier_rates_usd: { input: "0.4", cache_read: "0", output: "0.4" },
            customer_rates_usd: { input: "0.8", cache_read: "0", output: "0.8" },
          },
        ],
      }),
      200,
    );
    expect(syncApply.applied_count).toBe(1);
    expect(syncApply.price_versions).toHaveLength(2);

    const syncPreviewAfter = await expectJson<{
      items: { public_id: string; status: string }[];
    }>(
      await h.adminReq("POST", "/admin/v1/pricing/sync/preview", {
        source: "openrouter",
        catalog_url: `${h.upstreamOrigin}/openrouter-catalog`,
        markup_bps: 10000,
        model_ids: ["omni-media-v6"],
      }),
      200,
    );
    expect(syncPreviewAfter.items.find((item) => item.public_id === "omni-media-v6")?.status).toBe(
      "unchanged",
    );

    const modelsBody = await expectJson<{
      display_currency: string;
      currencies: { code: string }[];
      items: {
        public_id: string;
        pricing: {
          display_currency: string;
          customer_rates: { currency: string; video_second?: string } | null;
          rate_cards: { operation: string; currency: string }[];
          time_window_modifiers: { name: string; active_now: boolean }[];
        } | null;
      }[];
    }>(await h.clientReq("GET", "/api/v1/models?currency=CNY"), 200);
    expect(modelsBody.display_currency).toBe("CNY");
    expect(modelsBody.currencies.map((c) => c.code)).toContain("EUR");
    const omni = modelsBody.items.find((item) => item.public_id === "omni-media-v6")!;
    expect(omni.pricing).not.toBeNull();
    expect(omni.pricing!.rate_cards).toHaveLength(3);
    expect(omni.pricing!.time_window_modifiers.map((m) => m.name)).toEqual([
      "Public Night Discount",
    ]);
    expect(omni.pricing!.time_window_modifiers[0]?.active_now).toBe(true);
    expect(omni.pricing!.customer_rates?.currency).toBe("CNY");
    expect(omni.pricing!.customer_rates?.video_second).toBe("1.5");

    const regUsd = await h.clientReq("POST", "/api/v1/auth/register", undefined, {
      email: "overview-usd@example.com",
      password: "OverviewPassword123!",
      name: "Overview USD",
      settlement_currency: "USD",
    });
    expect(regUsd.status).toBe(201);
    const usdCookie = extractCookie(regUsd, "stg_client_session");
    const usdOrgId = ((await regUsd.json()) as { organization: { id: string } }).organization.id;
    await expectJson(
      await h.adminReq("POST", `/admin/v1/orgs/${usdOrgId}/wallet/grant`, {
        amount_atoms: "50000000000",
        reason: "overview grant",
        idempotency_key: `ov-grant-${usdOrgId}`,
      }),
      200,
    );
    const keyCreated = await expectJson<{ secret_key: string }>(
      await h.clientReq("POST", `/api/v1/orgs/${usdOrgId}/api-keys`, usdCookie, { name: "ov-key" }),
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
        model: "omni-media-v6",
        messages: [{ role: "user", content: "overview charge" }],
      }),
    });
    expect(gwRes.status).toBe(200);
    await gwRes.arrayBuffer();
    const reqId = gwRes.headers.get("x-request-id")!;
    await waitFor(async () => {
      const [row] = await h.db<{ id: string }[]>`
        SELECT id FROM public.usage_charges WHERE request_id = ${reqId}::uuid
      `;
      return row ?? null;
    }, 5_000);

    await expectJson(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        default_settlement_currency: "CNY",
        reporting_base_currency: "CNY",
        signup_bonus_cny_atoms: "1000000000",
      }),
      200,
    );

    const cnyRegRes = await h.clientReq("POST", "/api/v1/auth/register", undefined, {
      email: "cny-default@example.com",
      password: "CnyPassword123!",
      name: "CNY Default",
    });
    expect(cnyRegRes.status).toBe(201);
    const cnyCookie = extractCookie(cnyRegRes, "stg_client_session");
    const cnyOrg = (
      (await cnyRegRes.json()) as { organization: { id: string; settlement_currency: string } }
    ).organization;
    expect(cnyOrg.settlement_currency).toBe("CNY");
    const cnyWallet = await expectJson<{ currency: string; grant_remaining_atoms: string }>(
      await h.clientReq("GET", `/api/v1/orgs/${cnyOrg.id}/wallet`, cnyCookie),
      200,
    );
    expect(cnyWallet.currency).toBe("CNY");
    expect(cnyWallet.grant_remaining_atoms).toBe("1000000000");

    await h.gateway.deps.settlementBatcher.drain();
    await drainUsageDailyRollups(h.db, 100);

    const overview = await expectJson<{
      reporting_base_currency: string;
      revenue_by_currency: Record<string, { net_revenue_atoms: string }>;
      reporting_summary: {
        currency: string;
        net_customer_revenue_atoms: string;
        supplier_cost_atoms: string;
        gross_margin_atoms: string;
      };
      usd_summary: {
        net_customer_revenue_usd_atoms: string;
        supplier_cost_usd_atoms: string;
        gross_margin_usd_atoms: string;
      };
    }>(await h.adminReq("GET", "/admin/v1/dashboard/overview"), 200);
    expect(overview.reporting_base_currency).toBe("CNY");
    expect(Object.keys(overview.revenue_by_currency).sort()).toEqual([
      "CNY",
      "EUR",
      "POINTS",
      "USD",
    ]);
    expect(overview.revenue_by_currency.USD?.net_revenue_atoms).toBe("80000000");
    expect(overview.usd_summary.net_customer_revenue_usd_atoms).toBe("80000000");
    expect(overview.usd_summary.supplier_cost_usd_atoms).toBe("50000000");
    expect(overview.usd_summary.gross_margin_usd_atoms).toBe("30000000");
    expect(overview.reporting_summary.currency).toBe("CNY");
    expect(overview.reporting_summary.net_customer_revenue_atoms).toBe("580000000");

    const audit = await auditBillingConservation(h.db, h.quotaGuard);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
  });
});
