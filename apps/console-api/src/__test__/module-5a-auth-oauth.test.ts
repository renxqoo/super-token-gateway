import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import { createConsoleApps } from "../app.ts";
import { loadConsoleConfig } from "../config.ts";
import { createAuthRateLimiter } from "../rate-limiter.ts";
import type { ConsoleRedis } from "../redis.ts";
import { hashPassword, hashSessionToken } from "../security.ts";
import {
  createMockSql,
  createTestConsoleApps,
  makeSessionRow,
  TEST_ADMIN_ORIGIN,
  TEST_CLIENT_ORIGIN,
  TEST_ENCRYPTION_KEYS,
  TEST_KEY_PEPPER,
} from "./mock-sql.ts";

const USER_1 = "01960000-0000-7000-8000-00000000a101";
const USER_ADMIN = "01960000-0000-7000-8000-00000000a102";
const ORG_TEAM = "01960000-0000-7000-8000-00000000a201";
const MAIL_ID = "01960000-0000-7000-8000-00000000a501";
const SESSION_ID = "01960000-0000-7000-8000-00000000a601";
const TS_ISO = "2026-12-24T12:00:00.000Z";

function baseEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
    KEY_PEPPER: TEST_KEY_PEPPER,
    ENCRYPTION_KEYS: TEST_ENCRYPTION_KEYS,
    CLIENT_ORIGIN: TEST_CLIENT_ORIGIN,
    ADMIN_ORIGIN: TEST_ADMIN_ORIGIN,
    INSECURE_LOCAL_DEV: "true",
    GATEWAY_BASE_URL: "http://127.0.0.1:8080",
    ...extra,
  };
}

