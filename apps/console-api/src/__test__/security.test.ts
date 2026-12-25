import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { createMemoryQuotaGuard } from "@gateway/billing";
import {
  GatewayError,
  publicInferencePath,
  publicInferencePaths,
  safeReturnToSchema,
} from "@gateway/contracts";
import { verifier } from "@gateway/runtime";
import { Hono } from "hono";
import { z } from "zod";
import { loadConsoleConfig } from "../config.ts";
import type { ConsoleEnv } from "../deps.ts";
import { handleConsoleError, RateLimitExceededError } from "../http.ts";
import { createOAuthStateStore } from "../oauth.ts";
import { assertSafeAlertWebhookUrl } from "../routes/client-alerts.ts";
import {
  isAllowedPlaygroundPath,
  normalizeAllowedPlaygroundPath,
} from "../routes/client-playground.ts";
import {
  clearHostOnlyCookie,
  createAuthRateLimiter,
  createCsrfMiddleware,
  createGatewayInvalidator,
  evaluateCsrfRequest,
  formatHostOnlyCookie,
  generateApiKey,
  getOAuthNonceCookieName,
  getSessionCookieName,
  hashApiKey,
  maskSecret,
  PAYMENT_WEBHOOK_CSRF_EXEMPT_RE,
  readCookieValue,
} from "../security.ts";

