import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, createSign, generateKeyPairSync } from "node:crypto";
import { createRedisQuotaGuard, creditTopup, type QuotaGuard } from "@gateway/billing";
import { publicInferencePaths } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { createEpayAdapter } from "@gateway/payments";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { Hono } from "hono";
import {
  createConsoleApps,
  hashApiKey,
  loadConsoleConfig,
  type ConsoleAppsInstance,
} from "../../apps/console-api/src/index.ts";
import {
  createGatewayApp,
  loadGatewayConfig,
  type GatewayInstance,
} from "../../apps/gateway/src/index.ts";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import { registerSubdomainAuthR2Tests } from "./v6-subdomain-r2-cases.ts";
import { seedModelPriceVersions, startIsolatedPgRedis, waitFor } from "./v6-test-infra.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-subdomain-auth-pepper";
const REDIS_PREFIX = "stg_auth";
const GH_CLIENT_ID = "gh_client_test";
const GH_CLIENT_SECRET = "gh_secret_test";
const GOOGLE_CLIENT_ID = "google_client_test.apps.googleusercontent.com";
const GOOGLE_CLIENT_SECRET = "google_secret_test";
const GOOGLE_KID = "google-test-kid-1";
const EPAY_R2_KEY = "epay_r2_subdomain_key";
const epayActiveLedger = new Map<string, { status: number; trade_no: string; money: string }>();

const googleKeyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const googlePublicJwk = {
  ...googleKeyPair.publicKey.export({ format: "jwk" }),
  kid: GOOGLE_KID,
  alg: "RS256",
  use: "sig",
};

function signGoogleJwt(
  claims: Record<string, unknown>,
  privateKey = googleKeyPair.privateKey,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: GOOGLE_KID }),
  ).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const sig = createSign("RSA-SHA256")
    .update(`${header}.${payload}`)
    .sign(privateKey)
    .toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function extractSetCookiePair(response: Response, cookieName: string): string | null {
  for (const raw of response.headers.getSetCookie()) {
    const first = raw.split(";", 1)[0]?.trim() ?? "";
    if (first.startsWith(`${cookieName}=`)) return first;
  }
  return null;
}

