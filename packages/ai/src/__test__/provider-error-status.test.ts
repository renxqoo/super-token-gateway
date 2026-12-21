import { expect, test } from "bun:test";
import { providerErrorStatus } from "../provider/declarative.ts";

test.each([
  ["client_error", 400],
  ["rate_limit", 429],
  ["auth_error", 502],
  ["retryable", 502],
] as const)("provider preview maps error class %s to HTTP %i", (retryKind, expected) => {
  expect(providerErrorStatus(retryKind)).toBe(expected);
});
