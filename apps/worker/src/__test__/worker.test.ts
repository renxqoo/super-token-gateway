import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "@gateway/db";
import type { SQL } from "bun";
import { checkChannelSoftBudgets } from "../channel-health-job.ts";
import { loadWorkerConfig } from "../config.ts";
import { createWorkerHttpHandler, type WorkerRunner } from "../runner.ts";

describe("Worker config, HTTP endpoints, and soft-budget guard", () => {
  test("loadWorkerConfig validates defaults, DB max cap <= 4, and pricing sync source", () => {
    const cfg = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    });
    expect(cfg.port).toBe(8082);
    expect(cfg.dbMaxConnections).toBe(4);
    expect(cfg.rollupIntervalMs).toBe(1_000);
    expect(cfg.orphanSweepIntervalMs).toBe(30_000);
    expect(cfg.partitionRunwayTargetMonths).toBe(3);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_DB_MAX: "5",
      }),
    ).toThrow(RangeError);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_PRICING_SYNC_SOURCE: "unknown",
      }),
    ).toThrow(TypeError);
  });

  test("createWorkerHttpHandler serves /livez, /readyz, and /metrics with leader and runway gauges", async () => {
    let dbOk = true;
    let includeFuturePartitions = true;
    const fakeDb = Object.assign(async (strings: TemplateStringsArray) => {
      if (!dbOk) throw new Error("db_down");
      const q = strings.join("?");
      if (q.includes("AS current_month")) {
        return [{ current_month: "2026-12" }];
      }
      if (q.includes("SELECT c.relname")) {
        return includeFuturePartitions
          ? [
              { relname: "usage_charges_202612" },
              { relname: "usage_charges_202701" },
              { relname: "usage_charges_202702" },
              { relname: "usage_charges_202703" },
            ]
          : [{ relname: "usage_charges_202612" }];
      }
      return [{ schema_version: SCHEMA_VERSION, current_ready: true, next_ready: true }];
    }, {}) as unknown as SQL;

    const fakeRunner: WorkerRunner = {
      isLeader: () => true,
      status: () => ({
        leader: true,
        partition_runway_months: 3,
        last_rollup_at: "2026-12-22T00:00:00.000Z",
        last_sweep_at: null,
        last_maintenance_at: null,
      }),
      metrics: () => "stg_worker_is_leader 1\nstg_worker_partition_runway_months 3\n",
      runOnce: async () => {
        throw new Error("unused");
      },
      start: async () => undefined,
      stop: async () => undefined,
    };

    const handler = createWorkerHttpHandler({ db: fakeDb, runner: fakeRunner });

    const livez = await handler(new Request("http://worker.local/livez"));
    expect(livez.status).toBe(200);

    const readyOk = await handler(new Request("http://worker.local/readyz"));
    expect(readyOk.status).toBe(200);
    const readyBody = (await readyOk.json()) as {
      leader: boolean;
      partition_runway_months: number;
    };
    expect(readyBody.leader).toBe(true);
    expect(readyBody.partition_runway_months).toBe(3);

    const metricsRes = await handler(new Request("http://worker.local/metrics"));
    expect(metricsRes.status).toBe(200);
    const metricsText = await metricsRes.text();
    expect(metricsText).toContain("stg_worker_is_leader 1");
    expect(metricsText).toContain("stg_worker_partition_runway_months 3");

    includeFuturePartitions = false;
    const readyLowRunway = await handler(new Request("http://worker.local/readyz"));
    expect(readyLowRunway.status).toBe(503);

    includeFuturePartitions = true;
    dbOk = false;
    const readyFail = await handler(new Request("http://worker.local/readyz"));
    expect(readyFail.status).toBe(503);

    const notFound = await handler(new Request("http://worker.local/unknown"));
    expect(notFound.status).toBe(404);
  });

  test("checkChannelSoftBudgets auto-disables channels exceeding budget, notifies invalidator and webhook", async () => {
    const executedQueries: string[] = [];
    const invalidations: string[] = [];
    const webhookCalls: { url: string; body: Record<string, unknown> }[] = [];

    const mockSql = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sqlText = strings.join("?").replace(/\s+/g, " ").trim();
        executedQueries.push(sqlText);
        if (sqlText.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
          return [
            {
              id: "01960000-0000-7000-8000-000000000001",
              name: "over-budget-ch",
              soft_budget_usd_atoms: "1000000000",
              soft_budget_window: "DAILY",
            },
            {
              id: "01960000-0000-7000-8000-000000000002",
              name: "under-budget-ch",
              soft_budget_usd_atoms: "5000000000",
              soft_budget_window: "MONTHLY",
            },
          ];
        }
        if (sqlText.includes("FROM public.usage_daily_rollups")) {
          const channelId = values[0];
          if (channelId === "01960000-0000-7000-8000-000000000001") {
            return [{ spent_usd_atoms: "1500000000" }];
          }
          return [{ spent_usd_atoms: "100000000" }];
        }
        if (sqlText.startsWith("UPDATE public.channels")) {
          return [{ id: String(values[1]) }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    );

    const fakeFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        webhookCalls.push({ url, body });
        return new Response("ok", { status: 200 });
      },
      { preconnect: () => undefined },
    );

    const summary = await checkChannelSoftBudgets(mockSql as unknown as SQL, {
      keyring: null,
      quotaGuard: null,
      invalidateConfig: async (reason) => {
        invalidations.push(reason);
      },
      alertWebhookUrl: "https://alerts.example.test/hook",
      fetchImpl: fakeFetch,
    });

    expect(summary.channelsBudgetChecked).toBe(2);
    expect(summary.channelsAutoDisabled).toBe(1);
    expect(summary.disabledChannelIds).toEqual(["01960000-0000-7000-8000-000000000001"]);
    expect(invalidations).toEqual(["channel_soft_budget_disabled"]);
    expect(
      executedQueries.some((q) => q.includes("UPDATE public.channels SET enabled = false")),
    ).toBe(true);
    expect(executedQueries.some((q) => q.includes("INSERT INTO public.admin_audit_logs"))).toBe(
      true,
    );
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0]?.url).toBe("https://alerts.example.test/hook");
    expect(webhookCalls[0]?.body.event).toBe("channel.soft_budget_disabled");
    expect(webhookCalls[0]?.body.channel_name).toBe("over-budget-ch");
  });
});
