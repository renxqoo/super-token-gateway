import { expect } from "bun:test";
import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import { verifier } from "@gateway/runtime";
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
import { expectJson, extractCookie, sendReq, type HttpMethod } from "./v6-console-test-harness.ts";
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-v15-lifecycle-pepper";
const REDIS_PREFIX = "stg_v15";

export type PriceVersionSnapshot = {
  readonly id: string;
  readonly version: number;
  readonly effective_from: string;
  readonly source_digest: string;
  readonly rates_json: string;
  readonly ceilings_json: string;
  readonly pricing_spec_json: string;
};

export type UsageChargeSnapshot = {
  readonly id: string;
  readonly customer_cost_atoms: string;
  readonly customer_currency: string;
  readonly fx_rate_snapshot: string | null;
  readonly pricing_snapshot: Record<string, unknown> | null;
};

export async function createPriceLifecycleFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-v15-",
    pgUser: "stg_v15_pg",
    dbName: "stg_v15_test",
  });
  const db: SQL = infra.db;
  const quotaGuard: QuotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: REDIS_PREFIX,
    defaultGwId: "gw-v15",
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      return Response.json({
        id: `chatcmpl_v15_${crypto.randomUUID().slice(0, 8)}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: typeof body.model === "string" ? body.model : "v15-chat",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "ok" },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 500,
          total_tokens: 1500,
        },
      });
    },
  });
  const upstreamPort = upstreamServer.port!;

  const gateway: GatewayInstance = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
      SNAPSHOT_REFRESH_INTERVAL_MS: "600000",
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
      REDIS_KEY_PREFIX: REDIS_PREFIX,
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

  const bootRes = await sendReq(adminOrigin, "POST", "/admin/v1/quickstart/bootstrap", undefined, {
    admin_email: "v15-admin@example.com",
    admin_password: "V15AdminPassword123!",
    admin_name: "V15 Admin",
    channel_name: "v15-mock-channel",
    provider_preset: "openai",
    base_url: `http://127.0.0.1:${upstreamPort}/v1`,
    api_key: "sk-v15-mock",
    models: [
      {
        public_id: "v15-boot",
        upstream_model_id: "v15-boot",
        supplier_rates_usd: { input: "0.1", output: "0.4" },
        customer_rates_usd: { input: "1", output: "4" },
      },
    ],
    create_demo_api_key: false,
  });
  if (bootRes.status !== 201) {
    throw new Error(`Bootstrap failed (${bootRes.status}): ${await bootRes.text()}`);
  }
  const adminCookie = extractCookie(bootRes, "stg_admin_session");
  const channelId = ((await bootRes.json()) as { channel: { id: string } }).channel.id;

  const adminReq = (method: HttpMethod, path: string, body?: unknown) =>
    sendReq(adminOrigin, method, path, adminCookie, body);
  const clientReq = (method: HttpMethod, path: string, body?: unknown) =>
    sendReq(clientOrigin, method, path, undefined, body);

  await expectJson(
    await adminReq("POST", "/admin/v1/fx-rates", {
      base_currency: "USD",
      quote_currency: "CNY",
      rate_numerator: "725",
      rate_denominator: "100",
      effective_from: "2026-01-02T00:00:00.000Z",
    }),
    201,
  );

  let orgSeq = 0;

  async function createModel(publicId: string): Promise<string> {
    const res = await expectJson<{ model: { id: string } }>(
      await adminReq("POST", "/admin/v1/models", {
        public_id: publicId,
        display_name: publicId,
        provider_family: "openai",
        capabilities: ["chat"],
        context_window: 128_000,
        max_output_tokens: 16_384,
      }),
      201,
    );
    await db`
      INSERT INTO public.model_routes (model_id, channel_id, upstream_model_id, priority, weight)
      VALUES (${res.model.id}::uuid, ${channelId}::uuid, ${publicId}, 100, 100)
    `;
    return res.model.id;
  }

  async function createOrgAndKey(
    currency: SettlementCurrency,
    initialCashAtoms: bigint,
  ): Promise<{ orgId: string; apiKeyId: string; rawKey: string }> {
    const seq = ++orgSeq;
    const orgId = fastUuidV7();
    const userId = fastUuidV7();
    const apiKeyId = fastUuidV7();
    const rawKey = `sk_live_v15_${seq}_${crypto.randomUUID().replace(/-/g, "")}`;
    await db`
      INSERT INTO public.users (id, email, name)
      VALUES (${userId}::uuid, ${`v15-user-${seq}@example.com`}, ${`V15 User ${seq}`})
    `;
    await db`
      INSERT INTO public.organizations (
        id, name, slug, kind, settlement_currency, referral_code
      )
      VALUES (
        ${orgId}::uuid,
        ${`V15 Org ${seq}`},
        ${`v15-org-${seq}`},
        'TEAM',
        ${currency},
        ${`V15REF${seq}`}
      )
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency, cash_atoms, balance_version)
      VALUES (${orgId}::uuid, ${currency}, 0, 0)
    `;
    await db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${orgId}::uuid, ${userId}::uuid, 'OWNER')
    `;
    await db`
      INSERT INTO public.api_keys (
        id, organization_id, name, key_prefix, key_hash, rpm_limit, tpm_limit
      )
      VALUES (
        ${apiKeyId}::uuid,
        ${orgId}::uuid,
        ${`v15-key-${seq}`},
        ${rawKey.slice(0, 16)},
        ${verifier(rawKey, KEY_PEPPER)},
        10000,
        100000000
      )
    `;
    if (initialCashAtoms > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: initialCashAtoms,
        idempotencyKey: `v15-topup-${seq}`,
        referenceId: `v15-topup-${seq}`,
      });
    }
    return { orgId, apiKeyId, rawKey };
  }

  async function callChat(rawKey: string, model: string): Promise<Response> {
    return fetch(`${gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 500,
      }),
    });
  }

  async function getLatestCharge(
    orgId: string,
    modelPublicId: string,
  ): Promise<UsageChargeSnapshot> {
    const [row] = await db<
      {
        id: string;
        customer_cost_atoms: string;
        customer_currency: string;
        fx_rate_snapshot: string | null;
        pricing_snapshot: Record<string, unknown> | string | null;
      }[]
    >`
      SELECT
        uc.id,
        uc.customer_cost_atoms::text,
        uc.customer_currency,
        uc.fx_rate_snapshot::text,
        COALESCE(ps.snapshot, uc.pricing_snapshot) AS pricing_snapshot
      FROM public.usage_charges uc
      JOIN public.models m ON m.id = uc.model_id
      LEFT JOIN public.pricing_snapshots ps ON ps.id = uc.pricing_snapshot_id
      WHERE uc.organization_id = ${orgId}::uuid
        AND m.public_id = ${modelPublicId}
      ORDER BY uc.created_at DESC, uc.id DESC
      LIMIT 1
    `;
    if (!row) throw new Error("No usage_charge found");
    const parsedSnap =
      typeof row.pricing_snapshot === "string"
        ? (JSON.parse(row.pricing_snapshot) as Record<string, unknown>)
        : row.pricing_snapshot;
    return {
      id: row.id,
      customer_cost_atoms: row.customer_cost_atoms,
      customer_currency: row.customer_currency,
      fx_rate_snapshot: row.fx_rate_snapshot,
      pricing_snapshot: parsedSnap,
    };
  }

  async function getWalletCashAtoms(orgId: string): Promise<string> {
    const [row] = await db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${orgId}::uuid
    `;
    return row!.cash_atoms;
  }

  async function snapshotImmutableRow(versionId: string): Promise<PriceVersionSnapshot> {
    const [row] = await db<
      {
        id: string;
        version: number;
        effective_from: string;
        source_digest: string;
        rates_json: string;
        ceilings_json: string;
        pricing_spec_json: string;
      }[]
    >`
      SELECT
        id,
        version,
        to_char(effective_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS effective_from,
        source_digest,
        rates::text AS rates_json,
        ceilings::text AS ceilings_json,
        pricing_spec::text AS pricing_spec_json
      FROM public.price_versions
      WHERE id = ${versionId}::uuid
    `;
    if (!row) throw new Error(`Missing price_version ${versionId}`);
    return row;
  }

  async function assertConserved() {
    const audit = await auditBillingConservation(db, quotaGuard);
    expect(audit.ok).toBe(true);
    expect(audit.violations).toEqual([]);
  }

  return {
    infra,
    db,
    quotaGuard,
    gateway,
    gatewayOrigin,
    channelId,
    adminReq,
    clientReq,
    createModel,
    createOrgAndKey,
    callChat,
    getLatestCharge,
    getWalletCashAtoms,
    snapshotImmutableRow,
    refreshGateway: () => gateway.deps.snapshotStore.reload(),
    assertConserved,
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
}
