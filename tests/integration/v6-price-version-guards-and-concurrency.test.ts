import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type PriceVersionView } from "@gateway/contracts";
import { expectJson } from "./v6-console-test-harness.ts";
import { createPriceLifecycleFixture } from "./v6-price-version-lifecycle-fixture.ts";

let f: Awaited<ReturnType<typeof createPriceLifecycleFixture>>;

beforeAll(async () => {
  f = await createPriceLifecycleFixture();
}, 45_000);

afterAll(async () => {
  await f?.stop();
}, 30_000);

describe("V15 Price Version Guards, Clock Boundaries & Concurrency (V15-6 ~ V15-9)", () => {
  test("V15-6: active modifier/override references block cancel/retire (409), disabling allows retire, and binding inactive card fails (409)", async () => {
    const ruleModelId = await f.createModel("v15-rules");
    const ruleOrg = await f.createOrgAndKey("USD", 1_000_000n);

    const pvMod = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: ruleModelId,
          operation: "chat",
          side: "CUSTOMER",
          currency: "USD",
          is_dedicated: true,
          rates: {
            input_tokens: { numerator: "900", denominator: "1" },
            output_tokens: { numerator: "3600", denominator: "1" },
          },
        }),
        201,
      )
    ).price_version;
    const pvOv = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: ruleModelId,
          operation: "chat",
          side: "CUSTOMER",
          currency: "USD",
          is_dedicated: true,
          rates: {
            input_tokens: { numerator: "800", denominator: "1" },
            output_tokens: { numerator: "3200", denominator: "1" },
          },
        }),
        201,
      )
    ).price_version;
    const pvSchedMod = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: ruleModelId,
          operation: "chat",
          side: "CUSTOMER",
          currency: "USD",
          is_dedicated: true,
          rates: {
            input_tokens: { numerator: "700", denominator: "1" },
            output_tokens: { numerator: "2800", denominator: "1" },
          },
          effective_from: new Date(Date.now() + 86_400_000).toISOString(),
        }),
        201,
      )
    ).price_version;

    const mod = (
      await expectJson<{ modifier: { id: string } }>(
        await f.adminReq("POST", "/admin/v1/pricing/modifiers", {
          name: "v15-mod-card",
          layer: "PRODUCT",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          rate_card_price_version_id: pvMod.id,
          match: { side: "CUSTOMER", model: "v15-rules", operation: "chat" },
        }),
        201,
      )
    ).modifier;

    const schedMod = (
      await expectJson<{ modifier: { id: string } }>(
        await f.adminReq("POST", "/admin/v1/pricing/modifiers", {
          name: "v15-sched-mod-card",
          layer: "PRODUCT",
          kind: "EXACT_RATE_CARD",
          stacking: "EXCLUSIVE",
          rate_card_price_version_id: pvSchedMod.id,
          match: { side: "CUSTOMER", model: "v15-rules", operation: "chat" },
        }),
        201,
      )
    ).modifier;

    const ov = (
      await expectJson<{ override: { id: string } }>(
        await f.adminReq("POST", "/admin/v1/pricing/overrides", {
          organization_id: ruleOrg.orgId,
          model_id: ruleModelId,
          operation: "chat",
          override_kind: "EXACT_PRICE",
          price_version_id: pvOv.id,
        }),
        201,
      )
    ).override;

    const r1 = await f.adminReq("POST", `/admin/v1/pricing/versions/${pvMod.id}/retire`, {});
    expect(r1.status).toBe(409);
    const b1 = (await r1.json()) as {
      error: { code: string; details: { modifier_ids: string[]; override_ids: string[] } };
    };
    expect(b1.error.code).toBe("price_version_referenced_by_active_rule");
    expect(b1.error.details.modifier_ids).toEqual([mod.id]);

    const r2 = await f.adminReq("POST", `/admin/v1/pricing/versions/${pvOv.id}/retire`, {});
    expect(r2.status).toBe(409);
    const b2 = (await r2.json()) as {
      error: { code: string; details: { modifier_ids: string[]; override_ids: string[] } };
    };
    expect(b2.error.code).toBe("price_version_referenced_by_active_rule");
    expect(b2.error.details.override_ids).toEqual([ov.id]);

    const r3 = await f.adminReq("POST", `/admin/v1/pricing/versions/${pvSchedMod.id}/cancel`, {});
    expect(r3.status).toBe(409);
    expect(((await r3.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_referenced_by_active_rule",
    );

    await expectJson(
      await f.adminReq("PATCH", `/admin/v1/pricing/modifiers/${mod.id}`, { enabled: false }),
      200,
    );
    await expectJson(
      await f.adminReq("PATCH", `/admin/v1/pricing/modifiers/${schedMod.id}`, { enabled: false }),
      200,
    );
    await expectJson(
      await f.adminReq("PATCH", `/admin/v1/pricing/overrides/${ov.id}`, { enabled: false }),
      200,
    );

    const retiredModCard = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${pvMod.id}/retire`, {}),
      200,
    );
    expect(retiredModCard.price_version.lifecycle_status).toBe("RETIRED");

    const retiredOvCard = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${pvOv.id}/retire`, {}),
      200,
    );
    expect(retiredOvCard.price_version.lifecycle_status).toBe("RETIRED");

    await expectJson(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${pvSchedMod.id}/cancel`, {}),
      200,
    );

    const bindRetiredMod = await f.adminReq("POST", "/admin/v1/pricing/modifiers", {
      name: "bind-retired",
      layer: "PRODUCT",
      kind: "EXACT_RATE_CARD",
      stacking: "EXCLUSIVE",
      rate_card_price_version_id: pvMod.id,
      match: { side: "CUSTOMER", model: "v15-rules" },
    });
    expect(bindRetiredMod.status).toBe(409);
    expect(((await bindRetiredMod.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_inactive",
    );

    const bindCancelledOv = await f.adminReq("POST", "/admin/v1/pricing/overrides", {
      organization_id: ruleOrg.orgId,
      model_id: ruleModelId,
      operation: "chat",
      override_kind: "EXACT_PRICE",
      price_version_id: pvSchedMod.id,
    });
    expect(bindCancelledOv.status).toBe(409);
    expect(((await bindCancelledOv.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_inactive",
    );
  });

  test("V15-7: cost_plus customer formula card blocks retiring sole SUPPLIER baseline card (409) until customer card is retired", async () => {
    const cpModelId = await f.createModel("v15-costplus");
    const pvSup = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: cpModelId,
          operation: "*",
          side: "SUPPLIER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "100", denominator: "1" },
            output_tokens: { numerator: "400", denominator: "1" },
          },
          effective_from: "2026-01-01T00:00:00.000Z",
        }),
        201,
      )
    ).price_version;
    const pvCust = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: cpModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "CNY",
          pricing_spec: {
            formula: {
              version: 1,
              mode: "cost_plus",
              expr: "supplier_cost * 1.2",
            },
          },
        }),
        201,
      )
    ).price_version;

    const blocked = await f.adminReq("POST", `/admin/v1/pricing/versions/${pvSup.id}/retire`, {});
    expect(blocked.status).toBe(409);
    const blockedBody = (await blocked.json()) as {
      error: { code: string; details: { dependent_customer_version_ids: string[] } };
    };
    expect(blockedBody.error.code).toBe("supplier_price_required_by_cost_plus");
    expect(blockedBody.error.details.dependent_customer_version_ids).toEqual([pvCust.id]);

    const [supCheck] = await f.db<{ effective_to: string | null }[]>`
      SELECT effective_to::text FROM public.price_versions WHERE id = ${pvSup.id}::uuid
    `;
    expect(supCheck?.effective_to).toBeNull();

    const retiredCust = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${pvCust.id}/retire`, {}),
      200,
    );
    expect(retiredCust.price_version.lifecycle_status).toBe("RETIRED");

    const retiredSup = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${pvSup.id}/retire`, {}),
      200,
    );
    expect(retiredSup.price_version.lifecycle_status).toBe("RETIRED");
  });

  test("V15-8: exact millisecond half-open [effective_from, effective_to) boundaries and automatic Gateway timer switch without manual reload()", async () => {
    const clockModelId = await f.createModel("v15-clock");
    const t0Ms = Date.parse("2026-06-01T12:00:00.000Z");
    const t1Ms = t0Ms + 60_000;
    const t2Ms = t1Ms + 60_000;

    const cV1 = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: clockModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1000", denominator: "1" },
            output_tokens: { numerator: "4000", denominator: "1" },
          },
          effective_from: new Date(t0Ms).toISOString(),
        }),
        201,
      )
    ).price_version;
    await f.db`
      UPDATE public.price_versions
      SET effective_to = ${new Date(t1Ms).toISOString()}::timestamptz
      WHERE id = ${cV1.id}::uuid
    `;
    const cV2 = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: clockModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "2000", denominator: "1" },
            output_tokens: { numerator: "8000", denominator: "1" },
          },
          effective_from: new Date(t2Ms).toISOString(),
        }),
        201,
      )
    ).price_version;

    const simAt = (ms: number) =>
      f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v15-clock",
        operation: "chat",
        currency: "USD",
        rated_at: new Date(ms).toISOString(),
        usage: { input_tokens: "1000", output_tokens: "500" },
      });

    expect((await simAt(t0Ms - 1)).status).toBe(404);

    const hitT0 = await expectJson<{ customer: { rate_card_id: string; total_atoms: string } }>(
      await simAt(t0Ms),
      200,
    );
    expect(hitT0.customer.rate_card_id).toBe(cV1.id);
    expect(hitT0.customer.total_atoms).toBe("3000000");

    const hitBeforeT1 = await expectJson<{
      customer: { rate_card_id: string; total_atoms: string };
    }>(await simAt(t1Ms - 1), 200);
    expect(hitBeforeT1.customer.rate_card_id).toBe(cV1.id);
    expect(hitBeforeT1.customer.total_atoms).toBe("3000000");

    expect((await simAt(t1Ms)).status).toBe(404);
    expect((await simAt(t2Ms - 1)).status).toBe(404);

    const hitT2 = await expectJson<{ customer: { rate_card_id: string; total_atoms: string } }>(
      await simAt(t2Ms),
      200,
    );
    expect(hitT2.customer.rate_card_id).toBe(cV2.id);
    expect(hitT2.customer.total_atoms).toBe("6000000");

    const autoModelId = await f.createModel("v15-auto");
    const autoOrg = await f.createOrgAndKey("USD", 30_000_000n);
    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: autoModelId,
        operation: "*",
        side: "SUPPLIER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "100", denominator: "1" },
          output_tokens: { numerator: "400", denominator: "1" },
        },
        effective_from: "2026-01-01T00:00:00.000Z",
      }),
      201,
    );
    const autoV1 = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: autoModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1000", denominator: "1" },
            output_tokens: { numerator: "4000", denominator: "1" },
          },
          effective_from: "2026-01-01T00:00:00.000Z",
        }),
        201,
      )
    ).price_version;
    await f.refreshGateway();

    const preSwitch = await f.callChat(autoOrg.rawKey, "v15-auto");
    expect(preSwitch.status).toBe(200);
    expect((await f.getLatestCharge(autoOrg.orgId, "v15-auto")).customer_cost_atoms).toBe(
      "3000000",
    );

    const autoV2 = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: autoModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "2000", denominator: "1" },
            output_tokens: { numerator: "8000", denominator: "1" },
          },
          effective_from: new Date(Date.now() + 1200).toISOString(),
        }),
        201,
      )
    ).price_version;

    await Bun.sleep(1600);
    const postSwitch = await f.callChat(autoOrg.rawKey, "v15-auto");
    expect(postSwitch.status).toBe(200);
    const postCharge = await f.getLatestCharge(autoOrg.orgId, "v15-auto");
    expect(postCharge.customer_cost_atoms).toBe("6000000");
    expect(postCharge.pricing_snapshot?.rc).toBe(autoV2.id);

    const scheduledRetire = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${autoV2.id}/retire`, {
        effective_to: new Date(Date.now() + 1200).toISOString(),
        reason: "预约自动下线测试",
      }),
      200,
    );
    expect(scheduledRetire.price_version.lifecycle_status).toBe("ACTIVE");

    await Bun.sleep(1600);
    const gwModelsAfterAutoRetire = await fetch(`${f.gatewayOrigin}/v1/models`, {
      headers: { authorization: `Bearer ${autoOrg.rawKey}` },
    });
    expect(gwModelsAfterAutoRetire.status).toBe(200);
    const gwBody = (await gwModelsAfterAutoRetire.json()) as {
      data: { id: string; pricing: unknown }[];
    };
    expect(gwBody.data.find((m) => m.id === "v15-auto")?.pricing).toBeNull();
    expect(autoV1.id).not.toBe(autoV2.id);
    await f.assertConserved();
  });

  test("V15-9: 10-way concurrent cancel, revise, and retire enforce strict FOR UPDATE mutual exclusion", async () => {
    const raceModelId = await f.createModel("v15-race");
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();

    const schedCancelTarget = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: raceModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1000", denominator: "1" },
            output_tokens: { numerator: "4000", denominator: "1" },
          },
          effective_from: futureIso,
        }),
        201,
      )
    ).price_version;

    const cancelResps = await Promise.all(
      Array.from({ length: 10 }, () =>
        f.adminReq("POST", `/admin/v1/pricing/versions/${schedCancelTarget.id}/cancel`, {
          reason: "concurrent cancel",
        }),
      ),
    );
    const cancelStatuses = cancelResps.map((r) => r.status);
    expect(cancelStatuses.filter((s) => s === 200)).toHaveLength(1);
    expect(cancelStatuses.filter((s) => s === 409)).toHaveLength(9);
    expect(cancelStatuses.filter((s) => s >= 500)).toHaveLength(0);
    const cancelConflictCodes = await Promise.all(
      cancelResps
        .filter((r) => r.status === 409)
        .map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
    );
    expect(cancelConflictCodes.every((c) => c === "price_version_already_cancelled")).toBe(true);
    const [cancelAuditCnt] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'pricing.version.cancel' AND target_id = ${schedCancelTarget.id}
    `;
    expect(cancelAuditCnt?.cnt).toBe("1");

    const schedReviseTarget = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: raceModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1100", denominator: "1" },
            output_tokens: { numerator: "4400", denominator: "1" },
          },
          effective_from: futureIso,
        }),
        201,
      )
    ).price_version;

    const [pvCountBeforeRevise] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.price_versions WHERE model_id = ${raceModelId}::uuid
    `;
    const reviseResps = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        f.adminReq("POST", `/admin/v1/pricing/versions/${schedReviseTarget.id}/revise`, {
          rates: {
            input_tokens: { numerator: String(1200 + idx), denominator: "1" },
            output_tokens: { numerator: "4800", denominator: "1" },
          },
          effective_from: new Date(Date.now() + 90_000_000).toISOString(),
        }),
      ),
    );
    const reviseStatuses = reviseResps.map((r) => r.status);
    expect(reviseStatuses.filter((s) => s === 201)).toHaveLength(1);
    expect(reviseStatuses.filter((s) => s === 409)).toHaveLength(9);
    expect(reviseStatuses.filter((s) => s >= 500)).toHaveLength(0);
    const reviseConflictCodes = await Promise.all(
      reviseResps
        .filter((r) => r.status === 409)
        .map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
    );
    expect(reviseConflictCodes.every((c) => c === "price_version_already_cancelled")).toBe(true);
    const [pvCountAfterRevise] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.price_versions WHERE model_id = ${raceModelId}::uuid
    `;
    expect(Number(pvCountAfterRevise?.cnt) - Number(pvCountBeforeRevise?.cnt)).toBe(1);

    const activeRetireTarget = (
      await expectJson<{ price_version: PriceVersionView }>(
        await f.adminReq("POST", "/admin/v1/pricing/versions", {
          model_id: raceModelId,
          operation: "*",
          side: "CUSTOMER",
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1500", denominator: "1" },
            output_tokens: { numerator: "6000", denominator: "1" },
          },
        }),
        201,
      )
    ).price_version;

    const retireResps = await Promise.all(
      Array.from({ length: 10 }, () =>
        f.adminReq("POST", `/admin/v1/pricing/versions/${activeRetireTarget.id}/retire`, {
          reason: "concurrent retire",
        }),
      ),
    );
    const retireStatuses = retireResps.map((r) => r.status);
    expect(retireStatuses.filter((s) => s === 200)).toHaveLength(1);
    expect(retireStatuses.filter((s) => s === 409)).toHaveLength(9);
    expect(retireStatuses.filter((s) => s >= 500)).toHaveLength(0);
    const retireConflictCodes = await Promise.all(
      retireResps
        .filter((r) => r.status === 409)
        .map(async (r) => ((await r.json()) as { error: { code: string } }).error.code),
    );
    expect(retireConflictCodes.every((c) => c === "price_version_already_retired")).toBe(true);
    const [retireAuditCnt] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'pricing.version.retire' AND target_id = ${activeRetireTarget.id}
    `;
    expect(retireAuditCnt?.cnt).toBe("1");
  });
});