function sameOriginJson(
  url: string,
  origin: string,
  body: Record<string, unknown>,
  opts?: { method?: string; cookie?: string },
): Promise<Response> {
  return fetch(url, {
    method: opts?.method ?? "POST",
    headers: {
      "content-type": "application/json",
      origin,
      "sec-fetch-site": "same-origin",
      ...(opts?.cookie ? { cookie: opts.cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

type MockOAuthCodeRecord = {
  readonly provider: "github" | "google";
  readonly codeChallenge: string;
  readonly nonce?: string | undefined;
  readonly profile: {
    readonly id: string;
    readonly email: string;
    readonly verified: boolean;
    readonly primary?: boolean | undefined;
    readonly name: string;
    readonly tamperSig?: boolean | undefined;
    readonly wrongNonce?: boolean | undefined;
  };
};

let infra: Awaited<ReturnType<typeof startIsolatedPgRedis>> | null = null;
let db!: SQL;
let quotaGuard!: QuotaGuard;
let mockUpstreamServer!: ReturnType<typeof Bun.serve>;
let oauthMockServer!: ReturnType<typeof Bun.serve>;
let gateway!: GatewayInstance;
let gatewayServer!: ReturnType<typeof Bun.serve>;
let consoleApps!: ConsoleAppsInstance;
let clientServer!: ReturnType<typeof Bun.serve>;
let adminServer!: ReturnType<typeof Bun.serve>;

let gatewayOrigin = "";
let clientOrigin = "";
let adminOrigin = "";
const oauthCodes = new Map<string, MockOAuthCodeRecord>();
const githubTokens = new Map<string, MockOAuthCodeRecord["profile"]>();

beforeAll(async () => {
  infra = await startIsolatedPgRedis({
    prefix: "/tmp/stg-v6-auth-",
    pgUser: "stg_auth",
    dbName: "stg_auth_test",
  });
  db = infra.db;
  quotaGuard = createRedisQuotaGuard(infra.redisUrl, { keyPrefix: REDIS_PREFIX });

  const mockUpstream = createMockApp("mock-auth-token");
  mockUpstreamServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mockUpstream.app.fetch });

  const oauthApp = new Hono();
  oauthApp.get("/jwks", (c) => c.json({ keys: [googlePublicJwk] }));
  oauthApp.post("/github/token", async (c) => {
    const body = (await c.req.json()) as Record<string, string>;
    const rec = oauthCodes.get(body.code ?? "");
    if (!rec || rec.provider !== "github") return c.json({ error: "bad_code" }, 400);
    if (body.client_id !== GH_CLIENT_ID || body.client_secret !== GH_CLIENT_SECRET) {
      return c.json({ error: "bad_client" }, 401);
    }
    const chal = createHash("sha256")
      .update(body.code_verifier ?? "")
      .digest("base64url");
    if (chal !== rec.codeChallenge) return c.json({ error: "pkce_mismatch" }, 400);
    const token = `gho_${crypto.randomUUID().replaceAll("-", "")}`;
    githubTokens.set(token, rec.profile);
    return c.json({ access_token: token, token_type: "bearer" });
  });
  oauthApp.get("/github/user", (c) => {
    const profile = githubTokens.get(
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
    );
    if (!profile) return c.json({ message: "Unauthorized" }, 401);
    return c.json({
      id: profile.id,
      login: profile.name.toLowerCase().replaceAll(" ", ""),
      name: profile.name,
      avatar_url: "https://avatars.example.com/u/1",
    });
  });
  oauthApp.get("/github/emails", (c) => {
    const profile = githubTokens.get(
      c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "",
    );
    if (!profile) return c.json({ message: "Unauthorized" }, 401);
    return c.json([
      { email: "secondary@example.com", primary: false, verified: true },
      { email: profile.email, primary: profile.primary ?? true, verified: profile.verified },
    ]);
  });
  oauthApp.post("/google/token", async (c) => {
    const params = new URLSearchParams(await c.req.text());
    const rec = oauthCodes.get(params.get("code") ?? "");
    if (!rec || rec.provider !== "google") return c.json({ error: "invalid_grant" }, 400);
    if (
      params.get("client_id") !== GOOGLE_CLIENT_ID ||
      params.get("client_secret") !== GOOGLE_CLIENT_SECRET
    ) {
      return c.json({ error: "invalid_client" }, 401);
    }
    const chal = createHash("sha256")
      .update(params.get("code_verifier") ?? "")
      .digest("base64url");
    if (chal !== rec.codeChallenge) return c.json({ error: "pkce_mismatch" }, 400);
    const key = rec.profile.tamperSig
      ? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
      : googleKeyPair.privateKey;
    const idToken = signGoogleJwt(
      {
        iss: "https://accounts.google.com",
        aud: GOOGLE_CLIENT_ID,
        sub: rec.profile.id,
        email: rec.profile.email,
        email_verified: rec.profile.verified,
        name: rec.profile.name,
        picture: "https://lh3.example.com/avatar.png",
        nonce: rec.profile.wrongNonce ? "wrong-nonce" : rec.nonce,
        iat: Math.floor(Date.now() / 1000) - 5,
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      key,
    );
    return c.json({ access_token: "ya29.mock", id_token: idToken, token_type: "Bearer" });
  });
  oauthApp.get("/epay/api.php", (c) => {
    const out = c.req.query("out_trade_no") ?? "";
    const entry = epayActiveLedger.get(out);
    if (!entry) return c.json({ code: -1, msg: "not found" });
    return c.json({ code: 1, ...entry, out_trade_no: out });
  });
  oauthMockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: oauthApp.fetch });
  const oauthMockOrigin = `http://127.0.0.1:${oauthMockServer.port}`;

  const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);
  const [channelId, channelKeyId, modelId] = [fastUuidV7(), fastUuidV7(), fastUuidV7()];
  await db`INSERT INTO public.channels (id, name, provider_preset, base_url) VALUES (${channelId}::uuid, 'auth-test-openai', 'openai', ${`http://127.0.0.1:${mockUpstreamServer.port}/openai`})`;
  await db`INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint) VALUES (${channelKeyId}::uuid, ${channelId}::uuid, 'primary', ${encryptWithKeyring("sk-upstream-mock", keyring, `channel_key:${channelId}:${channelKeyId}`)}, 'sk-u***mock')`;
  await db`INSERT INTO public.models (id, public_id, display_name, provider_family, capabilities) VALUES (${modelId}::uuid, 'gpt-4o-mini', 'GPT-4o Mini', 'openai', ARRAY['text']::text[])`;
  await db`INSERT INTO public.model_routes (model_id, channel_id, upstream_model_id) VALUES (${modelId}::uuid, ${channelId}::uuid, 'gpt-4o-mini')`;
  await seedModelPriceVersions(db, {
    modelId,
    supplierRatesUsd: { input: "0.15", output: "0.6" },
    customerRatesUsd: { input: "0.2", output: "0.8" },
  });

  gateway = createGatewayApp({
    db,
    quotaGuard,
    config: loadGatewayConfig({
      DATABASE_URL: infra.databaseUrl,
      REDIS_URL: infra.redisUrl,
      REDIS_KEY_PREFIX: REDIS_PREFIX,
      ENCRYPTION_KEYS: ENCRYPTION_KEYS_RAW,
      KEY_PEPPER,
      ALLOW_PRIVATE_UPSTREAM: "1",
    }),
  });
  await gateway.start();
  gatewayServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: gateway.app.fetch });
  gatewayOrigin = `http://127.0.0.1:${gatewayServer.port}`;

  const h1 = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const h2 = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const [clientPort, adminPort] = [h1.port!, h2.port!];
  await Promise.all([h1.stop(true), h2.stop(true)]);
  clientOrigin = `http://127.0.0.1:${clientPort}`;
  adminOrigin = `http://127.0.0.1:${adminPort}`;

  consoleApps = createConsoleApps({
    db,
    quotaGuard,
    paymentAdapters: {
      epay: createEpayAdapter({
        apiBaseUrl: `${oauthMockOrigin}/epay`,
        merchantId: "1001",
        merchantKey: EPAY_R2_KEY,
        http: { allowPrivate: true },
      }),
    },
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
      GITHUB_CLIENT_ID: GH_CLIENT_ID,
      GITHUB_CLIENT_SECRET: GH_CLIENT_SECRET,
      GITHUB_OAUTH_AUTHORIZE_URL: `${oauthMockOrigin}/github/authorize`,
      GITHUB_OAUTH_TOKEN_URL: `${oauthMockOrigin}/github/token`,
      GITHUB_OAUTH_USER_URL: `${oauthMockOrigin}/github/user`,
      GITHUB_OAUTH_EMAILS_URL: `${oauthMockOrigin}/github/emails`,
      GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET,
      GOOGLE_OAUTH_AUTHORIZE_URL: `${oauthMockOrigin}/google/authorize`,
      GOOGLE_OAUTH_TOKEN_URL: `${oauthMockOrigin}/google/token`,
      GOOGLE_OAUTH_JWKS_URL: `${oauthMockOrigin}/jwks`,
    }),
  });
  await consoleApps.start();
  clientServer = Bun.serve({
    hostname: "127.0.0.1",
    port: clientPort,
    fetch: consoleApps.clientApp.fetch,
  });
  adminServer = Bun.serve({
    hostname: "127.0.0.1",
    port: adminPort,
    fetch: consoleApps.adminApp.fetch,
  });
});

