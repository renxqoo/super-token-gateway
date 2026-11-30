import { expect, test } from "bun:test";
import { adminAccess, h, registerBillingFixture } from "./console-billing-fixture.ts";

registerBillingFixture();

test("a video task consumes only allocated enterprise cash and duplicate failure polls refund it once", async () => {
  const owner = await h.registerUser("enterprise-video@test.invalid");
  const opened = await h.adminApi<{ billing_account_id: string; organization_id: string }>(
    "POST",
    "/admin/v1/enterprise-openings",
    adminAccess,
    {
      id: crypto.randomUUID(),
      owner_user_id: owner.user.id,
      name: "Video enterprise",
      purpose: "Test video quota",
    },
  );
  expect(opened.status).toBe(201);
  const id = opened.data.billing_account_id;
  const account = "/api/v1/billing-accounts/" + id;
  const funded = await h.adminApi(
    "POST",
    "/admin/v1/finance/billing-accounts/" + id + "/topups",
    adminAccess,
    {
      amount_atoms: "10000",
      external_ref: crypto.randomUUID(),
    },
  );
  expect(funded.status).toBe(200);
  const members = await h.clientApi<{ items: { member_id: string }[] }>(
    "GET",
    "/api/v1/orgs/" + opened.data.organization_id + "/members",
    owner.accessToken,
  );
  const key = await h.clientApi<{ key: string }>("POST", account + "/api-keys", owner.accessToken, {
    name: "Video",
    operations: ["videos"],
  });
  expect(key.status).toBe(201);
  const headers = { authorization: "Bearer " + key.data.key, "content-type": "application/json" };
  const submit = () =>
    fetch(h.gatewayPublicUrl + "/v1/videos", {
      method: "POST",
      headers,
      body: JSON.stringify({ model: "bill-video", prompt: "sea" }),
    });
  const wallet = () => h.clientApi("GET", account + "/wallet", owner.accessToken);
  const stateCount = h.videoStates.size;
  const denied = await submit();
  expect(denied.status).toBe(402);
  expect(await denied.json()).toMatchObject({ error: { code: "member_allocation_insufficient" } });
  expect(h.videoStates.size).toBe(stateCount);
  const grant = await h.clientApi("POST", account + "/member-allocations", owner.accessToken, {
    operation_id: crypto.randomUUID(),
    member_id: members.data.items[0]!.member_id,
    expires_at: null,
    amount_atoms: "5000",
    reason: "Video allowance",
  });
  expect(grant.status).toBe(201);
  const response = await submit();
  expect(response.status).toBe(200);
  const { task_id: upstreamId, gateway_task_id: taskId } = (await response.json()) as {
    task_id: string;
    gateway_task_id: string;
  };
  expect(h.videoStates.size).toBe(stateCount + 1);
  expect((await wallet()).data).toMatchObject({
    available_atoms: "5000",
    member_available_atoms: "0",
    spent_atoms: "5000",
  });
  h.videoStates.set(upstreamId, { body: { status: "Fail", error_code: 5001 } });
  try {
    const receipts: string[] = [];
    for (let count = 0; count < 2; count++) {
      const polled = await fetch(h.gatewayPublicUrl + "/v1/videos/" + taskId, { headers });
      expect(polled.status).toBe(200);
      const payload = (await polled.json()) as { refund_id: string };
      expect(payload).toMatchObject({ status: "FAILED", refund_eligibility: "AUTO_REFUNDED" });
      receipts.push(payload.refund_id);
    }
    expect(receipts[0]).toBeTruthy();
    expect(receipts[1]).toBe(receipts[0]!);
    expect((await wallet()).data).toMatchObject({
      available_atoms: "5000",
      member_available_atoms: "5000",
      spent_atoms: "0",
    });
    expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
  } finally {
    h.videoStates.delete(upstreamId);
  }
});
