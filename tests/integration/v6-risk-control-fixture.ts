import {
  auditBillingConservation,
  createRedisQuotaGuard,
  creditTopup,
  type QuotaGuard,
} from "@gateway/billing";
import { RedisClient, type SQL } from "bun";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
import { startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

export const RISK_ENC_KEYS = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const RISK_PEPPER = "v13-risk-control-pepper-0123456789";

export type MockUpstreamController = {
  hits: number;
  inFlight: number;
  peakInFlight: number;
  delayMs: number;
  statusCode: number;
  promptTokens: number;
  completionTokens: number;
  holdDeferred: (() => void)[];
  holdMode: boolean;
  reset(): void;
  releaseAllHeld(): void;
};

export type RiskControlHarness = {
  readonly db: SQL;
  readonly redis: RedisClient;
  readonly redisUrl: string;
  readonly databaseUrl: string;
  readonly redisPrefix: string;
  readonly quotaGuard: QuotaGuard;
  readonly gateway1: GatewayInstance;
  readonly gateway2: GatewayInstance;
  readonly gateway1Origin: string;
  readonly gateway2Origin: string;
  readonly clientOrigin: string;
  readonly adminOrigin: string;
  readonly upstreamOrigin: string;
  readonly adminCookie: string;
  readonly channelId: string;
  readonly mock: MockUpstreamController;
  readonly models: {
    readonly proId: string;
    readonly proPublicId: string;
    readonly liteId: string;
    readonly litePublicId: string;
    readonly tpmId: string;
    readonly tpmPublicId: string;
  };
  waitForCleanMinuteWindow(): Promise<number>;
  resetChannelCircuit(): Promise<void>;
  adminReq(method: string, path: string, body?: unknown, ip?: string): Promise<Response>;
  clientReq(
    method: string,
    path: string,
    cookie: string | null,
    body?: unknown,
    ip?: string,
  ): Promise<Response>;
  gwChat(
    origin: string,
    rawKey: string,
    model: string,
    opts?: {
      ip?: string;
      xff?: string;
      maxTokens?: number;
      promptText?: string;
      stream?: boolean;
    },
  ): Promise<Response>;
  assertCleanConservation(): Promise<void>;
  createOrgAndKey(opts: {
    name: string;
    ownerEmail: string;
    balanceAtoms?: bigint;
    rpmLimit?: number | null;
    tpmLimit?: number | null;
    maxConcurrency?: number;
    allowedIpCidrs?: string[];
    keyAllowedIpCidrs?: string[];
    keyRpmLimit?: number | null;
    keyTpmLimit?: number | null;
    keyMaxConcurrency?: number | null;
    ip?: string;
  }): Promise<{
    readonly userId: string;
    readonly orgId: string;
    readonly cookie: string;
    readonly keyId: string;
    readonly rawKey: string;
  }>;
  issueExtraKey(
    orgId: string,
    cookie: string,
    name: string,
    body?: Record<string, unknown>,
    ip?: string,
  ): Promise<{ readonly keyId: string; readonly rawKey: string }>;
  spawnChildGateway(extraEnv?: Record<string, string>): Promise<{
    readonly origin: string;
    readonly child: ChildProcess;
    readonly instanceId: string;
  }>;
  stop(): Promise<void>;
};

export async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to bind free port");
  await new Promise<void>((done) => srv.close(() => done()));
  return addr.port;
}

export function extractCookieValue(res: Response, name: string): string {
  for (const raw of res.headers.getSetCookie()) {
    const first = raw.split(";", 1)[0]?.trim() ?? "";
    if (first.startsWith(`${name}=`)) return first;
  }
  throw new Error(`Missing cookie ${name}`);
}