describe("console-api security primitives", () => {
  test("CSRF middleware enforces strict Origin and Sec-Fetch-Site on all non-safe methods including application/json", async () => {
    const app = new Hono<ConsoleEnv>();
    app.use(
      "/api/v1/*",
      createCsrfMiddleware({
        allowedOrigins: ["https://app.example.com"],
        exemptPathPrefixes: ["/api/v1/webhooks/payments/"],
      }),
    );
    app.get("/api/v1/ping", (c) => c.json({ ok: true }));
    app.post("/api/v1/items", (c) => c.json({ created: true }));
    app.patch("/api/v1/items/1", (c) => c.json({ updated: true }));
    app.put("/api/v1/items/1", (c) => c.json({ replaced: true }));
    app.delete("/api/v1/items/1", (c) => c.json({ deleted: true }));
    app.post("/api/v1/webhooks/payments/stripe", (c) => c.text("ok"));

    const getRes = await app.request("/api/v1/ping", { method: "GET" });
    expect(getRes.status).toBe(200);

    for (const method of ["POST", "PATCH", "PUT", "DELETE"] as const) {
      const path = method === "POST" ? "/api/v1/items" : "/api/v1/items/1";
      for (const contentType of [
        "application/json",
        "text/plain",
        "application/x-www-form-urlencoded",
      ]) {
        const missingOrigin = await app.request(path, {
          method,
          headers: { "content-type": contentType },
          body: contentType === "application/json" ? "{}" : "a=1",
        });
        expect(missingOrigin.status).toBe(403);
        expect(((await missingOrigin.json()) as { error: { code: string } }).error.code).toBe(
          "csrf_forbidden",
        );

        const wrongOrigin = await app.request(path, {
          method,
          headers: {
            "content-type": contentType,
            origin: "https://admin.example.com",
          },
          body: contentType === "application/json" ? "{}" : "a=1",
        });
        expect(wrongOrigin.status).toBe(403);

        const crossSite = await app.request(path, {
          method,
          headers: {
            "content-type": contentType,
            origin: "https://app.example.com",
            "sec-fetch-site": "cross-site",
          },
          body: contentType === "application/json" ? "{}" : "a=1",
        });
        expect(crossSite.status).toBe(403);

        const allowed = await app.request(path, {
          method,
          headers: {
            "content-type": contentType,
            origin: "https://app.example.com",
            "sec-fetch-site": "same-origin",
          },
          body: contentType === "application/json" ? "{}" : "a=1",
        });
        expect(allowed.status).toBe(200);
      }
    }

    const webhookNoOrigin = await app.request("/api/v1/webhooks/payments/stripe", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: "{}",
    });
    expect(webhookNoOrigin.status).toBe(200);
  });

  test("evaluateCsrfRequest rejects null and malformed Origin headers", () => {
    const allowedOrigins = new Set(["https://admin.example.com"]);
    expect(
      evaluateCsrfRequest({
        method: "POST",
        path: "/admin/v1/channels",
        originHeader: "null",
        secFetchSiteHeader: undefined,
        allowedOrigins,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateCsrfRequest({
        method: "POST",
        path: "/admin/v1/channels",
        originHeader: "not-a-url",
        secFetchSiteHeader: undefined,
        allowedOrigins,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateCsrfRequest({
        method: "HEAD",
        path: "/admin/v1/channels",
        originHeader: undefined,
        secFetchSiteHeader: "cross-site",
        allowedOrigins,
      }).allowed,
    ).toBe(true);
  });

  test("session and oauth nonce cookies use __Host- in production, omit Secure in local dev, and never set Domain", () => {
    expect(getSessionCookieName("client", false)).toBe("__Host-stg_client_session");
    expect(getSessionCookieName("admin", false)).toBe("__Host-stg_admin_session");
    expect(getOAuthNonceCookieName(false)).toBe("__Host-stg_oauth_nonce");

    expect(getSessionCookieName("client", true)).toBe("stg_client_session");
    expect(getSessionCookieName("admin", true)).toBe("stg_admin_session");
    expect(getOAuthNonceCookieName(true)).toBe("stg_oauth_nonce");

    const prodCookie = formatHostOnlyCookie("__Host-stg_client_session", "tok123", {
      maxAgeSec: 3600,
      insecureLocalDev: false,
    });
    expect(prodCookie).toContain("__Host-stg_client_session=tok123");
    expect(prodCookie).toContain("Path=/");
    expect(prodCookie).toContain("HttpOnly");
    expect(prodCookie).toContain("SameSite=Lax");
    expect(prodCookie).toContain("Secure");
    expect(prodCookie.toLowerCase()).not.toContain("domain=");

    const devCookie = formatHostOnlyCookie("stg_client_session", "tok123", {
      maxAgeSec: 3600,
      insecureLocalDev: true,
    });
    expect(devCookie).toContain("stg_client_session=tok123");
    expect(devCookie).not.toContain("Secure");
    expect(devCookie.toLowerCase()).not.toContain("domain=");

    const cleared = clearHostOnlyCookie("__Host-stg_admin_session", false);
    expect(cleared).toContain("Max-Age=0");
    expect(cleared).toContain("Secure");
    expect(cleared.toLowerCase()).not.toContain("domain=");

    expect(
      readCookieValue("a=1; __Host-stg_client_session=tok123; b=2", "__Host-stg_client_session"),
    ).toBe("tok123");
    expect(readCookieValue("a=1; stg_admin_session=adm", "stg_client_session")).toBeNull();
  });

  test("OAuth return_to strictly rejects open redirects and allows relative in-site paths", () => {
    for (const valid of ["/", "/dashboard", "/orgs/123?tab=billing#top"]) {
      expect(safeReturnToSchema.safeParse(valid).success).toBe(true);
    }
    for (const invalid of [
      "",
      "//evil.com",
      "/\\evil.com",
      "https://evil.com",
      "http://127.0.0.1/path",
      "javascript:alert(1)",
      "dashboard",
    ]) {
      expect(safeReturnToSchema.safeParse(invalid).success, invalid).toBe(false);
    }
  });

  test("playground path guard permits only public inference paths and key hash matches gateway verifier", () => {
    expect(isAllowedPlaygroundPath(publicInferencePaths.chat)).toBe(true);
    expect(isAllowedPlaygroundPath(publicInferencePaths.messages)).toBe(true);
    expect(isAllowedPlaygroundPath("/v1beta/models/gemini-2.5:generateContent")).toBe(true);
    expect(isAllowedPlaygroundPath("/admin/v1/users")).toBe(false);
    expect(isAllowedPlaygroundPath("/api/v1/auth/me")).toBe(false);
    expect(isAllowedPlaygroundPath("//evil.com/v1/chat/completions")).toBe(false);
    expect(isAllowedPlaygroundPath("/v1/chat/completions/../../admin/v1/users")).toBe(false);

    const { secretKey, keyPrefix } = generateApiKey();
    expect(secretKey.startsWith("sk_live_")).toBe(true);
    expect(secretKey.startsWith(keyPrefix)).toBe(true);
    expect(hashApiKey(secretKey, "test-pepper")).toBe(verifier(secretKey, "test-pepper"));
    expect(maskSecret("sk-proj-1234567890abcd")).toBe("sk-p***abcd");
    expect(maskSecret("short")).toBe("***");
  });

  test("R2 security regressions: H1 control-char redirect, H2 encoded traversal, L2 bounded OAuth state, L3 strict CSRF webhook regex and Origin exactness", async () => {
    for (const badReturn of ["/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/a\x00b"]) {
      expect(safeReturnToSchema.safeParse(badReturn).success, badReturn).toBe(false);
    }

    expect(isAllowedPlaygroundPath("/v1beta/models/%2e%2e/%2e%2e/metrics")).toBe(false);
    expect(
      isAllowedPlaygroundPath("/v1beta/models/gemini-2.5%2f..%2fmetrics:generateContent"),
    ).toBe(false);
    expect(isAllowedPlaygroundPath("/v1beta/models/gemini-2.5%5c..:generateContent")).toBe(false);
    expect(isAllowedPlaygroundPath("/v1beta/models/gemini-2.5%253Afloor:generateContent")).toBe(
      false,
    );
    expect(
      normalizeAllowedPlaygroundPath(publicInferencePath("gemini", "gemini-2.5-pro:floor", false)),
    ).toBe("/v1beta/models/gemini-2.5-pro%3Afloor:generateContent");
    expect(
      normalizeAllowedPlaygroundPath(publicInferencePath("gemini", "gemini-2.5-pro:nitro", true)),
    ).toBe("/v1beta/models/gemini-2.5-pro%3Anitro:streamGenerateContent?alt=sse");
    expect(
      normalizeAllowedPlaygroundPath(
        publicInferencePath("gemini", "gemini-2.5-pro:thinking", false),
      ),
    ).toBe("/v1beta/models/gemini-2.5-pro%3Athinking:generateContent");
    expect(
      normalizeAllowedPlaygroundPath(publicInferencePath("gemini", "gemini-2.5-pro@001", false)),
    ).toBe("/v1beta/models/gemini-2.5-pro%40001:generateContent");
    expect(
      normalizeAllowedPlaygroundPath("/v1beta/models/gemini-2.5-pro%3afloor:generateContent"),
    ).toBe("/v1beta/models/gemini-2.5-pro%3afloor:generateContent");
    expect(isAllowedPlaygroundPath("/v1beta/models/gemini-2.5:generateContent?alt=sse")).toBe(true);
    expect(
      normalizeAllowedPlaygroundPath("/v1beta/models/gemini-2.5:streamGenerateContent?alt=sse"),
    ).toBe("/v1beta/models/gemini-2.5:streamGenerateContent?alt=sse");
    expect(
      isAllowedPlaygroundPath("/v1beta/models/gemini-2.5:generateContent?alt=sse&key=leak"),
    ).toBe(false);
    expect(isAllowedPlaygroundPath("/v1/chat/completions?foo=bar")).toBe(false);
    expect(isAllowedPlaygroundPath("/v1beta/models/gemini-2.5:unknownAction")).toBe(false);

    const allowedOrigins = new Set(["https://admin.example.com"]);
    expect(
      evaluateCsrfRequest({
        method: "POST",
        path: "/admin/v1/channels",
        originHeader: "https://admin.example.com/evil",
        secFetchSiteHeader: "same-origin",
        allowedOrigins,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateCsrfRequest({
        method: "POST",
        path: "/admin/v1/channels",
        originHeader: "https://admin.example.com/",
        secFetchSiteHeader: "same-origin",
        allowedOrigins,
      }).allowed,
    ).toBe(false);
    for (const allowedWebhook of [
      "/api/v1/webhooks/payments/stripe",
      "/api/v1/webhooks/payments/alipay",
      "/api/v1/webhooks/payments/wechat",
      "/api/v1/webhooks/payments/epay",
    ]) {
      expect(
        evaluateCsrfRequest({
          method: "POST",
          path: allowedWebhook,
          originHeader: undefined,
          secFetchSiteHeader: "cross-site",
          allowedOrigins,
          exemptPathPatterns: [PAYMENT_WEBHOOK_CSRF_EXEMPT_RE],
        }).allowed,
        allowedWebhook,
      ).toBe(true);
    }
    for (const blockedWebhook of [
      "/api/v1/webhooks/payments/stripe/extra",
      "/api/v1/webhooks/payments/unknown",
      "/api/v1/webhooks/payments/",
    ]) {
      expect(
        evaluateCsrfRequest({
          method: "POST",
          path: blockedWebhook,
          originHeader: undefined,
          secFetchSiteHeader: "cross-site",
          allowedOrigins,
          exemptPathPatterns: [PAYMENT_WEBHOOK_CSRF_EXEMPT_RE],
        }).allowed,
        blockedWebhook,
      ).toBe(false);
    }

    const memStore = createOAuthStateStore({ redisUrl: undefined, redisKeyPrefix: "test" });
    await memStore.set(
      "expired-state",
      {
        provider: "github",
        codeVerifier: "v",
        cookieNonceHash: "h",
        googleNonce: "g",
        returnTo: "/",
        referralCode: null,
        redirectUri: "https://app.example.com/cb",
      },
      0,
    );
    await memStore.set(
      "fresh-state",
      {
        provider: "github",
        codeVerifier: "v2",
        cookieNonceHash: "h2",
        googleNonce: "g2",
        returnTo: "/",
        referralCode: null,
        redirectUri: "https://app.example.com/cb",
      },
      60,
    );
    expect(await memStore.consume("expired-state")).toBeNull();
    expect((await memStore.consume("fresh-state"))?.codeVerifier).toBe("v2");
    await memStore.close();
  });

  test("symptom P2-1: customer alert webhook URL validator permits HTTP, private IP, trailing-dot localhost, or internal/local/home.arpa hosts when allowPrivate is false", () => {
    for (const bad of [
      "http://10.99.0.5/hook",
      "https://10.99.0.5/hook",
      "http://example.com/hook",
      "https://localhost/hook",
      "https://localhost./hook",
      "https://foo.localhost./hook",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://service.internal/hook",
      "https://service.local/hook",
      "https://router.home.arpa/hook",
    ]) {
      let caught: unknown = null;
      try {
        assertSafeAlertWebhookUrl(bad, false, []);
      } catch (err) {
        caught = err;
      }
      expect(caught, bad).toBeInstanceOf(GatewayError);
      expect((caught as GatewayError).status, bad).toBe(400);
      expect((caught as GatewayError).code, bad).toBe("ssrf_blocked");
    }

    const okPublic = assertSafeAlertWebhookUrl("https://hooks.example.com/alerts", false, []);
    expect(okPublic.protocol).toBe("https:");
    const okLocalDev = assertSafeAlertWebhookUrl("http://127.0.0.1:9999/hook", true, []);
    expect(okLocalDev.hostname).toBe("127.0.0.1");
  });

  test("symptom: console-api alert signing secret falls back to raw KEY_PEPPER instead of domain-separated HMAC", () => {
    const keyPepper = "console-super-secret-pepper";
    const cfg = loadConsoleConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      KEY_PEPPER: keyPepper,
      ENCRYPTION_KEYS: "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      GATEWAY_BASE_URL: "http://127.0.0.1:8080",
      CLIENT_ORIGINS: "https://app.example.com",
      ADMIN_ORIGINS: "https://admin.example.com",
    });
    const expected = createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
    expect(cfg.alertSigningSecret).toBe(expected);
    expect(cfg.alertSigningSecret).not.toBe(keyPepper);
    expect(cfg.adminBootstrapToken).toBeUndefined();

    const cfgWithToken = loadConsoleConfig({
      DATABASE_URL: "postgres://u:p@127.0.0.1:5432/db",
      KEY_PEPPER: keyPepper,
      ENCRYPTION_KEYS: "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
      ADMIN_BOOTSTRAP_TOKEN: "  boot-secret-token  ",
    });
    expect(cfgWithToken.adminBootstrapToken).toBe("boot-secret-token");
  });

  test("createAuthRateLimiter locks out after 5 consecutive failures, resets on success, enforces IP ceiling, and reports retryAfterSec", async () => {
    let nowMs = 1_700_000_000_000;
    const limiter = createAuthRateLimiter({
      ipMaxAttempts: 20,
      ipWindowSec: 900,
      maxConsecutiveFailures: 5,
      lockoutWindowSec: 900,
      now: () => nowMs,
    });

    const target = { scope: "admin" as const, ip: "203.0.113.10", email: "Admin@Example.com" };

    for (let i = 1; i <= 4; i++) {
      const check = await limiter.checkAndConsumeAttempt(target);
      expect(check).toEqual({ allowed: true });
      const fail = await limiter.recordFailure(target);
      expect(fail.failures).toBe(i);
      expect(fail.locked).toBe(false);
    }

    await limiter.recordSuccess({ ...target, email: "admin@example.com" });

    for (let i = 1; i <= 5; i++) {
      const check = await limiter.checkAndConsumeAttempt(target);
      expect(check).toEqual({ allowed: true });
      const fail = await limiter.recordFailure(target);
      expect(fail.failures).toBe(i);
      expect(fail.locked).toBe(i === 5);
    }

    nowMs += 12_500;
    const blocked = await limiter.checkAndConsumeAttempt(target);
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.reason).toBe("account_lockout");
      expect(blocked.retryAfterSec).toBe(888);
    }

    const otherEmail = await limiter.checkAndConsumeAttempt({
      ...target,
      email: "other@example.com",
    });
    expect(otherEmail).toEqual({ allowed: true });

    const otherScope = await limiter.checkAndConsumeAttempt({
      ...target,
      scope: "client",
    });
    expect(otherScope).toEqual({ allowed: true });

    nowMs += 900_000;
    const afterExpiry = await limiter.checkAndConsumeAttempt(target);
    expect(afterExpiry).toEqual({ allowed: true });
    await limiter.close();

    let ipNowMs = 1_700_000_000_000;
    const ipLimiter = createAuthRateLimiter({
      ipMaxAttempts: 3,
      ipWindowSec: 120,
      maxConsecutiveFailures: 5,
      lockoutWindowSec: 900,
      now: () => ipNowMs,
    });
    for (let i = 0; i < 3; i++) {
      expect(
        await ipLimiter.checkAndConsumeAttempt({
          scope: "client",
          ip: "198.51.100.7",
          email: `u${i}@example.com`,
        }),
      ).toEqual({ allowed: true });
    }
    ipNowMs += 20_000;
    const ipBlocked = await ipLimiter.checkAndConsumeAttempt({
      scope: "client",
      ip: "198.51.100.7",
      email: "u3@example.com",
    });
    expect(ipBlocked).toEqual({
      allowed: false,
      reason: "ip_rate_limit",
      retryAfterSec: 100,
    });
    await ipLimiter.close();
  });

  test("handleConsoleError maps RateLimitExceededError to HTTP 429 with Retry-After header", async () => {
    const app = new Hono<ConsoleEnv>();
    app.onError((error, c) => handleConsoleError(c, error));
    app.post("/admin/v1/auth/login", () => {
      throw new RateLimitExceededError("Too many login attempts", 45);
    });
    const res = await app.request("/admin/v1/auth/login", { method: "POST" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("45");
    expect(await res.json()).toEqual({
      error: {
        code: "rate_limit_exceeded",
        message: "Too many login attempts",
        details: { retry_after_sec: 45 },
      },
    });
  });

  test("symptom P3-1: handleConsoleError sanitizes Zod regex patterns and attaches structured details.issues", async () => {
    const app = new Hono<ConsoleEnv>();
    app.onError((error, c) => handleConsoleError(c, error));
    const schema = z.object({ slug: z.string().regex(/^[a-z0-9-]+$/) });
    app.post("/admin/v1/test-zod", () => {
      schema.parse({ slug: "INVALID SLUG!" });
      return new Response("ok");
    });
    const res = await app.request("/admin/v1/test-zod", { method: "POST" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: {
        code: string;
        message: string;
        details?: { issues?: Record<string, unknown>[] };
      };
    };
    expect(body.error.code).toBe("validation_error");
    expect(body.error.message).toBe("slug: Invalid format");
    expect(body.error.message).not.toContain("/^[a-z0-9-]+$/");
    expect(body.error.details?.issues).toEqual([
      {
        path: ["slug"],
        code: "invalid_format",
        message: "Invalid format",
        origin: "string",
        format: "regex",
      },
    ]);
  });

  test("clearApiKeyTombstones removes only targeted tombstones and bumps config epoch", async () => {
    const quotaGuard = createMemoryQuotaGuard();
    const invalidator = createGatewayInvalidator({
      quotaGuard,
      redisUrl: undefined,
      redisKeyPrefix: "test",
    });

    const epoch1 = await invalidator.revokeApiKeyHashes(["hash-a", "hash-b", "hash-a"]);
    expect(epoch1).toBe(1);
    expect(await quotaGuard.isKeyRevoked("hash-a")).toBe(true);
    expect(await quotaGuard.isKeyRevoked("hash-b")).toBe(true);

    const epoch2 = await invalidator.clearApiKeyTombstones(["hash-a", ""]);
    expect(epoch2).toBe(2);
    expect(await quotaGuard.isKeyRevoked("hash-a")).toBe(false);
    expect(await quotaGuard.isKeyRevoked("hash-b")).toBe(true);

    await invalidator.close();
    await quotaGuard.close();
  });
});
