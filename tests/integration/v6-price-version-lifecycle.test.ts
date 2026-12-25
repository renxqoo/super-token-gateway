import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { creditTopup } from "@gateway/billing";
import { type PriceVersionView } from "@gateway/contracts";
import {
  createDbPool,
  fastUuidV7,
  MIGRATION_MANIFEST,
  migrateDatabase,
  verifyMigrationChecksums,
} from "@gateway/db";
import { expectJson } from "./v6-console-test-harness.ts";
import {
  createPriceLifecycleFixture,
  type PriceVersionSnapshot,
} from "./v6-price-version-lifecycle-fixture.ts";

let f: Awaited<ReturnType<typeof createPriceLifecycleFixture>>;
const immutableWatchlist = new Map<string, PriceVersionSnapshot>();

async function recordImmutable(versionId: string): Promise<void> {
  if (!immutableWatchlist.has(versionId)) {
    immutableWatchlist.set(versionId, await f.snapshotImmutableRow(versionId));
  }
}

beforeAll(async () => {
  f = await createPriceLifecycleFixture();
}, 45_000);

afterAll(async () => {
  await f?.stop();
}, 30_000);

describe("V15 Price Version Lifecycle Core (V15-1 ~ V15-5 & V15-10a)", () => {
  let chatModelId = "";
  let usdOrgId = "";
  let usdKey = "";
  let v1Id = "";
  let v2Id = "";
  let v2EffectiveFrom = "";

  test("V15-1: migration 0009 upgrades 0008 losslessly, matches SHA-256 manifest, and enforces effective_to >= effective_from", async () => {
    const adminUrl = f.infra.databaseUrl.replace(/\/stg_v15_test$/, "/postgres");
    const adminDb = createDbPool(adminUrl, "migration");
    const migDbName = "stg_v15_mig_check";
    try {
      await adminDb.unsafe(`CREATE DATABASE ${migDbName}`);
    } finally {
      await adminDb.close({ timeout: 2 });
    }

    const migDb = createDbPool(
      f.infra.databaseUrl.replace(/\/stg_v15_test$/, `/${migDbName}`),
      "migration",
    );
    try {
      const preVer = await migrateDatabase(migDb, 2026122401);
      expect(preVer).toBe(2026122401);

      const legacyModelId = fastUuidV7();
      await migDb`
        INSERT INTO public.models (id, public_id, display_name, provider_family)
        VALUES (${legacyModelId}::uuid, 'legacy-v15', 'Legacy V15', 'openai')
      `;
      const legacyCustId = fastUuidV7();
      const legacySupId = fastUuidV7();
      const legacyCustRates = {
        input_tokens: { numerator: "1000", denominator: "1" },
        output_tokens: { numerator: "4000", denominator: "1" },
      };
      const legacySupRates = {
        input_tokens: { numerator: "100", denominator: "1" },
        output_tokens: { numerator: "400", denominator: "1" },
      };
      const custDigest = "1".repeat(64);
      const supDigest = "2".repeat(64);
      await migDb`
        INSERT INTO public.price_versions (
          id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
          version, effective_from, source, source_digest
        )
        VALUES
          (${legacyCustId}::uuid, ${legacyModelId}::uuid, '*', 'CUSTOMER', 'USD', 'PROVIDER_USAGE', ${migDb.json(legacyCustRates)}, '{}'::jsonb, '{}'::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL', ${custDigest}),
          (${legacySupId}::uuid, ${legacyModelId}::uuid, '*', 'SUPPLIER', 'USD', 'PROVIDER_USAGE', ${migDb.json(legacySupRates)}, '{}'::jsonb, '{}'::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL', ${supDigest})
      `;

      expect(MIGRATION_MANIFEST.migrations.length).toBeGreaterThanOrEqual(9);
      const verified = await verifyMigrationChecksums();
      expect(verified).toHaveLength(MIGRATION_MANIFEST.migrations.length);
      expect(await migrateDatabase(migDb, 2026122402)).toBe(2026122402);
      expect(await migrateDatabase(migDb, 2026122402)).toBe(2026122402);

      const rows = await migDb<
        {
          id: string;
          effective_to: string | null;
          cancelled_at: string | null;
          version: number;
          source_digest: string;
        }[]
      >`
        SELECT id, effective_to::text, cancelled_at::text, version, source_digest
        FROM public.price_versions
        WHERE id IN (${legacyCustId}::uuid, ${legacySupId}::uuid)
        ORDER BY side ASC
      `;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.effective_to).toBeNull();
        expect(row.cancelled_at).toBeNull();
        expect(row.version).toBe(1);
      }
      expect(rows.find((r) => r.id === legacyCustId)?.source_digest).toBe(custDigest);
      expect(rows.find((r) => r.id === legacySupId)?.source_digest).toBe(supDigest);

      let checkCode: string | undefined;
      try {
        await migDb`
          UPDATE public.price_versions
          SET effective_to = effective_from - interval '1 second'
          WHERE id = ${legacyCustId}::uuid
        `;
      } catch (err) {
        const rec = err as { errno?: string; code?: string };
        checkCode = rec.errno ?? rec.code;
      }
      expect(checkCode).toBe("23514");

      await migDb`
        UPDATE public.price_versions
        SET effective_to = effective_from
        WHERE id = ${legacyCustId}::uuid
      `;
      const [equalWindow] = await migDb<{ equal: boolean }[]>`
        SELECT (effective_to = effective_from) AS equal
        FROM public.price_versions
        WHERE id = ${legacyCustId}::uuid
      `;
      expect(equalWindow?.equal).toBe(true);
    } finally {
      await migDb.close({ timeout: 2 });
    }
  });

  test("V15-2: standard price adjustment v1 -> v2 switches live billing precisely (3_000_000 -> 4_500_000 atoms) with full historical replay", async () => {
    chatModelId = await f.createModel("v15-chat");
    const org = await f.createOrgAndKey("USD", 10_000_000n);
    usdOrgId = org.orgId;
    usdKey = org.rawKey;

    const supRes = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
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
    await recordImmutable(supRes.price_version.id);

    const v1Res = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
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
    );
    v1Id = v1Res.price_version.id;
    expect(v1Res.price_version.version).toBe(1);
    expect(v1Res.price_version.lifecycle_status).toBe("ACTIVE");
    await recordImmutable(v1Id);

    await f.refreshGateway();
    const res1 = await f.callChat(usdKey, "v15-chat");
    expect(res1.status).toBe(200);
    const charge1 = await f.getLatestCharge(usdOrgId, "v15-chat");
    expect(charge1.customer_cost_atoms).toBe("3000000");
    expect(charge1.pricing_snapshot?.rc).toBe(v1Id);

    const v2Res = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1500", denominator: "1" },
          output_tokens: { numerator: "6000", denominator: "1" },
        },
      }),
      201,
    );
    v2Id = v2Res.price_version.id;
    v2EffectiveFrom = v2Res.price_version.effective_from;
    expect(v2Res.price_version.version).toBe(2);
    expect(v2Res.price_version.lifecycle_status).toBe("ACTIVE");
    await recordImmutable(v2Id);

    const latestList = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=true`,
      ),
      200,
    );
    expect(latestList.items.map((item) => item.id)).toEqual([v2Id]);

    const fullList = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=false`,
      ),
      200,
    );
    expect(fullList.items.find((item) => item.id === v1Id)?.lifecycle_status).toBe("SUPERSEDED");
    expect(fullList.items.find((item) => item.id === v2Id)?.lifecycle_status).toBe("ACTIVE");

    await f.refreshGateway();
    const res2 = await f.callChat(usdKey, "v15-chat");
    expect(res2.status).toBe(200);
    const charge2 = await f.getLatestCharge(usdOrgId, "v15-chat");
    expect(charge2.customer_cost_atoms).toBe("4500000");
    expect(charge2.pricing_snapshot?.rc).toBe(v2Id);
    expect(await f.getWalletCashAtoms(usdOrgId)).toBe("2500000");

    const replaySim = await expectJson<{
      customer: { rate_card_id: string; total_atoms: string };
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v15-chat",
        operation: "chat",
        currency: "USD",
        rated_at: "2026-06-01T00:00:00.000Z",
        usage: { input_tokens: "1000", output_tokens: "500" },
      }),
      200,
    );
    expect(replaySim.customer.rate_card_id).toBe(v1Id);
    expect(replaySim.customer.total_atoms).toBe("3000000");
  });

  test("V15-3: SCHEDULED price versions isolate live traffic, support atomic revise, cancel, replay blocks, and immutable scope", async () => {
    await creditTopup(f.db, f.quotaGuard, {
      organizationId: usdOrgId,
      cashAtoms: 10_000_000n,
      idempotencyKey: "v15-3-topup",
      referenceId: "v15-3-topup",
    });

    const tFutureMs = Date.now() + 24 * 3_600_000;
    const tFutureIso = new Date(tFutureMs).toISOString();
    const tFuturePlus1h = new Date(tFutureMs + 3_600_000).toISOString();
    const tFuturePlus2h = new Date(tFutureMs + 2 * 3_600_000).toISOString();

    const v3Res = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "15000", denominator: "1" },
          output_tokens: { numerator: "60000", denominator: "1" },
        },
        effective_from: tFutureIso,
      }),
      201,
    );
    const v3Id = v3Res.price_version.id;
    expect(v3Res.price_version.version).toBe(3);
    expect(v3Res.price_version.lifecycle_status).toBe("SCHEDULED");
    await recordImmutable(v3Id);

    const activeOnly = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=true`,
      ),
      200,
    );
    expect(activeOnly.items.map((item) => item.id)).toEqual([v2Id]);

    const activeAndScheduled = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=true&include_scheduled=true`,
      ),
      200,
    );
    expect(
      activeAndScheduled.items.map((item) => ({
        id: item.id,
        status: item.lifecycle_status,
      })),
    ).toEqual([
      { id: v2Id, status: "ACTIVE" },
      { id: v3Id, status: "SCHEDULED" },
    ]);

    await f.refreshGateway();
    const liveRes = await f.callChat(usdKey, "v15-chat");
    expect(liveRes.status).toBe(200);
    expect((await f.getLatestCharge(usdOrgId, "v15-chat")).customer_cost_atoms).toBe("4500000");

    const [countBefore] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.price_versions
    `;
    const negRes = await f.adminReq("POST", `/admin/v1/pricing/versions/${v3Id}/revise`, {
      rates: {
        input_tokens: { numerator: "10", denominator: "1" },
        output_tokens: { numerator: "10", denominator: "1" },
      },
    });
    expect(negRes.status).toBe(422);
    expect(((await negRes.json()) as { error: { code: string } }).error.code).toBe(
      "negative_margin_detected",
    );
    const [v3AfterNeg] = await f.db<{ cancelled_at: string | null }[]>`
      SELECT cancelled_at::text FROM public.price_versions WHERE id = ${v3Id}::uuid
    `;
    expect(v3AfterNeg?.cancelled_at).toBeNull();
    const [countAfterNeg] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt FROM public.price_versions
    `;
    expect(countAfterNeg?.cnt).toBe(countBefore?.cnt);

    const reviseRes = await expectJson<{
      cancelled_version: PriceVersionView;
      price_version: PriceVersionView;
    }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${v3Id}/revise`, {
        rates: {
          input_tokens: { numerator: "2000", denominator: "1" },
          output_tokens: { numerator: "8000", denominator: "1" },
        },
        effective_from: tFuturePlus1h,
        reason: "修正十倍误填单价",
      }),
      201,
    );
    const v4Id = reviseRes.price_version.id;
    expect(reviseRes.cancelled_version.id).toBe(v3Id);
    expect(reviseRes.cancelled_version.lifecycle_status).toBe("CANCELLED");
    expect(reviseRes.cancelled_version.cancelled_at).not.toBeNull();
    expect(reviseRes.price_version.version).toBe(4);
    expect(reviseRes.price_version.lifecycle_status).toBe("SCHEDULED");
    await recordImmutable(v4Id);

    const [reviseAudit] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'pricing.version.revise' AND target_id = ${v4Id}
    `;
    expect(reviseAudit?.cnt).toBe("1");

    const futureSimV4 = await expectJson<{
      customer: { rate_card_id: string; total_atoms: string };
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v15-chat",
        operation: "chat",
        currency: "USD",
        rated_at: tFuturePlus2h,
        usage: { input_tokens: "1000", output_tokens: "500" },
      }),
      200,
    );
    expect(futureSimV4.customer.rate_card_id).toBe(v4Id);
    expect(futureSimV4.customer.total_atoms).toBe("6000000");

    const cancelV4 = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${v4Id}/cancel`, {
        reason: "取消涨价计划",
      }),
      200,
    );
    expect(cancelV4.price_version.lifecycle_status).toBe("CANCELLED");
    expect(cancelV4.price_version.cancelled_at).not.toBeNull();

    const [cancelAudit] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'pricing.version.cancel' AND target_id = ${v4Id}
    `;
    expect(cancelAudit?.cnt).toBe("1");

    const futureSimFallback = await expectJson<{
      customer: { rate_card_id: string; total_atoms: string };
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v15-chat",
        operation: "chat",
        currency: "USD",
        rated_at: tFuturePlus2h,
        usage: { input_tokens: "1000", output_tokens: "500" },
      }),
      200,
    );
    expect(futureSimFallback.customer.rate_card_id).toBe(v2Id);
    expect(futureSimFallback.customer.total_atoms).toBe("4500000");

    const replayCancel = await f.adminReq("POST", `/admin/v1/pricing/versions/${v4Id}/cancel`, {});
    expect(replayCancel.status).toBe(409);
    expect(((await replayCancel.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_already_cancelled",
    );

    const cancelEffective = await f.adminReq(
      "POST",
      `/admin/v1/pricing/versions/${v2Id}/cancel`,
      {},
    );
    expect(cancelEffective.status).toBe(409);
    expect(((await cancelEffective.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_already_effective",
    );

    const v5Res = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1800", denominator: "1" },
          output_tokens: { numerator: "7200", denominator: "1" },
        },
        effective_from: tFutureIso,
      }),
      201,
    );
    const v5Id = v5Res.price_version.id;
    await recordImmutable(v5Id);

    const badScope = await f.adminReq("POST", `/admin/v1/pricing/versions/${v5Id}/revise`, {
      currency: "CNY",
    });
    expect(badScope.status).toBe(400);
    expect(((await badScope.json()) as { error: { code: string } }).error.code).toBe(
      "immutable_pricing_scope",
    );
    await expectJson(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${v5Id}/cancel`, {}),
      200,
    );
  });

  test("V15-4: retiring v2 NEVER resurrects superseded v1 across all 6 readers, blocks invalid retires, and re-pricing restores active state", async () => {
    await Bun.sleep(30);

    const retireSuperseded = await f.adminReq(
      "POST",
      `/admin/v1/pricing/versions/${v1Id}/retire`,
      {},
    );
    expect(retireSuperseded.status).toBe(409);
    expect(((await retireSuperseded.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_superseded",
    );
    const [v1Check] = await f.db<{ effective_to: string | null }[]>`
      SELECT effective_to::text FROM public.price_versions WHERE id = ${v1Id}::uuid
    `;
    expect(v1Check?.effective_to).toBeNull();

    const retireV2 = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${v2Id}/retire`, {
        reason: "暂停 USD 报价",
      }),
      200,
    );
    expect(retireV2.price_version.lifecycle_status).toBe("RETIRED");
    expect(retireV2.price_version.effective_to).not.toBeNull();

    const [retireAudit] = await f.db<{ cnt: string }[]>`
      SELECT count(*)::text AS cnt
      FROM public.admin_audit_logs
      WHERE action = 'pricing.version.retire' AND target_id = ${v2Id}
    `;
    expect(retireAudit?.cnt).toBe("1");

    await f.refreshGateway();

    const adminLatest = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=true`,
      ),
      200,
    );
    expect(adminLatest.items).toHaveLength(0);

    const marketRes = await expectJson<{
      items: { public_id: string; pricing: unknown }[];
    }>(await f.clientReq("GET", "/api/v1/models?currency=USD"), 200);
    expect(marketRes.items.find((m) => m.public_id === "v15-chat")?.pricing).toBeNull();

    const endpointsRes = await expectJson<{
      endpoints: { pricing: unknown }[];
    }>(await f.clientReq("GET", "/api/v1/models/v15-chat/endpoints?currency=USD"), 200);
    expect(endpointsRes.endpoints.length).toBeGreaterThan(0);
    expect(endpointsRes.endpoints[0]?.pricing).toBeNull();

    const gwModelsRes = await fetch(`${f.gatewayOrigin}/v1/models`, {
      headers: { authorization: `Bearer ${usdKey}` },
    });
    expect(gwModelsRes.status).toBe(200);
    const gwModels = (await gwModelsRes.json()) as {
      data: { id: string; pricing: unknown }[];
    };
    expect(gwModels.data.find((m) => m.id === "v15-chat")?.pricing).toBeNull();

    const simNow = await f.adminReq("POST", "/admin/v1/pricing/simulate", {
      model: "v15-chat",
      operation: "chat",
      currency: "USD",
      usage: { input_tokens: "1000", output_tokens: "500" },
    });
    expect(simNow.status).toBe(404);

    const midpointMs = Math.floor(
      (Date.parse(v2EffectiveFrom) + Date.parse(retireV2.price_version.effective_to!)) / 2,
    );
    const simHistoric = await expectJson<{
      customer: { rate_card_id: string; total_atoms: string };
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v15-chat",
        operation: "chat",
        currency: "USD",
        rated_at: new Date(midpointMs).toISOString(),
        usage: { input_tokens: "1000", output_tokens: "500" },
      }),
      200,
    );
    expect(simHistoric.customer.rate_card_id).toBe(v2Id);
    expect(simHistoric.customer.total_atoms).toBe("4500000");

    const replayRetire = await f.adminReq("POST", `/admin/v1/pricing/versions/${v2Id}/retire`, {});
    expect(replayRetire.status).toBe(409);
    expect(((await replayRetire.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_already_retired",
    );

    const schedRes = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1300", denominator: "1" },
          output_tokens: { numerator: "5200", denominator: "1" },
        },
        effective_from: new Date(Date.now() + 86_400_000).toISOString(),
      }),
      201,
    );
    const retireSched = await f.adminReq(
      "POST",
      `/admin/v1/pricing/versions/${schedRes.price_version.id}/retire`,
      {},
    );
    expect(retireSched.status).toBe(409);
    expect(((await retireSched.json()) as { error: { code: string } }).error.code).toBe(
      "price_version_not_yet_effective",
    );
    await expectJson(
      await f.adminReq(
        "POST",
        `/admin/v1/pricing/versions/${schedRes.price_version.id}/cancel`,
        {},
      ),
      200,
    );

    const repriceRes = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: chatModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1200", denominator: "1" },
          output_tokens: { numerator: "4800", denominator: "1" },
        },
      }),
      201,
    );
    expect(repriceRes.price_version.lifecycle_status).toBe("ACTIVE");
    await recordImmutable(repriceRes.price_version.id);

    const histAfterReprice = await expectJson<{ items: PriceVersionView[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/pricing/versions?model_id=${chatModelId}&side=CUSTOMER&currency=USD&latest_only=false`,
      ),
      200,
    );
    expect(histAfterReprice.items.find((i) => i.id === v2Id)?.lifecycle_status).toBe("SUPERSEDED");

    await f.refreshGateway();
    const chatAfterReprice = await f.callChat(usdKey, "v15-chat");
    expect(chatAfterReprice.status).toBe(200);
    expect((await f.getLatestCharge(usdOrgId, "v15-chat")).customer_cost_atoms).toBe("3600000");
  });

  test("V15-5: retiring mistaken CNY formula card cleanly falls back to USD * FX (7.25) with exact atom arithmetic", async () => {
    const fxModelId = await f.createModel("v15-fx-chat");
    const cnyOrg = await f.createOrgAndKey("CNY", 100_000_000n);

    const sup = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: fxModelId,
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
    const usdCard = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: fxModelId,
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
    );
    const cnyCard = await expectJson<{ price_version: PriceVersionView }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: fxModelId,
        operation: "*",
        side: "CUSTOMER",
        currency: "CNY",
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: "input_tokens / 1e6 * 10 + output_tokens / 1e6 * 40",
          },
        },
      }),
      201,
    );
    await recordImmutable(sup.price_version.id);
    await recordImmutable(usdCard.price_version.id);
    await recordImmutable(cnyCard.price_version.id);

    await f.refreshGateway();
    const res1 = await f.callChat(cnyOrg.rawKey, "v15-fx-chat");
    expect(res1.status).toBe(200);
    expect((await f.getLatestCharge(cnyOrg.orgId, "v15-fx-chat")).customer_cost_atoms).toBe(
      "30000000",
    );

    const marketBefore = await expectJson<{
      items: {
        public_id: string;
        pricing: {
          customer_rates: {
            fx_applied: boolean;
            pricing_mode: string;
          };
        } | null;
      }[];
    }>(await f.clientReq("GET", "/api/v1/models?currency=CNY"), 200);
    const mBefore = marketBefore.items.find((m) => m.public_id === "v15-fx-chat");
    expect(mBefore?.pricing?.customer_rates.fx_applied).toBe(false);
    expect(mBefore?.pricing?.customer_rates.pricing_mode).toBe("FORMULA");

    await expectJson(
      await f.adminReq("POST", `/admin/v1/pricing/versions/${cnyCard.price_version.id}/retire`, {
        reason: "改为 USD 实时汇率折算",
      }),
      200,
    );
    await f.refreshGateway();

    const marketAfter = await expectJson<{
      items: {
        public_id: string;
        pricing: {
          customer_rates: {
            fx_applied: boolean;
            source_currency: string;
            input?: string;
            output?: string;
          };
        } | null;
      }[];
    }>(await f.clientReq("GET", "/api/v1/models?currency=CNY"), 200);
    const mAfter = marketAfter.items.find((m) => m.public_id === "v15-fx-chat");
    expect(mAfter?.pricing?.customer_rates.fx_applied).toBe(true);
    expect(mAfter?.pricing?.customer_rates.source_currency).toBe("USD");
    expect(mAfter?.pricing?.customer_rates.input).toBe("7.25");
    expect(mAfter?.pricing?.customer_rates.output).toBe("29");

    const res2 = await f.callChat(cnyOrg.rawKey, "v15-fx-chat");
    expect(res2.status).toBe(200);
    const charge2 = await f.getLatestCharge(cnyOrg.orgId, "v15-fx-chat");
    expect(charge2.customer_cost_atoms).toBe("21750000");
    expect(Number(charge2.fx_rate_snapshot)).toBe(7.25);
    expect(await f.getWalletCashAtoms(cnyOrg.orgId)).toBe("48250000");
  });

  test("V15-10a: full billing conservation (I1-I6 === 0) and zero mutation / zero physical delete across all historical price_versions", async () => {
    await f.assertConserved();

    expect(immutableWatchlist.size).toBeGreaterThanOrEqual(8);
    for (const [id, before] of immutableWatchlist) {
      const after = await f.snapshotImmutableRow(id);
      expect(after).toEqual(before);
    }
  });
});
