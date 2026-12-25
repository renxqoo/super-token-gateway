import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard, runUsageMonitorEvaluation } from "@gateway/billing";
import type { SQL } from "bun";
import { runAlertsAndMailJob, signAlertPayload, type MailMessage } from "../alerts-and-mail-job.ts";
import { checkChannelSoftBudgets, pruneOldChannelHealthEvents } from "../channel-health-job.ts";
import { runPricingSyncJob } from "../pricing-sync-job.ts";
import { createWorkerRunner } from "../runner.ts";

describe("Deep review worker and billing regressions", () => {
  test("symptom: runUsageMonitorEvaluation skips spend spike instead of comparing raw USD atoms when org currency has no FX path", async () => {
    const orgId = "01960000-0000-7000-8000-000000000101";
    const keyId = "01960000-0000-7000-8000-000000000102";

    const buildMockDb = (withJpyFx: boolean) => {
      const insertedMetrics: Record<string, unknown>[] = [];
      const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("FROM public.platform_settings")) return [];
        if (q.includes("FROM public.currencies")) {
          return [
            { code: "USD", decimals: 9 },
            { code: "JPY", decimals: 0 },
          ];
        }
        if (q.includes("FROM public.fx_rate_versions")) {
          return withJpyFx
            ? [
                {
                  base_currency: "USD",
                  quote_currency: "JPY",
                  rate_numerator: "150",
                  rate_denominator: "1",
                },
              ]
            : [];
        }
        if (q.includes("FROM public.usage_daily_rollups")) {
          return [
            {
              organization_id: orgId,
              api_key_id: keyId,
              settlement_currency: "JPY",
              total_count: "10",
              burst_error_count: "0",
              reject_error_count: "0",
              ip_block_count: "0",
              minute_spend_atoms: "500",
              baseline_24h_atoms: "14400",
            },
          ];
        }
        if (q.includes("INSERT INTO public.usage_monitor_findings")) {
          insertedMetrics.push(values[7] as Record<string, unknown>);
          return [{ id: "01960000-0000-7000-8000-000000000199" }];
        }
        return [];
      };
      const fakeTx = Object.assign(queryFn, { json: (v: unknown) => v });
      const db = Object.assign(queryFn, {
        json: (v: unknown) => v,
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
      }) as unknown as SQL;
      return { db, insertedMetrics };
    };

    const noFx = buildMockDb(false);
    const skipped = await runUsageMonitorEvaluation(noFx.db, {
      nowMs: Date.UTC(2026, 11, 24, 12, 0, 0),
      spendSpikeMinAtoms: 1_000_000_000n,
      spendSpikeMultiplier: 5,
    });
    expect(skipped.spendSpikeFindings).toBe(0);
    expect(noFx.insertedMetrics).toHaveLength(0);

    const withFx = buildMockDb(true);
    const matched = await runUsageMonitorEvaluation(withFx.db, {
      nowMs: Date.UTC(2026, 11, 24, 12, 0, 0),
      spendSpikeMinAtoms: 1_000_000_000n,
      spendSpikeMultiplier: 5,
    });
    expect(matched.spendSpikeFindings).toBe(1);
    expect(withFx.insertedMetrics).toHaveLength(1);
    expect(withFx.insertedMetrics[0]?.currency).toBe("JPY");
    expect(withFx.insertedMetrics[0]?.effective_min_spend_threshold_atoms).toBe("150");
    expect(withFx.insertedMetrics[0]?.threshold_fx_applied).toBe(true);
  });

  test("symptom: worker invalidateConfig double-publishes config:invalidate when quotaGuard is present", async () => {
    let redisTcpConnections = 0;
    const dummyRedisServer = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          redisTcpConnections += 1;
          socket.end();
        },
        data() {},
      },
    });
    let publishEpochCalls = 0;
    const baseGuard = createMemoryQuotaGuard();
    const spyGuard = {
      ...baseGuard,
      publishConfigEpoch: async () => {
        publishEpochCalls += 1;
        return baseGuard.publishConfigEpoch();
      },
    };
    const chId = "01960000-0000-7000-8000-000000000201";
    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("pg_is_in_recovery")) return [{ writable: true, held: true }];
      if (q.includes("pg_try_advisory_lock")) return [{ locked: true }];
      if (q.includes("pg_advisory_unlock")) return [{ unlocked: true }];
      if (q.includes("AS current_month")) return [{ current_month: "2026-12" }];
      if (q.includes("pg_catalog.pg_inherits")) {
        return [
          { parent_name: "usage_charges", child_name: "usage_charges_202612" },
          { parent_name: "usage_charges", child_name: "usage_charges_202701" },
          { parent_name: "usage_charges", child_name: "usage_charges_202702" },
          { parent_name: "usage_charges", child_name: "usage_charges_202703" },
          { parent_name: "inference_request_logs", child_name: "inference_request_logs_202612" },
          { parent_name: "inference_request_logs", child_name: "inference_request_logs_202701" },
          { parent_name: "inference_request_logs", child_name: "inference_request_logs_202702" },
          { parent_name: "inference_request_logs", child_name: "inference_request_logs_202703" },
        ];
      }
      if (q.includes("usage_rollup_watermark")) {
        return [
          {
            value: {
              last_commit_xid: "100",
              last_id: "00000000-0000-0000-0000-000000000000",
            },
          },
        ];
      }
      if (q.includes("safe_xmin")) return [{ safe_xmin: "100", sample_xid: null }];
      if (q.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
        return [
          {
            id: chId,
            name: "double-pub-ch",
            soft_budget_usd_atoms: "100",
            soft_budget_currency: "USD",
            soft_budget_window: "DAILY",
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("supplier_cost_usd_atoms")) {
        return [
          {
            supplier_currency: "USD",
            supplier_cost_atoms: "500",
            supplier_cost_usd_atoms: "500",
          },
        ];
      }
      if (q.startsWith("UPDATE public.channels")) return [{ id: String(values[1]) }];
      return [];
    };
    const reservedConn = Object.assign(queryFn, { release: () => undefined });
    const fakeTx = Object.assign(queryFn, { json: (v: unknown) => v, array: (v: unknown) => v });
    const mockDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      array: (v: unknown) => v,
      reserve: async () => reservedConn,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const runner = createWorkerRunner({
      db: mockDb,
      quotaGuard: spyGuard,
      redisUrl: `redis://127.0.0.1:${dummyRedisServer.port}`,
      redisKeyPrefix: "stg",
    });
    try {
      const tick = await runner.runOnce();
      expect(tick.isLeader).toBe(true);
      expect(tick.channelsAutoDisabled).toBe(1);
      expect(publishEpochCalls).toBe(1);
      expect(redisTcpConnections).toBe(0);
    } finally {
      await runner.stop();
      dummyRedisServer.stop(true);
    }
  });

  test("symptom: formatMailBody renders raw JSON for explicit EMAIL_VERIFY and ACCOUNT_ACTIVATION templates", async () => {
    const sent: MailMessage[] = [];
    const mailQueryFn = async (strings: TemplateStringsArray) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("FROM public.mail_jobs")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000301",
            recipient_email: "a@example.com",
            template: "EMAIL_VERIFY",
            subject: "Verify email",
            payload: {
              verify_url: "https://app.example.com/verify?token=tok1",
              verify_token: "tok1",
              expires_at: "2026-12-25T00:00:00.000Z",
            },
            attempts: 0,
          },
          {
            id: "01960000-0000-7000-8000-000000000302",
            recipient_email: "b@example.com",
            template: "ACCOUNT_ACTIVATION",
            subject: "Activate account",
            payload: {
              organization_name: "Acme Corp",
              reset_url: "https://app.example.com/reset?token=tok2&mode=activate",
              reset_token: "tok2",
              expires_at: "2026-12-27T00:00:00.000Z",
            },
            attempts: 0,
          },
          {
            id: "01960000-0000-7000-8000-000000000303",
            recipient_email: "c@example.com",
            template: "ALERT",
            subject: "Legacy verify",
            payload: {
              kind: "EMAIL_VERIFY",
              verify_url: "https://app.example.com/verify?token=tok3",
              verify_token: "tok3",
            },
            attempts: 0,
          },
          {
            id: "01960000-0000-7000-8000-000000000304",
            recipient_email: "d@example.com",
            template: "PASSWORD_RESET",
            subject: "Legacy activate",
            payload: {
              purpose: "ACCOUNT_ACTIVATION",
              reset_url: "https://app.example.com/reset?token=tok4&mode=activate",
              reset_token: "tok4",
            },
            attempts: 0,
          },
        ];
      }
      return [];
    };
    const mockDb = Object.assign(mailQueryFn, {
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(mailQueryFn),
    }) as unknown as SQL;

    const summary = await runAlertsAndMailJob(mockDb, {
      nowMs: Date.UTC(2026, 11, 24, 12, 0, 0),
      mailSender: async (msg) => {
        sent.push(msg);
      },
    });
    expect(summary.mailJobsSent).toBe(4);
    expect(sent[0]?.text).toContain("Please verify your email address for Super Token Gateway.");
    expect(sent[0]?.text).toContain("Verification link: https://app.example.com/verify?token=tok1");
    expect(sent[0]?.text).not.toContain("{");

    expect(sent[1]?.text).toContain("Your Super Token Gateway account (Acme Corp) is ready.");
    expect(sent[1]?.text).toContain(
      "Activation link: https://app.example.com/reset?token=tok2&mode=activate",
    );
    expect(sent[1]?.text).not.toContain("{");

    expect(sent[2]?.text).toContain("Verification link: https://app.example.com/verify?token=tok3");
    expect(sent[3]?.text).toContain(
      "Activation link: https://app.example.com/reset?token=tok4&mode=activate",
    );
  });

  test("symptom: checkChannelSoftBudgets compares raw USD atoms on missing FX, leaks allowPrivateUpstream into webhooks, and omits X-STG-Signature", async () => {
    const chNoFx = "01960000-0000-7000-8000-000000000601";
    const chUsd = "01960000-0000-7000-8000-000000000602";
    const chargeQueries: { sql: string; values: unknown[] }[] = [];

    const mockSql = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
          return [
            {
              id: chNoFx,
              name: "jpy-no-fx",
              soft_budget_usd_atoms: "100",
              soft_budget_currency: "JPY",
              soft_budget_window: "MONTHLY",
            },
            {
              id: chUsd,
              name: "usd-over",
              soft_budget_usd_atoms: "100",
              soft_budget_currency: "USD",
              soft_budget_window: "DAILY",
            },
          ];
        }
        if (q.includes("FROM public.fx_rate_versions")) return [];
        if (q.includes("FROM public.currencies")) {
          return [
            { code: "USD", decimals: 9 },
            { code: "JPY", decimals: 0 },
          ];
        }
        if (q.includes("FROM public.usage_charges")) {
          chargeQueries.push({ sql: q, values });
          return [
            {
              supplier_currency: "USD",
              supplier_cost_atoms: "5000000000",
              supplier_cost_usd_atoms: "5000000000",
            },
          ];
        }
        if (q.includes("FROM public.usage_daily_rollups")) {
          return [{ spent_usd_atoms: "500" }];
        }
        if (q.startsWith("UPDATE public.channels")) return [{ id: String(values[1]) }];
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    let privateFetchCalls = 0;
    const blockedRes = await checkChannelSoftBudgets(mockSql, {
      keyring: null,
      quotaGuard: null,
      alertWebhookUrl: "http://127.0.0.1:9999/hook",
      allowPrivateUpstream: true,
      allowPrivateWebhooks: false,
      alertSigningSecret: "wh-secret-test",
      fetchImpl: Object.assign(
        async () => {
          privateFetchCalls += 1;
          return new Response("ok", { status: 200 });
        },
        { preconnect: () => undefined },
      ),
    });

    expect(blockedRes.channelsAutoDisabled).toBe(1);
    expect(blockedRes.disabledChannelIds).toEqual([chUsd]);
    expect(privateFetchCalls).toBe(0);
    expect(chargeQueries).toHaveLength(2);
    expect(chargeQueries[0]?.sql).toContain("AND status = 'SETTLED'");
    expect(chargeQueries[0]?.sql).toContain("created_at >= ?::timestamptz");
    expect(chargeQueries[0]?.sql).toContain("created_at < ?::timestamptz");
    expect(chargeQueries[0]?.sql).not.toContain("AT TIME ZONE");

    const signedDeliveries: { rawBody: string; sig: string | null; alertSig: string | null }[] = [];
    await checkChannelSoftBudgets(mockSql, {
      keyring: null,
      quotaGuard: null,
      alertWebhookUrl: "https://93.184.216.34/soft-budget",
      allowPrivateWebhooks: false,
      alertSigningSecret: "wh-secret-test",
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          signedDeliveries.push({
            rawBody: String(init?.body ?? ""),
            sig: headers.get("x-stg-signature"),
            alertSig: headers.get("x-stg-alert-signature"),
          });
          return new Response("ok", { status: 200 });
        },
        { preconnect: () => undefined },
      ),
    });
    expect(signedDeliveries).toHaveLength(1);
    const expectedSig = signAlertPayload(signedDeliveries[0]!.rawBody, "wh-secret-test");
    expect(signedDeliveries[0]?.sig).toBe(expectedSig);
    expect(signedDeliveries[0]?.alertSig).toBe(expectedSig);
  });

  test("symptom: pruneOldChannelHealthEvents issues unbounded DELETE instead of batched LIMIT pruning", async () => {
    const batches = [[{ id: "1" }, { id: "2" }], [{ id: "3" }]];
    const queries: { sql: string; values: unknown[] }[] = [];
    const mockDb = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push({ sql: strings.join("?").replace(/\s+/g, " ").trim(), values });
      return batches.shift() ?? [];
    }) as unknown as SQL;

    const deleted = await pruneOldChannelHealthEvents(mockDb, 30, 2, 10);
    expect(deleted).toBe(3);
    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toContain("WHERE id IN ( SELECT id FROM public.channel_health_events");
    expect(queries[0]?.sql).toContain("LIMIT ?");
    expect(queries[0]?.values).toEqual([30, 2]);
  });

  test("symptom: runPricingSyncJob omits UUIDv7 id, canonical digest, dynamic decimals, and pricing.sync_auto audit log", async () => {
    const modelId = "01960000-0000-7000-8000-000000000701";
    const effectiveFrom = "2026-12-24T12:00:00.000000Z";
    const catalogServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({
          data: [
            {
              id: "gpt-sync-aligned",
              pricing: {
                prompt: "0.000002",
                completion: "0.000008",
                internal_reasoning: "0.000015",
              },
            },
          ],
        }),
    });

    const priceInserts: unknown[][] = [];
    const auditInserts: { sql: string; values: unknown[] }[] = [];
    const txFn = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("AS now_iso")) return [{ now_iso: effectiveFrom }];
        if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 3 }];
        if (q.startsWith("INSERT INTO public.price_versions")) {
          priceInserts.push(values);
          return [];
        }
        if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
          auditInserts.push({ sql: q, values });
          return [];
        }
        return [];
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );

    const mockDb = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
        return [
          {
            model_id: modelId,
            public_id: "gpt-sync-aligned",
            context_window: 128_000,
            max_output_tokens: 16_384,
            rates: {
              input_tokens: { numerator: "1000", denominator: "1" },
              output_tokens: { numerator: "4000", denominator: "1" },
            },
            pricing_spec: {},
          },
        ];
      },
      { begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(txFn) },
    ) as unknown as SQL;

    try {
      const res = await runPricingSyncJob(mockDb, {
        source: "openrouter",
        catalogUrl: `http://127.0.0.1:${catalogServer.port}/models`,
        allowPrivateUpstream: true,
      });
      expect(res.updatedModels).toBe(1);
      expect(priceInserts).toHaveLength(2);
      const supplierInsert = priceInserts[0]!;
      const expectedRates = {
        input_tokens: { numerator: "2000", denominator: "1" },
        output_tokens: { numerator: "8000", denominator: "1" },
      };
      const expectedSpec = {
        reasoning_rate: { numerator: "15000", denominator: "1" },
      };
      expect(supplierInsert[3]).toEqual(expectedRates);
      expect(supplierInsert[4]).toEqual({});
      expect(supplierInsert[5]).toEqual(expectedSpec);
      expect(supplierInsert[6]).toBe(3);
      expect(supplierInsert[7]).toBe(effectiveFrom);
      const expectedDigest = new Bun.CryptoHasher("sha256")
        .update(
          JSON.stringify({
            model_id: modelId,
            operation: "*",
            side: "SUPPLIER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: expectedRates,
            ceilings: {},
            pricing_spec: expectedSpec,
            version: 3,
            effective_from: effectiveFrom,
          }),
        )
        .digest("hex");
      expect(supplierInsert[8]).toBe(expectedDigest);
      expect(auditInserts).toHaveLength(1);
      expect(auditInserts[0]?.sql).toContain("'pricing.sync_auto'");
      expect(auditInserts[0]?.values[1]).toBe("openrouter");
    } finally {
      catalogServer.stop(true);
    }
  });
});
