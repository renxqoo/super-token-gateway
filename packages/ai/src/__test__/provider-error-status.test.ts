import { expect, test } from "bun:test";
import { providerErrorStatus, wasmProviderError } from "../index.ts";

test.each([
  ["client_error", 400],
  ["rate_limit", 429],
  ["auth_error", 502],
  ["retryable", 502],
] as const)("provider preview maps error class %s to HTTP %i", (retryKind, expected) => {
  expect(providerErrorStatus(retryKind)).toBe(expected);
});

test("a WASM result only carries error fields when the adapter classifies it as a rejection", () => {
  const responseWithMessage = { status: 500, error_message: "vendor said no" };
  expect(wasmProviderError(responseWithMessage)).toBeNull();
  expect(wasmProviderError({ ...responseWithMessage, retry_kind: "rate_limit" })).toEqual({
    retry_kind: "rate_limit",
    message: "vendor said no",
  });
});
