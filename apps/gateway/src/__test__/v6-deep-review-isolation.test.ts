import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard, type QuotaGuard } from "@gateway/billing";
import type { OrgMemberRole } from "@gateway/db";
import { verifier } from "@gateway/runtime";
import type { SQL } from "bun";
import { createGatewayApp } from "../app.ts";
import { authenticateRequest, createApiKeyCache, isRestrictedMemberKey } from "../auth.ts";
import { loadGatewayConfig } from "../config.ts";
import { TEST_KEY_HASH, TEST_KEY_PEPPER, TEST_KEYRING } from "./test-fixture.ts";

type RecordedQuery = {
  readonly sql: string;
  readonly params: readonly unknown[];
};

function createRecordingSql(
  handler?: (sql: string, params: readonly unknown[]) => Promise<unknown[]> | unknown[],
) {
  const queries: RecordedQuery[] = [];
  const fn = async (strings: TemplateStringsArray, ...params: unknown[]) => {
    const sql = strings.join("?");
    queries.push({ sql, params });
    return handler ? await handler(sql, params) : [];
  };
  const dbWithHelpers = Object.assign(fn, {
    array(values: unknown[], type?: string) {
      return { kind: "array", values: [...values], type };
    },
    json(value: unknown) {
      return value;
    },
    async begin<T>(
      _isolation: string,
      callback: (tx: typeof dbWithHelpers) => Promise<T>,
    ): Promise<T> {
      return callback(dbWithHelpers);
    },
  });
  return {
    db: dbWithHelpers as unknown as SQL,
    queries,
  };
}

function makeApiKeyDbRow(overrides: {
  id?: string;
  organization_id?: string;
  member_user_id?: string | null;
  member_role?: OrgMemberRole | null;
  member_suspended?: boolean;
  member_user_disabled?: boolean;
  key_hash?: string;
}) {
  return {
    id: overrides.id ?? "01960000-0000-7000-8000-000000000031",
    organization_id: overrides.organization_id ?? "01960000-0000-7000-8000-000000000041",
    member_user_id: overrides.member_user_id ?? null,
    member_role: overrides.member_role ?? null,
    member_suspended: overrides.member_suspended ?? false,
    member_user_disabled: overrides.member_user_disabled ?? false,
    customer_group_id: null,
    key_hash: overrides.key_hash ?? TEST_KEY_HASH,
    key_prefix: "sk-test-",
    name: "test-key",
    allowed_models: null,
    allowed_ip_cidrs: [],
    tags: [],
    rpm_limit: null,
    tpm_limit: null,
    max_concurrency: null,
    spend_limit_atoms: null,
    spend_limit_window: null,
    enabled: true,
    expires_at: null,
    settlement_currency: "USD",
    min_balance_atoms: "0",
    org_max_concurrency: 100,
    org_rpm_limit: null,
    org_tpm_limit: null,
    org_allowed_ip_cidrs: [],
    org_disabled: false,
  };
}

