import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "@gateway/db";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { runAlertsAndMailJob, sendViaSmtp } from "../alerts-and-mail-job.ts";
import { computeNextResetAt } from "../billing-maintenance-job.ts";
import { checkChannelSoftBudgets, probeCooledDownKeys } from "../channel-health-job.ts";
import { loadWorkerConfig } from "../config.ts";
import { runPricingSyncJob } from "../pricing-sync-job.ts";
import { runRollupsRefresh } from "../rollups-job.ts";
import { createWorkerHttpHandler, type WorkerRunner } from "../runner.ts";

describe("Worker config, HTTP endpoints, and soft-budget guard", () => {
  test("loadWorkerConfig validates defaults, DB max range 3..16 (default 8), and pricing sync source", () => {
    const cfg = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    });
    expect(cfg.port).toBe(8082);
    expect(cfg.dbMaxConnections).toBe(8);
    expect(cfg.rollupIntervalMs).toBe(1_000);
    expect(cfg.orphanSweepIntervalMs).toBe(30_000);
    expect(cfg.partitionRunwayTargetMonths).toBe(3);

    expect(
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_DB_MAX: "3",
      }).dbMaxConnections,
    ).toBe(3);

    expect(
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_DB_MAX: "16",
      }).dbMaxConnections,
    ).toBe(16);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_DB_MAX: "17",
      }),
    ).toThrow(RangeError);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_DB_MAX: "2",
      }),
    ).toThrow(RangeError);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        WORKER_PRICING_SYNC_SOURCE: "unknown",
      }),
    ).toThrow(TypeError);
  });

  test("loadWorkerConfig prioritizes WORKER_HEALTH_PORT and WORKER_HEALTH_HOST over PORT and HOST to avoid colliding with gateway on 8080", () => {
    const sharedEnvCfg = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:55442/stg_local",
      HOST: "0.0.0.0",
      PORT: "8080",
      WORKER_HEALTH_HOST: "127.0.0.1",
      WORKER_HEALTH_PORT: "8082",
    });
    expect(sharedEnvCfg.port).toBe(8082);
    expect(sharedEnvCfg.host).toBe("127.0.0.1");

    const fallbackCfg = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:55442/stg_local",
      HOST: "127.0.0.1",
      PORT: "9092",
    });
    expect(fallbackCfg.port).toBe(9092);
    expect(fallbackCfg.host).toBe("127.0.0.1");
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
      if (q.includes("AS parent_name")) {
        const months = includeFuturePartitions
          ? ["202612", "202701", "202702", "202703"]
          : ["202612"];
        return months.flatMap((m) => [
          { parent_name: "usage_charges", child_name: `usage_charges_${m}` },
          { parent_name: "inference_request_logs", child_name: `inference_request_logs_${m}` },
        ]);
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
        if (sqlText.includes("FROM public.usage_charges")) {
          const atoms =
            values[0] === "01960000-0000-7000-8000-000000000001" ? "1500000000" : "100000000";
          return [
            {
              supplier_currency: "USD",
              supplier_cost_atoms: atoms,
              supplier_cost_usd_atoms: atoms,
            },
          ];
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
      alertWebhookUrl: "https://93.184.216.34/hook",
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
    expect(webhookCalls[0]?.url).toBe("https://93.184.216.34/hook");
    expect(webhookCalls[0]?.body.event).toBe("channel.soft_budget_disabled");
    expect(webhookCalls[0]?.body.channel_name).toBe("over-budget-ch");
  });

  test("M1: checkChannelSoftBudgets blocks private loopback alert webhook via safeFetch when allowPrivateUpstream is false", async () => {
    let fetchCalled = false;
    const mockSql = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sqlText = strings.join("?").replace(/\s+/g, " ").trim();
        if (sqlText.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
          return [
            {
              id: "01960000-0000-7000-8000-000000000009",
              name: "ssrf-ch",
              soft_budget_usd_atoms: "100",
              soft_budget_window: "DAILY",
            },
          ];
        }
        if (sqlText.includes("FROM public.usage_charges")) {
          return [
            {
              supplier_currency: "USD",
              supplier_cost_atoms: "200",
              supplier_cost_usd_atoms: "200",
            },
          ];
        }
        if (sqlText.startsWith("UPDATE public.channels")) {
          return [{ id: String(values[1]) }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    );
    const fakeFetch: typeof fetch = Object.assign(
      async () => {
        fetchCalled = true;
        return new Response("ok", { status: 200 });
      },
      { preconnect: () => undefined },
    );

    const summary = await checkChannelSoftBudgets(mockSql as unknown as SQL, {
      keyring: null,
      quotaGuard: null,
      alertWebhookUrl: "http://127.0.0.1:9999/internal-hook",
      allowPrivateUpstream: false,
      fetchImpl: fakeFetch,
    });
    expect(summary.channelsAutoDisabled).toBe(1);
    expect(fetchCalled).toBe(false);
  });

  test("H4: probeCooledDownKeys filters cooldown_until <= now(), skips undecryptable keys, and guards recovery UPDATE", async () => {
    const keyring = parseEncryptionKeyring(
      "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const otherKeyring = parseEncryptionKeyring(
      "v1:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    );
    const queries: string[] = [];
    const probeServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => Response.json({ data: [] }),
    });
    const pastIso = new Date(Date.now() - 10_000).toISOString();
    const keyOkId = "01960000-0000-7000-8000-0000000000a1";
    const keyBadId = "01960000-0000-7000-8000-0000000000a2";
    const chId = "01960000-0000-7000-8000-0000000000c1";
    const goodSecret = encryptWithKeyring("sk-ok", keyring, `channel_key:${chId}:${keyOkId}`);
    const badSecret = encryptWithKeyring("sk-bad", otherKeyring, `channel_key:${chId}:${keyBadId}`);

    const mockSql = (async (strings: TemplateStringsArray) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      queries.push(q);
      if (q.startsWith("SELECT k.id AS key_id")) {
        return [
          {
            key_id: keyBadId,
            channel_id: chId,
            encrypted_secret: badSecret,
            cooldown_until: pastIso,
            provider_preset: "openai",
            base_url: `http://127.0.0.1:${probeServer.port}`,
            routing_policy: {},
          },
          {
            key_id: keyOkId,
            channel_id: chId,
            encrypted_secret: goodSecret,
            cooldown_until: pastIso,
            provider_preset: "openai",
            base_url: `http://127.0.0.1:${probeServer.port}`,
            routing_policy: {},
          },
        ];
      }
      if (q.startsWith("UPDATE public.channel_keys")) {
        return [{ id: keyOkId }];
      }
      return [];
    }) as unknown as SQL;

    try {
      const res = await probeCooledDownKeys(mockSql, {
        keyring,
        quotaGuard: null,
        allowPrivateUpstream: true,
      });
      expect(res.keysProbed).toBe(1);
      expect(res.keysRecovered).toBe(1);
      expect(queries[0]).toContain("AND k.cooldown_until <= now()");
      const updates = queries.filter((q) => q.startsWith("UPDATE public.channel_keys"));
      const recoveryUpdates = updates.filter((q) => q.includes("cooldown_until = NULL"));
      const backoffUpdates = updates.filter((q) => q.includes("make_interval(secs =>"));
      expect(recoveryUpdates).toHaveLength(1);
      expect(recoveryUpdates[0]).toContain("AND cooldown_until =");
      expect(backoffUpdates).toHaveLength(1);
      expect(backoffUpdates[0]).toContain("consecutive_failures = consecutive_failures + 1");
      expect(backoffUpdates[0]).toContain("AND cooldown_until =");
    } finally {
      probeServer.stop(true);
    }
  });

  test("M5: computeNextResetAt clamps monthly day-of-month to target month last day (Jan 31 -> Feb 28/29)", () => {
    expect(
      computeNextResetAt(
        "2025-01-31T00:00:00.000Z",
        "2025-12-31T00:00:00.000Z",
        "MONTHLY",
        Date.UTC(2025, 0, 31, 0, 0, 0),
      ),
    ).toBe("2025-02-28T00:00:00.000Z");

    expect(
      computeNextResetAt(
        "2024-01-31T08:30:00.000Z",
        "2024-12-31T00:00:00.000Z",
        "MONTHLY",
        Date.UTC(2024, 0, 31, 8, 30, 0),
      ),
    ).toBe("2024-02-29T08:30:00.000Z");

    expect(
      computeNextResetAt(
        "2026-03-31T00:00:00.000Z",
        "2026-12-31T00:00:00.000Z",
        "MONTHLY",
        Date.UTC(2026, 2, 31, 0, 0, 0),
      ),
    ).toBe("2026-04-30T00:00:00.000Z");
  });

  test("M6: runPricingSyncJob locks target models FOR UPDATE, filters effective_from <= now(), and inserts SUPPLIER + CUSTOMER USD price_versions", async () => {
    const catalogServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({
          data: [
            {
              id: "gpt-4o",
              pricing: { prompt: "0.0000025", completion: "0.00001" },
            },
          ],
        }),
    });
    const queries: string[] = [];
    const insertedValues: unknown[][] = [];
    const txFn = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        queries.push(q);
        if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 2 }];
        if (q.startsWith("INSERT INTO public.price_versions")) {
          insertedValues.push(values);
        }
        return [];
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const dbMock = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        queries.push(q);
        if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
        return [
          {
            model_id: "01960000-0000-7000-8000-0000000000m1",
            public_id: "gpt-4o",
            context_window: 128_000,
            max_output_tokens: 16_384,
            rates: {
              input_tokens: { numerator: "1000", denominator: "1" },
              output_tokens: { numerator: "2000", denominator: "1" },
            },
            pricing_spec: {},
          },
        ];
      },
      {
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(txFn),
      },
    ) as unknown as SQL;

    try {
      const res = await runPricingSyncJob(dbMock, {
        source: "openrouter",
        catalogUrl: `http://127.0.0.1:${catalogServer.port}/models`,
        allowPrivateUpstream: true,
      });
      expect(res.updatedModels).toBe(1);
      expect(queries[0]).toContain("AND pv.cancelled_at IS NULL");
      expect(queries[0]).toContain("AND pv.effective_from <= now()");
      expect(queries[0]).toContain("latest.effective_to IS NULL OR latest.effective_to > now()");
      expect(
        queries.some(
          (q) => q.includes("FROM public.models") && q.includes("ORDER BY id ASC FOR UPDATE"),
        ),
      ).toBe(true);
      expect(insertedValues).toHaveLength(2);
      expect(insertedValues[0]?.[0]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expect(insertedValues[0]?.[2]).toBe("SUPPLIER");
      expect(insertedValues[0]?.[3]).toEqual({
        input_tokens: { numerator: "2500", denominator: "1" },
        output_tokens: { numerator: "10000", denominator: "1" },
      });
      expect(insertedValues[0]?.[4]).toEqual({});
      expect(insertedValues[1]?.[2]).toBe("CUSTOMER");
      expect(insertedValues[1]?.[3]).toEqual({
        input_tokens: { numerator: "2500", denominator: "1" },
        output_tokens: { numerator: "10000", denominator: "1" },
      });
      expect(
        queries.some(
          (q) =>
            q.includes("INSERT INTO public.admin_audit_logs") && q.includes("pricing.sync_auto"),
        ),
      ).toBe(true);
      expect(
        queries.some(
          (q) => /^\s*(?:INSERT|UPDATE|DELETE)\b/.test(q) && q.includes("pricing_modifiers"),
        ),
      ).toBe(false);
      expect(
        queries.some(
          (q) => /^\s*(?:INSERT|UPDATE|DELETE)\b/.test(q) && q.includes("org_pricing_overrides"),
        ),
      ).toBe(false);
    } finally {
      catalogServer.stop(true);
    }
  });

  test("symptom: worker alert signing secret reuses static default or raw KEY_PEPPER and starts without secrets in production", () => {
    const keyPepper = "worker-test-pepper-value";
    const derivedCfg = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      NODE_ENV: "production",
      KEY_PEPPER: keyPepper,
    });
    const expected = createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
    expect(derivedCfg.alertSigningSecret).toBe(expected);
    expect(derivedCfg.alertSigningSecret).not.toBe(keyPepper);
    expect(derivedCfg.alertSigningSecret).not.toBe("stg-alert-signing-secret");

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        NODE_ENV: "production",
      }),
    ).toThrow(/ALERT_SIGNING_SECRET|KEY_PEPPER/);
  });

  test("symptom: sendViaSmtp hangs on abrupt server disconnect or buffers unbounded SMTP lines", async () => {
    const abruptServer = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.write("220 mock-smtp ready\r\n");
        },
        data(socket) {
          socket.end();
        },
      },
    });
    const overflowServer = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          socket.write("A".repeat(70_000));
        },
        data() {},
      },
    });
    try {
      const started = Date.now();
      await expect(
        sendViaSmtp(
          {
            enabled: true,
            host: "127.0.0.1",
            port: abruptServer.port,
            user: null,
            pass: null,
            from: "noreply@example.test",
            secure: false,
          },
          {
            id: "mail-1",
            from: "noreply@example.test",
            to: "ops@example.test",
            subject: "test",
            text: "hello",
            template: "ALERT",
            payload: {},
          },
        ),
      ).rejects.toThrow(/smtp_connection_(ended|closed)/);
      expect(Date.now() - started).toBeLessThan(3_000);

      await expect(
        sendViaSmtp(
          {
            enabled: true,
            host: "127.0.0.1",
            port: overflowServer.port,
            user: null,
            pass: null,
            from: "noreply@example.test",
            secure: false,
          },
          {
            id: "mail-1",
            from: "noreply@example.test",
            to: "ops@example.test",
            subject: "test",
            text: "hello",
            template: "ALERT",
            payload: {},
          },
        ),
      ).rejects.toThrow(/smtp_line_buffer_overflow/);
    } finally {
      abruptServer.stop(true);
      overflowServer.stop(true);
    }
  });

  test("runRollupsRefresh drains > 5 batches continuously until caught up and enforces maxBatches and maxWallMs bounds", async () => {
    function createRollupMockDb(safeXmin: bigint, batchDelayMs = 0): SQL {
      let watermark: { last_commit_xid: string; last_id: string } = {
        last_commit_xid: "1000",
        last_id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
      };
      const txFn = Object.assign(
        async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const q = strings.join("?").replace(/\s+/g, " ").trim();
          if (q.includes("usage_rollup_watermark") && q.includes("FOR UPDATE")) {
            return [{ value: watermark }];
          }
          if (q.includes("pg_snapshot_xmin")) {
            const lo = BigInt(String(values[0]));
            return [
              {
                safe_xmin: safeXmin.toString(),
                sample_xid: lo < safeXmin ? lo.toString() : null,
              },
            ];
          }
          if (q.includes("INSERT INTO public.usage_daily_rollups")) {
            if (batchDelayMs > 0) await Bun.sleep(batchDelayMs);
            return [{ processed_rows: "10000", upserted_buckets: "5" }];
          }
          if (q.includes("INSERT INTO public.platform_settings")) {
            watermark = values[0] as { last_commit_xid: string; last_id: string };
            return [];
          }
          return [];
        },
        { json: (v: unknown) => v },
      );
      return {
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(txFn),
      } as unknown as SQL;
    }

    const drained = await runRollupsRefresh(createRollupMockDb(25_001n));
    expect(drained).toEqual({
      processedRows: 120_000,
      upsertedBuckets: 60,
      batches: 12,
      hasMore: false,
    });

    const capped = await runRollupsRefresh(createRollupMockDb(250_001n), { maxBatches: 7 });
    expect(capped).toEqual({
      processedRows: 70_000,
      upsertedBuckets: 35,
      batches: 7,
      hasMore: true,
    });

    const timeBounded = await runRollupsRefresh(createRollupMockDb(500_001n, 15), {
      maxBatches: 100,
      maxWallMs: 35,
    });
    expect(timeBounded.batches).toBeGreaterThanOrEqual(2);
    expect(timeBounded.batches).toBeLessThan(10);
    expect(timeBounded.hasMore).toBe(true);
    expect(timeBounded.processedRows).toBe(timeBounded.batches * 10_000);
  });

  test("DAILY_SPEND alert reads usage_daily_rollups plus BRIN-bounded unrolled tail in repeatable read snapshot", async () => {
    const orgOverId = "01960000-0000-7000-8000-0000000000e1";
    const orgUnderId = "01960000-0000-7000-8000-0000000000e2";
    const ruleOverId = "01960000-0000-7000-8000-0000000000f1";
    const ruleUnderId = "01960000-0000-7000-8000-0000000000f2";
    const beginModes: string[] = [];
    const spendQueries: { sql: string; values: unknown[] }[] = [];
    const insertedPayloads: Record<string, unknown>[] = [];

    const txFn = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("FROM public.platform_settings") && q.includes("usage_rollup_watermark")) {
          return [
            {
              value: {
                last_commit_xid: "42000",
                last_id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
              },
            },
          ];
        }
        if (
          q.includes("FROM public.usage_daily_rollups") &&
          q.includes("FROM public.usage_charges")
        ) {
          spendQueries.push({ sql: q, values });
          return [{ spent: values[0] === orgOverId ? "5500000000" : "4999999999" }];
        }
        if (q.startsWith("UPDATE public.alert_rules")) {
          return [{ id: String(values[1]) }];
        }
        if (q.startsWith("INSERT INTO public.alert_deliveries")) {
          insertedPayloads.push(values[3] as Record<string, unknown>);
          return [];
        }
        return [];
      },
      { json: (v: unknown) => v },
    );

    const mockDb = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("FROM public.alert_rules r")) {
          return [
            {
              id: ruleOverId,
              organization_id: orgOverId,
              kind: "DAILY_SPEND",
              threshold_atoms: "5000000000",
              webhook_url: "https://93.184.216.34/daily",
              notify_email: null,
              cooldown_seconds: 3600,
              currency: "CNY",
            },
            {
              id: ruleUnderId,
              organization_id: orgUnderId,
              kind: "DAILY_SPEND",
              threshold_atoms: "5000000000",
              webhook_url: "https://93.184.216.34/daily",
              notify_email: null,
              cooldown_seconds: 3600,
              currency: "CNY",
            },
          ];
        }
        return [];
      },
      {
        begin: async (iso: string, fn: (tx: unknown) => Promise<unknown>) => {
          beginModes.push(iso);
          return fn(txFn);
        },
        json: (v: unknown) => v,
      },
    ) as unknown as SQL;

    const summary = await runAlertsAndMailJob(mockDb, {
      nowMs: Date.UTC(2026, 11, 22, 15, 30, 0),
    });

    expect(summary.rulesEvaluated).toBe(2);
    expect(summary.rulesTriggered).toBe(1);
    expect(
      beginModes.filter((m) => m === "isolation level repeatable read read only"),
    ).toHaveLength(2);
    expect(spendQueries).toHaveLength(2);
    expect(spendQueries[0]?.sql).toContain("FROM public.usage_daily_rollups r");
    expect(spendQueries[0]?.sql).toContain("public.xid8_to_int8(uc.commit_xid) >=");
    expect(spendQueries[0]?.values).toEqual([
      orgOverId,
      "2026-12-22",
      orgOverId,
      "2026-12-22T00:00:00.000Z",
      "2026-12-22T15:30:00.000Z",
      "42001",
      "42000",
      "ffffffff-ffff-ffff-ffff-ffffffffffff",
    ]);
    expect(insertedPayloads).toHaveLength(1);
    expect(insertedPayloads[0]?.event).toBe("alert.daily_spend");
    expect(insertedPayloads[0]?.current_value).toBe("5500000000");
    expect(insertedPayloads[0]?.organization_id).toBe(orgOverId);
  });

  test("symptom P2-1: runAlertsAndMailJob blocks trailing-dot localhost and internal webhook hostnames via safeFetch", async () => {
    const updatedErrors: string[] = [];
    let fetchCalls = 0;
    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("FROM public.alert_deliveries d")) {
        return [
          ["a1", "b1", "https://localhost./hook"],
          ["a2", "b2", "https://metadata.google.internal/computeMetadata/v1/"],
        ].map(([idSuf, ruleSuf, webhook_url]) => ({
          id: `01960000-0000-7000-8000-0000000000${idSuf}`,
          rule_id: `01960000-0000-7000-8000-0000000000${ruleSuf}`,
          organization_id: "01960000-0000-7000-8000-0000000000c1",
          webhook_url,
          payload: { event: "alert.low_balance" },
          attempts: 4,
        }));
      }
      if (q.startsWith("UPDATE public.alert_deliveries")) {
        updatedErrors.push(String(values[2] ?? ""));
        return [];
      }
      return [];
    };
    const mockDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(queryFn),
    }) as unknown as SQL;

    const summary = await runAlertsAndMailJob(mockDb, {
      nowMs: Date.UTC(2026, 11, 24, 12, 0, 0),
      allowPrivateWebhooks: false,
      fetchImpl: (async () => {
        fetchCalls += 1;
        return new Response("ok", { status: 200 });
      }) as unknown as typeof fetch,
    });

    expect(fetchCalls).toBe(0);
    expect(summary.webhooksDelivered).toBe(0);
    expect(summary.webhooksFailed).toBe(2);
    expect(updatedErrors).toHaveLength(2);
    expect(updatedErrors.every((msg) => msg.toLowerCase().includes("not permitted"))).toBe(true);
  });
});
