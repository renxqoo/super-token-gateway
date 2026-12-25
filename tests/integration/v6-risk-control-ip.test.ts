import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { creditTopup, runUsageMonitorEvaluation } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { createGatewayApp, loadGatewayConfig } from "../../apps/gateway/src/index.ts";
import {
  expectJsonStatus,
  RISK_ENC_KEYS,
  RISK_PEPPER,
  startRiskControlHarness,
  type RiskControlHarness,
} from "./v6-risk-control-fixture.ts";
import { waitFor } from "./v6-test-infra.ts";

let h!: RiskControlHarness;

beforeAll(async () => {
  h = await startRiskControlHarness(`v13ip_${crypto.randomUUID().slice(0, 6)}`);
}, 60_000);

afterAll(async () => {
  await h?.stop();
}, 30_000);

describe("V13 Enterprise Risk Control: IP extraction, allowlists, L0 guard, and IP_BLOCK_BURST", () => {
  test("V13-1a~1f: real client IP extraction blocks X-Forwarded-For spoofing across proxy topologies", async () => {
    const org = await h.createOrgAndKey({
      name: "v13-1",
      ownerEmail: "v13-1@example.com",
      allowedIpCidrs: ["203.0.113.0/24"],
    });

    const mkGw = async (trusted: string) => {
      const gw = createGatewayApp({
        db: h.db,
        quotaGuard: h.quotaGuard,
        config: loadGatewayConfig({
          DATABASE_URL: h.databaseUrl,
          REDIS_URL: h.redisUrl,
          REDIS_KEY_PREFIX: h.redisPrefix,
          ENCRYPTION_KEYS: RISK_ENC_KEYS,
          KEY_PEPPER: RISK_PEPPER,
          ALLOW_PRIVATE_UPSTREAM: "1",
          TRUSTED_PROXY_CIDRS: trusted,
        }),
      });
      await gw.start();
      return gw;
    };

    const callGw = (gw: ReturnType<typeof createGatewayApp>, peerIp: string, xff?: string) =>
      gw.app.fetch(
        new Request("http://gw.local/v1/chat/completions", {
          method: "POST",
          headers: {
            authorization: `Bearer ${org.rawKey}`,
            "content-type": "application/json",
            ...(xff !== undefined ? { "x-forwarded-for": xff } : {}),
          },
          body: JSON.stringify({
            model: h.models.litePublicId,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
        { peerIp },
      );

    const gwDirect = await mkGw("");
    const gwSingle = await mkGw("10.0.0.0/8");
    const gwMulti = await mkGw("10.0.0.0/8,172.16.0.0/12");
    try {
      for (let i = 0; i < 10; i++) {
        const r = await callGw(gwDirect, "198.51.100.77", "203.0.113.10");
        expect(r.status).toBe(403);
        const body = (await r.json()) as { error: { code: string } };
        expect(body.error.code).toBe("ip_not_allowed");
      }
      for (let i = 0; i < 10; i++) {
        const r = await callGw(gwSingle, "198.51.100.77", "203.0.113.10");
        expect(r.status).toBe(403);
        await r.arrayBuffer();
      }
      for (let i = 0; i < 10; i++) {
        const r = await callGw(gwSingle, "10.1.2.3", "203.0.113.10, 198.51.100.77");
        expect(r.status).toBe(403);
        await r.arrayBuffer();
      }
      for (let i = 0; i < 10; i++) {
        const r = await callGw(gwMulti, "10.1.2.3", "198.51.100.99, 203.0.113.10, 172.16.5.4");
        expect(r.status).toBe(200);
        await r.arrayBuffer();
      }
      const rV6 = await callGw(gwSingle, "::ffff:10.1.2.3", "::ffff:203.0.113.10");
      expect(rV6.status).toBe(200);
      await rV6.arrayBuffer();

      const rLeftGarbage = await callGw(gwSingle, "10.1.2.3", "garbage-header, 203.0.113.10");
      expect(rLeftGarbage.status).toBe(200);
      await rLeftGarbage.arrayBuffer();

      const rBadRight = await callGw(gwSingle, "10.1.2.3", "203.0.113.10, not-an-ip");
      expect(rBadRight.status).toBe(400);
      expect(((await rBadRight.json()) as { error: { code: string } }).error.code).toBe(
        "invalid_forwarded_ip",
      );
    } finally {
      await Promise.all([gwDirect.close(), gwSingle.close(), gwMulti.close()]);
    }
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-2a~2g: Gateway IP allowlist enforces org∩key intersection, 0 side effects, and <=1s hot reload", async () => {
    const base = await h.createOrgAndKey({
      name: "v13-2",
      ownerEmail: "v13-2@example.com",
      allowedIpCidrs: ["203.0.113.0/24", "2001:db8:1::/48"],
    });
    const kInherit = { keyId: base.keyId, rawKey: base.rawKey };
    const kNarrow = await h.issueExtraKey(base.orgId, base.cookie, "k-narrow", {
      allowed_ip_cidrs: ["203.0.113.10/32"],
    });
    const kWide = await h.issueExtraKey(base.orgId, base.cookie, "k-wide", {
      allowed_ip_cidrs: ["198.51.100.0/24"],
    });

    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, kInherit.rawKey, h.models.litePublicId, {
        ip: "203.0.113.55",
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, kInherit.rawKey, h.models.litePublicId, {
        ip: "2001:db8:1::42",
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, kNarrow.rawKey, h.models.litePublicId, {
        ip: "203.0.113.10",
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const [chargesBeforeRow] = await h.db<{ c: string }[]>`
      SELECT count(*)::text AS c FROM public.usage_charges WHERE organization_id = ${base.orgId}::uuid
    `;
    const chargesBefore = chargesBeforeRow?.c ?? "0";
    const hitsBefore = h.mock.hits;

    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, kNarrow.rawKey, h.models.litePublicId, {
        ip: "203.0.113.55",
      });
      expect(r.status).toBe(403);
      const body = (await r.json()) as { error: { code: string; scope: string } };
      expect(body.error.code).toBe("ip_not_allowed");
      expect(body.error.scope).toBe("api_key");
    }
    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, kWide.rawKey, h.models.litePublicId, {
        ip: "198.51.100.8",
      });
      expect(r.status).toBe(403);
      const body = (await r.json()) as { error: { code: string; scope: string } };
      expect(body.error.code).toBe("ip_not_allowed");
      expect(body.error.scope).toBe("organization");
    }

    await h.gateway1.flushRequestLogs();
    const [chargesAfterRow] = await h.db<{ c: string }[]>`
      SELECT count(*)::text AS c FROM public.usage_charges WHERE organization_id = ${base.orgId}::uuid
    `;
    const chargesAfter = chargesAfterRow?.c ?? "0";
    const [blockedLogsRow] = await h.db<{ c: string }[]>`
      SELECT count(*)::text AS c
      FROM public.inference_request_logs
      WHERE organization_id = ${base.orgId}::uuid
        AND http_status = 403
        AND error_code = 'ip_not_allowed'
    `;
    const blockedLogs = blockedLogsRow?.c ?? "0";
    expect(Number(chargesAfter) - Number(chargesBefore)).toBe(0);
    expect(h.mock.hits - hitsBefore).toBe(0);
    expect(Number(blockedLogs)).toBe(20);

    await expectJsonStatus(
      await h.adminReq("PATCH", `/admin/v1/orgs/${base.orgId}`, {
        allowed_ip_cidrs: ["203.0.113.0/24", "2001:db8:1::/48", "198.51.100.0/24"],
      }),
      200,
    );
    await waitFor(async () => {
      const r = await h.gwChat(h.gateway1Origin, kWide.rawKey, h.models.litePublicId, {
        ip: "198.51.100.8",
      });
      await r.arrayBuffer();
      return r.status === 200 ? true : null;
    }, 1_000);
    for (let i = 0; i < 9; i++) {
      const r = await h.gwChat(h.gateway1Origin, kWide.rawKey, h.models.litePublicId, {
        ip: "198.51.100.8",
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    await expectJsonStatus(
      await h.adminReq("PATCH", `/admin/v1/orgs/${base.orgId}`, {
        allowed_ip_cidrs: ["203.0.113.0/24", "2001:db8:1::/48"],
      }),
      200,
    );
    await waitFor(async () => {
      const r = await h.gwChat(h.gateway1Origin, kWide.rawKey, h.models.litePublicId, {
        ip: "198.51.100.8",
      });
      await r.arrayBuffer();
      return r.status === 403 ? true : null;
    }, 1_000);
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-3a~3f: Console allowlist self-lockout guard, multi-org isolation, admin emergency unlock, and strict schema", async () => {
    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", { enterprise_onboarding_mode: "AUTO" }),
      200,
    );
    const personal = await h.createOrgAndKey({
      name: "v13-3-personal",
      ownerEmail: "v13-3@example.com",
      ip: "203.0.113.10",
    });
    const teamRes = await expectJsonStatus<{ organization: { id: string } }>(
      await h.clientReq(
        "POST",
        "/api/v1/orgs",
        personal.cookie,
        { name: "Enterprise E", settlement_currency: "USD" },
        "203.0.113.10",
      ),
      201,
    );
    const orgE = teamRes.organization.id;
    await creditTopup(h.db, h.quotaGuard, {
      organizationId: orgE,
      cashAtoms: 50_000_000_000n,
      idempotencyKey: `topup:${orgE}`,
      referenceType: "test_seed",
      referenceId: orgE,
    });
    const keyE = await h.issueExtraKey(orgE, personal.cookie, "key-e", {}, "203.0.113.10");

    const rEmpty = await h.clientReq(
      "PATCH",
      `/api/v1/orgs/${orgE}`,
      personal.cookie,
      { allowed_ip_cidrs: [], enforce_ip_allowlist_on_console: true },
      "203.0.113.10",
    );
    expect(rEmpty.status).toBe(400);
    expect(((await rEmpty.json()) as { error: { code: string } }).error.code).toBe(
      "ip_allowlist_empty",
    );

    const rSelf = await h.clientReq(
      "PATCH",
      `/api/v1/orgs/${orgE}`,
      personal.cookie,
      { allowed_ip_cidrs: ["198.51.100.0/24"], enforce_ip_allowlist_on_console: true },
      "203.0.113.10",
    );
    expect(rSelf.status).toBe(400);
    const selfBody = (await rSelf.json()) as {
      error: { code: string; details: { client_ip: string } };
    };
    expect(selfBody.error.code).toBe("ip_allowlist_self_lockout");
    expect(selfBody.error.details.client_ip).toBe("203.0.113.10");

    await expectJsonStatus(
      await h.clientReq(
        "PATCH",
        `/api/v1/orgs/${orgE}`,
        personal.cookie,
        { allowed_ip_cidrs: ["203.0.113.0/24"], enforce_ip_allowlist_on_console: true },
        "203.0.113.10",
      ),
      200,
    );
    const getE = await expectJsonStatus<{
      organization: { enforce_ip_allowlist_on_console: boolean };
      request_ip: string;
    }>(
      await h.clientReq("GET", `/api/v1/orgs/${orgE}`, personal.cookie, undefined, "203.0.113.10"),
      200,
    );
    expect(getE.request_ip).toBe("203.0.113.10");
    expect(getE.organization.enforce_ip_allowlist_on_console).toBe(true);

    const remoteIp = "198.51.100.77";
    const meRemote = await expectJsonStatus<{ request_ip: string }>(
      await h.clientReq("GET", "/api/v1/auth/me", personal.cookie, undefined, remoteIp),
      200,
    );
    expect(meRemote.request_ip).toBe(remoteIp);

    const orgListRemote = await expectJsonStatus<{
      items: { id: string; current_ip_allowed: boolean }[];
    }>(await h.clientReq("GET", "/api/v1/orgs", personal.cookie, undefined, remoteIp), 200);
    expect(orgListRemote.items.find((o) => o.id === orgE)?.current_ip_allowed).toBe(false);
    expect(orgListRemote.items.find((o) => o.id === personal.orgId)?.current_ip_allowed).toBe(true);

    await expectJsonStatus(
      await h.clientReq(
        "GET",
        `/api/v1/orgs/${personal.orgId}/api-keys`,
        personal.cookie,
        undefined,
        remoteIp,
      ),
      200,
    );

    for (const blockedPath of [
      `/api/v1/orgs/${orgE}`,
      `/api/v1/orgs/${orgE}/api-keys`,
      `/api/v1/orgs/${orgE}/wallet`,
    ]) {
      const r = await h.clientReq("GET", blockedPath, personal.cookie, undefined, remoteIp);
      expect(r.status).toBe(403);
      expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
        "org_ip_not_allowed",
      );
    }

    await expectJsonStatus(
      await h.adminReq(
        "POST",
        `/admin/v1/orgs/${orgE}/ip-allowlist/unlock`,
        { clear_cidrs: false, reason: "customer traveling" },
        "192.0.2.99",
      ),
      200,
    );
    const [unlockAuditsRow] = await h.db<{ c: string }[]>`
      SELECT count(*)::text AS c
      FROM public.admin_audit_logs
      WHERE action = 'org.ip_allowlist.unlock' AND target_id = ${orgE}
    `;
    const unlockAudits = unlockAuditsRow?.c ?? "0";
    expect(Number(unlockAudits)).toBe(1);

    await expectJsonStatus(
      await h.clientReq(
        "GET",
        `/api/v1/orgs/${orgE}/api-keys`,
        personal.cookie,
        undefined,
        remoteIp,
      ),
      200,
    );
    const gwStillBlocked = await h.gwChat(h.gateway1Origin, keyE.rawKey, h.models.litePublicId, {
      ip: remoteIp,
    });
    expect(gwStillBlocked.status).toBe(403);
    expect(((await gwStillBlocked.json()) as { error: { code: string } }).error.code).toBe(
      "ip_not_allowed",
    );

    await expectJsonStatus(
      await h.adminReq(
        "POST",
        `/admin/v1/orgs/${orgE}/ip-allowlist/unlock`,
        { clear_cidrs: true, reason: "full unlock" },
        "192.0.2.99",
      ),
      200,
    );
    await waitFor(async () => {
      const r = await h.gwChat(h.gateway1Origin, keyE.rawKey, h.models.litePublicId, {
        ip: remoteIp,
      });
      await r.arrayBuffer();
      return r.status === 200 ? true : null;
    }, 1_000);

    const rEsc1 = await h.clientReq(
      "PATCH",
      `/api/v1/orgs/${orgE}`,
      personal.cookie,
      { rpm_limit: 999_999 },
      remoteIp,
    );
    expect(rEsc1.status).toBe(400);
    await rEsc1.arrayBuffer();
    const rEsc2 = await h.clientReq(
      "PATCH",
      `/api/v1/orgs/${orgE}`,
      personal.cookie,
      { tpm_limit: 0 },
      remoteIp,
    );
    expect(rEsc2.status).toBe(400);
    await rEsc2.arrayBuffer();
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-4a~4d: L0 edge IP auth brute-force block, NAT zero false positive, and optional IP RPM", async () => {
    await h.waitForCleanMinuteWindow();
    const org = await h.createOrgAndKey({
      name: "v13-4",
      ownerEmail: "v13-4@example.com",
    });
    const zeroOrg = await h.createOrgAndKey({
      name: "v13-4-zero",
      ownerEmail: "v13-4-zero@example.com",
      balanceAtoms: 0n,
    });
    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        gateway_ip_auth_fail_limit: 5,
        gateway_ip_auth_block_sec: 60,
        gateway_ip_rpm_limit: 0,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);

    const attackerIp = "198.51.100.50";
    for (let i = 0; i < 5; i++) {
      const r = await h.gwChat(h.gateway1Origin, "sk_live_invalid_brute", h.models.litePublicId, {
        ip: attackerIp,
      });
      expect(r.status).toBe(401);
      await r.arrayBuffer();
    }
    const rBlocked = await h.gwChat(h.gateway1Origin, org.rawKey, h.models.litePublicId, {
      ip: attackerIp,
    });
    expect(rBlocked.status).toBe(429);
    const retryAfter = Number(rBlocked.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(((await rBlocked.json()) as { error: { code: string } }).error.code).toBe(
      "ip_auth_blocked",
    );

    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, org.rawKey, h.models.litePublicId, {
        ip: "198.51.100.51",
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const corpNatIp = "203.0.113.20";
    for (let i = 0; i < 50; i++) {
      const r = await h.gwChat(h.gateway1Origin, org.rawKey, h.models.litePublicId, {
        ip: corpNatIp,
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${h.gateway1Origin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${org.rawKey}`,
          "content-type": "application/json",
          "x-forwarded-for": corpNatIp,
        },
        body: "{bad json",
      });
      expect(r.status).toBe(400);
      await r.arrayBuffer();
    }
    for (let i = 0; i < 10; i++) {
      const r = await h.gwChat(h.gateway1Origin, zeroOrg.rawKey, h.models.litePublicId, {
        ip: corpNatIp,
      });
      expect(r.status).toBe(402);
      await r.arrayBuffer();
    }
    const natStillOk = await h.gwChat(h.gateway1Origin, org.rawKey, h.models.litePublicId, {
      ip: corpNatIp,
    });
    expect(natStillOk.status).toBe(200);
    await natStillOk.arrayBuffer();

    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", { gateway_ip_rpm_limit: 10 }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);
    const burstIp = "203.0.113.21";
    const burst = await Promise.all(
      Array.from({ length: 15 }, () =>
        h.gwChat(h.gateway1Origin, org.rawKey, h.models.litePublicId, { ip: burstIp }),
      ),
    );
    let okCount = 0;
    let rlCount = 0;
    for (const r of burst) {
      if (r.status === 200) {
        okCount += 1;
        await r.arrayBuffer();
      } else {
        expect(r.status).toBe(429);
        expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
        expect(r.headers.get("x-ratelimit-limit-requests")).toBe("10");
        expect(((await r.json()) as { error: { code: string } }).error.code).toBe(
          "ip_rate_limit_exceeded",
        );
        rlCount += 1;
      }
    }
    expect(okCount).toBe(10);
    expect(rlCount).toBe(5);

    await expectJsonStatus(
      await h.adminReq("PATCH", "/admin/v1/settings", {
        gateway_ip_auth_fail_limit: 30,
        gateway_ip_rpm_limit: 0,
      }),
      200,
    );
    await Promise.all([
      h.gateway1.deps.snapshotStore.reload(),
      h.gateway2.deps.snapshotStore.reload(),
    ]);
    await h.assertCleanConservation();
  }, 30_000);

  test("V13-10a: usageMonitor IP_BLOCK_BURST triggers exact WARN/CRITICAL and deduplicates replays", async () => {
    const org = await h.createOrgAndKey({
      name: "v13-10",
      ownerEmail: "v13-10@example.com",
    });
    const keyB = await h.issueExtraKey(org.orgId, org.cookie, "key-b");
    const keyC = await h.issueExtraKey(org.orgId, org.cookie, "key-c");

    const nowMs = Math.floor(Date.now() / 60_000) * 60_000 + 3_600_000;
    const winStartMs = Math.floor(nowMs / 60_000) * 60_000;
    const sampleTs = new Date(winStartMs + 15_000).toISOString();

    const insertBlocked = async (keyId: string, count: number) => {
      for (let i = 0; i < count; i++) {
        await h.db`
          INSERT INTO public.inference_request_logs (
            request_id, started_at, organization_id, api_key_id, operation,
            model_public_id, http_status, duration_ms, error_code, error_message, attempts
          )
          VALUES (
            ${fastUuidV7()}::uuid, ${sampleTs}::timestamptz, ${org.orgId}::uuid, ${keyId}::uuid,
            'chat', 'm-lite', 403, 2, 'ip_not_allowed', 'blocked', '[]'::jsonb
          )
        `;
      }
    };
    await insertBlocked(org.keyId, 9);
    await insertBlocked(keyB.keyId, 10);
    await insertBlocked(keyC.keyId, 20);

    const firstRun = await runUsageMonitorEvaluation(h.db, {
      nowMs,
      ipBlockBurstThreshold: 10,
      errorBurstThreshold: 10_000,
      highRejectMinRequests: 10_000,
    });
    expect(firstRun.ipBlockBurstFindings).toBe(2);

    const findings = await h.db<
      { api_key_id: string; severity: string; metrics: { ip_block_count: number } }[]
    >`
      SELECT api_key_id, severity, metrics
      FROM public.usage_monitor_findings
      WHERE organization_id = ${org.orgId}::uuid
        AND rule_code = 'IP_BLOCK_BURST'
    `;
    expect(findings.length).toBe(2);
    expect(findings.find((f) => f.api_key_id === org.keyId)).toBeUndefined();
    const fB = findings.find((f) => f.api_key_id === keyB.keyId);
    const fC = findings.find((f) => f.api_key_id === keyC.keyId);
    expect(fB?.severity).toBe("WARN");
    expect(fB?.metrics.ip_block_count).toBe(10);
    expect(fC?.severity).toBe("CRITICAL");
    expect(fC?.metrics.ip_block_count).toBe(20);

    const replayRun = await runUsageMonitorEvaluation(h.db, {
      nowMs,
      ipBlockBurstThreshold: 10,
      errorBurstThreshold: 10_000,
      highRejectMinRequests: 10_000,
    });
    expect(replayRun.findingsCreated).toBe(0);
    await h.assertCleanConservation();
  }, 30_000);
});
