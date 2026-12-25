import { describe, expect, test } from "bun:test";
import { applyApiSecurityHeaders } from "../http-security.ts";

describe("applyApiSecurityHeaders", () => {
  test("applies fail-closed nosniff and Cache-Control: no-store by default without Pragma", () => {
    const headers = new Headers();
    applyApiSecurityHeaders(headers);
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("pragma")).toBeNull();
    expect(headers.get("x-frame-options")).toBeNull();
  });

  test("applies full browser-facing console security headers when enabled", () => {
    const headers = new Headers();
    applyApiSecurityHeaders(headers, {
      referrerPolicy: "no-referrer",
      frameDeny: true,
      strictCsp: true,
      permissionsPolicy: true,
      defaultNoStore: true,
    });
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(headers.get("cache-control")).toBe("no-store");
  });

  test("preserves handler-specified headers instead of overwriting explicit Cache-Control", () => {
    const headers = new Headers({
      "cache-control": "public, max-age=60",
      "x-frame-options": "SAMEORIGIN",
    });
    applyApiSecurityHeaders(headers, {
      frameDeny: true,
      defaultNoStore: true,
    });
    expect(headers.get("cache-control")).toBe("public, max-age=60");
    expect(headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("omits Cache-Control when defaultNoStore is explicitly false", () => {
    const headers = new Headers();
    applyApiSecurityHeaders(headers, { defaultNoStore: false });
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("cache-control")).toBeNull();
  });
});
