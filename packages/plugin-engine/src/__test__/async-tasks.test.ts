import { expect, test } from "bun:test";
import { parseProviderJson, extractUpstreamTaskId, interpretAsyncTaskPoll } from "@gateway/ai";

test("video task ID extraction accepts configured nested fields and rejects prototype paths", () => {
  expect(
    extractUpstreamTaskId({ a: {} }, { query_path: "/v1/q", task_id_path: "__proto__.polluted" }),
  ).toBeNull();
  expect(
    extractUpstreamTaskId({ a: {} }, { query_path: "/v1/q", task_id_path: "a.constructor.name" }),
  ).toBeNull();
  expect(extractUpstreamTaskId({ task_id: "mm_999" }, null)).toBe("mm_999");
  expect(
    extractUpstreamTaskId(
      { data: { job: { id: 123456 } } },
      { query_path: "/v1/q", task_id_path: "data.job.id" },
    ),
  ).toBe("123456");
});

test("symptom: exponent notation changes the numeric ID used for provider task queries", () => {
  const byNumber = (number: string) =>
    extractUpstreamTaskId(
      parseProviderJson(`{"task_id":${number}}`) as Record<string, unknown>,
      null,
    );
  expect(byNumber("1e16")).toBe("10000000000000000");
  expect(byNumber("1.0000000000000001e16")).toBe("10000000000000001");
});

test("symptom: an exactly representable task ID at or above 1e21 is queried in exponent form", () => {
  const byNumber = (number: string) =>
    extractUpstreamTaskId(
      parseProviderJson(`{"task_id":${number}}`) as Record<string, unknown>,
      null,
    );
  expect(byNumber("1000000000000000000000")).toBe("1000000000000000000000");
  expect(byNumber("2e22")).toBe("20000000000000000000000");
  const failed = parseProviderJson('{"status":"failed","error_code":3e24}') as Record<
    string,
    unknown
  >;
  expect(
    interpretAsyncTaskPoll(failed, {
      query_path: "/video/status",
      refundable_system_error_codes: ["3000000000000000000000000"],
    }),
  ).toEqual({ status: "FAILED", evidence: "system_error", code: "3000000000000000000000000" });
});

test("symptom: configured exponent error codes stop matching their exact numeric task errors", () => {
  const numeric = parseProviderJson('{"status":"failed","error_code":3e24}') as Record<
    string,
    unknown
  >;
  const refund = { query_path: "/video/status", refundable_system_error_codes: ["3e+24"] };
  expect(interpretAsyncTaskPoll(numeric, refund)).toEqual({
    status: "FAILED",
    evidence: "system_error",
    code: "3000000000000000000000000",
  });
  expect(
    interpretAsyncTaskPoll(numeric, {
      ...refund,
      non_refundable_error_codes: ["3e+24"],
      refundable_system_error_codes: ["3000000000000000000000000"],
    }),
  ).toEqual({ status: "FAILED", evidence: "policy_or_client_error" });
  expect(
    interpretAsyncTaskPoll({ status: "failed", error_code: "3000000000000000000000000" }, refund),
  ).toEqual({ status: "FAILED", evidence: "unknown" });
  expect(
    interpretAsyncTaskPoll(numeric, { ...refund, refundable_system_error_codes: ["3E24"] }),
  ).toEqual({ status: "FAILED", evidence: "unknown" });
  const rounded = parseProviderJson(
    '{"status":"failed","error_code":2999999999999999999999999}',
  ) as Record<string, unknown>;
  expect(interpretAsyncTaskPoll(rounded, refund)).toEqual({
    status: "FAILED",
    evidence: "unknown",
  });
});

test("provider task polling interprets configured states and distinguishes billing evidence", () => {
  const config = {
    query_path: "/video/status",
    status_path: "data.phase",
    billed_indicator_path: "data.billed",
    succeeded_values: ["Ready"],
    failed_values: ["Rejected"],
    error_code_path: "data.code",
    non_refundable_error_codes: ["policy"],
    refundable_system_error_codes: ["upstream", "policy"],
  };
  expect(interpretAsyncTaskPoll({ data: { phase: " ready " } }, config)).toEqual({
    status: "SUCCEEDED",
  });
  expect(interpretAsyncTaskPoll({ data: { phase: "failed", code: "upstream" } }, config)).toEqual({
    status: "PROCESSING",
  });
  expect(
    interpretAsyncTaskPoll({ data: { phase: "Rejected", code: "upstream", billed: true } }, config),
  ).toEqual({
    status: "FAILED",
    evidence: "billed",
  });
  expect(interpretAsyncTaskPoll({ data: { phase: "Rejected", code: "policy" } }, config)).toEqual({
    status: "FAILED",
    evidence: "policy_or_client_error",
  });
  expect(
    interpretAsyncTaskPoll({ data: { phase: "Rejected", code: "upstream", billed: "no" } }, config),
  ).toEqual({
    status: "FAILED",
    evidence: "system_error",
    code: "upstream",
  });
});

