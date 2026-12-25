import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { runOrphanHoldsSweep } from "../../apps/worker/src/index.ts";
import {
  expectJsonStatus,
  startRiskControlHarness,
  type RiskControlHarness,
} from "./v6-risk-control-fixture.ts";
import { waitFor } from "./v6-test-infra.ts";

let h!: RiskControlHarness;
let ipSeq = 0;

function nextIp(): string {
  ipSeq += 1;
  return `198.51.100.${50 + (ipSeq % 180)}`;
}

beforeAll(async () => {
  h = await startRiskControlHarness(`v13rl_${crypto.randomUUID().slice(0, 6)}`);
}, 60_000);

afterAll(async () => {
  await h?.stop();
}, 30_000);

describe("V13 Enterprise Risk Control: multi-dimensional rate limits, TPM refund, SIGKILL, and cluster race", () => {
  test("V13-5a~5d: org 3-state inheritance (NULL default / 0 VIP exempt / >0 custom) and global default hot update", async () => {
    await h.waitForCleanMinuteWindow();
    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        default_org_rpm: 6,
        default_org_tpm: null,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    const orgDef = await h.createOrgAndKey({
      name: "v13-5-def",
      ownerEmail: "v13-5-def@example.com",
      rpmLimit: null,
    });
    const orgDefK2 = await h.issueExtraKey(orgDef.orgId, orgDef.cookie, "k2");
    const orgCustom = await h.createOrgAndKey({
      name: "v13-5-custom",
      ownerEmail: "v13-5-custom@example.com",
      rpmLimit: 3,
    });
    const orgVip = await h.createOrgAndKey({
      name: "v13-5-vip",
      ownerEmail: "v13-5-vip@example.com",
      rpmLimit: 0,
      tpmLimit: 0,
    });

    const ip = nextIp();
    let defOk = 0;
    let def429 = 0;
    for (let i = 0; i < 8; i++) {
      const key = i < 4 ? orgDef.rawKey : orgDefK2.rawKey;
      const r = await h.gwChat(h.gateway1Origin, key, h.models.litePublicId, { ip });
      if (r.status === 200) {
        defOk += 1;
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(r.headers.get("x-ratelimit-limit-requests")).toBe("6");
        const body = (await r.json()) as { error: { scope: string; limit_kind: string } };
        expect(body.error.scope).toBe("org");
        expect(body.error.limit_kind).toBe("rpm");
        def429 += 1;
      }
    }
    expect(defOk).toBe(6);
    expect(def429).toBe(2);

    let customOk = 0;
    let custom429 = 0;
    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgCustom.rawKey, h.models.litePublicId, { ip });
      if (r.status === 200) {
        customOk += 1;
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(r.headers.get("x-ratelimit-limit-requests")).toBe("3");
        custom429 += 1;
      }
    }
    expect(customOk).toBe(3);
    expect(custom429).toBe(2);

    for (let i = 0; i < 20; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgVip.rawKey, h.models.litePublicId, { ip });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", { default_org_rpm: 10 }),
      200,
    );
    await waitFor(
      async () => (h.gateway1.deps.snapshotStore.get().settings.defaultOrgRpm === 10 ? true : null),
      1_000,
    );
    const orgDef2 = await h.createOrgAndKey({
      name: "v13-5-def2",
      ownerEmail: "v13-5-def2@example.com",
      rpmLimit: null,
    });
    const orgCustom2 = await h.createOrgAndKey({
      name: "v13-5-custom2",
      ownerEmail: "v13-5-custom2@example.com",
      rpmLimit: 3,
    });
    let d2Ok = 0;
    let d2Rl = 0;
    for (let i = 0; i < 12; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgDef2.rawKey, h.models.litePublicId, { ip });
      if (r.status === 200) d2Ok += 1;
      else if (r.status === 429) d2Rl += 1;
      await r.arrayBuffer();
    }
    expect(d2Ok).toBe(10);
    expect(d2Rl).toBe(2);

    let c2Ok = 0;
    let c2Rl = 0;
    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgCustom2.rawKey, h.models.litePublicId, { ip });
      if (r.status === 200) c2Ok += 1;
      else if (r.status === 429) c2Rl += 1;
      await r.arrayBuffer();
    }
    expect(c2Ok).toBe(3);
    expect(c2Rl).toBe(2);

    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", { default_org_rpm: null }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-6a~6e & V13-8c: 3-tier model rate limits, AND intersection, cascade delete, and tightest headers", async () => {
    await h.waitForCleanMinuteWindow();
    await expectJsonStatus(
      await h.adminReq("PATCH", `/admin/v1/models/${h.models.proId}`, {
        default_rpm_limit: 4,
        default_max_concurrency: 2,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    const orgA = await h.createOrgAndKey({
      name: "v13-6-a",
      ownerEmail: "v13-6-a@example.com",
      rpmLimit: 10,
    });
    const orgVip = await h.createOrgAndKey({
      name: "v13-6-vip",
      ownerEmail: "v13-6-vip@example.com",
      rpmLimit: 50,
    });
    const keyDev = await h.issueExtraKey(orgVip.orgId, orgVip.cookie, "key-dev");
    const orgExempt = await h.createOrgAndKey({
      name: "v13-6-exempt",
      ownerEmail: "v13-6-exempt@example.com",
      rpmLimit: 50,
    });

    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgVip.orgId,
        model_id: h.models.proId,
        rpm_limit: 12,
        max_concurrency: 5,
      }),
      200,
    );
    await expectJsonStatus(
      await h.clientReq(
        "PUT",
        `/api/v1/orgs/${orgVip.orgId}/api-keys/${keyDev.keyId}/model-limits/${h.models.proId}`,
        orgVip.cookie,
        { rpm_limit: 3 },
      ),
      200,
    );
    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgExempt.orgId,
        model_id: h.models.proId,
        rpm_limit: 0,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    const ip = nextIp();
    for (let i = 0; i < 6; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgA.rawKey, h.models.proPublicId, { ip });
      if (i < 4) {
        expect(r.status).toBe(200);
        if (i === 0) {
          expect(r.headers.get("x-ratelimit-limit-requests")).toBe("4");
          expect(r.headers.get("x-ratelimit-remaining-requests")).toBe("3");
        }
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(((await r.json()) as { error: { scope: string } }).error.scope).toBe("org_model");
      }
    }
    for (let i = 0; i < 7; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgA.rawKey, h.models.litePublicId, { ip });
      if (i < 6) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(((await r.json()) as { error: { scope: string } }).error.scope).toBe("org");
      }
    }

    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, keyDev.rawKey, h.models.proPublicId, { ip });
      if (i < 3) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(((await r.json()) as { error: { scope: string } }).error.scope).toBe("key_model");
      }
    }
    for (let i = 0; i < 11; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgVip.rawKey, h.models.proPublicId, { ip });
      if (i < 9) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(((await r.json()) as { error: { scope: string } }).error.scope).toBe("org_model");
      }
    }

    for (let i = 0; i < 15; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgExempt.rawKey, h.models.proPublicId, { ip });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const rZeroKey = await h.clientReq(
      "PUT",
      `/api/v1/orgs/${orgVip.orgId}/api-keys/${keyDev.keyId}/model-limits/${h.models.proId}`,
      orgVip.cookie,
      { rpm_limit: 0 },
    );
    expect(rZeroKey.status).toBe(400);
    await rZeroKey.arrayBuffer();

    const orgTight = await h.createOrgAndKey({
      name: "v13-6-tight",
      ownerEmail: "v13-6-tight@example.com",
      rpmLimit: 100,
      keyRpmLimit: 20,
    });
    await expectJsonStatus(
      await h.clientReq(
        "PUT",
        `/api/v1/orgs/${orgTight.orgId}/api-keys/${orgTight.keyId}/model-limits/${h.models.proId}`,
        orgTight.cookie,
        { rpm_limit: 20 },
      ),
      200,
    );
    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgTight.orgId,
        model_id: h.models.liteId,
        rpm_limit: 5,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);
    const rHeader = await h.gwChat(h.gateway1Origin, orgTight.rawKey, h.models.litePublicId, {
      ip,
    });
    expect(rHeader.status).toBe(200);
    expect(rHeader.headers.get("x-ratelimit-limit-requests")).toBe("5");
    expect(rHeader.headers.get("x-ratelimit-remaining-requests")).toBe("4");
    await rHeader.arrayBuffer();

    for (let i = 0; i < 6; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgTight.rawKey, h.models.proPublicId, { ip });
      if (i < 4) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(((await r.json()) as { error: { scope: string } }).error.scope).toBe("org_model");
      }
    }

    await h.db`DELETE FROM public.api_keys WHERE id = ${keyDev.keyId}::uuid`;
    const [orphanCountRow] = await h.db<{ c: string }[]>`
      SELECT count(*)::text AS c
      FROM public.rate_limit_overrides
      WHERE scope_type = 'API_KEY' AND scope_id = ${keyDev.keyId}::uuid
    `;
    expect(Number(orphanCountRow?.c ?? "0")).toBe(0);

    await expectJsonStatus(
      await h.adminReq("PATCH", `/admin/v1/models/${h.models.proId}`, {
        default_rpm_limit: null,
        default_max_concurrency: null,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-7a~7c: 12-dimension atomic checks leave zero dirty counts on TPM reject, 402 reject, and Key*Model concurrency race", async () => {
    const bucket = await h.waitForCleanMinuteWindow();
    const ip = nextIp();
    h.mock.reset();

    const orgTpm = await h.createOrgAndKey({
      name: "v13-7a",
      ownerEmail: "v13-7a@example.com",
      rpmLimit: 10,
      keyRpmLimit: 10,
    });
    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgTpm.orgId,
        model_id: h.models.proId,
        rpm_limit: 10,
        tpm_limit: 1_000,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgTpm.rawKey, h.models.proPublicId, {
        ip,
        maxTokens: 1_500,
      });
      expect(r.status).toBe(429);
      const body = (await r.json()) as { error: { limit_kind: string; scope: string } };
      expect(body.error.limit_kind).toBe("tpm");
      expect(body.error.scope).toBe("org_model");
    }
    const rpmOrgKey = `${h.redisPrefix}:rl:rpm:org:${orgTpm.orgId}:${bucket}`;
    const rpmKeyKey = `${h.redisPrefix}:rl:rpm:${orgTpm.keyId}:${bucket}`;
    const rpmOmKey = `${h.redisPrefix}:rl:rpm:om:${orgTpm.orgId}:${h.models.proId}:${bucket}`;
    const tpmOmKey = `${h.redisPrefix}:rl:tpm:om:${orgTpm.orgId}:${h.models.proId}:${bucket}`;
    expect(Number((await h.redis.send("GET", [rpmOrgKey])) ?? "0")).toBe(0);
    expect(Number((await h.redis.send("GET", [rpmKeyKey])) ?? "0")).toBe(0);
    expect(Number((await h.redis.send("GET", [rpmOmKey])) ?? "0")).toBe(0);
    expect(Number((await h.redis.send("GET", [tpmOmKey])) ?? "0")).toBe(0);

    h.mock.promptTokens = 20;
    h.mock.completionTokens = 20;
    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgTpm.rawKey, h.models.proPublicId, {
        ip,
        maxTokens: 40,
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const orgZeroBal = await h.createOrgAndKey({
      name: "v13-7b",
      ownerEmail: "v13-7b@example.com",
      balanceAtoms: 0n,
      rpmLimit: 10,
      keyRpmLimit: 10,
    });
    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, orgZeroBal.rawKey, h.models.proPublicId, {
        ip,
        maxTokens: 40,
      });
      expect(r.status).toBe(402);
      await r.arrayBuffer();
    }
    expect(
      Number(
        (await h.redis.send("GET", [
          `${h.redisPrefix}:rl:rpm:org:${orgZeroBal.orgId}:${bucket}`,
        ])) ?? "0",
      ),
    ).toBe(0);
    expect(
      Number(
        (await h.redis.send("GET", [`${h.redisPrefix}:rl:rpm:${orgZeroBal.keyId}:${bucket}`])) ??
          "0",
      ),
    ).toBe(0);
    expect((await h.quotaGuard.inspectOrgState(orgZeroBal.orgId))?.inflight ?? 0).toBe(0);

    const orgKmConc = await h.createOrgAndKey({
      name: "v13-7c",
      ownerEmail: "v13-7c@example.com",
      maxConcurrency: 10,
    });
    await expectJsonStatus(
      await h.clientReq(
        "PUT",
        `/api/v1/orgs/${orgKmConc.orgId}/api-keys/${orgKmConc.keyId}/model-limits/${h.models.proId}`,
        orgKmConc.cookie,
        { max_concurrency: 1 },
      ),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    h.mock.reset();
    h.mock.delayMs = 300;
    const concResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        h.gwChat(h.gateway1Origin, orgKmConc.rawKey, h.models.proPublicId, {
          ip,
          stream: true,
        }),
      ),
    );
    let concOk = 0;
    let conc429 = 0;
    for (const r of concResponses) {
      if (r.status === 200) {
        concOk += 1;
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        const body = (await r.json()) as { error: { scope: string; limit_kind: string } };
        expect(body.error.scope).toBe("key_model");
        expect(body.error.limit_kind).toBe("concurrency");
        conc429 += 1;
      }
    }
    expect(concOk).toBe(1);
    expect(conc429).toBe(19);
    expect(h.mock.hits).toBe(1);
    expect((await h.quotaGuard.inspectOrgState(orgKmConc.orgId))?.inflight ?? 0).toBe(0);
    expect(
      Number((await h.redis.send("GET", [`${h.redisPrefix}:conc:key:${orgKmConc.keyId}`])) ?? "0"),
    ).toBe(0);
    expect(
      Number(
        (await h.redis.send("GET", [
          `${h.redisPrefix}:conc:om:${orgKmConc.orgId}:${h.models.proId}`,
        ])) ?? "0",
      ),
    ).toBe(0);
    expect(
      Number(
        (await h.redis.send("GET", [
          `${h.redisPrefix}:conc:km:${orgKmConc.keyId}:${h.models.proId}`,
        ])) ?? "0",
      ),
    ).toBe(0);

    h.mock.reset();
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-9a~9e: 2-phase TPM refund, inflight protection, 503 refund, positive adjust, and real SIGKILL orphan sweep", async () => {
    const bucket = await h.waitForCleanMinuteWindow();
    const org = await h.createOrgAndKey({
      name: "v13-9",
      ownerEmail: "v13-9@example.com",
      keyTpmLimit: 10_000,
    });
    const ip = nextIp();
    h.mock.reset();
    h.mock.promptTokens = 100;
    h.mock.completionTokens = 50;

    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, org.rawKey, h.models.tpmPublicId, {
        ip,
        maxTokens: 8_000,
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    const tpmKey = `${h.redisPrefix}:rl:tpm:${org.keyId}:${bucket}`;
    expect(Number((await h.redis.send("GET", [tpmKey])) ?? "0")).toBe(1_500);

    const orgConc = await h.createOrgAndKey({
      name: "v13-9b",
      ownerEmail: "v13-9b@example.com",
      keyTpmLimit: 10_000,
    });
    h.mock.delayMs = 250;
    const [p1, p2] = await Promise.all([
      h.gwChat(h.gateway1Origin, orgConc.rawKey, h.models.tpmPublicId, {
        ip,
        maxTokens: 8_000,
        stream: true,
      }),
      h.gwChat(h.gateway1Origin, orgConc.rawKey, h.models.tpmPublicId, {
        ip,
        maxTokens: 8_000,
        stream: true,
      }),
    ]);
    await Promise.all([p1.arrayBuffer(), p2.arrayBuffer()]);
    expect([p1.status, p2.status].sort((a, b) => a - b)).toEqual([200, 429]);
    const tpmKeyB = `${h.redisPrefix}:rl:tpm:${orgConc.keyId}:${bucket}`;
    await waitFor(
      async () => (Number((await h.redis.send("GET", [tpmKeyB])) ?? "-1") === 150 ? true : null),
      3_000,
    );

    const orgFail = await h.createOrgAndKey({
      name: "v13-9c",
      ownerEmail: "v13-9c@example.com",
      keyTpmLimit: 10_000,
    });
    h.mock.delayMs = 0;
    h.mock.statusCode = 503;
    const beforeFailHits = h.mock.hits;
    for (let i = 0; i < 5; i++) {
      await h.resetChannelCircuit();
      const r = await h.gwChat(h.gateway1Origin, orgFail.rawKey, h.models.tpmPublicId, {
        ip,
        maxTokens: 8_000,
      });
      expect(r.status).toBe(503);
      await r.arrayBuffer();
    }
    await h.resetChannelCircuit();
    expect(h.mock.hits - beforeFailHits).toBe(5);
    const tpmKeyC = `${h.redisPrefix}:rl:tpm:${orgFail.keyId}:${bucket}`;
    expect(Number((await h.redis.send("GET", [tpmKeyC])) ?? "0")).toBe(0);

    const orgOver = await h.createOrgAndKey({
      name: "v13-9d",
      ownerEmail: "v13-9d@example.com",
      keyTpmLimit: 10_000,
    });
    h.mock.statusCode = 200;
    h.mock.promptTokens = 400;
    h.mock.completionTokens = 800;
    const rOver = await h.gwChat(h.gateway1Origin, orgOver.rawKey, h.models.tpmPublicId, {
      ip,
      maxTokens: 400,
    });
    expect(rOver.status).toBe(200);
    await rOver.arrayBuffer();
    const tpmKeyD = `${h.redisPrefix}:rl:tpm:${orgOver.keyId}:${bucket}`;
    expect(Number((await h.redis.send("GET", [tpmKeyD])) ?? "0")).toBe(1_200);

    const orgKill = await h.createOrgAndKey({
      name: "v13-9e",
      ownerEmail: "v13-9e@example.com",
      tpmLimit: 50_000,
    });
    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgKill.orgId,
        model_id: h.models.tpmId,
        max_concurrency: 4,
      }),
      200,
    );
    const child1 = await h.spawnChildGateway();
    h.mock.reset();
    h.mock.holdMode = true;
    const pendingKillReqs = Array.from({ length: 4 }, () =>
      h
        .gwChat(child1.origin, orgKill.rawKey, h.models.tpmPublicId, {
          ip,
          maxTokens: 8_000,
          stream: true,
        })
        .catch(() => null),
    );
    await waitFor(async () => (h.mock.inFlight === 4 ? true : null), 8_000);
    child1.child.kill("SIGKILL");
    await Promise.allSettled(pendingKillReqs);
    h.mock.releaseAllHeld();
    h.mock.holdMode = false;

    const swept = await waitFor(async () => {
      await h.redis.send("DEL", [`${h.redisPrefix}:gw:hb:${child1.instanceId}`]);
      const res = await runOrphanHoldsSweep(h.db, h.quotaGuard);
      return res.holdsSwept >= 4 ? res : null;
    }, 8_000);
    expect(swept.holdsSwept).toBe(4);

    const omConcKey = `${h.redisPrefix}:conc:om:${orgKill.orgId}:${h.models.tpmId}`;
    const orgTpmBucket = `${h.redisPrefix}:rl:tpm:org:${orgKill.orgId}:${bucket}`;
    expect(Number((await h.redis.send("GET", [omConcKey])) ?? "0")).toBe(0);
    expect(Number((await h.redis.send("GET", [orgTpmBucket])) ?? "0")).toBe(0);
    const orgStateAfterKill = await h.quotaGuard.inspectOrgState(orgKill.orgId);
    expect(orgStateAfterKill?.inflight ?? 0).toBe(0);

    const child2 = await h.spawnChildGateway();
    try {
      const recovered = await Promise.all(
        Array.from({ length: 4 }, () =>
          h.gwChat(child2.origin, orgKill.rawKey, h.models.tpmPublicId, {
            ip,
            maxTokens: 200,
          }),
        ),
      );
      for (const r of recovered) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      }
    } finally {
      child2.child.kill("SIGKILL");
    }
    await h.assertCleanConservation();
  }, 45_000);

  test("V13-11a~11b: 100 concurrent across 2 gateways obeys 25 RPM & 5 conc, and unrestricted org uses Escrow Lease >=90%", async () => {
    await h.waitForCleanMinuteWindow();
    const orgRace = await h.createOrgAndKey({
      name: "v13-11a",
      ownerEmail: "v13-11a@example.com",
      rpmLimit: 25,
      maxConcurrency: 50,
    });
    await expectJsonStatus(
      await h.adminReq("PUT", "/admin/v1/rate-limit-overrides", {
        scope_type: "ORG",
        scope_id: orgRace.orgId,
        model_id: h.models.proId,
        max_concurrency: 5,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    h.mock.reset();
    h.mock.delayMs = 15;
    const ip = nextIp();
    const calls = Array.from({ length: 100 }, (_, idx) =>
      h.gwChat(
        idx % 2 === 0 ? h.gateway1Origin : h.gateway2Origin,
        orgRace.rawKey,
        h.models.proPublicId,
        { ip },
      ),
    );
    const responses = await Promise.all(calls);
    let ok = 0;
    let rl = 0;
    for (const r of responses) {
      if (r.status === 200) ok += 1;
      else if (r.status === 429) rl += 1;
      await r.arrayBuffer();
    }
    expect(ok).toBeLessThanOrEqual(25);
    expect(ok + rl).toBe(100);
    expect(h.mock.peakInFlight).toBeLessThanOrEqual(5);
    const omConcKey = `${h.redisPrefix}:conc:om:${orgRace.orgId}:${h.models.proId}`;
    expect(Number((await h.redis.send("GET", [omConcKey])) ?? "0")).toBe(0);
    expect((await h.quotaGuard.inspectOrgState(orgRace.orgId))?.inflight ?? 0).toBe(0);

    const orgUnrestricted = await h.createOrgAndKey({
      name: "v13-11b",
      ownerEmail: "v13-11b@example.com",
      maxConcurrency: 256,
    });
    h.mock.reset();
    const parseEvalSha = (info: string) => {
      const m = info.match(/cmdstat_evalsha:calls=(\d+)/);
      return m ? Number(m[1]) : 0;
    };
    const beforeCalls = parseEvalSha(String(await h.redis.send("INFO", ["commandstats"])));

    for (let batch = 0; batch < 10; batch++) {
      const batchRes = await Promise.all(
        Array.from({ length: 50 }, () =>
          h.gwChat(h.gateway1Origin, orgUnrestricted.rawKey, h.models.litePublicId, { ip }),
        ),
      );
      for (const r of batchRes) {
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      }
    }
    const afterCalls = parseEvalSha(String(await h.redis.send("INFO", ["commandstats"])));
    const deltaEvalSha = afterCalls - beforeCalls;
    expect(deltaEvalSha).toBeLessThanOrEqual(50);

    await h.gateway1.deps.settlementBatcher.drain();
    await h.gateway2.deps.settlementBatcher.drain();
    await h.assertCleanConservation();
  }, 45_000);
});