afterAll(async () => {
  await Promise.allSettled(
    [clientServer, adminServer, gatewayServer, mockUpstreamServer, oauthMockServer].map((s) =>
      s?.stop(true),
    ),
  );
  await consoleApps?.close().catch(() => undefined);
  await gateway?.close().catch(() => undefined);
  await quotaGuard?.close().catch(() => undefined);
  await infra?.stop().catch(() => undefined);
});

async function startOAuthFlow(
  provider: "github" | "google",
  profile: MockOAuthCodeRecord["profile"],
  returnTo = "/dashboard",
) {
  const startRes = await fetch(
    `${clientOrigin}/api/v1/auth/oauth/${provider}/start?return_to=${encodeURIComponent(returnTo)}`,
    { redirect: "manual" },
  );
  expect(startRes.status).toBe(302);
  const loc = new URL(startRes.headers.get("location")!);
  const state = loc.searchParams.get("state")!;
  const codeChallenge = loc.searchParams.get("code_challenge")!;
  expect(loc.searchParams.get("code_challenge_method")).toBe("S256");
  const nonceCookie = extractSetCookiePair(startRes, "stg_oauth_nonce")!;
  expect(nonceCookie).toBeTruthy();
  const code = `code_${crypto.randomUUID().replaceAll("-", "")}`;
  oauthCodes.set(code, {
    provider,
    codeChallenge,
    nonce: loc.searchParams.get("nonce") ?? undefined,
    profile,
  });
  return { state, code, nonceCookie };
}

