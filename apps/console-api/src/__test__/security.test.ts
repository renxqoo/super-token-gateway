import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  GatewayError,
  publicInferencePath,
  publicInferencePaths,
  safeReturnToSchema,
} from "@gateway/contracts";
import { verifier } from "@gateway/runtime";
import { Hono } from "hono";
import { loadConsoleConfig } from "../config.ts";
import type { ConsoleEnv } from "../deps.ts";
import { createOAuthStateStore } from "../oauth.ts";
import { assertSafeAlertWebhookUrl } from "../routes/client-alerts.ts";
import {
  isAllowedPlaygroundPath,
  normalizeAllowedPlaygroundPath,
} from "../routes/client-playground.ts";
import {
  clearHostOnlyCookie,
  createCsrfMiddleware,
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

  test("symptom: customer alert webhook URL validator permits HTTP or private IP when allowPrivate is false", () => {
    for (const bad of [
      "http://10.99.0.5/hook",
      "https://10.99.0.5/hook",
      "http://example.com/hook",
      "https://localhost/hook",
    ]) {
      let caught: unknown = null;
      try {
        assertSafeAlertWebhookUrl(bad, false, []);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(GatewayError);
      expect((caught as GatewayError).status).toBe(400);
      expect((caught as GatewayError).code).toBe("ssrf_blocked");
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
  });
});
