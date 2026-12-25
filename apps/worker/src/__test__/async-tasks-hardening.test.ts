import { describe, expect, test } from "bun:test";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { runAsyncTasksJob } from "../async-tasks-job.ts";

const TEST_KEYRING = parseEncryptionKeyring(
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
);

describe("Worker async-tasks starvation, timeout sweep, and batch-once calibration", () => {
  test("head-of-line starvation recovery touches updated_at on decrypt error, upstream error, unparseable body, and unchanged status, and routes batches poll URL", async () => {
    const requestedPaths: string[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        requestedPaths.push(path);
        if (path.endsWith("/err-job")) return new Response("boom", { status: 500 });
        if (path.endsWith("/bad-json")) return Response.json({ unrelated: true });
        return Response.json({ status: "processing" });
      },
    });

    const otherKeyring = parseEncryptionKeyring(
      "v1:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    );
    const chId = "01960000-0000-7000-8000-000000000960";
    const keyOk = "01960000-0000-7000-8000-000000000961";
    const keyBad = "01960000-0000-7000-8000-000000000962";
    const goodSecret = encryptWithKeyring("sk-ok", TEST_KEYRING, `channel_key:${chId}:${keyOk}`);
    const badSecret = encryptWithKeyring("sk-bad", otherKeyring, `channel_key:${chId}:${keyBad}`);

    const tDecrypt = "01960000-0000-7000-8000-000000000971";
    const tUpstreamErr = "01960000-0000-7000-8000-000000000972";
    const tUnparseable = "01960000-0000-7000-8000-000000000973";
    const tStillProcessing = "01960000-0000-7000-8000-000000000974";
    const touchedIds: string[] = [];

    const mockDb = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("WHERE t.status IN ('QUEUED', 'PROCESSING')")) {
          return [
            {
              id: tDecrypt,
              operation: "videos",
              status: "PROCESSING",
              channel_id: chId,
              channel_key_id: keyBad,
              upstream_task_id: "dec-job",
              provider_preset: "openai",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: badSecret,
            },
            {
              id: tUpstreamErr,
              operation: "videos",
              status: "PROCESSING",
              channel_id: chId,
              channel_key_id: keyOk,
              upstream_task_id: "err-job",
              provider_preset: "openai",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: goodSecret,
            },
            {
              id: tUnparseable,
              operation: "videos",
              status: "PROCESSING",
              channel_id: chId,
              channel_key_id: keyOk,
              upstream_task_id: "bad-json",
              provider_preset: "openai",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: goodSecret,
            },
            {
              id: tStillProcessing,
              operation: "batches",
              status: "PROCESSING",
              channel_id: chId,
              channel_key_id: keyOk,
              upstream_task_id: "batch-job-9",
              provider_preset: "openai",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: goodSecret,
            },
          ];
        }
        if (q.startsWith("UPDATE public.async_tasks SET updated_at = now()")) {
          touchedIds.push(String(values[0]));
          return [];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    try {
      const summary = await runAsyncTasksJob(mockDb, {
        quotaGuard: null,
        keyring: TEST_KEYRING,
        allowPrivateUpstream: true,
      });
      expect(summary.tasksPolled).toBe(3);
      expect(summary.tasksUpdated).toBe(0);
      expect(touchedIds).toEqual([tDecrypt, tUpstreamErr, tUnparseable, tStillProcessing]);
      expect(requestedPaths).toContain("/v1/batches/batch-job-9");
    } finally {
      upstream.stop(true);
    }
  });

  test("timeout sweep marks stale active tasks FAILED/TIMEOUT and triggers auto-refund reconciliation", async () => {
    const orgId = "01960000-0000-7000-8000-000000000981";
    const taskId = "01960000-0000-7000-8000-000000000982";
    const chargeId = "01960000-0000-7000-8000-000000000983";
    const nowMs = Date.parse("2026-06-10T12:00:00.000Z");
    const timeoutQueries: { sql: string; values: unknown[] }[] = [];
    let taskTimedOut = false;
    let refundApplied = false;

    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("failure_category = 'TIMEOUT'")) {
        timeoutQueries.push({ sql: q, values });
        taskTimedOut = true;
        return [{ id: taskId }];
      }
      if (q.includes("SELECT organization_id FROM public.async_tasks")) {
        return [{ organization_id: orgId }];
      }
      if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "1000000000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
        return [
          {
            id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            model_id: "01960000-0000-7000-8000-000000000984",
            channel_id: null,
            member_user_id: null,
            customer_currency: "USD",
            customer_cost_atoms: "500000000",
            cash_deducted_atoms: "500000000",
            refunded_atoms: "0",
            day: "2026-06-10",
            created_at_iso: "2026-06-10T01:00:00.000000Z",
          },
        ];
      }
      if (q.includes("SELECT id FROM public.usage_charges")) {
        return [{ id: chargeId }];
      }
      if (q.includes("INSERT INTO public.wallet_transactions")) {
        refundApplied = true;
        return [{ id: "01960000-0000-7000-8000-000000000985" }];
      }
      if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "1500000000",
            balance_version: "2",
            frozen_debt: false,
            hydrated_as_of_ms: String(nowMs),
            grant_atoms: "0",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      return [];
    };

    const unsafeFn = async (sqlText: string, params?: unknown[]) => {
      if (sqlText.includes("SELECT") && sqlText.includes("FROM public.async_tasks")) {
        return [
          {
            id: taskId,
            request_id: "01960000-0000-7000-8000-000000000986",
            charge_id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            channel_id: null,
            channel_key_id: null,
            model_public_id: "sora-2",
            operation: "videos",
            upstream_task_id: "stale-job",
            status: "FAILED",
            user_cancelled: false,
            upstream_billed: false,
            failure_category: "TIMEOUT",
            refund_eligibility: "PENDING",
            refund_tx_id: null,
            result_json: null,
            created_at: "2026-06-10T01:00:00.000000Z",
            updated_at: "2026-06-10T12:00:00.000Z",
            completed_at: "2026-06-10T12:00:00.000Z",
          },
        ];
      }
      if (sqlText.includes("UPDATE public.async_tasks")) {
        return [
          {
            id: taskId,
            request_id: "01960000-0000-7000-8000-000000000986",
            charge_id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            channel_id: null,
            channel_key_id: null,
            model_public_id: "sora-2",
            operation: "videos",
            upstream_task_id: "stale-job",
            status: "FAILED",
            user_cancelled: false,
            upstream_billed: false,
            failure_category: "TIMEOUT",
            refund_eligibility: String(params?.[0] ?? "AUTO_REFUNDED"),
            refund_tx_id: params?.[3] ?? null,
            result_json: null,
            created_at: "2026-06-10T01:00:00.000000Z",
            updated_at: "2026-06-10T12:00:00.000Z",
            completed_at: "2026-06-10T12:00:00.000Z",
          },
        ];
      }
      return [];
    };

    const fakeTx = Object.assign(queryFn, {
      unsafe: unsafeFn,
      json: (v: unknown) => v,
      array: (v: unknown) => v,
    });
    const mockDb = Object.assign(queryFn, {
      unsafe: unsafeFn,
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const summary = await runAsyncTasksJob(mockDb, {
      quotaGuard: null,
      asyncTaskMaxAgeMs: 6 * 60 * 60 * 1000,
      nowMs: () => nowMs,
    });

    expect(taskTimedOut).toBe(true);
    expect(timeoutQueries).toHaveLength(1);
    expect(timeoutQueries[0]?.values[1]).toBe("2026-06-10T06:00:00.000Z");
    expect(summary.tasksTimedOut).toBe(1);
    expect(summary.tasksRefunded).toBe(1);
    expect(summary.refundedAtomsTotal).toBe(500_000_000n);
    expect(refundApplied).toBe(true);
  });

  test("calibration loads pricing plan once per tick across multiple candidates and reads request_pricing_context", async () => {
    const orgId = "01960000-0000-7000-8000-000000000991";
    const modelId = "01960000-0000-7000-8000-000000000992";
    const task1 = "01960000-0000-7000-8000-000000000993";
    const task2 = "01960000-0000-7000-8000-000000000994";
    const charge1 = "01960000-0000-7000-8000-000000000995";
    const charge2 = "01960000-0000-7000-8000-000000000996";
    let modelLoadQueries = 0;
    let priceLoadQueries = 0;
    const calibratedByTask = new Map<string, Record<string, unknown>>();

    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("WHERE t.status = 'SUCCEEDED'") && q.includes("billing_calibration")) {
        return [
          {
            id: task1,
            organization_id: orgId,
            channel_id: null,
            channel_key_id: null,
            charge_id: charge1,
            model_public_id: "sora-ctx",
            operation: "videos",
            result_json: { seconds: 5 },
            request_pricing_context: {
              attrs: { resolution: "1080p" },
              requestMetrics: { n: "1", width: "1920", height: "1080", megapixels: "2" },
            },
            created_at: "2026-06-01T12:00:00.000000Z",
            settlement_currency: "USD",
            customer_group_id: null,
            cost_multiplier_bps: 10_000,
            routing_policy: {},
          },
          {
            id: task2,
            organization_id: orgId,
            channel_id: null,
            channel_key_id: null,
            charge_id: charge2,
            model_public_id: "sora-ctx",
            operation: "videos",
            result_json: { seconds: 5, size: "1025x1025" },
            request_pricing_context: null,
            created_at: "2026-06-01T12:00:00.000000Z",
            settlement_currency: "USD",
            customer_group_id: null,
            cost_multiplier_bps: 10_000,
            routing_policy: {},
          },
        ];
      }
      if (q.includes("FROM public.models")) {
        modelLoadQueries += 1;
        return [
          { id: modelId, public_id: "sora-ctx", context_window: 128_000, max_output_tokens: 8_192 },
        ];
      }
      if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        priceLoadQueries += 1;
        return [
          {
            id: "01960000-0000-7000-8000-000000000997",
            model_id: modelId,
            operation: "videos",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {},
            ceilings: { video_seconds: "60" },
            pricing_spec: {
              formula: {
                version: 1,
                mode: "expression",
                expr: 'video_seconds * if(attrs.resolution == "1080p", 0.30, 0.10) + req.megapixels * 0.10',
                async_calibrate: true,
              },
            },
          },
        ];
      }
      if (q.includes("AS charge_created_at")) {
        const tid = String(values[0]);
        return [
          {
            organization_id: orgId,
            charge_id: tid === task1 ? charge1 : charge2,
            charge_created_at: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "5000000000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (q.includes("FROM public.async_tasks") && q.includes("FOR UPDATE")) {
        const tid = String(values[0]);
        return [
          {
            id: tid,
            organization_id: orgId,
            api_key_id: null,
            charge_id: tid === task1 ? charge1 : charge2,
            status: "SUCCEEDED",
            result_json: { seconds: 5 },
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
        const cid = String(values[0]);
        return [
          {
            id: cid,
            organization_id: orgId,
            api_key_id: null,
            member_user_id: null,
            model_id: modelId,
            channel_id: null,
            channel_key_id: null,
            operation: "videos",
            customer_currency: "USD",
            customer_cost_atoms: "1500000000",
            cash_deducted_atoms: "1500000000",
            refunded_atoms: "0",
            supplier_currency: "USD",
            supplier_cost_atoms: "0",
            supplier_cost_usd_atoms: "0",
            fx_rate_snapshot: null,
            day: "2026-06-01",
            created_at_iso: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (q.includes("UPDATE public.async_tasks") && q.includes("SET result_json =")) {
        calibratedByTask.set(String(values[1]), values[0] as Record<string, unknown>);
        return [];
      }
      if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "6000000000",
            balance_version: "2",
            frozen_debt: false,
            hydrated_as_of_ms: "1780660800000",
            grant_atoms: "0",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      return [];
    };

    const fakeTx = Object.assign(queryFn, { json: (v: unknown) => v, array: (v: unknown) => v });
    const mockDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const summary = await runAsyncTasksJob(mockDb, {
      quotaGuard: null,
      nowMs: () => Date.parse("2026-06-05T12:00:00.000Z"),
    });

    expect(summary.tasksCalibrated).toBe(2);
    expect(modelLoadQueries).toBe(1);
    expect(priceLoadQueries).toBe(1);
    expect(calibratedByTask.get(task1)?.billing_calibration).toMatchObject({
      status: "SURCHARGED",
      actual_atoms: "1700000000",
      delta_atoms: "200000000",
    });
    expect(calibratedByTask.get(task2)?.billing_calibration).toMatchObject({
      status: "REFUNDED",
      actual_atoms: "600195408",
      delta_atoms: "-899804592",
    });
  });
});