describe("Dimension A4: Subdomain/Port Isolation & Strict CSRF", () => {
  let clientCookie = "";
  let adminCookie = "";
  let orgId = "";

  test("three surfaces reject cross-surface routes (404) and cross-audience cookies (401)", async () => {
    for (const path of [
      "/api/v1/models",
      "/api/v1/auth/me",
      "/admin/v1/quickstart/status",
      "/admin/v1/users",
    ]) {
      expect((await fetch(`${gatewayOrigin}${path}`)).status, `gw ${path}`).toBe(404);
    }
    for (const path of ["/admin/v1/quickstart/status", "/admin/v1/auth/me", "/admin/v1/users"]) {
      expect((await fetch(`${clientOrigin}${path}`)).status, `client ${path}`).toBe(404);
    }
    for (const path of ["/api/v1/models", "/api/v1/auth/me", "/api/v1/orgs"]) {
      expect((await fetch(`${adminOrigin}${path}`)).status, `admin ${path}`).toBe(404);
    }

    const regRes = await sameOriginJson(`${clientOrigin}/api/v1/auth/register`, clientOrigin, {
      email: "alice@example.com",
      password: "StrongPassword123!",
      name: "Alice",
    });
    expect(regRes.status).toBe(201);
    orgId = ((await regRes.json()) as { organization: { id: string } }).organization.id;
    clientCookie = extractSetCookiePair(regRes, "stg_client_session")!;

    const adminBootstrap = await sameOriginJson(
      `${adminOrigin}/admin/v1/quickstart/bootstrap`,
      adminOrigin,
      {
        admin_email: "root@example.com",
        admin_password: "RootPassword123!",
        admin_name: "Root",
        channel_name: "bootstrap-aux",
        provider_preset: "openai",
        base_url: `http://127.0.0.1:${mockUpstreamServer.port}/openai`,
        api_key: "sk-aux-123456",
        models: [{ public_id: "aux-model", upstream_model_id: "gpt-4o-mini" }],
        create_demo_api_key: false,
      },
    );
    expect(adminBootstrap.status).toBe(201);
    adminCookie = extractSetCookiePair(adminBootstrap, "stg_admin_session")!;

    expect(
      (await fetch(`${adminOrigin}/admin/v1/auth/me`, { headers: { cookie: clientCookie } }))
        .status,
    ).toBe(401);
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: adminCookie } })).status,
    ).toBe(401);
    const forged = `stg_client_session=${adminCookie.split("=")[1]!}`;
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: forged } })).status,
    ).toBe(401);
  });

  test("strict CSRF rejects missing Origin, cross-origin, cross-listener Origin, and cross-site Sec-Fetch-Site across all content types", async () => {
    const targets: readonly [string, string, string, string, string][] = [
      [
        "POST",
        `${clientOrigin}/api/v1/orgs/${orgId}/api-keys`,
        clientCookie,
        clientOrigin,
        adminOrigin,
      ],
      ["PATCH", `${clientOrigin}/api/v1/orgs/${orgId}`, clientCookie, clientOrigin, adminOrigin],
      ["POST", `${adminOrigin}/admin/v1/models`, adminCookie, adminOrigin, clientOrigin],
    ];
    for (const [method, url, cookie, validOrigin, otherOrigin] of targets) {
      for (const ct of ["application/json", "text/plain", "application/x-www-form-urlencoded"]) {
        const body = ct === "application/json" ? "{}" : "x=1";
        expect(
          (await fetch(url, { method, headers: { cookie, "content-type": ct }, body })).status,
        ).toBe(403);
        expect(
          (
            await fetch(url, {
              method,
              headers: { cookie, origin: otherOrigin, "content-type": ct },
              body,
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await fetch(url, {
              method,
              headers: { cookie, origin: "https://evil.attacker.test", "content-type": ct },
              body,
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await fetch(url, {
              method,
              headers: {
                cookie,
                origin: validOrigin,
                "sec-fetch-site": "cross-site",
                "content-type": ct,
              },
              body,
            })
          ).status,
        ).toBe(403);
      }
    }
    const okPatch = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${orgId}`,
      clientOrigin,
      { name: "Alice Renamed" },
      { method: "PATCH", cookie: clientCookie },
    );
    expect(okPatch.status).toBe(200);

    const webhookRes = await fetch(`${clientOrigin}/api/v1/webhooks/payments/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(webhookRes.status).not.toBe(403);
  });
});

describe("Dimension E2: GitHub + Google OAuth 2.0 & Pre-Registration Hijack Protection", () => {
  test("GitHub OAuth happy path, unverified email rejection, state replay rejection, nonce mismatch, and open-redirect rejection", async () => {
    expect(await (await fetch(`${clientOrigin}/api/v1/auth/oauth/providers`)).json()).toEqual({
      github: true,
      google: true,
    });
    for (const badReturn of ["//evil.com", "/\\evil.com", "https://evil.com"]) {
      const r = await fetch(
        `${clientOrigin}/api/v1/auth/oauth/github/start?return_to=${encodeURIComponent(badReturn)}`,
        { redirect: "manual" },
      );
      expect(r.status, badReturn).toBe(400);
    }

    const ghFlow = await startOAuthFlow(
      "github",
      {
        id: "gh-user-1001",
        email: "octocat@example.com",
        verified: true,
        primary: true,
        name: "Octo Cat",
      },
      "/billing",
    );
    const cbRes = await fetch(
      `${clientOrigin}/api/v1/auth/oauth/github/callback?code=${ghFlow.code}&state=${ghFlow.state}`,
      { headers: { cookie: ghFlow.nonceCookie }, redirect: "manual" },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/billing");
    const sessionCookie = extractSetCookiePair(cbRes, "stg_client_session")!;
    const me = (await (
      await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: sessionCookie } })
    ).json()) as {
      user: { email: string; email_verified: boolean };
      oauth_accounts: { provider: string }[];
    };
    expect(me.user.email).toBe("octocat@example.com");
    expect(me.user.email_verified).toBe(true);
    expect(me.oauth_accounts.map((a) => a.provider)).toEqual(["github"]);

    const replay = await fetch(
      `${clientOrigin}/api/v1/auth/oauth/github/callback?code=${ghFlow.code}&state=${ghFlow.state}`,
      { headers: { cookie: ghFlow.nonceCookie }, redirect: "manual" },
    );
    expect(replay.status).toBe(400);

    const wrongNonce = await startOAuthFlow("github", {
      id: "gh-user-1002",
      email: "noncefail@example.com",
      verified: true,
      name: "Nonce Fail",
    });
    expect(
      (
        await fetch(
          `${clientOrigin}/api/v1/auth/oauth/github/callback?code=${wrongNonce.code}&state=${wrongNonce.state}`,
          { headers: { cookie: "stg_oauth_nonce=tampered" }, redirect: "manual" },
        )
      ).status,
    ).toBe(401);

    const unverified = await startOAuthFlow("github", {
      id: "gh-user-1003",
      email: "unverified@example.com",
      verified: false,
      primary: true,
      name: "Unverified GH",
    });
    expect(
      (
        await fetch(
          `${clientOrigin}/api/v1/auth/oauth/github/callback?code=${unverified.code}&state=${unverified.state}`,
          { headers: { cookie: unverified.nonceCookie }, redirect: "manual" },
        )
      ).status,
    ).toBe(403);
  });

  test("Google OAuth RS256 JWKS verification succeeds and rejects tampered signatures, wrong nonces, and disabled users", async () => {
    const gFlow = await startOAuthFlow(
      "google",
      { id: "google-sub-2001", email: "gopher@example.com", verified: true, name: "Gopher Dev" },
      "/keys",
    );
    const cbRes = await fetch(
      `${clientOrigin}/api/v1/auth/oauth/google/callback?code=${gFlow.code}&state=${gFlow.state}`,
      { headers: { cookie: gFlow.nonceCookie }, redirect: "manual" },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/keys");
    const sessionCookie = extractSetCookiePair(cbRes, "stg_client_session")!;
    const me = (await (
      await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: sessionCookie } })
    ).json()) as {
      user: { id: string; email: string };
    };
    expect(me.user.email).toBe("gopher@example.com");

    const tamper = await startOAuthFlow("google", {
      id: "google-sub-tamper",
      email: "tamper@example.com",
      verified: true,
      name: "Tamper",
      tamperSig: true,
    });
    expect(
      (
        await fetch(
          `${clientOrigin}/api/v1/auth/oauth/google/callback?code=${tamper.code}&state=${tamper.state}`,
          { headers: { cookie: tamper.nonceCookie }, redirect: "manual" },
        )
      ).status,
    ).toBe(401);

    const badNonce = await startOAuthFlow("google", {
      id: "google-sub-badnonce",
      email: "badnonce@example.com",
      verified: true,
      name: "Bad Nonce",
      wrongNonce: true,
    });
    expect(
      (
        await fetch(
          `${clientOrigin}/api/v1/auth/oauth/google/callback?code=${badNonce.code}&state=${badNonce.state}`,
          { headers: { cookie: badNonce.nonceCookie }, redirect: "manual" },
        )
      ).status,
    ).toBe(401);

    await db`UPDATE public.users SET disabled = true WHERE id = ${me.user.id}::uuid`;
    const disabledFlow = await startOAuthFlow("google", {
      id: "google-sub-2001",
      email: "gopher@example.com",
      verified: true,
      name: "Gopher Dev",
    });
    expect(
      (
        await fetch(
          `${clientOrigin}/api/v1/auth/oauth/google/callback?code=${disabledFlow.code}&state=${disabledFlow.state}`,
          { headers: { cookie: disabledFlow.nonceCookie }, redirect: "manual" },
        )
      ).status,
    ).toBe(403);
  });

  test("pre-registration hijack protection atomically clears password, sessions, API keys (+ gateway Redis revocation), invitations, and non-self memberships", async () => {
    const victimEmail = "victim@example.com";
    const attackerReg = await sameOriginJson(`${clientOrigin}/api/v1/auth/register`, clientOrigin, {
      email: victimEmail,
      password: "AttackerPassword123!",
      name: "PreReg Attacker",
    });
    expect(attackerReg.status).toBe(201);
    const attackerCookie = extractSetCookiePair(attackerReg, "stg_client_session")!;
    const attackerPayload = (await attackerReg.json()) as {
      user: { id: string; email_verified: boolean };
      organization: { id: string };
    };
    expect(attackerPayload.user.email_verified).toBe(false);
    const [victimUserId, personalOrgId] = [
      attackerPayload.user.id,
      attackerPayload.organization.id,
    ];

    await creditTopup(db, quotaGuard, {
      organizationId: personalOrgId,
      cashAtoms: 5_000_000_000n,
      idempotencyKey: `hijack-seed-topup-${personalOrgId}`,
    });

    const createKeyRes = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/api-keys`,
      clientOrigin,
      { name: "Attacker Backdoor Key" },
      { cookie: attackerCookie },
    );
    expect(createKeyRes.status).toBe(201);
    const keyPayload = (await createKeyRes.json()) as {
      api_key: { id: string };
      secret_key: string;
    };
    const backdoorKey = keyPayload.secret_key;
    const backdoorKeyHash = hashApiKey(backdoorKey, KEY_PEPPER);

    const beforeGw = await fetch(`${gatewayOrigin}${publicInferencePaths.chat}`, {
      method: "POST",
      headers: { authorization: `Bearer ${backdoorKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(beforeGw.status).toBe(200);

    const postCli = (p: string, b: Record<string, unknown>, ck?: string) =>
      sameOriginJson(`${clientOrigin}${p}`, clientOrigin, b, ck ? { cookie: ck } : undefined);
    const invRes = await postCli(
      `/api/v1/orgs/${personalOrgId}/invitations`,
      { email: "accomplice@example.com", role: "OWNER" },
      attackerCookie,
    );
    expect(invRes.status).toBe(400);
    expect(((await invRes.json()) as { error: { code: string } }).error.code).toBe(
      "personal_org_single_owner",
    );

    await db`
      INSERT INTO public.platform_settings (key, value)
      VALUES ('enterprise_onboarding_mode', ${db.json("AUTO")})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    `;
    const attackerTeamRes = await postCli(
      "/api/v1/orgs",
      { name: "Attacker Planted Team", settlement_currency: "USD" },
      attackerCookie,
    );
    expect(attackerTeamRes.status).toBe(201);
    const attackerTeamId = ((await attackerTeamRes.json()) as { organization: { id: string } })
      .organization.id;
    expect(
      (
        await postCli(
          `/api/v1/orgs/${attackerTeamId}/invitations`,
          { email: "accomplice@example.com", role: "OWNER" },
          attackerCookie,
        )
      ).status,
    ).toBe(201);
    await db`UPDATE public.organizations SET referred_by_org_id = ${attackerTeamId}::uuid WHERE id = ${personalOrgId}::uuid`;

    const teamOwnerReg = await postCli("/api/v1/auth/register", {
      email: "teamowner@example.com",
      password: "TeamPassword123!",
      name: "Team Owner",
    });
    const teamOwnerCookie = extractSetCookiePair(teamOwnerReg, "stg_client_session")!;
    const teamRes = await postCli(
      "/api/v1/orgs",
      { name: "Attacker Team Org", settlement_currency: "USD" },
      teamOwnerCookie,
    );
    const teamOrgId = ((await teamRes.json()) as { organization: { id: string } }).organization.id;
    await db`INSERT INTO public.org_members (organization_id, user_id, role) VALUES (${teamOrgId}::uuid, ${victimUserId}::uuid, 'ADMIN')`;

    const victimOAuth = await startOAuthFlow(
      "google",
      { id: "google-victim-real", email: victimEmail, verified: true, name: "Real Victim" },
      "/welcome",
    );
    const cbRes = await fetch(
      `${clientOrigin}/api/v1/auth/oauth/google/callback?code=${victimOAuth.code}&state=${victimOAuth.state}`,
      { headers: { cookie: victimOAuth.nonceCookie }, redirect: "manual" },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/welcome");
    const victimSessionCookie = extractSetCookiePair(cbRes, "stg_client_session")!;

    type ClaimUser = {
      password_hash: string | null;
      email_verified: boolean;
      name: string;
      avatar_url: string | null;
    };
    const [userRow] = await db<
      ClaimUser[]
    >`SELECT password_hash, email_verified, name, avatar_url FROM public.users WHERE id = ${victimUserId}::uuid`;
    expect(userRow).toEqual({
      password_hash: null,
      email_verified: true,
      name: "Real Victim",
      avatar_url: "https://lh3.example.com/avatar.png",
    });
    const [reclaimedOrg] = await db<
      { referred_by_org_id: string | null }[]
    >`SELECT referred_by_org_id FROM public.organizations WHERE id = ${personalOrgId}::uuid`;
    expect(reclaimedOrg!.referred_by_org_id).toBeNull();

    expect(
      (
        await postCli("/api/v1/auth/login", {
          email: victimEmail,
          password: "AttackerPassword123!",
        })
      ).status,
    ).toBe(401);
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: attackerCookie } }))
        .status,
    ).toBe(401);

    expect(await quotaGuard.isKeyRevoked(backdoorKeyHash)).toBe(true);
    const [keyRow] = await db<
      { enabled: boolean }[]
    >`SELECT enabled FROM public.api_keys WHERE id = ${keyPayload.api_key.id}::uuid`;
    expect(keyRow!.enabled).toBe(false);

    const afterGw = await waitFor(async () => {
      const r = await fetch(`${gatewayOrigin}${publicInferencePaths.chat}`, {
        method: "POST",
        headers: { authorization: `Bearer ${backdoorKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-4o-mini", messages: [{ role: "user", content: "no" }] }),
      });
      return r.status === 401 ? r : null;
    }, 5_000);
    expect(afterGw.status).toBe(401);

    const [pendingInvites] = await db<
      { cnt: string }[]
    >`SELECT count(*)::text AS cnt FROM public.org_invitations WHERE accepted_at IS NULL AND (invited_by_user_id = ${victimUserId}::uuid OR organization_id = ${personalOrgId}::uuid)`;
    expect(Number(pendingInvites!.cnt)).toBe(0);
    const [teamMem] = await db<
      { cnt: string }[]
    >`SELECT count(*)::text AS cnt FROM public.org_members WHERE user_id = ${victimUserId}::uuid AND organization_id = ${teamOrgId}::uuid`;
    expect(Number(teamMem!.cnt)).toBe(0);
    const [personalMem] = await db<
      { cnt: string }[]
    >`SELECT count(*)::text AS cnt FROM public.org_members WHERE user_id = ${victimUserId}::uuid AND organization_id = ${personalOrgId}::uuid`;
    expect(Number(personalMem!.cnt)).toBe(1);
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: victimSessionCookie } }))
        .status,
    ).toBe(200);
  });

  registerSubdomainAuthR2Tests(() => ({
    db,
    clientOrigin,
    adminOrigin,
    epayKey: EPAY_R2_KEY,
    epayActiveLedger,
    sameOriginJson,
    extractSetCookiePair,
  }));
});
