import { describe, expect, test } from "bun:test";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { runAlertsAndMailJob, signAlertPayload } from "../alerts-and-mail-job.ts";
import { computeNextResetAt, runBillingMaintenance } from "../billing-maintenance-job.ts";
import { checkChannelSoftBudgets } from "../channel-budget-job.ts";
import {
  computeProbeBackoffSeconds,
  probeCooledDownKeys,
  refreshChannelBalances,
} from "../channel-probe-job.ts";
import { loadWorkerConfig } from "../config.ts";
import { runPricingSyncJob } from "../pricing-sync-job.ts";
import { createWorkerRunner } from "../runner.ts";

const TEST_KEYRING = parseEncryptionKeyring(
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
);
const OTHER_KEYRING = parseEncryptionKeyring(
  "v1:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
);

function parseRespCommands(buffer: string): { commands: string[][]; rest: string } {
  const commands: string[][] = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    if (buffer[cursor] !== "*") break;
    const headerEnd = buffer.indexOf("\r\n", cursor);
    if (headerEnd < 0) break;
    const count = Number(buffer.slice(cursor + 1, headerEnd));
    let pos = headerEnd + 2;
    const args: string[] = [];
    let complete = true;
    for (let i = 0; i < count; i++) {
      if (buffer[pos] !== "$") {
        complete = false;
        break;
      }
      const lenEnd = buffer.indexOf("\r\n", pos);
      if (lenEnd < 0) {
        complete = false;
        break;
      }
      const len = Number(buffer.slice(pos + 1, lenEnd));
      const dataStart = lenEnd + 2;
      if (buffer.length < dataStart + len + 2) {
        complete = false;
        break;
      }
      args.push(buffer.slice(dataStart, dataStart + len));
      pos = dataStart + len + 2;
    }
    if (!complete) break;
    commands.push(args);
    cursor = pos;
  }
  return { commands, rest: buffer.slice(cursor) };
}

