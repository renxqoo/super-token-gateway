import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drainUsageDailyRollups } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { runChannelHealthJob } from "../../apps/worker/src/index.ts";
import { expectJson, sendReq } from "./v6-console-test-harness.ts";
import { createOpsHealthFixture, keyring, reqWithMethod } from "./v6-ops-health-fixture.ts";
import { seedModelPriceVersions, waitFor } from "./v6-test-infra.ts";

let f!: Awaited<ReturnType<typeof createOpsHealthFixture>>;

beforeAll(async () => {
  f = await createOpsHealthFixture();
});

afterAll(async () => {
  await f?.stop();
});

describe("T7.2 Backend Verification (V7-1, V7-2, V7-3, V7-5, V4-6 & Control Plane Parity)", () => {
  test("V7-1: channel test validates valid key, 401 bad key, and 100% SSRF blocks private/metadata URLs with 400", async () => {
    const okRes = await expectJson<{
      ok: boolean;
      http_status: number;
      latency_ms: number;
      models_count: number;
    }>(await f.adminReq("POST", `/admin/v1/channels/${f.channelAId}/test`, {}), 200);
    expect(okRes.ok).toBe(true);
    expect(okRes.http_status).toBe(200);
    expect(okRes.latency_ms).toBeGreaterThan(0);
    expect(okRes.models_count).toBe(15);

    const badRes = await expectJson<{
      ok: boolean;
      http_status: number;
      error_code: string;
    }>(
      await f.adminReq("POST", `/admin/v1/channels/${f.channelAId}/test`, { secret: "sk-bad-key" }),
      200,
    );
    expect(badRes.ok).toBe(false);
    expect(badRes.http_status).toBe(401);
    expect(badRes.error_code).toBe("upstream_http_401");

    const ssrfUrls = [
      "http://127.0.0.1:8080",
      "http://169.254.169.254/latest",
      "http://10.0.0.5:8000",
    ];
    for (let i = 0; i < ssrfUrls.length; i++) {
      const ch = await expectJson<{ channel: { id: string } }>(
        await f.adminReq("POST", "/admin/v1/channels", {
          name: `ssrf-target-${i}`,
          provider_preset: "openai",
          base_url: ssrfUrls[i]!,
          enabled: false,
        }),
        201,
      );
      const blocked = await reqWithMethod(
        f.strictAdminOrigin,
        "POST",
        `/admin/v1/channels/${ch.channel.id}/test`,
        f.strictAdminCookie,
        { secret: "sk-any" },
      );
      expect(blocked.status).toBe(400);
      const body = (await blocked.json()) as { error: { code: string } };
      expect(body.error.code).toBe("ssrf_blocked");
    }
  });

  test("V7-2: cooled keys yield 10/10 503, circuit reset restores 50/50 200 within <=1000ms with exact 1 CIRCUIT_RESET event", async () => {
    const soloModel = await expectJson<{ model: { id: string } }>(
      await f.adminReq("POST", "/admin/v1/models", {
        public_id: "v72-solo",
        display_name: "V72 Solo",
        provider_family: "openai",
        capabilities: ["chat"],
        allowed_operations: ["chat"],
      }),
      201,
    );
    await seedModelPriceVersions(f.db, {
      modelId: soloModel.model.id,
      supplierRatesUsd: { input: "1", output: "2" },
      customerRatesUsd: { input: "2", output: "4" },
    });
    const soloCh = await expectJson<{ channel: { id: string } }>(
      await f.adminReq("POST", "/admin/v1/channels", {
        name: "v72-ch",
        provider_preset: "openai",
        base_url: `${f.upstreamOrigin}/ch-a`,
      }),
      201,
    );
    const soloKey = await expectJson<{ channel_key: { id: string } }>(
      await f.adminReq("POST", `/admin/v1/channels/${soloCh.channel.id}/keys`, {
        label: "v72-key",
        secret: "sk-v72",
      }),
      201,
    );
    await expectJson(
      await f.adminReq("POST", "/admin/v1/routes", {
        model_id: soloModel.model.id,
        channel_id: soloCh.channel.id,
        upstream_model_id: "v72-solo",
      }),
      201,
    );

    await f.db`
      UPDATE public.channel_keys
      SET cooldown_until = now() + interval '10 minutes', consecutive_failures = 5, last_error_code = 'rate_limit_429'
      WHERE id = ${soloKey.channel_key.id}::uuid
    `;
    f.gateway.deps.router.recordKeyRateLimit(soloKey.channel_key.id, 600_000);
    await f.gateway.deps.snapshotStore.reload();

    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.orgARawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "v72-solo", messages: [{ role: "user", content: "fail" }] }),
      });
      expect(r.status).toBe(503);
      await r.arrayBuffer();
    }

    const tReset = performance.now();
    const resetBody = await expectJson<{ reset_keys: number; event_id: string }>(
      await f.adminReq("POST", `/admin/v1/channels/${soloCh.channel.id}/circuit/reset`),
      200,
    );
    expect(resetBody.reset_keys).toBe(1);

    await waitFor(async () => {
      const ch = f.gateway.deps.snapshotStore.get().channelsById.get(soloCh.channel.id);
      return ch && f.gateway.deps.router.hasHealthyKey(ch) ? true : null;
    }, 1_000);
    expect(performance.now() - tReset).toBeLessThanOrEqual(1_000);

    for (let i = 0; i < 50; i++) {
      const r = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.orgARawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "v72-solo",
          messages: [{ role: "user", content: `ok-${i}` }],
        }),
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }

    const events = await expectJson<{ items: { id: string; event_type: string }[] }>(
      await f.adminReq(
        "GET",
        `/admin/v1/channels/health/events?channel_id=${soloCh.channel.id}&event_type=CIRCUIT_RESET`,
      ),
      200,
    );
    expect(events.items).toHaveLength(1);
    expect(events.items[0]!.id).toBe(resetBody.event_id);
  });

  test("V7-3: runtime-override DRAINING routes 0/100 to A and 100/100 to B, and resumes >0 after expiry + worker cleanup", async () => {
    const expiresAt = new Date(Date.now() + 2_000).toISOString();
    await expectJson(
      await f.adminReq("PUT", `/admin/v1/channels/${f.channelAId}/runtime-override`, {
        forced_status: "DRAINING",
        reason: "planned maintenance",
        expires_at: expiresAt,
      }),
      200,
    );

    await waitFor(async () => {
      const ch = f.gateway.deps.snapshotStore.get().channelsById.get(f.channelAId);
      return ch?.runtimeOverride?.forcedStatus === "DRAINING" ? true : null;
    }, 2_000);

    const epDuringDrain = await expectJson<{ endpoints: { provider_name: string }[] }>(
      await sendReq(f.clientOrigin, "GET", "/api/v1/models/deepseek/deepseek-v3/endpoints"),
      200,
    );
    expect(epDuringDrain.endpoints.map((e) => e.provider_name)).toEqual(["ch-b"]);

    const beforeA = f.channelHits.get("ch-a") ?? 0;
    const beforeB = f.channelHits.get("ch-b") ?? 0;
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.orgARawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-v3",
          messages: [{ role: "user", content: `drain-${i}` }],
        }),
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    expect((f.channelHits.get("ch-a") ?? 0) - beforeA).toBe(0);
    expect((f.channelHits.get("ch-b") ?? 0) - beforeB).toBe(100);

    await Bun.sleep(2_150);
    const workerHealth = await runChannelHealthJob(f.workerDb, {
      keyring,
      quotaGuard: f.quotaGuard,
      allowPrivateUpstream: true,
      invalidateConfig: async () => {
        await f.consoleApps.deps.invalidator.bumpConfigEpoch();
      },
    });
    expect(workerHealth.expiredOverridesCleaned).toBeGreaterThanOrEqual(1);

    await waitFor(async () => {
      const ch = f.gateway.deps.snapshotStore.get().channelsById.get(f.channelAId);
      return ch && ch.runtimeOverride === null ? true : null;
    }, 2_000);

    const afterExpiryA = f.channelHits.get("ch-a") ?? 0;
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${f.orgARawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-v3",
          messages: [{ role: "user", content: `resume-${i}` }],
        }),
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    expect((f.channelHits.get("ch-a") ?? 0) - afterExpiryA).toBeGreaterThan(0);

    await expectJson(
      await f.adminReq("PUT", `/admin/v1/channels/${f.channelAId}/runtime-override`, {
        forced_status: "NORMAL",
        weight_override: 80,
      }),
      200,
    );
    const delRes = await expectJson<{ deleted: boolean }>(
      await f.adminReq("DELETE", `/admin/v1/channels/${f.channelAId}/runtime-override`),
      200,
    );
    expect(delRes.deleted).toBe(true);
  });

  test("V7-5: discover-models, onboarding preview (3 existing + 12 new), and idempotent apply (12 then 0)", async () => {
    for (let i = 1; i <= 3; i++) {
      const m = await expectJson<{ model: { id: string } }>(
        await f.adminReq("POST", "/admin/v1/models", {
          public_id: `existing-model-${i}`,
          display_name: `Existing ${i}`,
          provider_family: "mock-vendor",
          capabilities: ["chat"],
        }),
        201,
      );
      await expectJson(
        await f.adminReq("POST", "/admin/v1/routes", {
          model_id: m.model.id,
          channel_id: f.channelAId,
          upstream_model_id: `existing-model-${i}`,
        }),
        201,
      );
    }

    const discovered = await expectJson<{
      total: number;
      models: { upstream_model_id: string; already_exists: boolean }[];
    }>(await f.adminReq("POST", `/admin/v1/channels/${f.channelAId}/discover-models`, {}), 200);
    expect(discovered.total).toBe(15);
    expect(discovered.models.filter((m) => m.already_exists)).toHaveLength(3);

    const preview = await expectJson<{
      existing: number;
      to_create: number;
      summary: {
        total: number;
        existing_models: number;
        to_create_models: number;
        existing_routes: number;
        to_create_routes: number;
      };
      items: { upstream_model_id: string; public_id: string }[];
    }>(
      await f.adminReq("POST", "/admin/v1/models/onboarding/preview", {
        channel_id: f.channelAId,
        discover: true,
      }),
      200,
    );
    expect(preview.existing).toBe(3);
    expect(preview.to_create).toBe(12);
    expect(preview.summary).toEqual({
      total: 15,
      existing_models: 3,
      to_create_models: 12,
      existing_routes: 3,
      to_create_routes: 12,
    });

    const applyPayload = {
      channel_id: f.channelAId,
      items: preview.items.map((item) => ({
        upstream_model_id: item.upstream_model_id,
        public_id: item.public_id,
      })),
    };
    const firstApply = await expectJson<{
      created_models: number;
      created_routes: number;
      skipped_models: number;
      skipped_routes: number;
    }>(await f.adminReq("POST", "/admin/v1/models/onboarding/apply", applyPayload), 200);
    expect(firstApply.created_models).toBe(12);
    expect(firstApply.created_routes).toBe(12);
    expect(firstApply.skipped_models).toBe(3);
    expect(firstApply.skipped_routes).toBe(3);

    const secondApply = await expectJson<{
      created_models: number;
      created_routes: number;
      skipped_models: number;
      skipped_routes: number;
    }>(await f.adminReq("POST", "/admin/v1/models/onboarding/apply", applyPayload), 200);
    expect(secondApply.created_models).toBe(0);
    expect(secondApply.created_routes).toBe(0);
    expect(secondApply.skipped_models).toBe(15);
    expect(secondApply.skipped_routes).toBe(15);
  });

  test("V4-6: admin resolves MANUAL_REVIEW async task refunding exact 1_200_000_000 atoms with I1-I6=0, 2nd call 409, and DENY works", async () => {
    const refundTask = await f.seedManualReviewVideoTask("refund");
    const denyTask = await f.seedManualReviewVideoTask("deny");

    const list = await expectJson<{ items: { id: string; charge_cost_atoms: string }[] }>(
      await f.adminReq("GET", "/admin/v1/async-tasks?refund_eligibility=MANUAL_REVIEW"),
      200,
    );
    const listed = list.items.find((t) => t.id === refundTask.taskId);
    expect(listed?.charge_cost_atoms).toBe("1200000000");

    const resolved = await expectJson<{
      action: string;
      refunded: boolean;
      refunded_atoms: string;
      cash_refund_atoms: string;
      grant_refund_atoms: string;
      task: { refund_eligibility: string; refund_tx_id: string | null };
    }>(
      await f.adminReq("POST", `/admin/v1/async-tasks/task_${refundTask.taskId}/resolve`, {
        action: "REFUND",
        reason: "Upstream confirmed render lost",
      }),
      200,
    );
    expect(resolved.action).toBe("REFUND");
    expect(resolved.refunded).toBe(true);
    expect(resolved.refunded_atoms).toBe("1200000000");
    expect(resolved.cash_refund_atoms).toBe("400000000");
    expect(resolved.grant_refund_atoms).toBe("800000000");
    expect(resolved.task.refund_eligibility).toBe("AUTO_REFUNDED");
    expect(resolved.task.refund_tx_id).toBeTruthy();

    const dupRes = await f.adminReq("POST", `/admin/v1/async-tasks/${refundTask.taskId}/resolve`, {
      action: "REFUND",
      reason: "duplicate",
    });
    expect(dupRes.status).toBe(409);

    const denied = await expectJson<{
      action: string;
      task: { refund_eligibility: string };
    }>(
      await f.adminReq("POST", `/admin/v1/async-tasks/${denyTask.taskId}/resolve`, {
        action: "DENY",
        reason: "Prompt violated policy",
      }),
      200,
    );
    expect(denied.action).toBe("DENY");
    expect(denied.task.refund_eligibility).toBe("DENIED_POLICY_OR_CLIENT");
    expect(
      (
        await f.adminReq("POST", `/admin/v1/async-tasks/${denyTask.taskId}/resolve`, {
          action: "DENY",
          reason: "again",
        })
      ).status,
    ).toBe(409);

    await f.assertConserved();
  });

  test("global logs, charges CSV formula escape, balance refresh, health summary/timeseries, action items, analytics, API key tombstone, and client routes", async () => {
    await f.gateway.deps.settlementBatcher.drain();
    await f.gateway.flushRequestLogs();
    await drainUsageDailyRollups(f.workerDb);

    const logs = await expectJson<{ items: { request_id: string; attempts: unknown[] }[] }>(
      await f.adminReq("GET", `/admin/v1/request-logs?organization_id=${f.orgAId}&limit=10`),
      200,
    );
    expect(logs.items.length).toBeGreaterThan(0);
    const sampleReqId = logs.items[0]!.request_id;
    const logDetail = await expectJson<{
      request_log: { request_id: string; attempts: unknown[] };
      charge: { id: string; customer_cost_atoms: string } | null;
    }>(await f.adminReq("GET", `/admin/v1/request-logs/${sampleReqId}`), 200);
    expect(logDetail.request_log.request_id).toBe(sampleReqId);
    expect(logDetail.request_log.attempts.length).toBeGreaterThan(0);
    expect(logDetail.charge).not.toBeNull();

    const charges = await expectJson<{
      items: { id: string; supplier_cost_usd_atoms: string; subsidy_atoms: string }[];
    }>(await f.adminReq("GET", `/admin/v1/charges?organization_id=${f.orgAId}&limit=10`), 200);
    expect(charges.items.length).toBeGreaterThan(0);

    const fromIso = new Date(Date.now() - 86_400_000).toISOString();
    const toIso = new Date(Date.now() + 86_400_000).toISOString();
    const csvRes = await f.adminReq(
      "GET",
      `/admin/v1/charges/export.csv?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&organization_id=${f.orgAId}`,
    );
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain("'=SUM(A1:A2)");

    const dsBal = await expectJson<{
      upstream_balance_snapshot: {
        status: string;
        balances: { currency: string; total: string; granted?: string; topped_up?: string }[];
      };
    }>(await f.adminReq("POST", `/admin/v1/channels/${f.deepseekChId}/balance/refresh`), 200);
    expect(dsBal.upstream_balance_snapshot.status).toBe("ok");
    expect(dsBal.upstream_balance_snapshot.balances).toEqual([
      { currency: "CNY", total: "88.50", granted: "8.50", topped_up: "80.00" },
    ]);

    const unsupportedBal = await expectJson<{
      upstream_balance_snapshot: { status: string; balances: unknown[] };
    }>(await f.adminReq("POST", `/admin/v1/channels/${f.channelAId}/balance/refresh`), 200);
    expect(unsupportedBal.upstream_balance_snapshot.status).toBe("unsupported");
    expect(unsupportedBal.upstream_balance_snapshot.balances).toEqual([]);

    const summary = await expectJson<{
      window: string;
      generated_at_ms: number;
      summary_counts: { healthy: number; degraded: number; open: number; draining: number };
      overall: {
        total_routes: number;
        sampled_routes: number;
        attempts_total: number;
        complete_rate: number | null;
      };
      routes: {
        model: string;
        channel_id: string;
        attempts_total: number;
        complete_rate: number | null;
        timeline: { bucket_start: string; attempts: number }[];
      }[];
      items: {
        channel_id: string;
        keys: { total: number };
        key_details: { id: string; label: string; secret_hint: string }[];
        timeline: { bucket_start: string }[];
        failures: { rate_limited_429: number; upstream_5xx: number };
      }[];
    }>(await f.adminReq("GET", "/admin/v1/channels/health/summary?window=1h"), 200);
    expect(summary.window).toBe("1h");
    expect(summary.generated_at_ms).toBeGreaterThan(0);
    expect(summary.overall.total_routes).toBeGreaterThanOrEqual(2);
    expect(summary.overall.attempts_total).toBeGreaterThan(0);
    const chAItem = summary.items.find((item) => item.channel_id === f.channelAId);
    expect(chAItem).toBeDefined();
    expect(chAItem!.timeline).toHaveLength(30);
    expect(chAItem!.key_details.length).toBeGreaterThanOrEqual(1);
    expect(typeof chAItem!.failures.rate_limited_429).toBe("number");
    const dsRoute = summary.routes.find(
      (r) => r.model === "deepseek/deepseek-v3" && r.channel_id === f.channelAId,
    );
    expect(dsRoute).toBeDefined();
    expect(dsRoute!.timeline).toHaveLength(30);
    expect(dsRoute!.attempts_total).toBeGreaterThan(0);

    const modelFiltered = await expectJson<{ routes: { model: string }[] }>(
      await f.adminReq(
        "GET",
        "/admin/v1/channels/health/summary?window=1h&model=deepseek%2Fdeepseek-v3",
      ),
      200,
    );
    expect(modelFiltered.routes.length).toBeGreaterThanOrEqual(2);
    expect(modelFiltered.routes.every((r) => r.model === "deepseek/deepseek-v3")).toBe(true);

    const tsHealth = await expectJson<{
      bucket: string;
      granularity: string;
      items: {
        request_count: number;
        attempts_total: number;
        complete_deliveries: number;
        complete_rate: number | null;
      }[];
    }>(
      await f.adminReq(
        "GET",
        `/admin/v1/channels/health/timeseries?channel_id=${f.channelAId}&window=1h&granularity=minute`,
      ),
      200,
    );
    expect(tsHealth.granularity).toBe("minute");
    expect(tsHealth.items.length).toBeGreaterThan(0);
    expect(tsHealth.items[0]!.attempts_total).toBeGreaterThan(0);

    await f.db`
      INSERT INTO public.usage_monitor_findings (
        organization_id, api_key_id, rule_code, severity, status, window_start, window_end, metrics
      )
      VALUES (
        ${f.orgAId}::uuid, ${f.orgAKeyId}::uuid, 'ERROR_BURST', 'WARN', 'OPEN',
        now() - interval '5 minutes', now(), '{"errors": 25}'::jsonb
      )
    `;
    const actionItems = await expectJson<{
      counts: { open_usage_monitor_findings: number };
      open_usage_monitor_findings: { rule_code: string }[];
    }>(await f.adminReq("GET", "/admin/v1/overview/action-items"), 200);
    expect(actionItems.counts.open_usage_monitor_findings).toBeGreaterThanOrEqual(1);

    for (const groupBy of ["day", "model", "channel", "org", "currency"] as const) {
      const analytics = await expectJson<{
        group_by: string;
        timeseries: unknown[];
        breakdown: { key: string; request_count: string }[];
      }>(await f.adminReq("GET", `/admin/v1/analytics/timeseries?group_by=${groupBy}`), 200);
      expect(analytics.group_by).toBe(groupBy);
      expect(analytics.breakdown.length).toBeGreaterThan(0);
    }

    const clientEps = await expectJson<{ endpoints: { provider_name: string; zdr: boolean }[] }>(
      await sendReq(f.clientOrigin, "GET", "/api/v1/models/deepseek/deepseek-v3/endpoints"),
      200,
    );
    expect(clientEps.endpoints.map((e) => e.provider_name).sort()).toEqual(["ch-a", "ch-b"]);

    const clientLogs = await expectJson<{
      items: { request_id: string; attempts: Record<string, unknown>[] }[];
    }>(
      await sendReq(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${f.orgAId}/request-logs`,
        f.clientCookieA,
      ),
      200,
    );
    expect(clientLogs.items.length).toBeGreaterThan(0);
    expect(clientLogs.items[0]!.attempts[0]).not.toHaveProperty("channel_key_hint");
    expect(clientLogs.items[0]!.attempts[0]).not.toHaveProperty("channel_id");

    const clientLogDetail = await expectJson<{ request_log: { request_id: string } }>(
      await sendReq(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${f.orgAId}/request-logs/${sampleReqId}`,
        f.clientCookieA,
      ),
      200,
    );
    expect(clientLogDetail.request_log.request_id).toBe(sampleReqId);
    expect(
      (
        await sendReq(
          f.clientOrigin,
          "GET",
          `/api/v1/orgs/${f.orgAId}/request-logs/${sampleReqId}`,
          f.clientCookieB,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await sendReq(
          f.clientOrigin,
          "GET",
          `/api/v1/orgs/${f.orgBId}/request-logs/${sampleReqId}`,
          f.clientCookieB,
        )
      ).status,
    ).toBe(404);

    const orgATaskId = fastUuidV7();
    await f.db`
      INSERT INTO public.async_tasks (
        id, request_id, organization_id, model_public_id, operation, upstream_task_id, status
      )
      VALUES (
        ${orgATaskId}::uuid, ${fastUuidV7()}::uuid, ${f.orgAId}::uuid,
        'sora-2', 'videos', 'secret-upstream-id-123', 'QUEUED'
      )
    `;
    const clientTasks = await expectJson<{ items: Record<string, unknown>[] }>(
      await sendReq(f.clientOrigin, "GET", `/api/v1/orgs/${f.orgAId}/async-tasks`, f.clientCookieA),
      200,
    );
    expect(clientTasks.items).toHaveLength(1);
    expect(clientTasks.items[0]!.id).toBe(`task_${orgATaskId}`);
    expect(clientTasks.items[0]).not.toHaveProperty("upstream_task_id");

    const keyList = await expectJson<{ items: { id: string }[] }>(
      await f.adminReq("GET", `/admin/v1/api-keys?organization_id=${f.orgAId}&q=prod-key`),
      200,
    );
    expect(keyList.items.some((k) => k.id === f.orgAKeyId)).toBe(true);

    const patchedKey = await expectJson<{ api_key: { tags: string[]; rpm_limit: number } }>(
      await f.adminReq("PATCH", `/admin/v1/api-keys/${f.orgAKeyId}`, {
        tags: ["emergency-watch"],
        rpm_limit: 500,
      }),
      200,
    );
    expect(patchedKey.api_key.tags).toEqual(["emergency-watch"]);
    expect(patchedKey.api_key.rpm_limit).toBe(500);

    await expectJson(await f.adminReq("DELETE", `/admin/v1/api-keys/${f.orgAKeyId}`), 200);
    const blockedAfterRevoke = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${f.orgARawKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek/deepseek-v3",
        messages: [{ role: "user", content: "revoked" }],
      }),
    });
    expect(blockedAfterRevoke.status).toBe(401);

    await f.assertConserved();
  });
});
