import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fastUuidV7, NIL_UUID } from "@gateway/db";
import {
  type ConsoleGatewayHarness,
  expectJson,
  startConsoleGatewayHarness,
} from "./v6-console-test-harness.ts";

let h!: ConsoleGatewayHarness;

beforeAll(async () => {
  h = await startConsoleGatewayHarness({
    prefix: join(tmpdir(), "v6-um-"),
    pgUser: "um_thresholds_user",
    dbName: "stg_um_thresholds",
    redisPrefix: "v6umt:",
  });
});

afterAll(async () => {
  await h?.stop();
});

describe("Usage Monitor spend_spike_min_atoms threshold & include_internal filtering", () => {
  test("PATCH /admin/v1/settings persists usage_monitor_spend_spike_min_atoms, replay override works, and GET /admin/v1/usage-monitor/findings filters is_internal by default", async () => {
    const invalidRes = await h.adminReq("PATCH", "/admin/v1/settings", {
      usage_monitor_spend_spike_min_atoms: "0",
    });
    expect(invalidRes.status).toBe(400);

    const modelRes = await expectJson<{ model: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/models", {
        public_id: "um-threshold-model",
        display_name: "UM Threshold Model",
        provider_family: "openai",
        capabilities: ["chat"],
      }),
      201,
    );
    const modelId = modelRes.model.id;

    const regRes = await expectJson<{
      organization: { id: string };
    }>(
      await h.clientReq("POST", "/api/v1/auth/register", undefined, {
        email: "um-customer@example.com",
        password: "Password123!",
        name: "UM Customer",
      }),
      201,
    );
    const externalOrgId = regRes.organization.id;

    const [internalOrg] = await h.db<{ id: string }[]>`
      SELECT id
      FROM public.organizations
      WHERE is_internal = true
      ORDER BY created_at ASC
      LIMIT 1
    `;
    expect(internalOrg).toBeDefined();
    const internalOrgId = internalOrg!.id;

    const win1StartMs = Math.floor(Date.now() / 60_000) * 60_000 - 180_000;
    const win2StartMs = win1StartMs - 60_000;
    const todayDay = new Date(win1StartMs).toISOString().slice(0, 10);
    const yesterdayDay = new Date(win1StartMs - 86_400_000).toISOString().slice(0, 10);

    await h.db`
      INSERT INTO public.usage_charges (
        id, request_id, created_at, organization_id, api_key_id,
        model_id, operation, status, customer_currency,
        customer_cost_atoms, cash_deducted_atoms
      )
      VALUES
        (
          ${fastUuidV7()}::uuid,
          ${fastUuidV7()}::uuid,
          ${new Date(win1StartMs + 10_000).toISOString()}::timestamptz,
          ${externalOrgId}::uuid,
          NULL,
          ${modelId}::uuid,
          'chat',
          'SETTLED',
          'USD',
          10000000,
          10000000
        ),
        (
          ${fastUuidV7()}::uuid,
          ${fastUuidV7()}::uuid,
          ${new Date(win2StartMs + 10_000).toISOString()}::timestamptz,
          ${externalOrgId}::uuid,
          NULL,
          ${modelId}::uuid,
          'chat',
          'SETTLED',
          'USD',
          10000000,
          10000000
        ),
        (
          ${fastUuidV7()}::uuid,
          ${fastUuidV7()}::uuid,
          ${new Date(win1StartMs + 15_000).toISOString()}::timestamptz,
          ${internalOrgId}::uuid,
          NULL,
          ${modelId}::uuid,
          'chat',
          'SETTLED',
          'USD',
          10000000,
          10000000
        )
    `;

    await h.db`
      INSERT INTO public.usage_daily_rollups (
        day, organization_id, api_key_id, model_id, channel_id,
        customer_currency, request_count, customer_cost_atoms
      )
      VALUES
        (${todayDay}::date, ${externalOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 20, 154000000),
        (${yesterdayDay}::date, ${externalOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 20, 154000000),
        (${todayDay}::date, ${internalOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 20, 154000000),
        (${yesterdayDay}::date, ${internalOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'USD', 20, 154000000)
    `;

    const patchHigh = await expectJson<{
      settings: Record<string, unknown>;
    }>(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        usage_monitor_spend_spike_min_atoms: "50000000",
      }),
      200,
    );
    expect(patchHigh.settings.usage_monitor_spend_spike_min_atoms).toBe("50000000");

    const getHigh = await expectJson<{
      settings: Record<string, unknown>;
    }>(await h.adminReq("GET", "/admin/v1/settings"), 200);
    expect(getHigh.settings.usage_monitor_spend_spike_min_atoms).toBe("50000000");

    const suppressedReplay = await expectJson<{
      summary: { findings_created: number; spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: win1StartMs + 5_000,
      }),
      200,
    );
    expect(suppressedReplay.summary.spend_spike_findings).toBe(0);
    expect(suppressedReplay.summary.findings_created).toBe(0);

    await expectJson(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        usage_monitor_spend_spike_min_atoms: "5000000",
      }),
      200,
    );

    const triggeredReplay = await expectJson<{
      summary: { findings_created: number; spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: win1StartMs + 5_000,
      }),
      200,
    );
    expect(triggeredReplay.summary.spend_spike_findings).toBe(2);

    const overrideSuppressed = await expectJson<{
      summary: { spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: win2StartMs + 5_000,
        spend_spike_min_atoms: "20000000",
      }),
      200,
    );
    expect(overrideSuppressed.summary.spend_spike_findings).toBe(0);

    const overrideTriggered = await expectJson<{
      summary: { spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: win2StartMs + 5_000,
        spend_spike_min_atoms: "8000000",
      }),
      200,
    );
    expect(overrideTriggered.summary.spend_spike_findings).toBe(1);

    const defaultFindings = await expectJson<{
      items: {
        organization_id: string;
        organization_is_internal?: boolean;
        rule_code: string;
        metrics: Record<string, unknown>;
      }[];
      total: number;
    }>(await h.adminReq("GET", "/admin/v1/usage-monitor/findings?rule_code=SPEND_SPIKE"), 200);
    expect(defaultFindings.total).toBe(2);
    expect(defaultFindings.items).toHaveLength(2);
    expect(defaultFindings.items.every((item) => item.organization_id === externalOrgId)).toBe(
      true,
    );
    expect(defaultFindings.items.every((item) => item.organization_is_internal === false)).toBe(
      true,
    );
    expect(
      defaultFindings.items.map((item) => item.metrics.min_spend_threshold_atoms).sort(),
    ).toEqual(["5000000", "8000000"]);

    const allFindings = await expectJson<{
      items: {
        organization_id: string;
        organization_is_internal?: boolean;
        rule_code: string;
      }[];
      total: number;
    }>(
      await h.adminReq(
        "GET",
        "/admin/v1/usage-monitor/findings?rule_code=SPEND_SPIKE&include_internal=true",
      ),
      200,
    );
    expect(allFindings.total).toBe(3);
    expect(allFindings.items).toHaveLength(3);
    const internalFinding = allFindings.items.find(
      (item) => item.organization_id === internalOrgId,
    );
    expect(internalFinding).toBeDefined();
    expect(internalFinding!.organization_is_internal).toBe(true);
  });

  test("regression P0-4: SPEND_SPIKE converts usage_monitor_spend_spike_min_atoms via active FX into each org settlement currency", async () => {
    const modelRes = await expectJson<{ model: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/models", {
        public_id: "um-fx-cny-model",
        display_name: "UM FX CNY Model",
        provider_family: "openai",
        capabilities: ["chat"],
      }),
      201,
    );
    const modelId = modelRes.model.id;

    const cnyOrgRes = await expectJson<{ organization: { id: string } }>(
      await h.adminReq("POST", "/admin/v1/orgs", {
        name: "UM CNY Customer",
        settlement_currency: "CNY",
        owner_email: "um-cny-fx@example.com",
        owner_password: "Password123!",
        owner_name: "UM CNY Owner",
      }),
      201,
    );
    const cnyOrgId = cnyOrgRes.organization.id;

    await expectJson(
      await h.adminReq("POST", "/admin/v1/fx-rates", {
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "725",
        rate_denominator: "100",
        effective_from: new Date(Date.now() - 3_600_000).toISOString(),
      }),
      201,
    );

    const winBelowMs = Math.floor(Date.now() / 60_000) * 60_000 - 360_000;
    const winAboveMs = winBelowMs - 60_000;
    const todayDay = new Date(winBelowMs).toISOString().slice(0, 10);
    const yesterdayDay = new Date(winBelowMs - 86_400_000).toISOString().slice(0, 10);

    await h.db`
      INSERT INTO public.usage_charges (
        id, request_id, created_at, organization_id, api_key_id,
        model_id, operation, status, customer_currency,
        customer_cost_atoms, cash_deducted_atoms
      )
      VALUES
        (
          ${fastUuidV7()}::uuid,
          ${fastUuidV7()}::uuid,
          ${new Date(winBelowMs + 10_000).toISOString()}::timestamptz,
          ${cnyOrgId}::uuid,
          NULL,
          ${modelId}::uuid,
          'chat',
          'SETTLED',
          'CNY',
          50000000,
          50000000
        ),
        (
          ${fastUuidV7()}::uuid,
          ${fastUuidV7()}::uuid,
          ${new Date(winAboveMs + 10_000).toISOString()}::timestamptz,
          ${cnyOrgId}::uuid,
          NULL,
          ${modelId}::uuid,
          'chat',
          'SETTLED',
          'CNY',
          80000000,
          80000000
        )
    `;

    await h.db`
      INSERT INTO public.usage_daily_rollups (
        day, organization_id, api_key_id, model_id, channel_id,
        customer_currency, request_count, customer_cost_atoms
      )
      VALUES
        (${todayDay}::date, ${cnyOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'CNY', 20, 150000000),
        (${yesterdayDay}::date, ${cnyOrgId}::uuid, ${NIL_UUID}::uuid, ${modelId}::uuid, ${NIL_UUID}::uuid, 'CNY', 20, 150000000)
    `;

    const belowRes = await expectJson<{
      summary: { spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: winBelowMs + 5_000,
        spend_spike_min_atoms: "10000000",
      }),
      200,
    );
    expect(belowRes.summary.spend_spike_findings).toBe(0);

    const aboveRes = await expectJson<{
      summary: { spend_spike_findings: number };
    }>(
      await h.adminReq("POST", "/admin/v1/usage-monitor/replay", {
        now_ms: winAboveMs + 5_000,
        spend_spike_min_atoms: "10000000",
      }),
      200,
    );
    expect(aboveRes.summary.spend_spike_findings).toBe(1);

    const cnyFindings = await expectJson<{
      items: {
        organization_id: string;
        metrics: Record<string, unknown>;
      }[];
    }>(
      await h.adminReq(
        "GET",
        `/admin/v1/usage-monitor/findings?rule_code=SPEND_SPIKE&organization_id=${cnyOrgId}`,
      ),
      200,
    );
    expect(cnyFindings.items).toHaveLength(1);
    expect(cnyFindings.items[0]!.metrics.currency).toBe("CNY");
    expect(cnyFindings.items[0]!.metrics.min_spend_threshold_currency).toBe("USD");
    expect(cnyFindings.items[0]!.metrics.min_spend_threshold_atoms).toBe("10000000");
    expect(cnyFindings.items[0]!.metrics.effective_min_spend_threshold_atoms).toBe("72500000");
    expect(cnyFindings.items[0]!.metrics.threshold_fx_applied).toBe(true);
  });
});