describe("Worker hardening regressions", () => {
  test("runner publishes plain integer epoch string (not JSON) on :config:invalidate", async () => {
    const published: { channel: string; message: string }[] = [];
    const redisBufs = new WeakMap<object, string>();
    const mockRedis = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, chunk) {
          const prev = redisBufs.get(socket) ?? "";
          const { commands, rest } = parseRespCommands(prev + Buffer.from(chunk).toString("utf8"));
          redisBufs.set(socket, rest);
          for (const args of commands) {
            const cmd = (args[0] ?? "").toUpperCase();
            if (cmd === "HELLO") {
              socket.write("%1\r\n+proto\r\n:3\r\n");
            } else if (cmd === "CLIENT") {
              socket.write("+OK\r\n");
            } else if (cmd === "INCR") {
              socket.write(":42\r\n");
            } else if (cmd === "PUBLISH") {
              published.push({ channel: args[1] ?? "", message: args[2] ?? "" });
              socket.write(":1\r\n");
            } else {
              socket.write("+OK\r\n");
            }
          }
        },
      },
    });

    const chId = "01960000-0000-7000-8000-000000000901";
    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("pg_is_in_recovery")) return [{ writable: true, held: true }];
      if (q.includes("pg_try_advisory_lock")) return [{ locked: true }];
      if (q.includes("pg_advisory_unlock")) return [{ unlocked: true }];
      if (q.includes("AS current_month")) return [{ current_month: "2026-12" }];
      if (q.includes("AS parent_name")) {
        return [
          { parent_name: "usage_charges", child_name: "usage_charges_202612" },
          { parent_name: "inference_request_logs", child_name: "inference_request_logs_202612" },
        ];
      }
      if (q.includes("usage_rollup_watermark")) {
        return [
          { value: { last_commit_xid: "1", last_id: "00000000-0000-0000-0000-000000000000" } },
        ];
      }
      if (q.includes("safe_xmin")) return [{ safe_xmin: "1", sample_xid: null }];
      if (q.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
        return [
          {
            id: chId,
            name: "epoch-ch",
            soft_budget_usd_atoms: "100",
            soft_budget_currency: "USD",
            soft_budget_window: "DAILY",
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("supplier_cost_usd_atoms")) {
        return [
          { supplier_currency: "USD", supplier_cost_atoms: "500", supplier_cost_usd_atoms: "500" },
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
      quotaGuard: null,
      redisUrl: `redis://127.0.0.1:${mockRedis.port}`,
      redisKeyPrefix: "stg",
    });

    try {
      const tick = await runner.runOnce();
      expect(tick.channelsAutoDisabled).toBe(1);
      expect(published).toEqual([{ channel: "stg:config:invalidate", message: "42" }]);
    } finally {
      await runner.stop();
      mockRedis.stop(true);
    }
  });

  test("probeCooledDownKeys backs off failing and undecryptable keys to prevent starvation", async () => {
    expect(computeProbeBackoffSeconds(0)).toBe(60);
    expect(computeProbeBackoffSeconds(1)).toBe(60);
    expect(computeProbeBackoffSeconds(2)).toBe(120);
    expect(computeProbeBackoffSeconds(3)).toBe(240);
    expect(computeProbeBackoffSeconds(5)).toBe(960);
    expect(computeProbeBackoffSeconds(6)).toBe(1_800);
    expect(computeProbeBackoffSeconds(20)).toBe(1_800);

    const chId = "01960000-0000-7000-8000-000000000910";
    const failKeyId = "01960000-0000-7000-8000-000000000911";
    const badKeyId = "01960000-0000-7000-8000-000000000912";
    const pastIso = new Date(Date.now() - 5_000).toISOString();
    const failSecret = encryptWithKeyring(
      "sk-dead",
      TEST_KEYRING,
      `channel_key:${chId}:${failKeyId}`,
    );
    const badSecret = encryptWithKeyring(
      "sk-bad",
      OTHER_KEYRING,
      `channel_key:${chId}:${badKeyId}`,
    );

    const backoffCalls: { sql: string; values: unknown[] }[] = [];
    const mockDb = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.startsWith("SELECT k.id AS key_id")) {
          return [
            {
              key_id: failKeyId,
              channel_id: chId,
              encrypted_secret: failSecret,
              consecutive_failures: 3,
              cooldown_until: pastIso,
              provider_preset: "openai",
              base_url: "https://93.184.216.34",
              routing_policy: {},
            },
            {
              key_id: badKeyId,
              channel_id: chId,
              encrypted_secret: badSecret,
              consecutive_failures: 6,
              cooldown_until: pastIso,
              provider_preset: "openai",
              base_url: "https://93.184.216.34",
              routing_policy: {},
            },
          ];
        }
        if (q.startsWith("UPDATE public.channel_keys")) {
          backoffCalls.push({ sql: q, values });
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    const res = await probeCooledDownKeys(mockDb, {
      keyring: TEST_KEYRING,
      quotaGuard: null,
      fetchImpl: Object.assign(async () => new Response("server down", { status: 503 }), {
        preconnect: () => undefined,
      }),
    });

    expect(res.keysProbed).toBe(1);
    expect(res.keysRecovered).toBe(0);
    expect(backoffCalls).toHaveLength(2);
    expect(backoffCalls[0]?.values[0]).toBe(240);
    expect(backoffCalls[0]?.values[2]).toBe(failKeyId);
    expect(backoffCalls[1]?.values[0]).toBe(1_800);
    expect(backoffCalls[1]?.values[1]).toBe("key_decrypt_failed");
    expect(backoffCalls[1]?.values[2]).toBe(badKeyId);
  });

  test("refreshChannelBalances persists error snapshot with checked_at on decrypt and SSRF errors", async () => {
    const chDecryptErr = "01960000-0000-7000-8000-000000000921";
    const chSsrfErr = "01960000-0000-7000-8000-000000000922";
    const key1 = "01960000-0000-7000-8000-000000000923";
    const key2 = "01960000-0000-7000-8000-000000000924";

    const badSecret = encryptWithKeyring(
      "sk-bad",
      OTHER_KEYRING,
      `channel_key:${chDecryptErr}:${key1}`,
    );
    const ssrfSecret = encryptWithKeyring(
      "sk-ssrf",
      TEST_KEYRING,
      `channel_key:${chSsrfErr}:${key2}`,
    );

    const persisted: { channelId: string; snapshot: Record<string, unknown> }[] = [];
    const mockDb = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("FROM public.channels c")) {
          return [
            {
              channel_id: chDecryptErr,
              provider_preset: "deepseek",
              base_url: "https://api.deepseek.com",
              routing_policy: {},
              key_id: key1,
              encrypted_secret: badSecret,
            },
            {
              channel_id: chSsrfErr,
              provider_preset: "deepseek",
              base_url: "http://127.0.0.1:9999",
              routing_policy: {},
              key_id: key2,
              encrypted_secret: ssrfSecret,
            },
          ];
        }
        if (q.startsWith("UPDATE public.channels")) {
          persisted.push({
            channelId: String(values[1]),
            snapshot: values[0] as Record<string, unknown>,
          });
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    const refreshed = await refreshChannelBalances(mockDb, {
      keyring: TEST_KEYRING,
      quotaGuard: null,
      allowPrivateUpstream: false,
    });

    expect(refreshed).toBe(0);
    expect(persisted).toHaveLength(2);
    expect(persisted[0]?.channelId).toBe(chDecryptErr);
    expect(persisted[0]?.snapshot.status).toBe("error");
    expect(typeof persisted[0]?.snapshot.checked_at).toBe("string");
    expect(persisted[0]?.snapshot.error_message).toBe("Channel key decryption failed");

    expect(persisted[1]?.channelId).toBe(chSsrfErr);
    expect(persisted[1]?.snapshot.status).toBe("error");
    expect(typeof persisted[1]?.snapshot.checked_at).toBe("string");
    expect(String(persisted[1]?.snapshot.error_message)).toContain("not permitted");
  });

  test("checkChannelSoftBudgets queries live settled usage_charges net of refunded_atoms for USD and non-USD budgets", async () => {
    const chUsd = "01960000-0000-7000-8000-000000000931";
    const chCny = "01960000-0000-7000-8000-000000000932";
    const usageQueries: string[] = [];

    const mockDb = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.startsWith("SELECT id, name, soft_budget_usd_atoms")) {
          return [
            {
              id: chUsd,
              name: "usd-net-under",
              soft_budget_usd_atoms: "1000",
              soft_budget_currency: "USD",
              soft_budget_window: "DAILY",
            },
            {
              id: chCny,
              name: "cny-net-over",
              soft_budget_usd_atoms: "1000",
              soft_budget_currency: "CNY",
              soft_budget_window: "DAILY",
            },
          ];
        }
        if (q.includes("FROM public.currencies")) {
          return [
            { code: "USD", decimals: 9 },
            { code: "CNY", decimals: 9 },
          ];
        }
        if (q.includes("FROM public.fx_rate_versions")) {
          return [
            {
              base_currency: "USD",
              quote_currency: "CNY",
              rate_numerator: "7",
              rate_denominator: "1",
            },
          ];
        }
        if (q.includes("FROM public.usage_charges") && q.includes("supplier_cost_usd_atoms")) {
          usageQueries.push(q);
          if (values[0] === chUsd) {
            return [
              {
                supplier_currency: "USD",
                supplier_cost_atoms: "900",
                supplier_cost_usd_atoms: "900",
              },
            ];
          }
          return [
            {
              supplier_currency: "USD",
              supplier_cost_atoms: "200",
              supplier_cost_usd_atoms: "200",
            },
          ];
        }
        if (q.startsWith("UPDATE public.channels")) return [{ id: String(values[1]) }];
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    const summary = await checkChannelSoftBudgets(mockDb, {
      keyring: null,
      quotaGuard: null,
    });

    expect(summary.channelsBudgetChecked).toBe(2);
    expect(summary.channelsAutoDisabled).toBe(1);
    expect(summary.disabledChannelIds).toEqual([chCny]);
    expect(usageQueries).toHaveLength(2);
    for (const q of usageQueries) {
      expect(q).toContain("AND status = 'SETTLED'");
      expect(q).toContain("refunded_atoms");
      expect(q).not.toContain("usage_daily_rollups");
    }
  });

  test("alerts-and-mail-job scrubs all sensitive tokens on terminal FAILED, locks claims with FOR UPDATE SKIP LOCKED, and fails closed in production", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAlertSecret = process.env.ALERT_SIGNING_SECRET;
    const prevPepper = process.env.KEY_PEPPER;

    try {
      process.env.NODE_ENV = "production";
      delete process.env.ALERT_SIGNING_SECRET;
      delete process.env.KEY_PEPPER;

      const noopDb = Object.assign(async () => [], {
        json: (v: unknown) => v,
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(noopDb),
      }) as unknown as SQL;

      await expect(runAlertsAndMailJob(noopDb)).rejects.toThrow(/ALERT_SIGNING_SECRET|KEY_PEPPER/);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAlertSecret === undefined) delete process.env.ALERT_SIGNING_SECRET;
      else process.env.ALERT_SIGNING_SECRET = prevAlertSecret;
      if (prevPepper === undefined) delete process.env.KEY_PEPPER;
      else process.env.KEY_PEPPER = prevPepper;
    }

    const queries: string[] = [];
    const webhookHeaders: { alertSig: string | null; sig: string | null; body: string }[] = [];
    const mailFailUpdates: string[] = [];

    const queryFn = async (strings: TemplateStringsArray) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      queries.push(q);
      if (q.includes("FROM public.alert_deliveries d")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000941",
            rule_id: "01960000-0000-7000-8000-000000000942",
            organization_id: "01960000-0000-7000-8000-000000000943",
            webhook_url: "https://93.184.216.34/alerts",
            payload: { event: "alert.low_balance" },
            attempts: 0,
          },
        ];
      }
      if (q.includes("FROM public.mail_jobs") && q.includes("FOR UPDATE SKIP LOCKED")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000944",
            recipient_email: "user@example.test",
            template: "ACCOUNT_ACTIVATION",
            subject: "Activate",
            payload: {
              activation_token: "secret-act",
              activation_url: "https://app.example.test/activate?token=secret-act",
              reset_token: "secret-rst",
              reset_url: "https://app.example.test/reset?token=secret-rst",
              invite_token: "secret-inv",
              invite_url: "https://app.example.test/invite?token=secret-inv",
              verify_token: "secret-ver",
              verify_url: "https://app.example.test/verify?token=secret-ver",
            },
            attempts: 4,
          },
        ];
      }
      if (q.startsWith("UPDATE public.mail_jobs") && q.includes("status = 'FAILED'")) {
        mailFailUpdates.push(q);
      }
      return [];
    };

    const mockDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(queryFn),
    }) as unknown as SQL;

    const summary = await runAlertsAndMailJob(mockDb, {
      nowMs: Date.UTC(2026, 11, 24, 12, 0, 0),
      webhookSigningSecret: "test-alert-secret",
      maxAttempts: 5,
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          const h = new Headers(init?.headers);
          webhookHeaders.push({
            alertSig: h.get("x-stg-alert-signature"),
            sig: h.get("x-stg-signature"),
            body: String(init?.body ?? ""),
          });
          return new Response("ok", { status: 200 });
        },
        { preconnect: () => undefined },
      ),
      mailSender: async () => {
        throw new Error("smtp_permanent_550");
      },
    });

    expect(summary.webhooksDelivered).toBe(1);
    expect(summary.mailJobsFailed).toBe(1);

    const claimQueries = queries.filter((q) => q.includes("FOR UPDATE SKIP LOCKED"));
    expect(claimQueries).toHaveLength(2);
    expect(claimQueries.every((q) => q.includes("interval '2 minutes'"))).toBe(true);

    expect(webhookHeaders).toHaveLength(1);
    const expectedSig = signAlertPayload(webhookHeaders[0]!.body, "test-alert-secret");
    expect(webhookHeaders[0]?.alertSig).toBe(expectedSig);
    expect(webhookHeaders[0]?.sig).toBe(expectedSig);

    expect(mailFailUpdates).toHaveLength(1);
    for (const tokenKey of [
      "reset_token",
      "reset_url",
      "invite_token",
      "invite_url",
      "verify_token",
      "verify_url",
      "activation_token",
      "activation_url",
    ]) {
      expect(mailFailUpdates[0]).toContain(`'${tokenKey}'`);
    }
  });

  test("runPricingSyncJob filters is_dedicated = false inside DISTINCT ON and preserves MANUAL customer prices", async () => {
    const manualModelId = "01960000-0000-7000-8000-000000000951";
    const syncModelId = "01960000-0000-7000-8000-000000000952";
    const catalogServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({
          data: [
            { id: "model-manual-cust", pricing: { prompt: "0.000002", completion: "0.000008" } },
            { id: "model-sync-cust", pricing: { prompt: "0.000003", completion: "0.000009" } },
          ],
        }),
    });

    const queries: string[] = [];
    const insertedSidesByModel = new Map<string, string[]>();
    const txFn = Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        queries.push(q);
        if (q.includes("AS now_iso")) return [{ now_iso: "2026-12-24T12:00:00.000000Z" }];
        if (q.includes("pv.side = 'CUSTOMER'")) {
          return [
            { model_id: manualModelId, source: "MANUAL" },
            { model_id: syncModelId, source: "SYNC" },
          ];
        }
        if (q.includes("coalesce(max(version), 0) + 1")) return [{ next_version: 4 }];
        if (q.startsWith("INSERT INTO public.price_versions")) {
          const modelId = String(values[1]);
          const side = String(values[2]);
          const list = insertedSidesByModel.get(modelId) ?? [];
          list.push(side);
          insertedSidesByModel.set(modelId, list);
        }
        return [];
      },
      { array: (v: unknown) => v, json: (v: unknown) => v },
    );
    const mockDb = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        queries.push(q);
        if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
        return [
          {
            model_id: manualModelId,
            public_id: "model-manual-cust",
            rates: { input_tokens: { numerator: "1000", denominator: "1" } },
            pricing_spec: {},
          },
          {
            model_id: syncModelId,
            public_id: "model-sync-cust",
            rates: { input_tokens: { numerator: "1000", denominator: "1" } },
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
      expect(res.updatedModels).toBe(2);
      expect(queries[0]).toContain("SELECT DISTINCT ON (pv.model_id)");
      expect(queries[0]).toContain("AND pv.is_dedicated = false");
      expect(queries[0]).toContain(
        "WHERE latest.effective_to IS NULL OR latest.effective_to > now()",
      );
      expect(insertedSidesByModel.get(manualModelId)).toEqual(["SUPPLIER"]);
      expect(insertedSidesByModel.get(syncModelId)).toEqual(["SUPPLIER", "CUSTOMER"]);
    } finally {
      catalogServer.stop(true);
    }
  });

  test("computeNextResetAt advances in whole intervals without drift and runBillingMaintenance ensures both partition tables before measuring runway", async () => {
    expect(
      computeNextResetAt(
        "2026-06-01T00:00:00.000Z",
        "2026-07-01T00:00:00.000Z",
        "DAILY",
        Date.UTC(2026, 5, 1, 0, 17, 45),
      ),
    ).toBe("2026-06-02T00:00:00.000Z");

    expect(
      computeNextResetAt(
        "2026-06-01T03:30:00.000Z",
        "2026-07-01T00:00:00.000Z",
        "DAILY",
        Date.UTC(2026, 5, 4, 15, 10, 0),
      ),
    ).toBe("2026-06-05T03:30:00.000Z");

    expect(
      computeNextResetAt(
        "2025-01-31T08:00:00.000Z",
        "2025-12-31T00:00:00.000Z",
        "MONTHLY",
        Date.UTC(2025, 2, 10, 19, 45, 0),
      ),
    ).toBe("2025-03-31T08:00:00.000Z");

    const callOrder: string[] = [];
    const mockDb = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("prepare_usage_charges_month")) {
          callOrder.push("prepare_usage_charges");
          return [{ created: true }];
        }
        if (q.includes("prepare_inference_request_logs_month")) {
          callOrder.push("prepare_request_logs");
          return [{ created: true }];
        }
        if (q.includes("AS parent_name")) {
          callOrder.push("get_runway");
          return [
            { parent_name: "usage_charges", child_name: "usage_charges_202612" },
            { parent_name: "usage_charges", child_name: "usage_charges_202701" },
            { parent_name: "inference_request_logs", child_name: "inference_request_logs_202612" },
            { parent_name: "inference_request_logs", child_name: "inference_request_logs_202701" },
          ];
        }
        if (q.includes("AS current_month")) return [{ current_month: "2026-12" }];
        if (q.includes("drop_expired_inference_request_logs_partitions")) {
          return [{ dropped: [] }];
        }
        return [];
      },
      {
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(mockDb),
      },
    ) as unknown as SQL;

    const summary = await runBillingMaintenance(mockDb, null, { partitionRunwayMonths: 1 });
    expect(summary.partitionRunwayMonths).toBe(1);
    const lastUsageIdx = callOrder.lastIndexOf("prepare_usage_charges");
    const lastLogsIdx = callOrder.lastIndexOf("prepare_request_logs");
    const runwayIdx = callOrder.indexOf("get_runway");
    expect(lastUsageIdx).toBeGreaterThanOrEqual(0);
    expect(lastLogsIdx).toBeGreaterThan(lastUsageIdx);
    expect(runwayIdx).toBeGreaterThan(lastLogsIdx);
  });

  test("loadWorkerConfig validates privateUpstreamCidrs with validateCidr at startup", () => {
    const valid = loadWorkerConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      PRIVATE_UPSTREAM_CIDRS: "10.0.0.5, 192.168.1.0/24",
    });
    expect(valid.privateUpstreamCidrs).toEqual(["10.0.0.5/32", "192.168.1.0/24"]);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        PRIVATE_UPSTREAM_CIDRS: "10.0.0.1/33",
      }),
    ).toThrow(/IP ranges require valid IPv4 or IPv6 CIDRs/);

    expect(() =>
      loadWorkerConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        PRIVATE_UPSTREAM_CIDRS: "not-an-ip",
      }),
    ).toThrow(/IP ranges require valid IPv4 or IPv6 CIDRs/);
  });
});
