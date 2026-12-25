import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { auditBillingConservation, createRedisQuotaGuard, type QuotaGuard } from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { issueInvoiceInTx } from "@gateway/payments";
import type { SQL } from "bun";
import {
  createConsoleApps,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-enterprise-alloc-pepper";

type ReqMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

function sendHttp(
  origin: string,
  method: ReqMethod,
  path: string,
  cookie?: string,
  body?: unknown,
) {
  return fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(method !== "GET" ? { origin, "sec-fetch-site": "same-origin" } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function seedCnyFixedModel(
  db: SQL,
  adminOrigin: string,
  adminCookie: string,
  channelId: string,
  publicId: string,
  atomsPerRequest: bigint,
) {
  const modelRes = await expectJson<{ model: { id: string } }>(
    await sendHttp(adminOrigin, "POST", "/admin/v1/models", adminCookie, {
      public_id: publicId,
      display_name: publicId,
      provider_family: "openai",
      capabilities: ["chat"],
      allowed_operations: ["chat"],
    }),
    201,
  );
  const modelId = modelRes.model.id;
  await sendHttp(adminOrigin, "POST", "/admin/v1/routes", adminCookie, {
    model_id: modelId,
    channel_id: channelId,
    upstream_model_id: publicId,
  });

  const customerRates = { requests: { numerator: atomsPerRequest.toString(), denominator: "1" } };
  const customerCeilings = { requests: "1" };
  const customerDigest = new Bun.CryptoHasher("sha256")
    .update(`${modelId}:CUSTOMER:CNY:${JSON.stringify(customerRates)}`)
    .digest("hex");
  await db`
    INSERT INTO public.price_versions (
      id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, effective_from, source, source_digest
    )
    VALUES (
      ${fastUuidV7()}::uuid,
      ${modelId}::uuid,
      '*',
      'CUSTOMER',
      'CNY',
      'REQUEST_COMPLETION',
      ${db.json(customerRates)},
      ${db.json(customerCeilings)},
      ${db.json({})},
      1,
      now() - INTERVAL '1 hour',
      'MANUAL',
      ${customerDigest}
    )
  `;

  const supplierRates = { requests: { numerator: "1000000", denominator: "1" } };
  const supplierDigest = new Bun.CryptoHasher("sha256")
    .update(`${modelId}:SUPPLIER:USD:${JSON.stringify(supplierRates)}`)
    .digest("hex");
  await db`
    INSERT INTO public.price_versions (
      id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, effective_from, source, source_digest
    )
    VALUES (
      ${fastUuidV7()}::uuid,
      ${modelId}::uuid,
      '*',
      'SUPPLIER',
      'USD',
      'REQUEST_COMPLETION',
      ${db.json(supplierRates)},
      ${db.json(customerCeilings)},
      ${db.json({})},
      1,
      now() - INTERVAL '1 hour',
      'MANUAL',
      ${supplierDigest}
    )
  `;
  return modelId;
}

interface Fixture {
  db: SQL;
  quotaGuard: QuotaGuard;
  gateway: GatewayInstance;
  gatewayOrigin: string;
  clientOrigin: string;
  adminOrigin: string;
  adminCookie: string;
  ownerCookie: string;
  ownerUserId: string;
  memberM1Id: string;
  memberM2Id: string;
  memberM3Id: string;
  orgId: string;
  channelId: string;
  modelPublicId: string;
  getUpstreamHits: () => number;
  resetUpstreamHits: () => void;
  stop: () => Promise<void>;
}

let f!: Fixture;

beforeAll(async () => {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-alloc-",
    pgUser: "stg_alloc",
    dbName: "stg_alloc",
  });
  const db = infra.db;
  const redisPrefix = "stg_v6_alloc";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: "gw-alloc-1",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  let upstreamHits = 0;
  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      upstreamHits += 1;
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl-alloc-${upstreamHits}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "cny-fixed-006",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 50,
          total_tokens: 150,
        },
      });
    },
  });

  const gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      ADAPTIVE_LOW_FLUSH_MS: "1",
      ADAPTIVE_HIGH_FLUSH_MS: "2",
    }),
  });
  await gateway.start();
  const gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  const gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const clientHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const adminHolder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const clientPort = clientHolder.port!;
  const adminPort = adminHolder.port!;
  await Promise.all([clientHolder.stop(true), adminHolder.stop(true)]);
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;

  const consoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      CLIENT_ORIGIN: clientOrigin,
      ADMIN_ORIGIN: adminOrigin,
      GATEWAY_BASE_URL: gatewayOrigin,
    }),
  });
  await consoleApps.start();
  const clientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: clientPort,
    fetch: consoleApps.clientApp.fetch,
  });
  const adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: consoleApps.adminApp.fetch,
  });

  const bootRes = await sendHttp(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "alloc-admin@example.com",
    admin_password: "AllocAdminPassword123!",
    admin_name: "Alloc Admin",
    channel_name: "alloc-upstream",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamServer.port}`,
    api_key: "sk-alloc-upstream",
    models: [
      {
        public_id: "boot-alloc",
        upstream_model_id: "boot-alloc",
        supplier_rates_usd: { input: "1", output: "2" },
        customer_rates_usd: { input: "1", output: "2" },
      },
    ],
    create_demo_api_key: false,
  });
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const channelId = ((await bootRes.json()) as { channel: { id: string } }).channel.id;
  await expectJson(
    await sendHttp(adminOrigin, "PATCH", "/admin/v1/settings", adminCookie, {
      enterprise_onboarding_mode: "AUTO",
    }),
    200,
  );

  const modelPublicId = "cny-fixed-006";
  await seedCnyFixedModel(db, adminOrigin, adminCookie, channelId, modelPublicId, 60_000_000n);
  await gateway.deps.snapshotStore.reload();

  const regOwner = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
    email: "ent-owner@example.com",
    password: "OwnerPassword123!",
    name: "Enterprise Owner",
    settlement_currency: "CNY",
  });
  const ownerCookie = extractCookie(regOwner, "stg_client_session");
  const ownerData = await expectJson<{
    user: { id: string };
    organization: { id: string };
  }>(regOwner, 201);
  const ownerUserId = ownerData.user.id;

  const teamOrgRes = await sendHttp(clientOrigin, "POST", "/api/v1/orgs", ownerCookie, {
    name: "Enterprise V5 Team",
    settlement_currency: "CNY",
  });
  const orgId = (await expectJson<{ organization: { id: string } }>(teamOrgRes, 201)).organization
    .id;

  await expectJson(
    await sendHttp(adminOrigin, "POST", `/admin/v1/orgs/${orgId}/wallet/adjust`, adminCookie, {
      cash_delta_atoms: "100000000000",
      reason: "V5 initial CNY 100.00 deposit",
      idempotency_key: "v5-init-deposit-100cny",
    }),
    200,
  );

  const registerAndAttachMember = async (email: string, name: string) => {
    const r = await sendHttp(clientOrigin, "POST", "/api/v1/auth/register", undefined, {
      email,
      password: "MemberPassword123!",
      name,
    });
    const d = await expectJson<{ user: { id: string } }>(r, 201);
    await db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${orgId}::uuid, ${d.user.id}::uuid, 'MEMBER')
      ON CONFLICT DO NOTHING
    `;
    return d.user.id;
  };

  const memberM1Id = await registerAndAttachMember("member-m1@example.com", "Member M1");
  const memberM2Id = await registerAndAttachMember("member-m2@example.com", "Member M2");
  const memberM3Id = await registerAndAttachMember("member-m3@example.com", "Member M3");

  f = {
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    clientOrigin,
    adminOrigin,
    adminCookie,
    ownerCookie,
    ownerUserId,
    memberM1Id,
    memberM2Id,
    memberM3Id,
    orgId,
    channelId,
    modelPublicId,
    getUpstreamHits: () => upstreamHits,
    resetUpstreamHits: () => {
      upstreamHits = 0;
    },
    async stop() {
      await Promise.allSettled([
        clientServer.stop(true),
        adminServer.stop(true),
        gatewayServer.stop(true),
        upstreamServer.stop(true),
      ]);
      await consoleApps.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await quotaGuard.close().catch(() => undefined);
      await infra.stop().catch(() => undefined);
    },
  };
});

