import { describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import {
  type HydratedOrgBalance,
  adminAdjustWallet,
  calibrateAsyncTaskCharge,
  computeSpendWindowKey,
  createMemoryQuotaGuard,
  reconcileAsyncTaskRefund,
  refundUsageCharge,
  resolveManualReviewAsyncTask,
  runUsageMonitorEvaluation,
} from "../index.ts";

const ORG_A = "00000000-0000-7000-8000-000000003b01";
const KEY_1 = "00000000-0000-7000-8000-000000003b11";
const MODEL_1 = "00000000-0000-7000-8000-000000003b21";
const CHARGE_1 = "00000000-0000-7000-8000-000000003b31";
const TASK_1 = "00000000-0000-7000-8000-000000003b41";
const ACTOR_1 = "00000000-0000-7000-8000-000000003b51";

function makeOrgSnap(orgId: string, avail: bigint, version: bigint): HydratedOrgBalance {
  return {
    organizationId: orgId,
    currency: "USD",
    cashAtoms: avail,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: avail,
    balanceVersion: version,
    hydratedAsOfMs: Date.now(),
    frozenDebt: false,
    nextExpiryMs: 0,
  };
}

describe("Refund key-spend sync, usage-monitor, audit log, and async-task cancellation regressions", () => {
  test("P0-3 & P1-6e: refundUsageCharge, calibrateAsyncTaskCharge, and resolveManualReviewAsyncTask decrement api_key_spend_buckets, hydrate quotaGuard, and populate admin_audit_logs.organization_id", async () => {
    const chargeCreatedIso = "2026-12-21T12:00:00.000000Z";
    const clockMs = Date.parse(chargeCreatedIso);
    const expectedWindowKey = computeSpendWindowKey("DAILY", clockMs);

    const buildRefundHarness = (initialKeySpent: bigint) => {
      let keySpent = initialKeySpent;
      let keyVer = 1n;
      const bucketUpdates: { amount: string; apiKeyId: string; windowKey: string }[] = [];
      const auditInserts: { sql: string; values: unknown[] }[] = [];

      const txFn = Object.assign(
        async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const q = strings.join("?").replace(/\s+/g, " ").trim();
          if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
            return [
              {
                organization_id: ORG_A,
                currency: "USD",
                cash_atoms: "10000",
                balance_version: "3",
                frozen_debt: false,
              },
            ];
          }
          if (q.includes("FROM public.wallet_transactions") && q.includes("idempotency_key")) {
            return [];
          }
          if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
            return [
              {
                id: CHARGE_1,
                organization_id: ORG_A,
                api_key_id: KEY_1,
                model_id: MODEL_1,
                channel_id: null,
                channel_key_id: null,
                member_user_id: null,
                operation: "videos",
                customer_currency: "USD",
                customer_cost_atoms: "1000",
                cash_deducted_atoms: "1000",
                refunded_atoms: "0",
                supplier_currency: "USD",
                supplier_cost_atoms: "500",
                supplier_cost_usd_atoms: "500",
                fx_rate_snapshot: null,
                day: "2026-12-21",
                created_at_iso: chargeCreatedIso,
              },
            ];
          }
          if (q.includes("FROM public.usage_charges") && q.includes("LIMIT 1")) {
            return [{ id: CHARGE_1 }];
          }
          if (q.includes("FROM public.api_keys") && q.includes("spend_limit_window")) {
            return [{ spend_limit_window: "DAILY", spend_limit_atoms: "5000" }];
          }
          if (q.startsWith("UPDATE public.api_key_spend_buckets")) {
            const amount = String(values[0]);
            const apiKeyId = String(values[1]);
            const windowKey = String(values[2]);
            bucketUpdates.push({ amount, apiKeyId, windowKey });
            const delta = BigInt(amount);
            keySpent = keySpent > delta ? keySpent - delta : 0n;
            keyVer += 1n;
            return [
              {
                api_key_id: apiKeyId,
                window_key: windowKey,
                currency: "USD",
                spent_atoms: keySpent.toString(),
                spend_version: keyVer.toString(),
              },
            ];
          }
          if (q.startsWith("INSERT INTO public.admin_audit_logs")) {
            auditInserts.push({ sql: q, values });
            return [];
          }
          if (q.includes("FROM public.async_tasks") && q.includes("FOR UPDATE")) {
            return [
              {
                id: TASK_1,
                organization_id: ORG_A,
                api_key_id: KEY_1,
                charge_id: CHARGE_1,
                status: "SUCCEEDED",
                result_json: {},
              },
            ];
          }
          if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
            return [
              {
                organization_id: ORG_A,
                currency: "USD",
                cash_atoms: "10400",
                balance_version: "4",
                frozen_debt: false,
                hydrated_as_of_ms: String(clockMs),
                grant_atoms: "0",
                sub_atoms: "0",
                next_expiry_ms: "0",
              },
            ];
          }
          return [];
        },
        {
          array: (v: unknown) => v,
          json: (v: unknown) => v,
          unsafe: async (sqlText: string, params?: unknown[]) => {
            if (sqlText.includes("FROM public.async_tasks")) {
              return [
                {
                  id: TASK_1,
                  request_id: "00000000-0000-7000-8000-000000003b99",
                  charge_id: CHARGE_1,
                  organization_id: ORG_A,
                  api_key_id: KEY_1,
                  channel_id: null,
                  channel_key_id: null,
                  model_public_id: "sora",
                  operation: "videos",
                  upstream_task_id: "up-1",
                  status: "FAILED",
                  user_cancelled: false,
                  upstream_billed: false,
                  failure_category: "UPSTREAM_SYSTEM",
                  refund_eligibility: "MANUAL_REVIEW",
                  refund_tx_id: null,
                  result_json: null,
                  created_at: chargeCreatedIso,
                  updated_at: chargeCreatedIso,
                  completed_at: chargeCreatedIso,
                },
              ];
            }
            if (sqlText.includes("UPDATE public.async_tasks")) {
              return [
                {
                  id: TASK_1,
                  request_id: "00000000-0000-7000-8000-000000003b99",
                  charge_id: CHARGE_1,
                  organization_id: ORG_A,
                  api_key_id: KEY_1,
                  channel_id: null,
                  channel_key_id: null,
                  model_public_id: "sora",
                  operation: "videos",
                  upstream_task_id: "up-1",
                  status: "FAILED",
                  user_cancelled: false,
                  upstream_billed: false,
                  failure_category: "UPSTREAM_SYSTEM",
                  refund_eligibility: "AUTO_REFUNDED",
                  refund_tx_id: String(params?.[0] ?? ""),
                  result_json: null,
                  created_at: chargeCreatedIso,
                  updated_at: chargeCreatedIso,
                  completed_at: chargeCreatedIso,
                },
              ];
            }
            return [];
          },
        },
      );

      const db = Object.assign(
        async (strings: TemplateStringsArray) => {
          const q = strings.join("?").replace(/\s+/g, " ").trim();
          if (q.includes("FROM public.usage_charges")) {
            return [{ id: CHARGE_1, organization_id: ORG_A, created_at: chargeCreatedIso }];
          }
          if (q.includes("FROM public.async_tasks")) {
            return [
              {
                organization_id: ORG_A,
                charge_id: CHARGE_1,
                charge_created_at: chargeCreatedIso,
              },
            ];
          }
          return [];
        },
        {
          begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(txFn),
        },
      ) as unknown as SQL;

      return { db, bucketUpdates, auditInserts };
    };

    const qg1 = createMemoryQuotaGuard({ now: () => clockMs });
    await qg1.hydrateOrg(makeOrgSnap(ORG_A, 10_000n, 3n));
    await qg1.hydrateKey(
      {
        apiKeyId: KEY_1,
        windowKey: expectedWindowKey,
        currency: "USD",
        spentAtoms: 1_000n,
        spendVersion: 1n,
      },
      "DAILY",
    );
    const h1 = buildRefundHarness(1_000n);
    const refRes = await refundUsageCharge(h1.db, qg1, {
      chargeId: CHARGE_1,
      amountAtoms: 400n,
      idempotencyKey: "ref-key-1",
      reason: "partial refund",
      actorUserId: ACTOR_1,
    });
    expect(refRes.applied).toBe(true);
    expect(h1.bucketUpdates).toEqual([
      { amount: "400", apiKeyId: KEY_1, windowKey: expectedWindowKey },
    ]);
    expect(await qg1.inspectKeySpend(KEY_1, expectedWindowKey)).toEqual({
      apiKeyId: KEY_1,
      windowKey: expectedWindowKey,
      spentAtoms: 600n,
      reservedAtoms: 0n,
      spendVersion: 2n,
    });
    expect(h1.auditInserts).toHaveLength(1);
    expect(h1.auditInserts[0]!.sql).toContain("organization_id");
    expect(h1.auditInserts[0]!.values[2]).toBe(ORG_A);

    const qg2 = createMemoryQuotaGuard({ now: () => clockMs });
    await qg2.hydrateKey(
      {
        apiKeyId: KEY_1,
        windowKey: expectedWindowKey,
        currency: "USD",
        spentAtoms: 1_000n,
        spendVersion: 1n,
      },
      "DAILY",
    );
    const h2 = buildRefundHarness(1_000n);
    const calRes = await calibrateAsyncTaskCharge(h2.db, qg2, {
      taskId: TASK_1,
      actualCustomerCostAtoms: 600n,
    });
    expect(calRes.status).toBe("REFUNDED");
    expect(await qg2.inspectKeySpend(KEY_1, expectedWindowKey)).toEqual({
      apiKeyId: KEY_1,
      windowKey: expectedWindowKey,
      spentAtoms: 600n,
      reservedAtoms: 0n,
      spendVersion: 2n,
    });

    const qg3 = createMemoryQuotaGuard({ now: () => clockMs });
    await qg3.hydrateKey(
      {
        apiKeyId: KEY_1,
        windowKey: expectedWindowKey,
        currency: "USD",
        spentAtoms: 1_000n,
        spendVersion: 1n,
      },
      "DAILY",
    );
    const h3 = buildRefundHarness(1_000n);
    const manRes = await resolveManualReviewAsyncTask(h3.db, qg3, {
      taskId: TASK_1,
      action: "REFUND",
      reason: "approved",
      actorUserId: ACTOR_1,
    });
    expect(manRes.refunded).toBe(true);
    expect(await qg3.inspectKeySpend(KEY_1, expectedWindowKey)).toEqual({
      apiKeyId: KEY_1,
      windowKey: expectedWindowKey,
      spentAtoms: 0n,
      reservedAtoms: 0n,
      spendVersion: 2n,
    });
    expect(h3.auditInserts).toHaveLength(2);
    expect(h3.auditInserts.every((a) => a.sql.includes("organization_id"))).toBe(true);
    expect(h3.auditInserts.every((a) => a.values[2] === ORG_A)).toBe(true);

    const h4 = buildRefundHarness(1_000n);
    await resolveManualReviewAsyncTask(h4.db, null, {
      taskId: TASK_1,
      action: "DENY",
      reason: "client error",
      actorUserId: ACTOR_1,
    });
    expect(h4.auditInserts).toHaveLength(1);
    expect(h4.auditInserts[0]!.sql).toContain("organization_id");
    expect(h4.auditInserts[0]!.values[2]).toBe(ORG_A);

    const h5 = buildRefundHarness(1_000n);
    await adminAdjustWallet(h5.db, null, {
      organizationId: ORG_A,
      cashDeltaAtoms: 500n,
      reason: "credit",
      idempotencyKey: "adj-org-audit",
      actorUserId: ACTOR_1,
    });
    expect(h5.auditInserts).toHaveLength(1);
    expect(h5.auditInserts[0]!.sql).toContain("organization_id");
    expect(h5.auditInserts[0]!.values[2]).toBe(ORG_A);
  });

  test("P1-6c: runUsageMonitorEvaluation hoists metadata queries once across lookbackMinutes and triggers cold-start SPEND_SPIKE", async () => {
    const baseMinMs = Date.UTC(2026, 11, 24, 12, 0, 0);
    let settingsQueries = 0;
    let currencyQueries = 0;
    let fxQueries = 0;
    let evalCall = 0;
    const findings: { severity: string; metrics: Record<string, unknown> }[] = [];

    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("AS minute_ms")) {
        return [
          { minute_ms: String(baseMinMs) },
          { minute_ms: String(baseMinMs + 60_000) },
          { minute_ms: String(baseMinMs + 120_000) },
        ];
      }
      if (q.includes("FROM public.platform_settings")) {
        settingsQueries += 1;
        return [];
      }
      if (q.includes("FROM public.currencies")) {
        currencyQueries += 1;
        return [{ code: "USD", decimals: 9 }];
      }
      if (q.includes("FROM public.fx_rate_versions")) {
        fxQueries += 1;
        return [];
      }
      if (q.includes("FROM public.usage_daily_rollups")) {
        evalCall += 1;
        const spendByCall = ["4999999", "5000000", "10000000"];
        return [
          {
            organization_id: ORG_A,
            api_key_id: KEY_1,
            settlement_currency: "USD",
            total_count: "5",
            burst_error_count: "0",
            reject_error_count: "0",
            ip_block_count: "0",
            minute_spend_atoms: spendByCall[evalCall - 1]!,
            baseline_24h_atoms: "0",
          },
        ];
      }
      if (q.includes("INSERT INTO public.usage_monitor_findings")) {
        findings.push({
          severity: String(values[4]),
          metrics: values[7] as Record<string, unknown>,
        });
        return [{ id: `f-${findings.length}` }];
      }
      return [];
    };
    const fakeTx = Object.assign(queryFn, { json: (v: unknown) => v });
    const fakeDb = Object.assign(queryFn, {
      json: (v: unknown) => v,
      begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
    }) as unknown as SQL;

    const summary = await runUsageMonitorEvaluation(fakeDb, {
      nowMs: baseMinMs + 120_000,
      lookbackMinutes: 10,
      spendSpikeMinAtoms: 1_000_000n,
      spendSpikeMultiplier: 5,
    });

    expect(summary.windowsEvaluated).toBe(3);
    expect(settingsQueries).toBe(1);
    expect(currencyQueries).toBe(1);
    expect(fxQueries).toBe(1);
    expect(summary.spendSpikeFindings).toBe(2);
    expect(findings.map((f) => f.severity)).toEqual(["WARN", "CRITICAL"]);
    expect(findings.every((f) => f.metrics.cold_start === true)).toBe(true);
  });

  test("P1-7: reconcileAsyncTaskRefund classifies upstream-initiated CANCELLED (user_cancelled=false) as MANUAL_REVIEW or AUTO_REFUNDED instead of DENIED_USER_CANCELLED", async () => {
    const runReconcileCase = async (input: {
      userCancelled: boolean;
      failureCategory: string | null;
      withKeySpend?: boolean;
    }) => {
      const decisions: { eligibility: string; failureCategory: unknown }[] = [];
      const createdIso = "2026-12-21T12:00:00.000000Z";
      const clockMs = Date.parse(createdIso);
      const qg = createMemoryQuotaGuard({ now: () => clockMs });
      const wk = computeSpendWindowKey("DAILY", clockMs);
      if (input.withKeySpend) {
        await qg.hydrateKey(
          {
            apiKeyId: KEY_1,
            windowKey: wk,
            currency: "USD",
            spentAtoms: 1_000n,
            spendVersion: 1n,
          },
          "DAILY",
        );
      }

      const makeRow = (eligibility: string, failureCat: string | null) => ({
        id: TASK_1,
        request_id: "00000000-0000-7000-8000-000000003b88",
        charge_id: CHARGE_1,
        organization_id: ORG_A,
        api_key_id: KEY_1,
        channel_id: null,
        channel_key_id: null,
        model_public_id: "sora",
        operation: "videos",
        upstream_task_id: "up-cancel",
        status: "CANCELLED",
        user_cancelled: input.userCancelled,
        upstream_billed: false,
        failure_category: failureCat,
        refund_eligibility: eligibility,
        refund_tx_id: null,
        result_json: null,
        created_at: createdIso,
        updated_at: createdIso,
        completed_at: createdIso,
      });

      const txFn = Object.assign(
        async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const q = strings.join("?").replace(/\s+/g, " ").trim();
          if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
            return [
              {
                organization_id: ORG_A,
                currency: "USD",
                cash_atoms: "5000",
                balance_version: "2",
                frozen_debt: false,
              },
            ];
          }
          if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
            return [
              {
                id: CHARGE_1,
                organization_id: ORG_A,
                api_key_id: KEY_1,
                model_id: MODEL_1,
                channel_id: null,
                member_user_id: null,
                customer_currency: "USD",
                customer_cost_atoms: "1000",
                cash_deducted_atoms: "1000",
                refunded_atoms: "0",
                day: "2026-12-21",
                created_at_iso: createdIso,
              },
            ];
          }
          if (q.includes("FROM public.usage_charges") && q.includes("LIMIT 1")) {
            return [{ id: CHARGE_1 }];
          }
          if (q.includes("FROM public.api_keys") && q.includes("spend_limit_window")) {
            return input.withKeySpend
              ? [{ spend_limit_window: "DAILY", spend_limit_atoms: "5000" }]
              : [];
          }
          if (q.startsWith("UPDATE public.api_key_spend_buckets")) {
            return [
              {
                api_key_id: String(values[1]),
                window_key: String(values[2]),
                currency: "USD",
                spent_atoms: "0",
                spend_version: "2",
              },
            ];
          }
          if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
            return [
              {
                organization_id: ORG_A,
                currency: "USD",
                cash_atoms: "6000",
                balance_version: "3",
                frozen_debt: false,
                hydrated_as_of_ms: String(clockMs),
                grant_atoms: "0",
                sub_atoms: "0",
                next_expiry_ms: "0",
              },
            ];
          }
          return [];
        },
        {
          array: (v: unknown) => v,
          json: (v: unknown) => v,
          unsafe: async (sqlText: string, params?: unknown[]) => {
            if (sqlText.startsWith("SELECT")) {
              return [makeRow("PENDING", input.failureCategory)];
            }
            if (sqlText.startsWith("UPDATE public.async_tasks")) {
              const eligibility = String(params?.[0] ?? "");
              const fc = (params?.[1] as string | null) ?? input.failureCategory;
              decisions.push({ eligibility, failureCategory: fc });
              return [makeRow(eligibility, fc)];
            }
            return [];
          },
        },
      );

      const db = Object.assign(async () => [{ organization_id: ORG_A }], {
        begin: async (_iso: string, fn: (tx: unknown) => Promise<unknown>) => fn(txFn),
      }) as unknown as SQL;

      const res = await reconcileAsyncTaskRefund(db, qg, TASK_1);
      return { res, decisions, keySpend: await qg.inspectKeySpend(KEY_1, wk) };
    };

    const upstreamUnknown = await runReconcileCase({
      userCancelled: false,
      failureCategory: null,
    });
    expect(upstreamUnknown.res?.refunded).toBe(false);
    expect(upstreamUnknown.res?.task.refund_eligibility).toBe("MANUAL_REVIEW");
    expect(upstreamUnknown.decisions).toEqual([
      { eligibility: "MANUAL_REVIEW", failureCategory: "UNKNOWN" },
    ]);

    const upstreamSystem = await runReconcileCase({
      userCancelled: false,
      failureCategory: "UPSTREAM_SYSTEM",
      withKeySpend: true,
    });
    expect(upstreamSystem.res?.refunded).toBe(true);
    expect(upstreamSystem.res?.refundedAtoms).toBe(1_000n);
    expect(upstreamSystem.res?.task.refund_eligibility).toBe("AUTO_REFUNDED");
    expect(upstreamSystem.keySpend?.spentAtoms).toBe(0n);
    expect(upstreamSystem.keySpend?.spendVersion).toBe(2n);

    const userCancelled = await runReconcileCase({
      userCancelled: true,
      failureCategory: null,
    });
    expect(userCancelled.res?.refunded).toBe(false);
    expect(userCancelled.res?.task.refund_eligibility).toBe("DENIED_USER_CANCELLED");
  });
});
