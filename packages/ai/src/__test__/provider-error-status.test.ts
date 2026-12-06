import { expect, test } from "bun:test";
import { providerErrorStatus, wasmProviderError } from "../index.ts";

test.each([
  ["client_error", undefined, 400],
  ["rate_limit", undefined, 429],
  ["auth_error", undefined, 502],
  ["retryable", undefined, 502],
  ["client_error", 404, 404],
  ["rate_limit", 503, 503],
] as const)(
  "a %s provider error with rule status %p reaches the client as %d",
  (retry_kind, http_status, expected) => {
    expect(
      providerErrorStatus({ retry_kind, ...(http_status === undefined ? {} : { http_status }) }),
    ).toBe(expected);
  },
);

test.each([
  ["client_error", 200, 400],
  ["rate_limit", 302, 429],
  ["client_error", 422, 422],
] as const)(
  "a WASM %s result with status %d reaches the client as %d",
  (retry_kind, status, expected) => {
    const error = wasmProviderError({ retry_kind, status, error_message: "vendor said no" });
    expect(error).toMatchObject({ retry_kind, message: "vendor said no" });
    expect(providerErrorStatus(error!)).toBe(expected);
  },
);

test("a WASM result without a retry kind is not a provider error", () => {
  expect(wasmProviderError({ status: 500, error_message: "ignored" })).toBeNull();
});