describe("Module 5A: rate-limiter, OAuth hardening, password reset, and auth account security", () => {
  test("rate limiter blocks distributed credential spraying via email-only lockout and uses atomic Lua EVAL in Redis", async () => {
    let nowMs = 1_700_000_000_000;
    const memLimiter = createAuthRateLimiter({
      ipMaxAttempts: 100,
      maxConsecutiveFailures: 5,
      emailMaxConsecutiveFailures: 6,
      lockoutWindowSec: 900,
      now: () => nowMs,
    });

    for (let i = 1; i <= 6; i++) {
      const target = {
        scope: "client" as const,
        ip: `203.0.113.${i}`,
        email: "victim@example.com",
      };
      expect(await memLimiter.checkAndConsumeAttempt(target)).toEqual({ allowed: true });
      const res = await memLimiter.recordFailure(target);
      expect(res.locked).toBe(i === 6);
    }

    const sprayBlocked = await memLimiter.checkAndConsumeAttempt({
      scope: "client",
      ip: "198.51.100.99",
      email: "victim@example.com",
    });
    expect(sprayBlocked.allowed).toBe(false);
    if (!sprayBlocked.allowed) expect(sprayBlocked.reason).toBe("account_lockout");

    const ipOnly = await memLimiter.checkAndConsumeIpAttempt({
      scope: "client",
      ip: "198.51.100.99",
      bucket: "password-reset-confirm",
      maxAttempts: 2,
      windowSec: 60,
    });
    expect(ipOnly).toEqual({ allowed: true });
    expect(
      await memLimiter.checkAndConsumeIpAttempt({
        scope: "client",
        ip: "198.51.100.99",
        bucket: "password-reset-confirm",
        maxAttempts: 2,
        windowSec: 60,
      }),
    ).toEqual({ allowed: true });
    const thirdIpOnly = await memLimiter.checkAndConsumeIpAttempt({
      scope: "client",
      ip: "198.51.100.99",
      bucket: "password-reset-confirm",
      maxAttempts: 2,
      windowSec: 60,
    });
    expect(thirdIpOnly.allowed).toBe(false);
    expect(
      await memLimiter.checkAndConsumeIpAttempt({
        scope: "client",
        ip: "198.51.100.100",
        bucket: "password-reset-confirm",
        maxAttempts: 2,
        windowSec: 60,
      }),
    ).toEqual({ allowed: true });
    await memLimiter.close();

    const evalCalls: { cmd: string; args: readonly (string | number)[] }[] = [];
    const fakeRedis: ConsoleRedis = {
      async send(cmd, args) {
        evalCalls.push({ cmd, args });
        if (cmd === "EVAL") return [0, 0];
        return 1;
      },
      async close() {
        return;
      },
    };
    const redisLimiter = createAuthRateLimiter({ redis: fakeRedis });
    expect(
      await redisLimiter.checkAndConsumeAttempt({
        scope: "client",
        ip: "203.0.113.1",
        email: "a@b.com",
      }),
    ).toEqual({ allowed: true });
    expect(evalCalls[0]?.cmd).toBe("EVAL");
    expect(String(evalCalls[0]?.args[0])).toContain("EXPIRE");
    await redisLimiter.close();
  });

  test("OAuth start is rate-limited, unverified claim cancels mail_jobs and disables orphaned TEAM orgs, and cross-origin redirectUri redirects to clientOrigin", async () => {
    const executedSqls: string[] = [];
    const db = createMockSql((q) => {
      executedSqls.push(q);
      if (q.includes("FROM public.oauth_accounts")) return [];
      if (q.includes("FROM public.users WHERE email =")) {
        return [
          { id: USER_1, email: "claimed@example.com", email_verified: false, disabled: false },
        ];
      }
      if (q.startsWith("UPDATE public.api_keys")) return [];
      if (q.startsWith("DELETE FROM public.org_members WHERE user_id =")) {
        return [{ organization_id: ORG_TEAM }];
      }
      if (q.startsWith("UPDATE public.organizations SET referred_by_org_id")) {
        return [{ id: "01960000-0000-7000-8000-00000000a202" }];
      }
      if (q.startsWith("INSERT INTO public.sessions")) {
        return [
          {
            id: SESSION_ID,
            audience: "client",
            expires_at: "2099-01-01T00:00:00.000Z",
            created_at: TS_ISO,
          },
        ];
      }
      return [];
    });

    const limiter = createAuthRateLimiter({ ipMaxAttempts: 100, maxConsecutiveFailures: 5 });
    const cfg = loadConsoleConfig(
      baseEnv({
        GITHUB_CLIENT_ID: "gh-id",
        GITHUB_CLIENT_SECRET: "gh-secret",
        GITHUB_OAUTH_REDIRECT_URI: "https://api-auth.example.com/api/v1/auth/oauth/github/callback",
      }),
    );
    const apps = createConsoleApps({
      config: cfg,
      db,
      quotaGuard: createMemoryQuotaGuard(),
      authRateLimiter: limiter,
      oauthFetch: async (url) => {
        if (url.toString().includes("access_token")) {
          return new Response(JSON.stringify({ access_token: "gho_123" }), { status: 200 });
        }
        if (url.toString().endsWith("/emails")) {
          return new Response(
            JSON.stringify([{ email: "claimed@example.com", primary: true, verified: true }]),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ id: 42, login: "octo", name: "Octo" }), {
          status: 200,
        });
      },
    });

    const startRes = await apps.clientApp.fetch(
      new Request("http://localhost/api/v1/auth/oauth/github/start?return_to=/billing"),
      { peerIp: "198.51.100.55" },
    );
    expect(startRes.status).toBe(302);
    const locationUrl = new URL(startRes.headers.get("location")!);
    const state = locationUrl.searchParams.get("state")!;
    const setCookie = startRes.headers.get("set-cookie") ?? "";
    const nonceMatch = /stg_oauth_nonce=([^;]+)/.exec(setCookie);
    expect(nonceMatch).not.toBeNull();

    const callbackRes = await apps.clientApp.fetch(
      new Request(
        `http://localhost/api/v1/auth/oauth/github/callback?code=gh-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: `stg_oauth_nonce=${nonceMatch![1]}` } },
      ),
      { peerIp: "198.51.100.55" },
    );
    expect(callbackRes.status).toBe(302);
    expect(callbackRes.headers.get("location")).toBe(`${TEST_CLIENT_ORIGIN}/billing`);
    expect(
      executedSqls.some(
        (q) => q.includes("UPDATE public.mail_jobs") && q.includes("superseded_by_oauth_claim"),
      ),
    ).toBe(true);
    expect(
      executedSqls.some(
        (q) =>
          q.includes("UPDATE public.organizations o SET disabled = true") &&
          q.includes("m.suspended = false"),
      ),
    ).toBe(true);

    for (let i = 0; i < 29; i++) {
      const okRes = await apps.clientApp.fetch(
        new Request("http://localhost/api/v1/auth/oauth/github/start"),
        { peerIp: "198.51.100.55" },
      );
      expect(okRes.status).toBe(302);
    }
    const blockedStart = await apps.clientApp.fetch(
      new Request("http://localhost/api/v1/auth/oauth/github/start"),
      { peerIp: "198.51.100.55" },
    );
    expect(blockedStart.status).toBe(429);
    await apps.close();
  });

  test("verify-email/request is rate-limited and password-reset/confirm validates outside tx and hashes outside begin()", async () => {
    const validToken = "r".repeat(32);
    const validHash = hashSessionToken(validToken, TEST_KEY_PEPPER);
    const queryLog: { sql: string; inTx: boolean }[] = [];

    const db = createMockSql((q, vals, meta) => {
      queryLog.push({ sql: q, inTx: meta.inTx });
      if (q.includes("FROM public.sessions s")) {
        return [
          makeSessionRow({
            userId: USER_1,
            email: "user@example.com",
            emailVerified: false,
            audience: "client",
          }),
        ];
      }
      if (q.includes("SELECT id, email, email_verified FROM public.users")) {
        return [{ id: USER_1, email: "user@example.com", email_verified: false }];
      }
      if (q.includes("FROM public.mail_jobs") && q.includes("payload->>'token_hash'")) {
        if (vals[0] === validHash) {
          return [
            {
              id: MAIL_ID,
              recipient_email: "user@example.com",
              payload: {
                user_id: USER_1,
                expires_at: "2099-01-01T00:00:00.000Z",
                used_at: null,
              },
            },
          ];
        }
        return [];
      }
      if (q.includes("SELECT id, disabled FROM public.users WHERE id =")) {
        return [{ id: USER_1, disabled: false }];
      }
      return [];
    });

    const apps = createTestConsoleApps(db);
    for (let i = 0; i < 5; i++) {
      const res = await apps.clientApp.fetch(
        new Request("http://localhost/api/v1/auth/verify-email/request", {
          method: "POST",
          headers: { cookie: "stg_client_session=tok", origin: TEST_CLIENT_ORIGIN },
        }),
        { peerIp: "198.51.100.77" },
      );
      expect(res.status).toBe(202);
    }
    const sixth = await apps.clientApp.fetch(
      new Request("http://localhost/api/v1/auth/verify-email/request", {
        method: "POST",
        headers: { cookie: "stg_client_session=tok", origin: TEST_CLIENT_ORIGIN },
      }),
      { peerIp: "198.51.100.77" },
    );
    expect(sixth.status).toBe(429);

    queryLog.length = 0;
    const confirmRes = await apps.clientApp.fetch(
      new Request("http://localhost/api/v1/auth/password-reset/confirm", {
        method: "POST",
        headers: { origin: TEST_CLIENT_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token: validToken, new_password: "NewStrongPassword123!" }),
      }),
      { peerIp: "198.51.100.78" },
    );
    expect(confirmRes.status).toBe(200);
    const mailQueries = queryLog.filter(
      (entry) => entry.sql.includes("FROM public.mail_jobs") && entry.sql.includes("token_hash"),
    );
    expect(mailQueries).toHaveLength(2);
    expect(mailQueries[0]?.inTx).toBe(false);
    expect(mailQueries[1]?.inTx).toBe(true);
    expect(mailQueries[1]?.sql).toContain("FOR UPDATE");
    await apps.close();
  });

  test("PATCH /auth/me rate-limits password checks and guards against concurrent password TOCTOU", async () => {
    const currentHash = await hashPassword("OldPassword123!");
    let simulateConcurrentChange = false;
    let capturedUpdateSql = "";

    const db = createMockSql((q) => {
      if (q.includes("FROM public.sessions s")) {
        return [makeSessionRow({ userId: USER_1, email: "me@example.com", audience: "client" })];
      }
      if (q.includes("SELECT id, password_hash FROM public.users")) {
        return [{ id: USER_1, password_hash: currentHash }];
      }
      if (q.startsWith("UPDATE public.users SET")) {
        capturedUpdateSql = q;
        if (simulateConcurrentChange) return [];
        return [
          {
            id: USER_1,
            email: "me@example.com",
            email_verified: true,
            name: "Tester",
            avatar_url: null,
            role: "USER",
            disabled: false,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.includes("SELECT id FROM public.users WHERE id =")) {
        return [{ id: USER_1 }];
      }
      return [];
    });

    const limiter = createAuthRateLimiter({
      ipMaxAttempts: 50,
      maxConsecutiveFailures: 2,
      lockoutWindowSec: 300,
    });
    const apps = createTestConsoleApps(db, { authRateLimiter: limiter });

    const req = (body: unknown) =>
      apps.clientApp.fetch(
        new Request("http://localhost/api/v1/auth/me", {
          method: "PATCH",
          headers: {
            cookie: "stg_client_session=tok",
            origin: TEST_CLIENT_ORIGIN,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
        { peerIp: "198.51.100.88" },
      );

    expect(
      (await req({ current_password: "WrongPassword1!", new_password: "NewPassword123!" })).status,
    ).toBe(401);
    expect(
      (await req({ current_password: "WrongPassword2!", new_password: "NewPassword123!" })).status,
    ).toBe(401);
    expect(
      (await req({ current_password: "OldPassword123!", new_password: "NewPassword123!" })).status,
    ).toBe(429);

    await limiter.recordSuccess({
      scope: "client",
      ip: "198.51.100.88",
      email: "me@example.com",
    });

    simulateConcurrentChange = true;
    const toctouRes = await req({
      current_password: "OldPassword123!",
      new_password: "NewPassword123!",
    });
    expect(toctouRes.status).toBe(401);
    expect(((await toctouRes.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_current_password",
    );
    expect(capturedUpdateSql).toContain("password_hash IS NOT DISTINCT FROM");
    await apps.close();
  });

  test("client/admin login wrap session rotation in one tx and register survives signup bonus sync error", async () => {
    const pwHash = await hashPassword("ValidPassword123!");
    const sessionTxStates: { sql: string; inTx: boolean }[] = [];

    const db = createMockSql((q, vals, meta) => {
      if (
        q.startsWith("DELETE FROM public.sessions") ||
        q.startsWith("INSERT INTO public.sessions")
      ) {
        sessionTxStates.push({ sql: q, inTx: meta.inTx });
      }
      if (q.includes("FROM public.users WHERE email =")) {
        const email = String(vals[vals.length - 1]);
        if (email === "new@example.com") return [];
        return [
          {
            id: email === "admin@example.com" ? USER_ADMIN : USER_1,
            email,
            email_verified: true,
            password_hash: pwHash,
            name: "User",
            avatar_url: null,
            role: email === "admin@example.com" ? "SUPER_ADMIN" : "USER",
            disabled: false,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.users")) {
        return [
          {
            id: USER_1,
            email: "new@example.com",
            email_verified: false,
            password_hash: pwHash,
            name: "New User",
            avatar_url: null,
            role: "USER",
            disabled: false,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.includes("SELECT code, settlement_enabled FROM public.currencies")) {
        return [{ code: "USD", settlement_enabled: true }];
      }
      if (q.includes("FROM public.platform_settings") && q.includes("signup_bonus")) {
        return [{ key: "signup_bonus_usd_atoms", value: "1000000" }];
      }
      if (q.includes("FROM public.wallets WHERE organization_id = ANY")) {
        return [
          {
            organization_id: String((vals[0] as string[])[0]),
            currency: "USD",
            cash_atoms: "0",
            balance_version: "1",
            frozen_debt: false,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.wallet_grants")) {
        return [{ id: "01960000-0000-7000-8000-00000000a901" }];
      }
      if (q.includes("FROM public.wallets w CROSS JOIN eff_ts")) {
        return [
          {
            organization_id: String(vals[0]),
            currency: "USD",
            cash_atoms: "0",
            balance_version: "2",
            frozen_debt: false,
            hydrated_as_of_ms: String(Date.now()),
            grant_atoms: "1000000",
            sub_atoms: "0",
            next_expiry_ms: "0",
          },
        ];
      }
      if (q.includes("FROM public.organizations WHERE id =")) {
        return [
          {
            id: String(vals[0]),
            name: "New User",
            slug: "new-user-12345678",
            kind: "PERSONAL",
            settlement_currency: "USD",
            referral_code: "REF12345678",
            referred_by_org_id: null,
            min_balance_atoms: "0",
            max_concurrency: 50,
            allow_member_key_creation: true,
            disabled: false,
            created_at: TS_ISO,
          },
        ];
      }
      if (q.startsWith("INSERT INTO public.sessions")) {
        return [
          {
            id: SESSION_ID,
            audience: String(vals[1]),
            expires_at: "2099-01-01T00:00:00.000Z",
            created_at: TS_ISO,
          },
        ];
      }
      return [];
    });

    const quotaGuard = createMemoryQuotaGuard();
    quotaGuard.syncBalance = async () => {
      throw new Error("redis_temporarily_down");
    };
    const apps = createConsoleApps({ config: loadConsoleConfig(baseEnv()), db, quotaGuard });

    const clientLogin = await apps.clientApp.request("/api/v1/auth/login", {
      method: "POST",
      headers: {
        origin: TEST_CLIENT_ORIGIN,
        cookie: "stg_client_session=old-tok",
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "user@example.com", password: "ValidPassword123!" }),
    });
    expect(clientLogin.status).toBe(200);

    const adminLogin = await apps.adminApp.request("/admin/v1/auth/login", {
      method: "POST",
      headers: {
        origin: TEST_ADMIN_ORIGIN,
        cookie: "stg_admin_session=old-adm-tok",
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: "admin@example.com", password: "ValidPassword123!" }),
    });
    expect(adminLogin.status).toBe(200);
    expect(sessionTxStates.length).toBe(4);
    expect(sessionTxStates.every((entry) => entry.inTx)).toBe(true);

    const origErr = console.error;
    const syncErrors: string[] = [];
    console.error = (...args: unknown[]) => {
      syncErrors.push(args.map(String).join(" "));
    };
    try {
      const registerRes = await apps.clientApp.request("/api/v1/auth/register", {
        method: "POST",
        headers: { origin: TEST_CLIENT_ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          email: "new@example.com",
          password: "ValidPassword123!",
          name: "New User",
          settlement_currency: "USD",
        }),
      });
      expect(registerRes.status).toBe(201);
      expect(syncErrors.some((line) => line.includes("signup_bonus_sync_failed"))).toBe(true);
    } finally {
      console.error = origErr;
    }
    await apps.close();
  });
});
