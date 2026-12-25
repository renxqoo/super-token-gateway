import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drainUsageDailyRollups, reconcileAsyncTaskRefund } from "@gateway/billing";
import type { InferenceLogAttempt } from "@gateway/db";
import { runAsyncTasksJob, runBillingMaintenance } from "../../apps/worker/src/index.ts";
import { createAsyncParityFixture, keyring } from "./v6-async-parity-fixture.ts";

let f!: Awaited<ReturnType<typeof createAsyncParityFixture>>;

beforeAll(async () => {
  f = await createAsyncParityFixture();
});

afterAll(async () => {
  await f?.stop();
});

describe("T7.1 Golden Verification Vectors (V4, V4.2, V6, Overrides)", () => {
  test("V4-1: FAILED + UPSTREAM_SYSTEM under 20 concurrent retries executes strictly 1 CHARGE_REFUND with exact cash/grant split and I1-I6=0", async () => {
    const task = await f.createSplitFundedVideoTask("v4-1");
    f.videoTasks.set(task.upstreamTaskId, {
      status: "failed",
      failure_category: "UPSTREAM_SYSTEM",
      upstream_billed: false,
      error: { code: "internal_error", message: "render node crashed" },
    });

    await f.db`
      UPDATE public.async_tasks
      SET status = 'FAILED', failure_category = 'UPSTREAM_SYSTEM', upstream_billed = false, completed_at = now()
      WHERE id = ${task.taskUuid}::uuid
    `;

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        reconcileAsyncTaskRefund(f.workerDb, f.quotaGuard, task.publicTaskId),
      ),
    );
    expect(results.filter((r) => r?.refunded === true)).toHaveLength(1);

    const [taskRow] = await f.db<{ refund_eligibility: string; refund_tx_id: string | null }[]>`
      SELECT refund_eligibility, refund_tx_id FROM public.async_tasks WHERE id = ${task.taskUuid}::uuid
    `;
    expect(taskRow?.refund_eligibility).toBe("AUTO_REFUNDED");
    expect(taskRow?.refund_tx_id).toBeTruthy();

    const refundTxs = await f.db<
      { id: string; cash_delta_atoms: string; grant_delta_atoms: string }[]
    >`
      SELECT id, cash_delta_atoms::text, grant_delta_atoms::text
      FROM public.wallet_transactions
      WHERE organization_id = ${task.orgId}::uuid AND kind = 'CHARGE_REFUND'
    `;
    expect(refundTxs).toHaveLength(1);
    expect(BigInt(refundTxs[0]!.cash_delta_atoms)).toBe(400_000_000n);
    expect(BigInt(refundTxs[0]!.grant_delta_atoms)).toBe(800_000_000n);

    const [wallet] = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${task.orgId}::uuid
    `;
    expect(BigInt(wallet!.cash_atoms)).toBe(400_000_000n);

    const [refundGrant] = await f.db<{ remaining_atoms: string; expires_at: string | null }[]>`
      SELECT remaining_atoms::text, expires_at::text
      FROM public.wallet_grants
      WHERE organization_id = ${task.orgId}::uuid
        AND source = 'ADMIN_GRANT'
        AND reference_id = ${task.chargeId}
    `;
    expect(BigInt(refundGrant!.remaining_atoms)).toBe(800_000_000n);
    expect(refundGrant!.expires_at).toBeNull();

    const [charge] = await f.db<{ refunded_atoms: string }[]>`
      SELECT refunded_atoms::text FROM public.usage_charges WHERE id = ${task.chargeId}::uuid
    `;
    expect(BigInt(charge!.refunded_atoms)).toBe(1_200_000_000n);

    const [rollup] = await f.db<{ refunded_atoms: string }[]>`
      SELECT coalesce(sum(refunded_atoms), 0)::text AS refunded_atoms
      FROM public.usage_daily_rollups
      WHERE organization_id = ${task.orgId}::uuid
    `;
    expect(BigInt(rollup!.refunded_atoms)).toBe(1_200_000_000n);
    await f.assertConserved();
  });

  test("V4-2: FAILED + TIMEOUT via worker job and 10 concurrent retries refunds exact 1_200_000_000 once", async () => {
    const task = await f.createSplitFundedVideoTask("v4-2");
    f.videoTasks.set(task.upstreamTaskId, {
      status: "failed",
      error_code: "generation_timeout",
      upstream_billed: false,
    });

    const jobResult = await runAsyncTasksJob(f.workerDb, {
      keyring,
      quotaGuard: f.quotaGuard,
      allowPrivateUpstream: true,
    });
    expect(jobResult.tasksPolled).toBeGreaterThanOrEqual(1);
    expect(jobResult.tasksRefunded).toBeGreaterThanOrEqual(1);

    await Promise.all(
      Array.from({ length: 10 }, () =>
        reconcileAsyncTaskRefund(f.workerDb, f.quotaGuard, task.taskUuid),
      ),
    );

    const refundTxs = await f.db<{ id: string }[]>`
      SELECT id FROM public.wallet_transactions
      WHERE organization_id = ${task.orgId}::uuid AND kind = 'CHARGE_REFUND'
    `;
    expect(refundTxs).toHaveLength(1);

    const [charge] = await f.db<{ refunded_atoms: string }[]>`
      SELECT refunded_atoms::text FROM public.usage_charges WHERE id = ${task.chargeId}::uuid
    `;
    expect(BigInt(charge!.refunded_atoms)).toBe(1_200_000_000n);
    await f.assertConserved();
  });

  test("V4-3: POST /v1/videos/:taskId/cancel marks CANCELLED + DENIED_USER_CANCELLED with 0 refund", async () => {
    const task = await f.createSplitFundedVideoTask("v4-3");
    const cancelRes = await fetch(`${f.gatewayBaseUrl}/v1/videos/${task.publicTaskId}/cancel`, {
      method: "POST",
      headers: { authorization: `Bearer ${task.rawKey}` },
    });
    expect(cancelRes.status).toBe(200);
    const body = (await cancelRes.json()) as {
      status: string;
      user_cancelled: boolean;
      refund_eligibility: string;
    };
    expect(body.status).toBe("CANCELLED");
    expect(body.user_cancelled).toBe(true);
    expect(body.refund_eligibility).toBe("DENIED_USER_CANCELLED");
    expect(f.cancelledUpstreamIds.has(task.upstreamTaskId)).toBe(true);

    const recon = await reconcileAsyncTaskRefund(f.workerDb, f.quotaGuard, task.taskUuid);
    expect(recon?.refunded).toBe(false);

    const [charge] = await f.db<{ refunded_atoms: string }[]>`
      SELECT refunded_atoms::text FROM public.usage_charges WHERE id = ${task.chargeId}::uuid
    `;
    expect(BigInt(charge!.refunded_atoms)).toBe(0n);
    await f.assertConserved();
  });

  test("V4-4, V4-5, V4-6: CONTENT_POLICY, INVALID_INPUT, UPSTREAM_BILLED, and UNKNOWN enforce exact refund denial/manual review", async () => {
    const tPolicy = await f.createSplitFundedVideoTask("v4-4a");
    const tInvalid = await f.createSplitFundedVideoTask("v4-4b");
    const tBilled = await f.createSplitFundedVideoTask("v4-5");
    const tUnknown = await f.createSplitFundedVideoTask("v4-6");

    f.videoTasks.set(tPolicy.upstreamTaskId, {
      status: "failed",
      error_code: "content_policy_violation",
    });
    f.videoTasks.set(tInvalid.upstreamTaskId, {
      status: "failed",
      error_code: "invalid_prompt_dimensions",
    });
    f.videoTasks.set(tBilled.upstreamTaskId, {
      status: "failed",
      upstream_billed: true,
      error_code: "partial_render",
    });
    f.videoTasks.set(tUnknown.upstreamTaskId, { status: "failed" });

    const poll = async (rawKey: string, publicTaskId: string) => {
      const r = await fetch(`${f.gatewayBaseUrl}/v1/videos/${publicTaskId}`, {
        headers: { authorization: `Bearer ${rawKey}` },
      });
      expect(r.status).toBe(200);
      return (await r.json()) as {
        status: string;
        failure_category: string;
        refund_eligibility: string;
      };
    };

    const rPolicy = await poll(tPolicy.rawKey, tPolicy.publicTaskId);
    expect(rPolicy.status).toBe("FAILED");
    expect(rPolicy.failure_category).toBe("CONTENT_POLICY");
    expect(rPolicy.refund_eligibility).toBe("DENIED_POLICY_OR_CLIENT");

    const rInvalid = await poll(tInvalid.rawKey, tInvalid.publicTaskId);
    expect(rInvalid.status).toBe("FAILED");
    expect(rInvalid.failure_category).toBe("INVALID_INPUT");
    expect(rInvalid.refund_eligibility).toBe("DENIED_POLICY_OR_CLIENT");

    const rBilled = await poll(tBilled.rawKey, tBilled.publicTaskId);
    expect(rBilled.status).toBe("FAILED");
    expect(rBilled.failure_category).toBe("UPSTREAM_BILLED");
    expect(rBilled.refund_eligibility).toBe("DENIED_UPSTREAM_BILLED");

    const rUnknown = await poll(tUnknown.rawKey, tUnknown.publicTaskId);
    expect(rUnknown.status).toBe("FAILED");
    expect(rUnknown.failure_category).toBe("UNKNOWN");
    expect(rUnknown.refund_eligibility).toBe("MANUAL_REVIEW");

    for (const t of [tPolicy, tInvalid, tBilled, tUnknown]) {
      const [c] = await f.db<{ refunded_atoms: string }[]>`
        SELECT refunded_atoms::text FROM public.usage_charges WHERE id = ${t.chargeId}::uuid
      `;
      expect(BigInt(c!.refunded_atoms)).toBe(0n);
    }
    await f.assertConserved();
  });

  test("V4.2: fallback_subsidy_policy absorbs $0.15/req for requests 1-6 ($0.90/hr cap), charges $0.30 on request 7, and rejects unaffordable unsubsidized fallback with 402", async () => {
    const org = await f.seedOrg({ slug: "v42-sub", cashAtoms: 5_000_000_000n });
    const reqIds: string[] = [];

    for (let i = 0; i < 7; i++) {
      const res = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${org.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "subsidy-chat",
          messages: [{ role: "user", content: `req-${i + 1}` }],
        }),
      });
      expect(res.status).toBe(200);
      await res.arrayBuffer();
      reqIds.push(res.headers.get("x-request-id")!);
    }
    await f.gateway.deps.settlementBatcher.drain();

    for (let i = 0; i < 7; i++) {
      const [row] = await f.db<
        {
          customer_cost_atoms: string;
          supplier_cost_usd_atoms: string;
          subsidy_atoms: string;
          channel_id: string;
        }[]
      >`
        SELECT customer_cost_atoms::text, supplier_cost_usd_atoms::text, subsidy_atoms::text, channel_id
        FROM public.usage_charges
        WHERE request_id = ${reqIds[i]!}::uuid
      `;
      expect(row!.channel_id).toBe(f.subsidyChBId);
      expect(BigInt(row!.supplier_cost_usd_atoms)).toBe(220_000_000n);
      if (i < 6) {
        expect(BigInt(row!.customer_cost_atoms)).toBe(150_000_000n);
        expect(BigInt(row!.subsidy_atoms)).toBe(150_000_000n);
      } else {
        expect(BigInt(row!.customer_cost_atoms)).toBe(300_000_000n);
        expect(BigInt(row!.subsidy_atoms)).toBe(0n);
      }
    }

    await drainUsageDailyRollups(f.workerDb);
    const [rollup] = await f.db<{ subsidy_atoms: string }[]>`
      SELECT coalesce(sum(subsidy_atoms), 0)::text AS subsidy_atoms
      FROM public.usage_daily_rollups
      WHERE organization_id = ${org.orgId}::uuid
    `;
    expect(BigInt(rollup!.subsidy_atoms)).toBe(900_000_000n);

    const lowOrg = await f.seedOrg({ slug: "v42-low", cashAtoms: 1_100_000_000n });
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${lowOrg.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "subsidy-chat", messages: [{ role: "user", content: "x" }] }),
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    await f.gateway.deps.settlementBatcher.drain();
    const hitsBefore402 = f.channelHits.get("subsidy-b") ?? 0;
    const rejected = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${lowOrg.rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "subsidy-chat", messages: [{ role: "user", content: "cap" }] }),
    });
    expect(rejected.status).toBe(402);
    expect(f.channelHits.get("subsidy-b") ?? 0).toBe(hitsBefore402);
    await f.assertConserved();
  });

  test("V6-1 & V6-2: 200 concurrent metadata reads (0 drift vs PG) and 50/50 cross-tenant generation 404 isolation", async () => {
    const orgA = await f.seedOrg({
      slug: "v6-a",
      cashAtoms: 2_000_000_000n,
      grantAtoms: 500_000_000n,
      subAtoms: 500_000_000n,
      tags: ["team-alpha", "prod"],
      spendLimitAtoms: 1_000_000_000n,
      spendLimitWindow: "LIFETIME",
    });
    const orgB = await f.seedOrg({ slug: "v6-b", cashAtoms: 2_000_000_000n });

    const chatRes = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${orgA.rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek/deepseek-flash",
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as { id: string };
    const reqId = chatRes.headers.get("x-request-id")!;
    await f.gateway.deps.settlementBatcher.drain();

    const [chargeRow] = await f.db<
      { id: string; customer_cost_atoms: string; response_id: string | null }[]
    >`
      SELECT id, customer_cost_atoms::text, response_id
      FROM public.usage_charges
      WHERE request_id = ${reqId}::uuid
    `;
    expect(chargeRow!.response_id).toBe(chatJson.id);
    const expectedCost = BigInt(chargeRow!.customer_cost_atoms);

    const endpoints = [
      "/v1/key",
      "/v1/auth/key",
      "/v1/credits",
      "/v1/models/deepseek/deepseek-flash/endpoints",
    ];
    for (const ep of endpoints) {
      const warm = await fetch(`${f.gatewayBaseUrl}${ep}`, {
        headers: { authorization: `Bearer ${orgA.rawKey}` },
      });
      expect(warm.status).toBe(200);
    }

    for (const ep of endpoints) {
      const latencies: number[] = [];
      const responses = await Promise.all(
        Array.from({ length: 200 }, async () => {
          const t0 = performance.now();
          const r = await fetch(`${f.gatewayBaseUrl}${ep}`, {
            headers: { authorization: `Bearer ${orgA.rawKey}` },
          });
          const body = await r.json();
          latencies.push(performance.now() - t0);
          return { status: r.status, body };
        }),
      );
      expect(responses.every((r) => r.status === 200)).toBe(true);
      latencies.sort((a, b) => a - b);
      const p99 = latencies[Math.floor(latencies.length * 0.99)]!;
      expect(p99).toBeLessThanOrEqual(50);

      const warmLatencies: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        const r = await fetch(`${f.gatewayBaseUrl}${ep}`, {
          headers: { authorization: `Bearer ${orgA.rawKey}` },
        });
        expect(r.status).toBe(200);
        await r.arrayBuffer();
        warmLatencies.push(performance.now() - t0);
      }
      warmLatencies.sort((a, b) => a - b);
      expect(warmLatencies[Math.floor(warmLatencies.length * 0.99)]!).toBeLessThanOrEqual(15);

      if (ep === "/v1/credits") {
        const sample = (responses[0]!.body as { data: Record<string, unknown> }).data;
        expect(BigInt(String(sample.total_credits_atoms))).toBe(3_000_000_000n);
        expect(BigInt(String(sample.total_usage_atoms))).toBe(expectedCost);
        expect(BigInt(String(sample.available_atoms))).toBe(3_000_000_000n - expectedCost);
        expect(BigInt(String(sample.cash_atoms))).toBe(2_000_000_000n);
        expect(BigInt(String(sample.grant_remaining_atoms))).toBe(500_000_000n);
        expect(BigInt(String(sample.subscription_remaining_atoms))).toBe(
          500_000_000n - expectedCost,
        );
        expect(sample.frozen_debt).toBe(false);
      }
      if (ep === "/v1/key" || ep === "/v1/auth/key") {
        const sample = (responses[0]!.body as { data: Record<string, unknown> }).data;
        expect(BigInt(String(sample.usage_atoms))).toBe(expectedCost);
        expect(BigInt(String(sample.limit_remaining_atoms))).toBe(1_000_000_000n - expectedCost);
        expect(sample.tags).toEqual(["team-alpha", "prod"]);
      }
      if (ep.endsWith("/endpoints")) {
        const data = (
          responses[0]!.body as { data: { id: string; endpoints: { provider_name: string }[] } }
        ).data;
        expect(data.id).toBe("deepseek/deepseek-flash");
        expect(data.endpoints.map((e) => e.provider_name).sort()).toEqual(["drain-a", "drain-b"]);
      }
    }

    const genByReq = await fetch(
      `${f.gatewayBaseUrl}/v1/generation?id=${encodeURIComponent(reqId)}`,
      {
        headers: { authorization: `Bearer ${orgA.rawKey}` },
      },
    );
    expect(genByReq.status).toBe(200);
    const genByReqJson = (await genByReq.json()) as {
      data: { total_cost_atoms: string; response_id: string };
    };
    expect(BigInt(genByReqJson.data.total_cost_atoms)).toBe(expectedCost);
    expect(genByReqJson.data.response_id).toBe(chatJson.id);

    const genByResp = await fetch(
      `${f.gatewayBaseUrl}/v1/generations/${encodeURIComponent(chatJson.id)}`,
      { headers: { authorization: `Bearer ${orgA.rawKey}` } },
    );
    expect(genByResp.status).toBe(200);
    const genByRespJson = (await genByResp.json()) as {
      data: { total_cost_atoms: string; request_id: string };
    };
    expect(BigInt(genByRespJson.data.total_cost_atoms)).toBe(expectedCost);
    expect(genByRespJson.data.request_id).toBe(reqId);

    const crossResults = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => {
        const path =
          idx % 2 === 0
            ? `/v1/generation?id=${encodeURIComponent(reqId)}`
            : `/v1/generations/${encodeURIComponent(chatJson.id)}`;
        return fetch(`${f.gatewayBaseUrl}${path}`, {
          headers: { authorization: `Bearer ${orgB.rawKey}` },
        }).then((r) => r.status);
      }),
    );
    expect(crossResults.filter((s) => s === 404)).toHaveLength(50);
  });

  test("V6-4: 3 failover errors (429, 503, 502) + 4th 200 records exact 4 attempts and links charge_id", async () => {
    const org = await f.seedOrg({ slug: "v6-4", cashAtoms: 2_000_000_000n, tags: ["key-tag"] });
    const res = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${org.rawKey}`,
        "content-type": "application/json",
        "http-referer": "https://app.example.test",
        "x-title": "Eval Suite",
        "x-gateway-tags": "req-tag",
      },
      body: JSON.stringify({
        model: "failover-chain",
        messages: [{ role: "user", content: "retry chain" }],
      }),
    });
    expect(res.status).toBe(200);
    const reqId = res.headers.get("x-request-id")!;
    await res.arrayBuffer();
    await f.gateway.deps.settlementBatcher.drain();
    await f.gateway.flushRequestLogs();

    const [charge] = await f.db<{ id: string }[]>`
      SELECT id FROM public.usage_charges WHERE request_id = ${reqId}::uuid
    `;
    const [logRow] = await f.db<
      {
        charge_id: string | null;
        channel_id: string | null;
        http_status: number;
        app_referer: string | null;
        app_title: string | null;
        tags: string[];
        attempts: InferenceLogAttempt[] | string;
      }[]
    >`
      SELECT charge_id, channel_id, http_status, app_referer, app_title, tags, attempts
      FROM public.inference_request_logs
      WHERE request_id = ${reqId}::uuid
    `;
    expect(logRow).toBeDefined();
    expect(logRow!.charge_id).toBe(charge!.id);
    expect(logRow!.channel_id).toBe(f.okChId);
    expect(logRow!.http_status).toBe(200);
    expect(logRow!.app_referer).toBe("https://app.example.test");
    expect(logRow!.app_title).toBe("Eval Suite");
    expect(logRow!.tags).toEqual(["key-tag", "req-tag"]);
    const attempts =
      typeof logRow!.attempts === "string"
        ? (JSON.parse(logRow!.attempts) as InferenceLogAttempt[])
        : logRow!.attempts;
    expect(attempts).toHaveLength(4);
    expect(attempts.map((a) => a.status)).toEqual([429, 503, 502, 200]);
    expect(attempts.map((a) => a.channel_id)).toEqual([
      f.fail429ChId,
      f.fail503ChId,
      f.fail502ChId,
      f.okChId,
    ]);
  });

  test("V6-3: INFERENCE_LOG_MODE=full captures 1,000/1,000 requests with 0 dropped", async () => {
    const org = await f.seedOrg({ slug: "v6-3", cashAtoms: 50_000_000_000n });
    const droppedBefore = f.gateway.deps.metrics.getRequestLogDropped();

    const total = 1_000;
    const batchSize = 20;
    for (let offset = 0; offset < total; offset += batchSize) {
      const results = await Promise.all(
        Array.from({ length: batchSize }, (_, i) =>
          fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${org.rawKey}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: "deepseek/deepseek-flash",
              messages: [{ role: "user", content: `m-${offset + i}` }],
            }),
          }).then(async (r) => {
            await r.arrayBuffer();
            return r.status;
          }),
        ),
      );
      expect(results.every((s) => s === 200)).toBe(true);
    }

    await f.gateway.deps.settlementBatcher.drain();
    await f.gateway.flushRequestLogs();

    const [cnt] = await f.db<{ total: string }[]>`
      SELECT count(*)::text AS total
      FROM public.inference_request_logs
      WHERE organization_id = ${org.orgId}::uuid
    `;
    expect(Number(cnt!.total)).toBe(1_000);
    expect(f.gateway.deps.metrics.getRequestLogDropped()).toBe(droppedBefore);
    await f.assertConserved();
  });

  test("channel_runtime_overrides DRAINING routes 0/100 to A and 100/100 to B, allowed_operations rejects unsupported ops, and maintenance ensures request log partitions", async () => {
    const org = await f.seedOrg({ slug: "v7-override", cashAtoms: 10_000_000_000n });

    const unsupportedRes = await fetch(`${f.gatewayBaseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { authorization: `Bearer ${org.rawKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek/deepseek-flash", input: "hello" }),
    });
    expect(unsupportedRes.status).toBe(400);
    const unsupportedJson = (await unsupportedRes.json()) as { error?: { code?: string } };
    expect(unsupportedJson.error?.code).toBe("operation_not_supported");

    await f.db`
      INSERT INTO public.channel_runtime_overrides (channel_id, forced_status, reason, expires_at)
      VALUES (${f.drainChAId}::uuid, 'DRAINING', 'maintenance', now() + interval '1 hour')
      ON CONFLICT (channel_id) DO UPDATE SET forced_status = 'DRAINING', expires_at = now() + interval '1 hour'
    `;
    await f.gateway.deps.snapshotStore.reload();

    const epRes = await fetch(`${f.gatewayBaseUrl}/v1/models/deepseek/deepseek-flash/endpoints`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(epRes.status).toBe(200);
    const epJson = (await epRes.json()) as { data: { endpoints: { provider_name: string }[] } };
    expect(epJson.data.endpoints.map((e) => e.provider_name)).toEqual(["drain-b"]);

    const beforeA = f.channelHits.get("drain-a") ?? 0;
    const beforeB = f.channelHits.get("drain-b") ?? 0;
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`${f.gatewayBaseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${org.rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-flash",
          messages: [{ role: "user", content: `d-${i}` }],
        }),
      });
      expect(r.status).toBe(200);
      await r.arrayBuffer();
    }
    expect((f.channelHits.get("drain-a") ?? 0) - beforeA).toBe(0);
    expect((f.channelHits.get("drain-b") ?? 0) - beforeB).toBe(100);

    const maint = await runBillingMaintenance(f.workerDb, f.quotaGuard, {
      partitionRunwayMonths: 3,
      requestLogRetentionDays: 30,
    });
    expect(maint.partitionRunwayMonths).toBeGreaterThanOrEqual(3);
    const logParts = await f.db<{ relname: string }[]>`
      SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class p ON p.oid = i.inhparent
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE p.relname = 'inference_request_logs'
    `;
    expect(logParts.length).toBeGreaterThanOrEqual(4);
    await f.assertConserved();
  });
});
