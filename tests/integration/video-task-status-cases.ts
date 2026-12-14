import { expect, test } from "bun:test";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { customerAccess, h, submitFundedVideo } from "./console-billing-fixture.ts";
import { getAsyncTaskFixture } from "./ledger-fixture.ts";

export function registerVideoTaskStatusCases() {
  const { rawJSON } = JSON as JSON & { rawJSON(source: string): unknown };
  test.each([
    { rawStatus: 429, vendorCode: "vendor_throttle", status: 429, code: "upstream_rate_limited" },
    {
      rawStatus: 503,
      vendorCode: "vendor_query_quota",
      status: 429,
      code: "upstream_rate_limited",
    },
    {
      rawStatus: 200,
      vendorCode: "vendor_query_quota",
      status: 429,
      code: "upstream_rate_limited",
    },
    { rawStatus: 200, vendorCode: "vendor_unknown", status: 502, code: "upstream_error" },
    {
      rawStatus: 200,
      vendorCode: "1002",
      status: 502,
      code: "upstream_error",
      body: {
        status: "Processing",
        base_resp: { status_code: 1002, status_msg: "private-provider-error" },
      },
    },
    { rawStatus: 401, vendorCode: "vendor_key_invalid", status: 502, code: "upstream_auth_error" },
    { rawStatus: 422, vendorCode: "vendor_invalid", status: 400, code: "upstream_client_error" },
    { rawStatus: 504, vendorCode: "vendor_deadline", status: 504, code: "upstream_timeout" },
    { rawStatus: 499, vendorCode: "vendor_disconnect", status: 502, code: "upstream_error" },
  ])(
    "property: video query HTTP $rawStatus and $vendorCode map to $status $code without changing the task or refund",
    async ({ rawStatus, vendorCode, status, code, body }) => {
      const slug = `video-query-${rawStatus}-${vendorCode.replaceAll("_", "-")}`;
      const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(slug, slug);
      const original = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      h.videoStates.set(upstreamId, {
        httpStatus: rawStatus,
        body: body ?? { error: { code: vendorCode, message: "private-provider-error" } },
      });
      try {
        const response = await fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
        expect(response.status).toBe(status);
        const wire = await response.text();
        expect(JSON.parse(wire)).toMatchObject({ error: { code } });
        expect(wire).not.toContain("private-provider-error");
        expect(await getAsyncTaskFixture(h.gwDb, taskId)).toEqual(original);
        const wallet = await h.clientApi(
          "GET",
          `/api/v1/billing-accounts/${accountId}/wallet`,
          customerAccess,
        );
        expect(wallet.data.available_atoms).toBe("5000");
        const requestId = response.headers.get("x-request-id");
        await waitFor(async () => {
          const detail = await h.gatewayInternalApi("GET", `/internal/v1/requests/${requestId}`);
          if (detail.status === 404) return false;
          expect(detail.status).toBe(200);
          expect(detail.data).toMatchObject({
            hold: null,
            charge: null,
            entries: [],
            diagnostics: {
              request: {
                request_id: requestId,
                status,
                client_http_status: status,
                terminal_error_code: code,
                video_task: {
                  action: "poll",
                  task_id: taskId,
                  submission_request_id: original.request_id,
                  status: original.status,
                  poll: {
                    upstream_status: rawStatus,
                    provider_plugin_id: original.provider_plugin_id,
                    provider_error: { code: vendorCode },
                  },
                },
              },
              attempts: [],
            },
          });
          expect(JSON.stringify(detail.data)).not.toContain("private-provider-error");
          return true;
        });
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test.each([
    {
      name: "error envelope",
      queryError: { error: { code: "vendor_query_quota" } },
      status: 429,
      code: "upstream_rate_limited",
    },
    {
      name: "later rule",
      queryError: { query_code: 1002 },
      status: 429,
      code: "upstream_rate_limited",
    },
    {
      name: "independent business code",
      queryError: { base_resp: { status_code: 1002 } },
      status: 502,
      code: "upstream_error",
    },
    {
      name: "nonzero status rounded to zero",
      queryError: { base_resp: { status_code: rawJSON("1e-325") } },
      status: 502,
      code: "upstream_error",
    },
  ])(
    "symptom: an HTTP 200 query error with conflicting failure fields incorrectly refunds a video task ($name)",
    async ({ name, queryError, status, code }) => {
      const slug = `video-query-conflict-${name.replaceAll(" ", "-")}`;
      const { accountId, headers, taskId, upstreamId } = await submitFundedVideo(slug, slug);
      const original = (await getAsyncTaskFixture(h.gwDb, taskId))!;
      h.videoStates.set(upstreamId, {
        body: { status: "Fail", error_code: 5001, ...queryError },
      });
      const poll = () => fetch(`${h.gatewayPublicUrl}/v1/videos/${taskId}`, { headers });
      try {
        const rejected = await poll();
        expect(rejected.status).toBe(status);
        expect(await rejected.json()).toMatchObject({ error: { code } });
        expect(await getAsyncTaskFixture(h.gwDb, taskId)).toEqual(original);
        const wallet = () =>
          h.clientApi("GET", `/api/v1/billing-accounts/${accountId}/wallet`, customerAccess);
        expect((await wallet()).data.available_atoms).toBe("5000");
        h.videoStates.set(upstreamId, { body: { status: "Fail", error_code: 5001 } });
        const confirmed = await poll();
        expect(confirmed.status).toBe(200);
        expect(await confirmed.json()).toMatchObject({
          status: "FAILED",
          refund_eligibility: "AUTO_REFUNDED",
        });
        expect((await wallet()).data.available_atoms).toBe("10000");
      } finally {
        h.videoStates.delete(upstreamId);
      }
    },
  );

  test("symptom: a repeated video cancel rewrites completion metadata and has no request diagnostics", async () => {
    const slug = "video-cancel-replay-audit";
    const { headers, taskId, upstreamId } = await submitFundedVideo(slug, slug);
    const task = (await getAsyncTaskFixture(h.gwDb, taskId))!;
    const url = `${h.gatewayPublicUrl}/v1/videos/${taskId}/cancel`;
    const generation = () =>
      fetch(`${h.gatewayPublicUrl}/v1/generation?id=${task.request_id}`, { headers });
    await waitFor(
      async () =>
        (await generation().then((res) => res.json())).data?.provider_name === "bill-video",
    );
    const originalGeneration = await generation().then((res) => res.json());
    let polls = 0;
    h.videoStates.set(upstreamId, {
      body: {},
      respond: () => {
        polls++;
        return Response.json({ status: "Fail", error_code: 5001 });
      },
    });
    try {
      const first = await fetch(url, { method: "POST", headers });
      expect(first.status).toBe(200);
      const cancelled = await first.json();
      expect(cancelled).toMatchObject({
        status: "CANCELLED",
        user_cancelled: true,
        refund_eligibility: "DENIED_USER_CANCELLED",
      });
      const second = await fetch(url, { method: "POST", headers });
      expect(second.status).toBe(200);
      expect(await second.json()).toEqual(cancelled);
      expect(polls).toBe(0);
      const requestId = first.headers.get("x-request-id");
      await waitFor(async () => {
        const detail = await h.gatewayInternalApi("GET", `/internal/v1/requests/${requestId}`);
        if (detail.status === 404) return false;
        expect(detail.data).toMatchObject({
          hold: null,
          charge: null,
          diagnostics: {
            request: {
              status: 200,
              video_task: {
                action: "cancel",
                task_id: taskId,
                submission_request_id: task.request_id,
                status: "CANCELLED",
              },
            },
            attempts: [],
          },
        });
        return true;
      });
      expect(await generation().then((res) => res.json())).toEqual(originalGeneration);
    } finally {
      h.videoStates.delete(upstreamId);
    }
  });
}
