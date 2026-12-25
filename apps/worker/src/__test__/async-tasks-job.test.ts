import { describe, expect, test } from "bun:test";
import {
  VertexTokens,
  createTransport,
  encryptWithKeyring,
  parseEncryptionKeyring,
  signUpstreamRequest,
} from "@gateway/runtime";
import type { SQL } from "bun";
import { runAsyncTasksJob } from "../async-tasks-job.ts";

const TEST_KEYRING = parseEncryptionKeyring(
  "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
);

describe("Worker async-tasks polling, cloud signing, and background calibration", () => {
  test("symptom: runAsyncTasksJob drops cloud-signed async tasks and closes caller-owned transport per tick", async () => {
    const captured: { path: string; search: string; headers: Record<string, string> }[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const u = new URL(req.url);
        captured.push({
          path: u.pathname,
          search: u.search,
          headers: Object.fromEntries(req.headers.entries()),
        });
        return Response.json({ status: "processing" });
      },
    });

    const chBedrock = "01960000-0000-7000-8000-000000000401";
    const keyBedrock = "01960000-0000-7000-8000-000000000411";
    const chVertex = "01960000-0000-7000-8000-000000000402";
    const keyVertex = "01960000-0000-7000-8000-000000000412";
    const chAzure = "01960000-0000-7000-8000-000000000403";
    const keyAzure = "01960000-0000-7000-8000-000000000413";

    const awsSecret = encryptWithKeyring(
      JSON.stringify({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region: "us-east-1",
      }),
      TEST_KEYRING,
      `channel_key:${chBedrock}:${keyBedrock}`,
    );
    const vertexSecret = encryptWithKeyring(
      JSON.stringify({
        access_token: "ya29-worker-test-token",
        expires_at: "2099-01-01T00:00:00.000Z",
      }),
      TEST_KEYRING,
      `channel_key:${chVertex}:${keyVertex}`,
    );
    const azureSecret = encryptWithKeyring(
      JSON.stringify({ apiKey: "az-json-secret", apiVersion: "2024-06-01" }),
      TEST_KEYRING,
      `channel_key:${chAzure}:${keyAzure}`,
    );

    const baseTransport = createTransport(4);
    let closeCalls = 0;
    const sharedTransport = {
      ...baseTransport,
      close() {
        closeCalls += 1;
        baseTransport.close();
      },
    };
    const vertexTokens = new VertexTokens();

    const mockDb = Object.assign(
      async (strings: TemplateStringsArray) => {
        const q = strings.join("?").replace(/\s+/g, " ").trim();
        if (q.includes("WHERE t.status IN ('QUEUED', 'PROCESSING')")) {
          return [
            {
              id: "01960000-0000-7000-8000-000000000421",
              status: "QUEUED",
              channel_id: chBedrock,
              channel_key_id: keyBedrock,
              upstream_task_id: "aws-job-1",
              provider_preset: "bedrock",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: awsSecret,
            },
            {
              id: "01960000-0000-7000-8000-000000000422",
              status: "QUEUED",
              channel_id: chVertex,
              channel_key_id: keyVertex,
              upstream_task_id: "vertex-job-1",
              provider_preset: "vertex",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: vertexSecret,
            },
            {
              id: "01960000-0000-7000-8000-000000000423",
              status: "QUEUED",
              channel_id: chAzure,
              channel_key_id: keyAzure,
              upstream_task_id: "azure-job-1",
              provider_preset: "azure",
              base_url: `http://127.0.0.1:${upstream.port}`,
              routing_policy: {},
              encrypted_secret: azureSecret,
            },
          ];
        }
        if (
          q.startsWith("UPDATE public.async_tasks") &&
          !q.includes("failure_category = 'TIMEOUT'")
        ) {
          return [{ id: "updated" }];
        }
        return [];
      },
      { json: (v: unknown) => v },
    ) as unknown as SQL;

    try {
      const res = await runAsyncTasksJob(mockDb, {
        quotaGuard: null,
        keyring: TEST_KEYRING,
        transport: sharedTransport,
        vertexTokens,
        allowPrivateUpstream: true,
      });
      expect(res.tasksPolled).toBe(3);
      expect(res.tasksUpdated).toBe(3);
      expect(closeCalls).toBe(0);

      expect(captured).toHaveLength(3);
      expect(captured[0]?.headers.authorization).toStartWith("AWS4-HMAC-SHA256 ");
      expect(captured[0]?.headers["x-amz-date"]).toMatch(/^\d{8}T\d{6}Z$/);
      expect(captured[1]?.headers.authorization).toBe("Bearer ya29-worker-test-token");
      expect(captured[2]?.headers["api-key"]).toBe("az-json-secret");
      expect(captured[2]?.search).toContain("api-version=2024-06-01");

      const hmacHeaders = new Headers();
      await signUpstreamRequest({
        auth: {
          scheme: "hmac_sha256",
          signature_header: "x-sig",
          timestamp_header: "x-ts",
          key_id_header: "x-key-id",
          signature_prefix: "v1=",
        },
        secret: JSON.stringify({ keyId: "kid-1", secretKey: "super-secret" }),
        method: "GET",
        url: new URL("https://upstream.example.test/v1/videos/job-1"),
        headers: hmacHeaders,
        body: new Uint8Array(0),
        vertexTokens,
        signal: AbortSignal.timeout(1_000),
      });
      expect(hmacHeaders.get("x-key-id")).toBe("kid-1");
      expect(hmacHeaders.get("x-ts")).toMatch(/^\d+$/);
      expect(hmacHeaders.get("x-sig")).toMatch(/^v1=[0-9a-f]{64}$/);
    } finally {
      baseTransport.close();
      upstream.stop(true);
    }
  });

  test("symptom: runAsyncTasksJob calibrates background SUCCEEDED async_calibrate tasks at task.created_at ignoring later modifiers", async () => {
    const orgId = "01960000-0000-7000-8000-000000000501";
    const modelId = "01960000-0000-7000-8000-000000000502";
    const taskId = "01960000-0000-7000-8000-000000000503";
    const chargeId = "01960000-0000-7000-8000-000000000504";
    const state: { resultJson: Record<string, unknown> | null } = { resultJson: null };

    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("WHERE t.status = 'SUCCEEDED'") && q.includes("billing_calibration")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            channel_id: null,
            channel_key_id: null,
            charge_id: chargeId,
            model_public_id: "sora-2",
            operation: "videos",
            result_json: { seconds: 6, resolution: "1080p" },
            created_at: "2026-06-01T12:00:00.000000Z",
            settlement_currency: "USD",
            customer_group_id: null,
            cost_multiplier_bps: 10_000,
            routing_policy: {},
          },
        ];
      }
      if (q.includes("FROM public.models")) {
        return [
          { id: modelId, public_id: "sora-2", context_window: 128_000, max_output_tokens: 8_192 },
        ];
      }
      if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.fx_rate_versions")) return [];
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000510",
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
                expr: 'video_seconds * if(attrs.resolution == "1080p", 0.20, 0.10)',
                async_calibrate: true,
              },
            },
          },
        ];
      }
      if (
        q.includes("FROM public.pricing_modifiers") &&
        !q.includes("FROM public.price_versions")
      ) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000511",
            layer: "PRODUCT",
            kind: "MULTIPLIER",
            stacking: "MULTIPLY",
            priority: 10,
            enabled: true,
            effective_from: "2026-06-02T00:00:00.000000Z",
            effective_to: null,
            time_windows: [],
            match: { side: "CUSTOMER", model_id: modelId },
            multiplier_numerator: "2",
            multiplier_denominator: "1",
            rate_card_price_version_id: null,
          },
        ];
      }
      if (q.includes("AS charge_created_at")) {
        return [
          {
            organization_id: orgId,
            charge_id: chargeId,
            charge_created_at: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "8000000000",
            balance_version: "2",
            frozen_debt: false,
          },
        ];
      }
      if (q.includes("FROM public.async_tasks") && q.includes("FOR UPDATE")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            api_key_id: null,
            charge_id: chargeId,
            status: "SUCCEEDED",
            result_json: { seconds: 6, resolution: "1080p" },
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
        return [
          {
            id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            member_user_id: null,
            model_id: modelId,
            channel_id: null,
            channel_key_id: null,
            operation: "videos",
            customer_currency: "USD",
            customer_cost_atoms: "2000000000",
            cash_deducted_atoms: "2000000000",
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
        state.resultJson = values[0] as Record<string, unknown>;
        return [];
      }
      if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "8800000000",
            balance_version: "3",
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

    expect(summary.tasksCalibrated).toBe(1);
    expect(state.resultJson).not.toBeNull();
    expect(state.resultJson?.billing_calibration).toMatchObject({
      status: "REFUNDED",
      initial_atoms: "2000000000",
      actual_atoms: "1200000000",
      delta_atoms: "-800000000",
    });
  });

  test("symptom: runAsyncTasksJob calibrates background SUCCEEDED batches task with actual token usage on standard rate card", async () => {
    const orgId = "01960000-0000-7000-8000-000000000801";
    const modelId = "01960000-0000-7000-8000-000000000802";
    const taskId = "01960000-0000-7000-8000-000000000803";
    const chargeId = "01960000-0000-7000-8000-000000000804";
    const state: { resultJson: Record<string, unknown> | null } = { resultJson: null };

    const queryFn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join("?").replace(/\s+/g, " ").trim();
      if (q.includes("WHERE t.status = 'SUCCEEDED'") && q.includes("billing_calibration")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            channel_id: null,
            channel_key_id: null,
            charge_id: chargeId,
            model_public_id: "gpt-batch",
            operation: "batches",
            result_json: { status: "completed", usage: { input_tokens: 1000, output_tokens: 500 } },
            created_at: "2026-06-01T12:00:00.000000Z",
            settlement_currency: "USD",
            customer_group_id: null,
            cost_multiplier_bps: 10_000,
            routing_policy: {},
          },
        ];
      }
      if (q.includes("FROM public.models")) {
        return [
          {
            id: modelId,
            public_id: "gpt-batch",
            context_window: 128_000,
            max_output_tokens: 8_192,
          },
        ];
      }
      if (q.includes("FROM public.currencies")) return [{ code: "USD", decimals: 9 }];
      if (q.includes("FROM public.price_versions") && q.includes("DISTINCT ON")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000810",
            model_id: modelId,
            operation: "*",
            side: "CUSTOMER",
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: {
              input_tokens: { numerator: "1000", denominator: "1" },
              output_tokens: { numerator: "4000", denominator: "1" },
            },
            ceilings: {},
            pricing_spec: {},
          },
        ];
      }
      if (q.includes("AS charge_created_at")) {
        return [
          {
            organization_id: orgId,
            charge_id: chargeId,
            charge_created_at: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (q.includes("FROM public.wallets") && q.includes("FOR UPDATE")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "100000000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (q.includes("FROM public.async_tasks") && q.includes("FOR UPDATE")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            api_key_id: null,
            charge_id: chargeId,
            status: "SUCCEEDED",
            result_json: { status: "completed", usage: { input_tokens: 1000, output_tokens: 500 } },
          },
        ];
      }
      if (q.includes("FROM public.usage_charges") && q.includes("FOR UPDATE")) {
        return [
          {
            id: chargeId,
            organization_id: orgId,
            api_key_id: null,
            member_user_id: null,
            model_id: modelId,
            channel_id: null,
            channel_key_id: null,
            operation: "batches",
            customer_currency: "USD",
            customer_cost_atoms: "1000000",
            cash_deducted_atoms: "1000000",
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
        state.resultJson = values[0] as Record<string, unknown>;
        return [];
      }
      if (q.includes("FROM public.wallets") && q.includes("sub_atoms")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "98000000",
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

    expect(summary.tasksCalibrated).toBe(1);
    expect(state.resultJson?.billing_calibration).toMatchObject({
      status: "SURCHARGED",
      initial_atoms: "1000000",
      actual_atoms: "3000000",
      delta_atoms: "2000000",
    });
  });
});