describe("v6 deep-review gateway isolation and async calibration regressions", () => {
  test("symptom: disabled member user API key is admitted instead of rejected with 403 account_disabled", async () => {
    const memberId = "01960000-0000-7000-8000-000000000077";
    const keyHash = verifier("sk-disabled-member", TEST_KEY_PEPPER);
    let userDisabled = true;
    const { db, queries } = createRecordingSql((sql) => {
      if (sql.includes("FROM public.api_keys")) {
        return [
          makeApiKeyDbRow({
            key_hash: keyHash,
            member_user_id: memberId,
            member_role: "MEMBER",
            member_user_disabled: userDisabled,
          }),
        ];
      }
      return [];
    });

    const apiKeyCache = createApiKeyCache(db, 30_000);
    const quotaGuard = { isKeyRevoked: async () => false } as unknown as QuotaGuard;
    const touched: string[] = [];

    await expect(
      authenticateRequest({
        headers: new Headers({ authorization: "Bearer sk-disabled-member" }),
        keyPepper: TEST_KEY_PEPPER,
        apiKeyCache,
        quotaGuard,
        onApiKeyAuthenticated: (id) => touched.push(id),
      }),
    ).rejects.toMatchObject({ status: 403, code: "account_disabled" });
    expect(touched).toEqual([]);
    expect(queries[0]?.sql).toContain("LEFT JOIN public.users u");
    expect(queries[0]?.sql).toContain("m.role AS member_role");
    expect(queries[0]?.sql).toContain("COALESCE(u.disabled, false) AS member_user_disabled");

    userDisabled = false;
    apiKeyCache.clear();
    const ok = await authenticateRequest({
      headers: new Headers({ authorization: "Bearer sk-disabled-member" }),
      keyPepper: TEST_KEY_PEPPER,
      apiKeyCache,
      quotaGuard,
      onApiKeyAuthenticated: (id) => touched.push(id),
    });
    expect(ok.memberRole).toBe("MEMBER");
    expect(ok.memberUserDisabled).toBe(false);
    expect(isRestrictedMemberKey(ok)).toBe(true);
    expect(isRestrictedMemberKey({ ...ok, memberRole: "ADMIN" })).toBe(false);
    expect(isRestrictedMemberKey({ ...ok, memberRole: "OWNER" })).toBe(false);
    expect(isRestrictedMemberKey({ ...ok, memberUserId: null })).toBe(false);
    expect(touched).toEqual([ok.id]);
  });

  test("symptom: enterprise MEMBER key can read org /v1/credits or another member's /v1/generation", async () => {
    const orgId = "01960000-0000-7000-8000-000000000041";
    const memberA = "01960000-0000-7000-8000-0000000000a1";
    const memberB = "01960000-0000-7000-8000-0000000000b2";
    const adminUser = "01960000-0000-7000-8000-0000000000a9";
    const memberRawKey = "sk-member-key";
    const adminRawKey = "sk-admin-key";
    const orgRawKey = "sk-org-key";
    const memberHash = verifier(memberRawKey, TEST_KEY_PEPPER);
    const adminHash = verifier(adminRawKey, TEST_KEY_PEPPER);
    const orgHash = verifier(orgRawKey, TEST_KEY_PEPPER);
    const genUuid = "01960000-0000-7000-8000-000000000090";

    const { db, queries } = createRecordingSql((sql, params) => {
      if (sql.includes("FROM public.api_keys")) {
        const hash = params[0];
        if (hash === memberHash) {
          return [
            makeApiKeyDbRow({
              id: "01960000-0000-7000-8000-000000000031",
              organization_id: orgId,
              member_user_id: memberA,
              member_role: "MEMBER",
              key_hash: memberHash,
            }),
          ];
        }
        if (hash === adminHash) {
          return [
            makeApiKeyDbRow({
              id: "01960000-0000-7000-8000-000000000032",
              organization_id: orgId,
              member_user_id: adminUser,
              member_role: "ADMIN",
              key_hash: adminHash,
            }),
          ];
        }
        if (hash === orgHash) {
          return [
            makeApiKeyDbRow({
              id: "01960000-0000-7000-8000-000000000033",
              organization_id: orgId,
              member_user_id: null,
              member_role: null,
              key_hash: orgHash,
            }),
          ];
        }
        return [];
      }
      if (sql.includes("FROM public.wallets")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "5000000000",
            frozen_debt: false,
            grant_remaining_atoms: "0",
            subscription_remaining_atoms: "0",
            total_credits_atoms: "5000000000",
            total_usage_atoms: "0",
          },
        ];
      }
      if (sql.includes("FROM public.usage_charges")) {
        const hasMemberFilter = sql.includes("uc.member_user_id = ?");
        const filterUser = hasMemberFilter ? params[1] : null;
        if (hasMemberFilter && filterUser !== memberB) {
          return [];
        }
        return [
          {
            id: genUuid,
            request_id: genUuid,
            response_id: "chatcmpl-member-b",
            model_public_id: "gpt-4o",
            operation: "chat",
            channel_name: "ch-1",
            input_tokens: "10",
            output_tokens: "5",
            cache_read_tokens: "0",
            reasoning_tokens: "0",
            media_units: "0",
            customer_cost_atoms: "1000",
            customer_currency: "USD",
            latency_ms: 50,
            ttft_ms: 10,
            pricing_snapshot: null,
            created_at: "2026-06-01T00:00:00.000000Z",
          },
        ];
      }
      return [];
    });

    const gw = createGatewayApp({
      db,
      quotaGuard: createMemoryQuotaGuard(),
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    try {
      const memberCredits = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberCredits.status).toBe(403);
      expect(await memberCredits.json()).toMatchObject({
        error: {
          code: "forbidden",
          message: "Organization credits are restricted to organization owners and administrators",
        },
      });
      expect(queries.some((q) => q.sql.includes("FROM public.wallets"))).toBe(false);

      const adminCredits = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${adminRawKey}` },
        }),
      );
      expect(adminCredits.status).toBe(200);

      const orgCredits = await gw.app.fetch(
        new Request("http://gw.local/v1/credits", {
          headers: { authorization: `Bearer ${orgRawKey}` },
        }),
      );
      expect(orgCredits.status).toBe(200);

      const memberGenByResp = await gw.app.fetch(
        new Request("http://gw.local/v1/generation?id=chatcmpl-member-b", {
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberGenByResp.status).toBe(404);

      const memberGenByUuid = await gw.app.fetch(
        new Request(`http://gw.local/v1/generations/${genUuid}`, {
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberGenByUuid.status).toBe(404);

      const memberGenQueries = queries.filter((q) => q.sql.includes("FROM public.usage_charges"));
      expect(memberGenQueries).toHaveLength(2);
      for (const q of memberGenQueries) {
        expect(q.sql).toContain("uc.member_user_id = ?::uuid");
        expect(q.params).toContain(memberA);
      }

      const adminGen = await gw.app.fetch(
        new Request(`http://gw.local/v1/generations/${genUuid}`, {
          headers: { authorization: `Bearer ${adminRawKey}` },
        }),
      );
      expect(adminGen.status).toBe(200);
      const adminGenQuery = queries
        .filter((q) => q.sql.includes("FROM public.usage_charges"))
        .at(-1);
      expect(adminGenQuery?.sql).not.toContain("uc.member_user_id =");
    } finally {
      await gw.close();
    }
  });

  test("symptom: /v1/videos routes leak batch tasks or sibling members' tasks and calibrate using completion nowIso instead of task.created_at", async () => {
    const orgId = "01960000-0000-7000-8000-000000000041";
    const memberA = "01960000-0000-7000-8000-0000000000a1";
    const taskId = "01960000-0000-7000-8000-0000000000cc";
    const chargeId = "01960000-0000-7000-8000-0000000000dd";
    const modelId = "01960000-0000-7000-8000-000000000001";
    const memberRawKey = "sk-video-member";
    const ownerRawKey = "sk-video-owner";
    const memberHash = verifier(memberRawKey, TEST_KEY_PEPPER);
    const ownerHash = verifier(ownerRawKey, TEST_KEY_PEPPER);

    const calibrationState: { resultJson: Record<string, unknown> | null } = { resultJson: null };
    const { db, queries } = createRecordingSql((sql, params) => {
      if (sql.includes("FROM public.api_keys") && !sql.includes("FROM public.async_tasks")) {
        const hash = params[0];
        if (hash === memberHash) {
          return [
            makeApiKeyDbRow({
              id: "01960000-0000-7000-8000-000000000031",
              organization_id: orgId,
              member_user_id: memberA,
              member_role: "MEMBER",
              key_hash: memberHash,
            }),
          ];
        }
        if (hash === ownerHash) {
          return [
            makeApiKeyDbRow({
              id: "01960000-0000-7000-8000-000000000032",
              organization_id: orgId,
              member_user_id: memberA,
              member_role: "OWNER",
              key_hash: ownerHash,
            }),
          ];
        }
        return [];
      }
      if (sql.includes("FROM public.models")) {
        return [
          {
            id: modelId,
            public_id: "sora-2",
            display_name: "Sora 2",
            provider_family: "openai",
            capabilities: ["videos"],
            allowed_operations: ["videos"],
            context_window: 128_000,
            max_output_tokens: 4_096,
            default_rpm_limit: null,
            default_tpm_limit: null,
            default_max_concurrency: null,
            enabled: true,
          },
        ];
      }
      if (sql.includes("FROM public.currencies")) {
        return [{ code: "USD", decimals: 9 }];
      }
      if (sql.includes("FROM public.price_versions") && sql.includes("DISTINCT ON")) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000051",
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
                expr: "video_seconds * 1",
                reserve_expr: "video_seconds * 1",
                async_calibrate: true,
              },
            },
            version: 1,
            source_digest: "a".repeat(64),
          },
        ];
      }
      if (
        sql.includes("FROM public.pricing_modifiers") &&
        !sql.includes("FROM public.price_versions")
      ) {
        return [
          {
            id: "01960000-0000-7000-8000-000000000052",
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
      if (sql.includes("FROM public.organizations")) {
        return [{ settlement_currency: "USD", customer_group_id: null }];
      }
      if (sql.includes("FROM public.wallets")) {
        return [
          {
            organization_id: orgId,
            currency: "USD",
            cash_atoms: "50000000000",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (sql.includes("AS charge_created_at")) {
        return [
          {
            organization_id: orgId,
            charge_id: chargeId,
            charge_created_at: "2026-06-01T12:00:00.000000Z",
          },
        ];
      }
      if (sql.includes("FROM public.usage_charges") && sql.includes("FOR UPDATE")) {
        return [
          {
            id: chargeId,
            organization_id: orgId,
            api_key_id: "01960000-0000-7000-8000-000000000032",
            member_user_id: memberA,
            model_id: modelId,
            channel_id: null,
            channel_key_id: null,
            operation: "videos",
            customer_currency: "USD",
            customer_cost_atoms: "10000000000",
            supplier_currency: "USD",
            supplier_cost_atoms: "0",
            supplier_cost_usd_atoms: "0",
            fx_rate_snapshot: null,
          },
        ];
      }
      if (sql.includes("UPDATE public.async_tasks") && sql.includes("SET result_json =")) {
        calibrationState.resultJson = params[0] as Record<string, unknown>;
        return [];
      }
      if (sql.includes("SELECT count(*)::text AS total")) {
        return [{ total: "0" }];
      }
      if (sql.includes("FROM public.async_tasks") && sql.includes("FOR UPDATE")) {
        return [
          {
            id: taskId,
            organization_id: orgId,
            api_key_id: "01960000-0000-7000-8000-000000000032",
            charge_id: chargeId,
            status: "SUCCEEDED",
            result_json: { seconds: 10 },
          },
        ];
      }
      if (sql.includes("FROM public.async_tasks") && sql.includes("WHERE id = ?::uuid")) {
        if (sql.includes("api_key_id IN")) return [];
        return [
          {
            id: taskId,
            request_id: taskId,
            charge_id: chargeId,
            organization_id: orgId,
            api_key_id: "01960000-0000-7000-8000-000000000032",
            channel_id: null,
            channel_key_id: null,
            model_public_id: "sora-2",
            operation: "videos",
            upstream_task_id: "up-1",
            status: "SUCCEEDED",
            user_cancelled: false,
            upstream_billed: false,
            failure_category: null,
            refund_eligibility: "NOT_APPLICABLE",
            refund_tx_id: null,
            result_json: calibrationState.resultJson ?? { seconds: 10 },
            created_at: "2026-06-01T12:00:00.000000Z",
            updated_at: "2026-06-01T12:05:00.000000Z",
            completed_at: "2026-06-01T12:05:00.000000Z",
          },
        ];
      }
      return [];
    });

    const gw = createGatewayApp({
      db,
      quotaGuard: createMemoryQuotaGuard(),
      nowMs: () => Date.parse("2026-06-05T12:00:00.000Z"),
      config: loadGatewayConfig({
        DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
        ENCRYPTION_KEYS: TEST_KEYRING,
        KEY_PEPPER: TEST_KEY_PEPPER,
      }),
    });
    try {
      await gw.deps.snapshotStore.reload();

      const memberList = await gw.app.fetch(
        new Request("http://gw.local/v1/videos", {
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberList.status).toBe(200);
      const listQueries = queries.filter((q) => q.sql.includes("FROM public.async_tasks"));
      expect(listQueries).toHaveLength(2);
      for (const q of listQueries) {
        expect(q.sql).toContain("AND operation = 'videos'");
        expect(q.sql).toContain("AND api_key_id IN (");
        expect(q.params).toContain(memberA);
      }

      const memberGet = await gw.app.fetch(
        new Request(`http://gw.local/v1/videos/task_${taskId}`, {
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberGet.status).toBe(404);
      const memberGetQuery = queries
        .filter((q) => q.sql.includes("FROM public.async_tasks"))
        .at(-1);
      expect(memberGetQuery?.sql).toContain("WHERE id = ?::uuid");
      expect(memberGetQuery?.sql).toContain("AND operation = 'videos'");
      expect(memberGetQuery?.sql).toContain("AND api_key_id IN (");

      const memberCancel = await gw.app.fetch(
        new Request(`http://gw.local/v1/videos/task_${taskId}/cancel`, {
          method: "POST",
          headers: { authorization: `Bearer ${memberRawKey}` },
        }),
      );
      expect(memberCancel.status).toBe(404);
      const memberCancelQuery = queries
        .filter((q) => q.sql.includes("FROM public.async_tasks"))
        .at(-1);
      expect(memberCancelQuery?.sql).toContain("WHERE id = ?::uuid");
      expect(memberCancelQuery?.sql).toContain("AND operation = 'videos'");
      expect(memberCancelQuery?.sql).toContain("AND api_key_id IN (");

      const ownerGet = await gw.app.fetch(
        new Request(`http://gw.local/v1/videos/task_${taskId}`, {
          headers: { authorization: `Bearer ${ownerRawKey}` },
        }),
      );
      expect(ownerGet.status).toBe(200);
      expect(calibrationState.resultJson).not.toBeNull();
      expect(calibrationState.resultJson?.billing_calibration).toMatchObject({
        status: "EXACT",
        initial_atoms: "10000000000",
        actual_atoms: "10000000000",
        delta_atoms: "0",
      });

      const ownerLookupQuery = queries.find(
        (q) =>
          q.sql.includes("FROM public.async_tasks") &&
          q.sql.includes("AND operation = 'videos'") &&
          !q.sql.includes("api_key_id IN") &&
          q.sql.includes("WHERE id = ?::uuid"),
      );
      expect(ownerLookupQuery).toBeDefined();
    } finally {
      await gw.close();
    }
  });
});