export async function expectJsonStatus<T>(res: Response, status: number): Promise<T> {
  if (res.status !== status) {
    const text = await res.text();
    throw new Error(`Expected HTTP ${status}, got ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

export async function startRiskControlHarness(redisPrefix: string): Promise<RiskControlHarness> {
  const infra = await startIsolatedPgRedis({
    prefix: join(tmpdir(), "v13-risk-"),
    pgUser: "risk_user",
    dbName: "risk_db",
  });
  const db = infra.db;
  const redis = new RedisClient(infra.redisUrl, { connectionTimeout: 3_000 });
  await redis.connect();
  const quotaGuard = createRedisQuotaGuard(infra.redisUrl, {
    keyPrefix: redisPrefix,
    defaultGwId: `gw1-${redisPrefix}`,
    defaultHoldTtlMs: 15_000,
  });
  await waitFor(async () => ((await quotaGuard.ping()) ? true : null), 3_000);

  const mock: MockUpstreamController = {
    hits: 0,
    inFlight: 0,
    peakInFlight: 0,
    delayMs: 0,
    statusCode: 200,
    promptTokens: 100,
    completionTokens: 50,
    holdDeferred: [],
    holdMode: false,
    reset() {
      this.hits = 0;
      this.inFlight = 0;
      this.peakInFlight = 0;
      this.delayMs = 0;
      this.statusCode = 200;
      this.promptTokens = 100;
      this.completionTokens = 50;
      this.holdMode = false;
      this.releaseAllHeld();
    },
    releaseAllHeld() {
      const list = this.holdDeferred.splice(0, this.holdDeferred.length);
      for (const resolveHold of list) resolveHold();
    },
  };

  const upstreamServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.endsWith("/chat/completions")) {
        return new Response("Not Found", { status: 404 });
      }
      const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
      mock.hits += 1;
      mock.inFlight += 1;
      if (mock.inFlight > mock.peakInFlight) mock.peakInFlight = mock.inFlight;
      try {
        if (mock.holdMode) {
          await new Promise<void>((res) => {
            mock.holdDeferred.push(res);
          });
        } else if (mock.delayMs > 0) {
          await Bun.sleep(mock.delayMs);
        }
        if (mock.statusCode >= 400) {
          return Response.json(
            { error: { message: "mock failure", type: "server_error" } },
            { status: mock.statusCode },
          );
        }
        if (body.stream === true) {
          const encoder = new TextEncoder();
          const payload =
            `data: ${JSON.stringify({
              id: `chatcmpl-s-${mock.hits}`,
              object: "chat.completion.chunk",
              created: 1700000000,
              model: body.model ?? "m-pro",
              choices: [
                { index: 0, delta: { role: "assistant", content: "hi" }, finish_reason: null },
              ],
            })}\n\n` +
            `data: ${JSON.stringify({
              id: `chatcmpl-s-${mock.hits}`,
              object: "chat.completion.chunk",
              created: 1700000000,
              model: body.model ?? "m-pro",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: {
                prompt_tokens: mock.promptTokens,
                completion_tokens: mock.completionTokens,
                total_tokens: mock.promptTokens + mock.completionTokens,
              },
            })}\n\n` +
            `data: [DONE]\n\n`;
          return new Response(encoder.encode(payload), {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        }
        return Response.json({
          id: `chatcmpl-${mock.hits}`,
          object: "chat.completion",
          created: 1700000000,
          model: body.model ?? "m-pro",
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
          usage: {
            prompt_tokens: mock.promptTokens,
            completion_tokens: mock.completionTokens,
            total_tokens: mock.promptTokens + mock.completionTokens,
          },
        });
      } finally {
        mock.inFlight -= 1;
      }
    },
  });
  const upstreamOrigin = `http://127.0.0.1:${upstreamServer.port}`;

  const gwBaseEnv = {
    DATABASE_URL: infra.databaseUrl,
    REDIS_URL: infra.redisUrl,
    REDIS_KEY_PREFIX: redisPrefix,
    ENCRYPTION_KEYS: RISK_ENC_KEYS,
    KEY_PEPPER: RISK_PEPPER,
    ALLOW_PRIVATE_UPSTREAM: "1",
    TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
    INFERENCE_LOG_MODE: "errors_only",
    ADAPTIVE_LOW_FLUSH_MS: "1",
    ADAPTIVE_HIGH_FLUSH_MS: "2",
    HOLD_TTL_MS: "15000",
  };

  const gateway1 = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({ ...gwBaseEnv, GATEWAY_INSTANCE_ID: `gw1-${redisPrefix}` }),
  });
  const gateway2 = createGatewayApp({
    db,
    config: loadGatewayConfig({ ...gwBaseEnv, GATEWAY_INSTANCE_ID: `gw2-${redisPrefix}` }),
  });
  await Promise.all([gateway1.start(), gateway2.start()]);

  const gateway1Srv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, srv) => gateway1.app.fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });
  const gateway2Srv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req, srv) => gateway2.app.fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });
  const gateway1Origin = `http://127.0.0.1:${gateway1Srv.port}`;
  const gateway2Origin = `http://127.0.0.1:${gateway2Srv.port}`;

  const [clientPort, adminPort] = await Promise.all([findFreePort(), findFreePort()]);
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;

  const consoleApps: ConsoleAppsInstance = createConsoleApps({
    db,
    quotaGuard,
    config: loadConsoleConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: redisPrefix,
      ENCRYPTION_KEYS: RISK_ENC_KEYS,
      KEY_PEPPER: RISK_PEPPER,
      INSECURE_LOCAL_DEV: "1",
      ALLOW_PRIVATE_UPSTREAM: "1",
      TRUSTED_PROXY_CIDRS: "127.0.0.1/32,::1/128",
      CLIENT_ORIGIN: clientOrigin,
      ADMIN_ORIGIN: adminOrigin,
      GATEWAY_BASE_URL: gateway1Origin,
    }),
  });
  await consoleApps.start();

  const clientSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: clientPort,
    fetch: (req, srv) => consoleApps.clientApp.fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });
  const adminSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: (req, srv) => consoleApps.adminApp.fetch(req, { peerIp: srv.requestIP(req)?.address }),
  });

  const bootRes = await fetch(`${adminOrigin}/admin/v1/quickstart/bootstrap`, {
    method: "POST",
    headers: {
      origin: adminOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      admin_email: "risk-admin@example.com",
      admin_password: "RiskAdminPassword123!",
      admin_name: "Risk Admin",
      channel_name: "risk-mock",
      provider_preset: "openai",
      base_url: upstreamOrigin,
      api_key: "sk-risk-mock",
      models: [
        {
          public_id: "m-pro",
          upstream_model_id: "m-pro",
          supplier_rates_usd: { input: "1", output: "2" },
          customer_rates_usd: { input: "2", output: "4" },
        },
        {
          public_id: "m-lite",
          upstream_model_id: "m-lite",
          supplier_rates_usd: { input: "1", output: "2" },
          customer_rates_usd: { input: "2", output: "4" },
        },
        {
          public_id: "m-tpm",
          upstream_model_id: "m-tpm",
          supplier_rates_usd: { input: "1", output: "2" },
          customer_rates_usd: { input: "2", output: "4" },
        },
      ],
      create_demo_api_key: false,
    }),
  });
  const adminCookie = extractCookieValue(bootRes, "stg_admin_session");
  const boot = await expectJsonStatus<{
    channel: { id: string };
    models: { id: string; public_id: string }[];
  }>(bootRes, 201);
  const channelId = boot.channel.id;
  const byPub = new Map(boot.models.map((m) => [m.public_id, m.id]));
  const proId = byPub.get("m-pro")!;
  const liteId = byPub.get("m-lite")!;
  const tpmId = byPub.get("m-tpm")!;

  await db`UPDATE public.models SET max_output_tokens = 8000 WHERE id = ${tpmId}::uuid`;
  await Promise.all([gateway1.deps.snapshotStore.reload(), gateway2.deps.snapshotStore.reload()]);

  const spawnedChildren = new Set<ChildProcess>();

  const adminReq = (method: string, path: string, body?: unknown, ip = "192.0.2.1") =>
    fetch(`${adminOrigin}${path}`, {
      method,
      headers: {
        cookie: adminCookie,
        "x-forwarded-for": ip,
        ...(method !== "GET" ? { origin: adminOrigin, "sec-fetch-site": "same-origin" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const clientReq = (
    method: string,
    path: string,
    cookie: string | null,
    body?: unknown,
    ip = "203.0.113.10",
  ) =>
    fetch(`${clientOrigin}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        "x-forwarded-for": ip,
        ...(method !== "GET" ? { origin: clientOrigin, "sec-fetch-site": "same-origin" } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  const gwChat: RiskControlHarness["gwChat"] = (origin, rawKey, model, opts) => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${rawKey}`,
      "content-type": "application/json",
    };
    if (opts?.xff !== undefined) headers["x-forwarded-for"] = opts.xff;
    else if (opts?.ip !== undefined) headers["x-forwarded-for"] = opts.ip;
    return fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: opts?.promptText ?? "hello" }],
        ...(opts?.maxTokens !== undefined ? { max_tokens: opts.maxTokens } : {}),
        ...(opts?.stream ? { stream: true } : {}),
      }),
    });
  };

  async function waitForCleanMinuteWindow(): Promise<number> {
    const raw = (await redis.send("TIME", [])) as [string, string];
    const sec = Number(raw[0]);
    const usec = Number(raw[1]);
    const inMinuteMs = (sec % 60) * 1000 + Math.floor(usec / 1000);
    if (inMinuteMs > 50_000) {
      await Bun.sleep(60_000 - inMinuteMs + 150);
    }
    const fresh = (await redis.send("TIME", [])) as [string, string];
    return Math.floor((Number(fresh[0]) * 1000 + Math.floor(Number(fresh[1]) / 1000)) / 60_000);
  }

  async function resetChannelCircuit(): Promise<void> {
    await expectJsonStatus(
      await adminReq("POST", `/admin/v1/channels/${channelId}/circuit/reset`),
      200,
    );
    await Promise.all([gateway1.deps.snapshotStore.reload(), gateway2.deps.snapshotStore.reload()]);
  }

  async function assertCleanConservation(): Promise<void> {
    const report = await auditBillingConservation(db, quotaGuard);
    if (!report.ok) {
      throw new Error(`Conservation violation: ${report.violations.join("; ")}`);
    }
  }

  async function createOrgAndKey(opts: {
    name: string;
    ownerEmail: string;
    balanceAtoms?: bigint;
    rpmLimit?: number | null;
    tpmLimit?: number | null;
    maxConcurrency?: number;
    allowedIpCidrs?: string[];
    keyAllowedIpCidrs?: string[];
    keyRpmLimit?: number | null;
    keyTpmLimit?: number | null;
    keyMaxConcurrency?: number | null;
    ip?: string;
  }) {
    const regRes = await clientReq(
      "POST",
      "/api/v1/auth/register",
      null,
      {
        email: opts.ownerEmail,
        password: "Password123!",
        name: opts.name,
        settlement_currency: "USD",
      },
      opts.ip ?? "203.0.113.10",
    );
    const cookie = extractCookieValue(regRes, "stg_client_session");
    const reg = await expectJsonStatus<{ user: { id: string }; organization: { id: string } }>(
      regRes,
      201,
    );
    const orgId = reg.organization.id;
    const balance = opts.balanceAtoms ?? 50_000_000_000n;
    if (balance > 0n) {
      await creditTopup(db, quotaGuard, {
        organizationId: orgId,
        cashAtoms: balance,
        idempotencyKey: `topup:${orgId}:${crypto.randomUUID()}`,
        referenceType: "test_seed",
        referenceId: orgId,
      });
    }
    const patchOrg: Record<string, unknown> = {};
    if (opts.rpmLimit !== undefined) patchOrg.rpm_limit = opts.rpmLimit;
    if (opts.tpmLimit !== undefined) patchOrg.tpm_limit = opts.tpmLimit;
    if (opts.maxConcurrency !== undefined) patchOrg.max_concurrency = opts.maxConcurrency;
    if (opts.allowedIpCidrs !== undefined) patchOrg.allowed_ip_cidrs = opts.allowedIpCidrs;
    if (Object.keys(patchOrg).length > 0) {
      await expectJsonStatus(await adminReq("PATCH", `/admin/v1/orgs/${orgId}`, patchOrg), 200);
    }
    const keyRes = await expectJsonStatus<{ api_key: { id: string }; secret_key: string }>(
      await clientReq(
        "POST",
        `/api/v1/orgs/${orgId}/api-keys`,
        cookie,
        {
          name: `${opts.name}-key`,
          ...(opts.keyAllowedIpCidrs !== undefined
            ? { allowed_ip_cidrs: opts.keyAllowedIpCidrs }
            : {}),
          ...(opts.keyRpmLimit !== undefined ? { rpm_limit: opts.keyRpmLimit } : {}),
          ...(opts.keyTpmLimit !== undefined ? { tpm_limit: opts.keyTpmLimit } : {}),
          ...(opts.keyMaxConcurrency !== undefined
            ? { max_concurrency: opts.keyMaxConcurrency }
            : {}),
        },
        opts.ip ?? "203.0.113.10",
      ),
      201,
    );
    return {
      userId: reg.user.id,
      orgId,
      cookie,
      keyId: keyRes.api_key.id,
      rawKey: keyRes.secret_key,
    };
  }

  async function issueExtraKey(
    orgId: string,
    cookie: string,
    name: string,
    body?: Record<string, unknown>,
    ip = "203.0.113.10",
  ) {
    const res = await expectJsonStatus<{ api_key: { id: string }; secret_key: string }>(
      await clientReq("POST", `/api/v1/orgs/${orgId}/api-keys`, cookie, { name, ...body }, ip),
      201,
    );
    return { keyId: res.api_key.id, rawKey: res.secret_key };
  }

  async function spawnChildGateway(extraEnv?: Record<string, string>) {
    const port = await findFreePort();
    const instanceId = `gw-child-${crypto.randomUUID().slice(0, 8)}`;
    const entry = resolve(import.meta.dir, "../../apps/gateway/src/main.ts");
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        ...gwBaseEnv,
        HOST: "127.0.0.1",
        PORT: String(port),
        GATEWAY_INSTANCE_ID: instanceId,
        HOLD_TTL_MS: "5000",
        HOLD_RENEW_INTERVAL_MS: "2000",
        ...extraEnv,
      },
      stdio: "ignore",
    });
    spawnedChildren.add(child);
    const origin = `http://127.0.0.1:${port}`;
    await waitFor(async () => {
      const res = await fetch(`${origin}/readyz`).catch(() => null);
      return res && res.status === 200 ? true : null;
    }, 15_000);
    return { origin, child, instanceId };
  }

  return {
    db,
    redis,
    redisUrl: infra.redisUrl,
    databaseUrl: infra.databaseUrl,
    redisPrefix,
    quotaGuard,
    gateway1,
    gateway2,
    gateway1Origin,
    gateway2Origin,
    clientOrigin,
    adminOrigin,
    upstreamOrigin,
    adminCookie,
    channelId,
    mock,
    models: {
      proId,
      proPublicId: "m-pro",
      liteId,
      litePublicId: "m-lite",
      tpmId,
      tpmPublicId: "m-tpm",
    },
    waitForCleanMinuteWindow,
    resetChannelCircuit,
    adminReq,
    clientReq,
    gwChat,
    assertCleanConservation,
    createOrgAndKey,
    issueExtraKey,
    spawnChildGateway,
    async stop() {
      mock.releaseAllHeld();
      for (const child of spawnedChildren) {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
      spawnedChildren.clear();
      await Promise.allSettled([
        gateway1Srv.stop(true),
        gateway2Srv.stop(true),
        clientSrv.stop(true),
        adminSrv.stop(true),
        upstreamServer.stop(true),
      ]);
      await Promise.allSettled([gateway1.close(), gateway2.close(), consoleApps.close()]);
      redis.close();
      await quotaGuard.close().catch(() => undefined);
      await infra.stop();
    },
  };
}
