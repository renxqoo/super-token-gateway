import { expect, test } from "bun:test";
import { requestPolicySchema } from "../public.ts";

test("invalid policy paths and reversed or empty ranges fail configuration validation", () => {
  for (const policy of [
    { blocked_parameters: ["tools..strict"] },
    { parameter_ranges: { temperature: { minimum: 2, maximum: 1 } } },
    { parameter_ranges: { temperature: {} } },
  ])
    expect(requestPolicySchema.safeParse(policy).success).toBe(false);
});

test("retired per-field metadata policy is rejected by the route API", () => {
  const policy = { conversion_mode: "compat", chat_message_metadata: { previousField: "string" } };
  expect(requestPolicySchema.safeParse(policy).success).toBe(false);
});
