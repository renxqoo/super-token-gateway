import { describe, expect, test } from "bun:test";
import { joinBase, sanitizeProviderHeaders } from "../index.ts";
import { measureReservationInput } from "../metering.ts";
import { pricingAttributeKeys } from "../values/index.ts";

describe("joinBase origin-locked prefix-deduplicating URL joiner", () => {
  test("deduplicates longest trailing-base / leading-path segment overlap across common API prefixes", () => {
    expect(joinBase("https://host.example/v1", "/v1/models").href).toBe(
      "https://host.example/v1/models",
    );
    expect(joinBase("https://host.example/v1/", "/v1/chat/completions").href).toBe(
      "https://host.example/v1/chat/completions",
    );
    expect(joinBase("https://router.example/api/v1", "/api/v1/chat/completions").href).toBe(
      "https://router.example/api/v1/chat/completions",
    );
    expect(joinBase("https://router.example/api/v1", "/v1/chat/completions").href).toBe(
      "https://router.example/api/v1/chat/completions",
    );
    expect(joinBase("https://ark.example/api/v3", "/api/v3/chat/completions").href).toBe(
      "https://ark.example/api/v3/chat/completions",
    );
    expect(joinBase("https://dash.example/compatible-mode/v1", "/v1/chat/completions").href).toBe(
      "https://dash.example/compatible-mode/v1/chat/completions",
    );
    expect(
      joinBase("https://dash.example/compatible-mode/v1", "/compatible-mode/v1/chat/completions")
        .href,
    ).toBe("https://dash.example/compatible-mode/v1/chat/completions");
    expect(joinBase("https://host.example/proxy", "/v1/models").href).toBe(
      "https://host.example/proxy/v1/models",
    );
  });

  test("preserves and merges base query parameters with path query parameters", () => {
    expect(
      joinBase("https://host.example/v1?api-version=2024-10-01&region=us", "/v1/chat/completions")
        .href,
    ).toBe("https://host.example/v1/chat/completions?api-version=2024-10-01&region=us");

    expect(
      joinBase(
        "https://host.example/v1?api-version=2024-10-01&mode=a",
        "/v1/chat/completions?mode=b&alt=sse",
      ).href,
    ).toBe("https://host.example/v1/chat/completions?api-version=2024-10-01&mode=b&alt=sse");
  });

  test("resolves originRelative paths against base.origin while staying origin-locked", () => {
    expect(
      joinBase("https://host.example/api/v1?token=1", "/user/balance?currency=USD", {
        originRelative: true,
      }).href,
    ).toBe("https://host.example/user/balance?currency=USD");
  });

  test("rejects protocol-relative paths, schemes, backslashes, and control characters", () => {
    const unsafePaths = [
      "//attacker.com/steal",
      " //attacker.com/steal",
      "http://evil.com/x",
      "https://evil.com/x",
      "javascript:alert(1)",
      "\\attacker.com",
      "/v1/models\\..\\secret",
      "/v1/models\r\nX-Injected: 1",
      "/v1/models\nfoo",
      "/v1/models\0bar",
    ];
    for (const path of unsafePaths) {
      expect(() => joinBase("https://host.example/v1", path), path).toThrow(
        expect.objectContaining({ status: 502, code: "invalid_provider_config" }),
      );
      expect(
        () => joinBase("https://host.example/v1", path, { originRelative: true }),
        `originRelative:${path}`,
      ).toThrow(expect.objectContaining({ status: 502, code: "invalid_provider_config" }));
    }
    expect(() => joinBase("not-a-url", "/v1/models")).toThrow(
      expect.objectContaining({ status: 502, code: "invalid_provider_config" }),
    );
  });
});

describe("provider guards, metering strictness, and pricing attribute vocabulary", () => {
  test("symptom: sanitizeProviderHeaders lets null bytes and ASCII control characters pass", () => {
    const sanitized = sanitizeProviderHeaders({
      "X-Valid": "ok-value",
      "X-Null-Val": "bad\0value",
      "X-Bell-Val": "bad\x07value",
      "X-Del-Val": "bad\x7fvalue",
      "X-Crlf-Val": "bad\r\nvalue",
      "X-Null\0Key": "ok",
      Authorization: "Bearer leaked",
    });
    expect(sanitized).toEqual({ "X-Valid": "ok-value" });
  });

  test("symptom: measureReservationInput coerces booleans and strings for body.n", () => {
    expect(measureReservationInput("images", {}, undefined)).toEqual({
      inputCharacters: undefined,
      images: 1,
    });
    expect(measureReservationInput("images", { n: 3 }, 10)).toEqual({
      inputCharacters: "10",
      images: 3,
    });
    expect(measureReservationInput("image_edits", { n: null }, undefined)).toEqual({
      inputCharacters: undefined,
      images: 1,
    });
    expect(measureReservationInput("chat", { n: "ignored" }, 5)).toEqual({
      inputCharacters: "5",
      images: undefined,
    });
    for (const badN of [true, false, "2", "", 0, -1, 1.5, Number.NaN, Infinity]) {
      expect(() => measureReservationInput("images", { n: badN }, undefined), String(badN)).toThrow(
        expect.objectContaining({ status: 400, code: "invalid_request" }),
      );
    }
  });

  test("pricingAttributeKeys includes conversational and Messages pricing attributes", () => {
    for (const key of ["reasoning_effort", "thinking_mode", "speed", "inference_geo"] as const) {
      expect(pricingAttributeKeys).toContain(key);
    }
  });
});