test("refund evidence depends on the declared error field and retains billed precedence", () => {
  for (const code of [1000, "E_REFUND"]) {
    for (const declared of [false, true]) {
      for (const billed of [false, true]) {
        const body = { status: "failed", billed, base_resp: { status_code: code } };
        const config = {
          query_path: "/video/status",
          refundable_system_error_codes: [code],
          billed_indicator_path: "billed",
          ...(declared ? { error_code_path: "base_resp.status_code" } : {}),
        };
        const expected = billed
          ? { evidence: "billed" as const }
          : declared
            ? { evidence: "system_error" as const, code: String(code) }
            : { evidence: "unknown" as const };
        expect(interpretAsyncTaskPoll(body, config)).toEqual({ status: "FAILED", ...expected });
      }
    }
  }
});

test("symptom: a non-scalar upstream error code prevents the failed task from being handled", () => {
  const body = { status: "failed", error_code: { toString: null } };
  expect(interpretAsyncTaskPoll(body, { query_path: "/video/status" })).toEqual({
    status: "FAILED",
    evidence: "unknown",
  });
});

test("symptom: a rounded provider error code becomes refundable", () => {
  const payload = parseProviderJson(
    '{"status":"failed","error":{"code":9007199254740993}}',
  ) as Record<string, unknown>;
  expect(
    interpretAsyncTaskPoll(payload, {
      query_path: "/video/status",
      non_refundable_error_codes: ["9007199254740993"],
      refundable_system_error_codes: ["9007199254740992"],
    }),
  ).toEqual({ status: "FAILED", evidence: "policy_or_client_error" });
});

test("symptom: a dot-only task ID normalizes out of the configured path segment", () => {
  const config = { query_path: "/video/status/${task_id}" };
  expect(extractUpstreamTaskId({ task_id: ".." }, config)).toBeNull();
  expect(extractUpstreamTaskId({ task_id: "company/17" }, config)).toBe("company/17");
  expect(
    extractUpstreamTaskId({ task_id: ".." }, { query_path: "/video/status", query_param: "id" }),
  ).toBe("..");
});

test("symptom: a published fractional refund code stops matching its exact upstream value", () => {
  const config = { query_path: "/video/status", refundable_system_error_codes: [4.5] };
  expect(interpretAsyncTaskPoll({ status: "failed", error_code: 4.5 }, config)).toEqual({
    status: "FAILED",
    evidence: "system_error",
    code: "4.5",
  });
  const rounded = parseProviderJson(
    '{"status":"failed","error_code":4.50000000000000001}',
  ) as Record<string, unknown>;
  expect(interpretAsyncTaskPoll(rounded, config)).toEqual({
    status: "FAILED",
    evidence: "unknown",
  });
});

test("symptom: an unsafe numeric refund rule automatically refunds a response with the rounded code", () => {
  const payload = parseProviderJson('{"status":"failed","error_code":9007199254740992}') as Record<
    string,
    unknown
  >;
  expect(
    interpretAsyncTaskPoll(payload, {
      query_path: "/video/status",
      refundable_system_error_codes: [Number.MAX_SAFE_INTEGER + 1],
    }),
  ).toEqual({ status: "FAILED", evidence: "unknown" });
});

test.each([
  { indicator: "0.00", evidence: "system_error" },
  { indicator: "pending", evidence: "unknown" },
  { indicator: "unknown", evidence: "unknown" },
  { indicator: "1.25", evidence: "billed" },
] as const)(
  "property: a video billing indicator $indicator records $evidence evidence",
  ({ indicator, evidence }) => {
    const result = interpretAsyncTaskPoll(
      { status: "failed", error_code: 5001, charged: indicator },
      {
        query_path: "/video/status",
        billed_indicator_path: "charged",
        refundable_system_error_codes: [5001],
      },
    );
    expect(result).toMatchObject({ status: "FAILED", evidence });
  },
);
