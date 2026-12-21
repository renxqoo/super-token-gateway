import { describe, expect, test } from "bun:test";
import { publicInferencePaths, safeReturnToSchema } from "@gateway/contracts";
import { verifier } from "@gateway/runtime";
import { Hono } from "hono";
import type { ConsoleEnv } from "../deps.ts";
import { isAllowedPlaygroundPath } from "../routes/client-playground.ts";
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
});
