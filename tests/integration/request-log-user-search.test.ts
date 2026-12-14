import { expect, test } from "bun:test";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test("Console searches personal and enterprise request logs by user before pagination", async () => {
  const harness = await createConsoleTestHarness({
    enableWorker: false,
    gatewayConfigOverrides: { maxBodyBytes: 4096 },
  });
  try {
    const admin = await harness.bootstrapAdmin();
    const personal = await harness.registerUser(
      "personal-log@example.test",
      "UserPassword123!",
      "Personal Caller",
    );
    const member = await harness.registerUser(
      "member-log@example.test",
      "UserPassword123!",
      "Bound Member",
    );
    const personalKey = await harness.clientApi<{ id: string; key: string }>(
      "POST",
      `/api/v1/billing-accounts/${personal.defaultBillingAccountId}/api-keys`,
      personal.accessToken,
      { name: "Personal request-log key" },
    );
    expect(personalKey.status).toBe(201);
    await harness.conDb`
      INSERT INTO public.api_key_records (id, billing_account_id, created_by, name, key_prefix, enabled, revoked_at)
      SELECT gen_random_uuid(), ${personal.defaultBillingAccountId}::uuid, ${personal.user.id}::uuid,
             'Historical Key ' || index, 'historical-' || index, false, now()
      FROM generate_series(1, 50) AS keys(index)`;
    const applicationId = crypto.randomUUID();
    const submitted = await harness.clientApi(
      "POST",
      "/api/v1/enterprise-applications",
      member.accessToken,
      {
        id: applicationId,
        name: "Request-log enterprise",
        billing_currency: "USD",
        purpose: "Check bound member attribution",
      },
    );
    expect(submitted.status).toBe(201);
    const enterprise = await harness.adminApi<{ billing_account_id: string; status: string }>(
      "POST",
      `/admin/v1/enterprise-applications/${applicationId}/decision`,
      admin.accessToken,
      { operation_id: crypto.randomUUID(), decision: "APPROVE", reason: "Approved test account" },
    );
    expect(enterprise).toMatchObject({ status: 200, data: { status: "OPEN" } });
    const enterpriseKey = await harness.clientApi<{ id: string; key: string }>(
      "POST",
      `/api/v1/billing-accounts/${enterprise.data.billing_account_id}/api-keys`,
      member.accessToken,
      { name: "Member request-log key" },
    );
    expect(enterpriseKey.status).toBe(201);

    const requestIds: string[] = [];
    for (const [key, expected] of [
      [
        personalKey.data,
        {
          id: personal.user.id,
          display_name: "Personal Caller",
          email: personal.user.email,
          source: "personal_key",
        },
      ],
      [
        enterpriseKey.data,
        {
          id: member.user.id,
          display_name: "Bound Member",
          email: member.user.email,
          source: "enterprise_member",
        },
      ],
    ] as const) {
      const response = await fetch(`${harness.gatewayPublicUrl}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key.key },
        body: JSON.stringify({
          system: "private-system",
          messages: [{ role: "user", content: "private-prompt" }],
          thinking: { type: "enabled", budget_tokens: 1024 },
          max_tokens: 2048,
        }),
      });
      expect(response.status).toBe(400);
      const requestId = response.headers.get("x-request-id");
      expect(requestId).toBeString();
      requestIds.push(requestId!);
      await waitFor(async () => {
        const result = await harness.adminApi<{ items: Record<string, unknown>[] }>(
          "GET",
          `/admin/v1/request-logs?request_id=${requestId}`,
          admin.accessToken,
        );
        expect(result.status).toBe(200);
        if (typeof result.data.items[0]?.status !== "number") return false;
        expect(result.data.items).toMatchObject([
          {
            request_id: requestId,
            api_key_id: key.id,
            request_user: expected,
            client_ip: "127.0.0.1",
            diagnostics: {
              client_parameters: {
                "thinking.type": "enabled",
                "thinking.budget_tokens": 1024,
                max_tokens: 2048,
              },
            },
          },
        ]);
        expect(JSON.stringify(result.data)).not.toContain("private-");
        return true;
      });
      if (key.id === personalKey.data.id) {
        const visible = await harness.clientApi<{ items: Record<string, unknown>[] }>(
          "GET",
          `/api/v1/billing-accounts/${personal.defaultBillingAccountId}/request-logs?request_id=${requestId}`,
          personal.accessToken,
        );
        expect(visible.status).toBe(200);
        expect(visible.data.items).toHaveLength(1);
        expect(visible.data.items[0]).not.toHaveProperty("client_ip");
        expect(JSON.stringify(visible.data)).not.toContain("client_parameters");
      }
      const billing = await harness.adminApi(
        "GET",
        `/admin/v1/finance/requests/${requestId}`,
        admin.accessToken,
      );
      expect(billing).toMatchObject({
        status: 200,
        data: {
          hold: null,
          charge: null,
          entries: [],
          diagnostics: {
            request: {
              request_id: requestId,
              status: 400,
              client_parameters: { max_tokens: 2048 },
            },
            attempts: [],
          },
        },
      });
    }

    const [firstPersonal, enterpriseRequest] = requestIds;
    const second = await fetch(`${harness.gatewayPublicUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": personalKey.data.key },
      body: "{}",
    });
    const secondPersonal = second.headers.get("x-request-id");
    expect(second.status).toBe(400);
    expect(secondPersonal).toBeString();
    await harness.gwDb`
      UPDATE public.inference_request_logs
      SET started_at = CASE WHEN request_id = ${secondPersonal}::uuid
        THEN '2026-12-12T00:00:00.123900Z'::timestamptz
        ELSE '2026-12-12T00:00:00.123100Z'::timestamptz END
      WHERE request_id IN (${firstPersonal}::uuid, ${secondPersonal}::uuid)`;
    const search = (query: URLSearchParams) =>
      harness.adminApi<{
        items: { request_id: string; request_user: { id: string } }[];
        next_cursor: Record<string, string> | null;
      }>("GET", `/admin/v1/request-logs?${query}`, admin.accessToken);
    const personalQuery = new URLSearchParams({ user_id: personal.user.id, limit: "1" });
    const first = await search(personalQuery);
    expect(first.status).toBe(200);
    expect(first.data.items).toMatchObject([
      { request_id: secondPersonal, request_user: { id: personal.user.id } },
    ]);
    expect(first.data.next_cursor).not.toBeNull();
    for (const [key, value] of Object.entries(first.data.next_cursor!))
      personalQuery.set(key, value);
    const next = await search(personalQuery);
    expect(next.status).toBe(200);
    expect(next.data.items).toMatchObject([
      { request_id: firstPersonal, request_user: { id: personal.user.id } },
    ]);
    expect(next.data.next_cursor).toBeNull();
    const enterprisePage = await search(
      new URLSearchParams({ user_id: member.user.id, limit: "1" }),
    );
    expect(enterprisePage.status).toBe(200);
    expect(enterprisePage.data.items).toMatchObject([
      { request_id: enterpriseRequest, request_user: { id: member.user.id } },
    ]);
    expect(enterprisePage.data.next_cursor).toBeNull();
    const empty = await search(new URLSearchParams({ user_id: crypto.randomUUID() }));
    expect(empty).toMatchObject({ status: 200, data: { items: [], next_cursor: null } });
    expect((await search(new URLSearchParams({ user_id: "invalid" }))).status).toBe(400);
  } finally {
    await harness.close();
  }
});
