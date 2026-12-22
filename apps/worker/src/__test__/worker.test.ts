import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION } from "@gateway/db";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { sendViaSmtp } from "../alerts-and-mail-job.ts";
import { computeNextResetAt } from "../billing-maintenance-job.ts";
import { checkChannelSoftBudgets, probeCooledDownKeys } from "../channel-health-job.ts";
import { loadWorkerConfig } from "../config.ts";
import { runPricingSyncJob } from "../pricing-sync-job.ts";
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
        if (sqlText.includes("FROM public.usage_daily_rollups")) {
          return [{ spent_usd_atoms: "200" }];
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
      expect(updates).toHaveLength(1);
      expect(updates[0]).toContain("AND cooldown_until =");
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
      expect(queries[0]).toContain("AND pv.effective_from <= now()");
      expect(
        queries.some(
          (q) => q.includes("FROM public.models") && q.includes("ORDER BY id ASC FOR UPDATE"),
        ),
      ).toBe(true);
      expect(insertedValues).toHaveLength(2);
      expect(insertedValues[0]?.[1]).toBe("SUPPLIER");
      expect(insertedValues[0]?.[2]).toEqual({
        input_tokens: { numerator: "2500", denominator: "1" },
        output_tokens: { numerator: "10000", denominator: "1" },
      });
      expect(insertedValues[1]?.[1]).toBe("CUSTOMER");
      expect(insertedValues[1]?.[2]).toEqual({
        input_tokens: { numerator: "2500", denominator: "1" },
        output_tokens: { numerator: "10000", denominator: "1" },
      });
      expect(queries.some((q) => q.includes("pricing_modifiers"))).toBe(false);
      expect(queries.some((q) => q.includes("org_pricing_overrides"))).toBe(false);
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
});