afterAll(async () => {
  await f?.stop();
});

describe("T8.1 Enterprise Member Sub-Quotas, Billing Profile & Org Audit Logs (V5-1, V5-2, V5-3)", () => {
  let m1ApiKeySecret = "";
  let m1AllocationId = "";
  let firstSettledChargeId = "";

  test("V5-1: 100 concurrent requests against CNY 1.00 member quota at CNY 0.06/req strictly caps at <= 16 successes with zero I1-I6 drift", async () => {
    const allocRes = await expectJson<{
      allocation: { id: string; allocated_atoms: string; spent_atoms: string };
    }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/allocations`, f.ownerCookie, {
        user_id: f.memberM1Id,
        allocated_atoms: "1000000000",
        reason: "V5-1 monthly budget",
      }),
      201,
    );
    m1AllocationId = allocRes.allocation.id;
    expect(allocRes.allocation.allocated_atoms).toBe("1000000000");
    expect(allocRes.allocation.spent_atoms).toBe("0");

    const keyRes = await expectJson<{
      api_key: { id: string; member_user_id: string | null; tags: string[] };
      secret_key: string;
    }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/api-keys`, f.ownerCookie, {
        name: "M1 Key",
        member_user_id: f.memberM1Id,
        tags: ["engineering", "v5"],
        rpm_limit: 5000,
        max_concurrency: 200,
      }),
      201,
    );
    expect(keyRes.api_key.member_user_id).toBe(f.memberM1Id);
    expect(keyRes.api_key.tags).toEqual(["engineering", "v5"]);
    m1ApiKeySecret = keyRes.secret_key;

    const orgBefore = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${f.orgId}::uuid
    `;
    const initialCash = BigInt(orgBefore[0]!.cash_atoms);
    expect(initialCash).toBe(100_000_000_000n);

    f.resetUpstreamHits();
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${m1ApiKeySecret}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: f.modelPublicId,
            messages: [{ role: "user", content: `v5-1-${i}` }],
          }),
        }).then(async (res) => {
          const body = (await res.json().catch(() => ({}))) as {
            error?: { code?: string };
          };
          return { status: res.status, errorCode: body.error?.code ?? null };
        }),
      ),
    );

    const successes = responses.filter((r) => r.status === 200);
    const rejected = responses.filter((r) => r.status !== 200);
    expect(successes.length).toBeGreaterThan(0);
    expect(successes.length).toBeLessThanOrEqual(16);
    expect(rejected.length).toBe(100 - successes.length);
    for (const rej of rejected) {
      expect(rej.status).toBe(402);
      expect(rej.errorCode).toBe("member_allocation_exceeded");
    }

    await waitFor(async () => {
      const mem = await f.quotaGuard.inspectMemberAllocation(f.orgId, f.memberM1Id);
      const org = await f.quotaGuard.inspectOrgState(f.orgId);
      return mem && org && mem.reservedAtoms === 0n && org.reservedAtoms === 0n ? true : null;
    }, 5_000);

    const expectedSpent = BigInt(successes.length) * 60_000_000n;
    const [allocRow] = await f.db<{ spent_atoms: string; allocated_atoms: string }[]>`
      SELECT spent_atoms::text, allocated_atoms::text
      FROM public.enterprise_member_allocations
      WHERE id = ${m1AllocationId}::uuid
    `;
    const spentAtoms = BigInt(allocRow!.spent_atoms);
    expect(spentAtoms).toBe(expectedSpent);
    expect(spentAtoms).toBeLessThanOrEqual(1_000_000_000n);

    const [walletAfter] = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${f.orgId}::uuid
    `;
    const orgNetDeduction = initialCash - BigInt(walletAfter!.cash_atoms);
    expect(orgNetDeduction).toBe(spentAtoms);

    const redisMem = await f.quotaGuard.inspectMemberAllocation(f.orgId, f.memberM1Id);
    expect(redisMem).not.toBeNull();
    expect(redisMem!.reservedAtoms).toBe(0n);
    expect(redisMem!.spentAtoms).toBe(spentAtoms);

    const charges = await f.db<{ id: string; member_user_id: string | null }[]>`
      SELECT id, member_user_id
      FROM public.usage_charges
      WHERE organization_id = ${f.orgId}::uuid AND status = 'SETTLED'
      ORDER BY created_at ASC
    `;
    expect(charges.length).toBe(successes.length);
    expect(charges[0]!.member_user_id).toBe(f.memberM1Id);
    firstSettledChargeId = charges[0]!.id;

    const audit = await auditBillingConservation(f.db, f.quotaGuard);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
    expect(audit.i6MemberAllocationDriftAtoms).toBe(0n);
  });

  test("V5-2: CHARGE_REFUND restores member spent_atoms by exact 60,000,000 and allows 1 additional request", async () => {
    const [beforeRow] = await f.db<{ spent_atoms: string }[]>`
      SELECT spent_atoms::text
      FROM public.enterprise_member_allocations
      WHERE id = ${m1AllocationId}::uuid
    `;
    const spentBefore = BigInt(beforeRow!.spent_atoms);

    const refundRes = await sendHttp(
      f.adminOrigin,
      "POST",
      `/admin/v1/charges/${firstSettledChargeId}/refund`,
      f.adminCookie,
      {
        amount_atoms: "60000000",
        reason: "V5-2 refund 1 request",
        idempotency_key: "v5-2-refund-charge-1",
      },
    );
    await expectJson(refundRes, 200);

    const [afterRefundRow] = await f.db<{ spent_atoms: string }[]>`
      SELECT spent_atoms::text
      FROM public.enterprise_member_allocations
      WHERE id = ${m1AllocationId}::uuid
    `;
    expect(BigInt(afterRefundRow!.spent_atoms)).toBe(spentBefore - 60_000_000n);

    const redisAfterRefund = await f.quotaGuard.inspectMemberAllocation(f.orgId, f.memberM1Id);
    expect(redisAfterRefund!.spentAtoms).toBe(spentBefore - 60_000_000n);

    const oneMore = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${m1ApiKeySecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "v5-2-after-refund" }],
      }),
    });
    expect(oneMore.status).toBe(200);
    await oneMore.arrayBuffer();

    const overCap = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${m1ApiKeySecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "v5-2-over-cap" }],
      }),
    });
    expect(overCap.status).toBe(402);
    const overBody = (await overCap.json()) as { error: { code: string } };
    expect(overBody.error.code).toBe("member_allocation_exceeded");

    const audit = await auditBillingConservation(f.db, f.quotaGuard);
    expect(audit.violations).toEqual([]);
    expect(audit.ok).toBe(true);
  });

  test("V5-3: expired allocation and revoked allocation (within <= 500ms) yield 20/20 402 with 0 upstream dispatches", async () => {
    const expiredIso = new Date(Date.now() - 1_000).toISOString();
    await expectJson(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/allocations`, f.ownerCookie, {
        user_id: f.memberM2Id,
        allocated_atoms: "500000000",
        expires_at: expiredIso,
        reason: "V5-3 already expired",
      }),
      201,
    );
    const m2KeyRes = await expectJson<{ secret_key: string }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/api-keys`, f.ownerCookie, {
        name: "M2 Expired Key",
        member_user_id: f.memberM2Id,
      }),
      201,
    );

    f.resetUpstreamHits();
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${m2KeyRes.secret_key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: f.modelPublicId,
          messages: [{ role: "user", content: `expired-${i}` }],
        }),
      });
      expect(res.status).toBe(402);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("member_allocation_exceeded");
    }
    expect(f.getUpstreamHits()).toBe(0);

    const m3Alloc = await expectJson<{ allocation: { id: string } }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/allocations`, f.ownerCookie, {
        user_id: f.memberM3Id,
        allocated_atoms: "500000000",
        reason: "V5-3 revoke test",
      }),
      201,
    );
    const m3KeyRes = await expectJson<{ secret_key: string }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/api-keys`, f.ownerCookie, {
        name: "M3 Active Key",
        member_user_id: f.memberM3Id,
      }),
      201,
    );

    const preRevoke = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${m3KeyRes.secret_key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "pre-revoke" }],
      }),
    });
    expect(preRevoke.status).toBe(200);
    await preRevoke.arrayBuffer();

    const tRevokeStart = performance.now();
    await expectJson<{ allocation: { revoked_at: string | null } }>(
      await sendHttp(
        f.clientOrigin,
        "DELETE",
        `/api/v1/orgs/${f.orgId}/allocations/${m3Alloc.allocation.id}`,
        f.ownerCookie,
      ),
      200,
    );
    const revokeElapsedMs = performance.now() - tRevokeStart;
    expect(revokeElapsedMs).toBeLessThanOrEqual(500);

    f.resetUpstreamHits();
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${m3KeyRes.secret_key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: f.modelPublicId,
          messages: [{ role: "user", content: `revoked-${i}` }],
        }),
      });
      expect(res.status).toBe(402);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("member_allocation_exceeded");
    }
    expect(f.getUpstreamHits()).toBe(0);
  });

  test("batch allocations, admin allocations, non-member zero-overhead key, billing profile invoice snapshot, and org audit logs", async () => {
    const batchRes = await expectJson<{
      items: { id: string; user_id: string; allocated_atoms: string }[];
    }>(
      await sendHttp(
        f.clientOrigin,
        "POST",
        `/api/v1/orgs/${f.orgId}/allocations/batch`,
        f.ownerCookie,
        {
          items: [
            { user_id: f.memberM2Id, allocated_atoms: "800000000", reason: "batch M2" },
            { user_id: f.memberM3Id, allocated_atoms: "900000000", reason: "batch M3" },
          ],
        },
      ),
      201,
    );
    expect(batchRes.items.length).toBe(2);

    const adminList = await expectJson<{ items: { id: string; user_id: string }[] }>(
      await sendHttp(f.adminOrigin, "GET", `/admin/v1/orgs/${f.orgId}/allocations`, f.adminCookie),
      200,
    );
    expect(adminList.items.length).toBe(3);

    const m3Row = adminList.items.find((r) => r.user_id === f.memberM3Id)!;
    const adminPatched = await expectJson<{ allocation: { allocated_atoms: string } }>(
      await sendHttp(
        f.adminOrigin,
        "PATCH",
        `/admin/v1/orgs/${f.orgId}/allocations/${m3Row.id}`,
        f.adminCookie,
        { allocated_atoms: "1200000000", reason: "admin bump" },
      ),
      200,
    );
    expect(adminPatched.allocation.allocated_atoms).toBe("1200000000");

    const plainKey = await expectJson<{
      api_key: { id: string; member_user_id: string | null };
      secret_key: string;
    }>(
      await sendHttp(f.clientOrigin, "POST", `/api/v1/orgs/${f.orgId}/api-keys`, f.ownerCookie, {
        name: "Org Plain Key",
      }),
      201,
    );
    expect(plainKey.api_key.member_user_id).toBeNull();
    const plainRes = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${plainKey.secret_key}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: f.modelPublicId,
        messages: [{ role: "user", content: "plain-non-member" }],
      }),
    });
    expect(plainRes.status).toBe(200);
    await plainRes.arrayBuffer();
    expect(await f.quotaGuard.inspectMemberAllocation(f.orgId, f.ownerUserId)).toBeNull();

    const savedProfile = await expectJson<{
      billing_profile: {
        legal_name: string;
        tax_id: string | null;
        billing_email: string | null;
        country: string | null;
      };
    }>(
      await sendHttp(
        f.clientOrigin,
        "PUT",
        `/api/v1/orgs/${f.orgId}/billing-profile`,
        f.ownerCookie,
        {
          legal_name: "Acme AI Ltd.",
          tax_id: "91310000MA1FL0000X",
          billing_email: "billing@acme-ai.example.com",
          address_line1: "88 Century Ave",
          city: "Shanghai",
          country: "CN",
        },
      ),
      200,
    );
    expect(savedProfile.billing_profile.legal_name).toBe("Acme AI Ltd.");
    expect(savedProfile.billing_profile.country).toBe("CN");

    const orderId = fastUuidV7();
    await f.db`
      INSERT INTO public.payment_orders (
        id, organization_id, kind, provider, external_id,
        fiat_currency, fiat_amount_cents, credit_currency, credit_atoms, bonus_atoms,
        status, paid_at
      )
      VALUES (
        ${orderId}::uuid,
        ${f.orgId}::uuid,
        'TOPUP',
        'stripe',
        ${`cs_test_${orderId}`},
        'CNY',
        10000,
        'CNY',
        100000000000,
        0,
        'PAID',
        now()
      )
    `;
    const invoiceId = await f.db.begin("isolation level read committed", (tx) =>
      issueInvoiceInTx(
        tx,
        {
          id: orderId,
          organization_id: f.orgId,
          fiat_currency: "CNY",
          fiat_amount_cents: 10000,
        },
        "202612",
      ),
    );
    const [invRow] = await f.db<{ billing_profile: Record<string, unknown> }[]>`
      SELECT billing_profile FROM public.invoices WHERE id = ${invoiceId}::uuid
    `;
    expect(invRow!.billing_profile.legal_name).toBe("Acme AI Ltd.");
    expect(invRow!.billing_profile.tax_id).toBe("91310000MA1FL0000X");
    expect(invRow!.billing_profile.billing_email).toBe("billing@acme-ai.example.com");
    expect(invRow!.billing_profile.country).toBe("CN");

    const auditLogs = await expectJson<{ items: { action: string; organization_id: string }[] }>(
      await sendHttp(
        f.clientOrigin,
        "GET",
        `/api/v1/orgs/${f.orgId}/audit-logs?limit=50`,
        f.ownerCookie,
      ),
      200,
    );
    const actions = new Set(auditLogs.items.map((row) => row.action));
    expect(actions.has("member_allocation.upsert")).toBe(true);
    expect(actions.has("member_allocation.batch_upsert")).toBe(true);
    expect(actions.has("member_allocation.revoke")).toBe(true);
    expect(actions.has("org_billing_profile.update")).toBe(true);
    expect(actions.has("api_key.create")).toBe(true);
    for (const row of auditLogs.items) {
      expect(row.organization_id).toBe(f.orgId);
    }

    const finalAudit = await auditBillingConservation(f.db, f.quotaGuard);
    expect(finalAudit.violations).toEqual([]);
    expect(finalAudit.ok).toBe(true);
  });
});
