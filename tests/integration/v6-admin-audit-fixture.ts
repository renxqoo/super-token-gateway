import { createRedisQuotaGuard } from "@gateway/billing";
import { createConsoleApps, loadConsoleConfig } from "../../apps/console-api/src/index.ts";
import { createGatewayApp, loadGatewayConfig } from "../../apps/gateway/src/index.ts";
import { expectJson, extractCookie } from "./v6-console-test-harness.ts";
import { sendHttp } from "./v6-customer-domain-fixture.ts";
import { findFreePort, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const ENC_KEYS = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const KEY_PEPPER = "v6-admin-audit-regressions-pepper";
export const ROOT_EMAIL = "audit-root@example.com";
export const ROOT_PASS = "AuditRootPassword123!";
export const BOOT_TOKEN = "v6-bootstrap-secret-token-99";

export type AuditMethod = "GET" | "POST" | "PATCH" | "DELETE";
export type IdRow = { id: string };

export const local = (port: number) => `http://127.0.0.1:${port}`;

export const serve = (
  port: number,
  fetch: (r: Request, env?: { peerIp?: string | undefined }) => Response | Promise<Response>,
) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: (req, srv) => fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });

export const req = (
  url: string,
  method: AuditMethod,
  body?: unknown,
  cookie?: string | null,
  headers?: Record<string, string>,
) => {
  const u = new URL(url);
  return sendHttp(u.origin, method, `${u.pathname}${u.search}`, cookie, body, headers);
};

export const consoleCfg = (
  dbUrl: string,
  redisUrl: string,
  prefix: string,
  origins: readonly [string, string, string],
  token?: string,
) =>
  loadConsoleConfig({
    DATABASE_URL: dbUrl,
    REDIS_URL: redisUrl,
    REDIS_KEY_PREFIX: prefix,
    ENCRYPTION_KEYS: ENC_KEYS,
    KEY_PEPPER,
    INSECURE_LOCAL_DEV: "1",
    ALLOW_PRIVATE_UPSTREAM: "1",
    CLIENT_ORIGIN: origins[0],
    ADMIN_ORIGIN: origins[1],
    GATEWAY_BASE_URL: origins[2],
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
    ...(token ? { ADMIN_BOOTSTRAP_TOKEN: token } : {}),
  });

export const bootPayload = (
  baseUrl: string,
  channel: string,
  models: string[],
  extra?: { email?: string; pass?: string; currency?: string },
) => ({
  ...(extra?.email ? { admin_email: extra.email } : {}),
  ...(extra?.pass ? { admin_password: extra.pass, admin_name: "Audit Admin" } : {}),
  ...(extra?.currency ? { default_settlement_currency: extra.currency } : {}),
  channel_name: channel,
  provider_preset: "openai",
  base_url: baseUrl,
  api_key: `sk-${channel}`,
  models: models.map((id) => ({
    public_id: id,
    upstream_model_id: id,
    supplier_rates_usd: { input: "1", output: "2" },
    customer_rates_usd: { input: "2", output: "4" },
  })),
  create_demo_api_key: false,
});

export async function createAdminAuditFixture() {
  const infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-audit-reg-",
    pgUser: "stg_audit",
    dbName: "stg_audit",
  });
  const prefix = "stg_v6_audit";
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: prefix,
    defaultGwId: "gw-audit-1",
  });
  const servers: ReturnType<typeof Bun.serve>[] = [];
  let gateway: ReturnType<typeof createGatewayApp> | null = null;
  let consoleApps: ReturnType<typeof createConsoleApps> | null = null;

  const stop = async () => {
    await Promise.allSettled(servers.map((s) => s.stop(true)));
    await consoleApps?.close().catch(() => undefined);
    await gateway?.close().catch(() => undefined);
    await quotaGuard.close().catch(() => undefined);
    await infra.stop().catch(() => undefined);
  };

  try {
    await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

    const upstreamBodies: Record<string, unknown>[] = [];
    const upstreamSrv = serve(0, async (r) => {
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      upstreamBodies.push(body);
      return Response.json({
        id: `chatcmpl-audit-${upstreamBodies.length}`,
        object: "chat.completion",
        created: 1700000000,
        model: body.model ?? "model-alpha",
        choices: [
          { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      });
    });
    servers.push(upstreamSrv);
    const upstreamOrigin = local(upstreamSrv.port!);
    gateway = createGatewayApp({
      db: infra.db,
      quotaGuard,
      config: loadGatewayConfig({
        DATABASE_URL: infra.databaseUrl,
        REDIS_URL: infra.redisUrl,
        REDIS_KEY_PREFIX: prefix,
        ENCRYPTION_KEYS: ENC_KEYS,
        KEY_PEPPER,
        ALLOW_PRIVATE_UPSTREAM: "1",
        ADAPTIVE_LOW_FLUSH_MS: "1",
        ADAPTIVE_HIGH_FLUSH_MS: "2",
      }),
    });
    await gateway.start();
    const gatewaySrv = serve(0, gateway.app.fetch);
    servers.push(gatewaySrv);
    const gatewayOrigin = local(gatewaySrv.port!);
    const [cPort, aPort] = await Promise.all([findFreePort(), findFreePort()]);
    const [clientOrigin, adminOrigin] = [local(cPort), local(aPort)];
    consoleApps = createConsoleApps({
      db: infra.db,
      quotaGuard,
      config: consoleCfg(infra.databaseUrl, infra.redisUrl, prefix, [
        clientOrigin,
        adminOrigin,
        gatewayOrigin,
      ]),
    });
    await consoleApps.start();
    servers.push(
      serve(cPort, consoleApps.clientApp.fetch),
      serve(aPort, consoleApps.adminApp.fetch),
    );

    const bootRes = await req(
      `${adminOrigin}/admin/v1/quickstart/bootstrap`,
      "POST",
      bootPayload(upstreamOrigin, "audit-upstream", ["model-alpha", "model-capped", "model-beta"], {
        email: ROOT_EMAIL,
        pass: ROOT_PASS,
      }),
    );
    const adminCookie = extractCookie(bootRes, "stg_admin_session");
    const boot = await expectJson<{ models: IdRow[]; organization_id: string; admin_user: IdRow }>(
      bootRes,
      201,
    );
    await expectJson(
      await req(
        `${adminOrigin}/admin/v1/models/${boot.models[1]!.id}`,
        "PATCH",
        { max_output_tokens: 4096 },
        adminCookie,
      ),
      200,
    );
    await gateway.deps.snapshotStore.reload();

    return {
      db: infra.db,
      databaseUrl: infra.databaseUrl,
      redisUrl: infra.redisUrl,
      quotaGuard,
      gateway,
      gatewayOrigin,
      upstreamOrigin,
      clientOrigin,
      adminOrigin,
      adminCookie,
      rootAdminId: boot.admin_user.id,
      rootOrgId: boot.organization_id,
      modelAId: boot.models[0]!.id,
      modelBId: boot.models[2]!.id,
      upstreamBodies,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
