import { expect, test } from "bun:test";
import { adminAccess, apiKeyRaw, billingAccountId, h } from "./console-finance-fixture.ts";
import {
  accept,
  allocations,
  atoms,
  createEnterprise,
  grant,
  inference,
  inviteMember,
  issueKey,
  registerEnterpriseFixture,
} from "./console-enterprise-fixture.ts";

registerEnterpriseFixture({ reconcileIntervalMs: 0 });

test("symptom: marketplace publishes an upstream route before Gateway applies the edit", async () => {
  const listed = await h.adminApi<{
    items: { id: string; modelName: string; upstreamModel: string }[];
  }>("GET", "/admin/v1/routes", adminAccess);
  expect(listed.status).toBe(200);
  const route = listed.data.items.find(({ modelName }) => modelName === "audit-gpt");
  expect(route).toBeDefined();
  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${billingAccountId}/topups`,
        adminAccess,
        { external_ref: "marketplace-route-recovery", amount_atoms: atoms(100) },
      )
    ).status,
  ).toBe(200);
  const marketplace = async () => {
    const response = await h.clientApi<{ endpoints: { id: string; upstream_model: string }[] }>(
      "GET",
      "/api/v1/models/audit-gpt/endpoints",
    );
    expect(response.status).toBe(200);
    expect(response.data.endpoints).toHaveLength(1);
    expect(response.data.endpoints[0]?.id).toBe(route!.id);
    return response.data.endpoints[0]?.upstream_model;
  };
  const routed = async (stage: string) => {
    expect((await inference(apiKeyRaw, stage)).status).toBe(200);
    return h.getLastUpstreamChatModel();
  };
  const initial = route!.upstreamModel;
  const replacement = "audit-gpt-up-after-recovery";
  expect(await marketplace()).toBe(initial);
  expect(await routed("before-catalog-edit")).toBe(initial);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/routes") {
      started.resolve();
      await release.promise;
      return new Response("Gateway unavailable", { status: 503 });
    }
    return forward();
  });
  const update = h.adminApi("PATCH", `/admin/v1/routes/${route!.id}`, adminAccess, {
    upstream_model: replacement,
  });
  try {
    await started.promise;
    const pending = await marketplace();
    expect(await routed("pending-catalog-edit")).toBe(initial);
    release.resolve();
    expect((await update).status).toBe(503);
    const failed = await marketplace();
    expect(await routed("failed-catalog-edit")).toBe(initial);
    expect({ pending, failed }).toEqual({ pending: initial, failed: initial });
  } finally {
    release.resolve();
    await Promise.allSettled([update]);
    h.setGatewayInterceptor(null);
  }
  await h.consoleRuntime.sync.reconcilePending();
  expect(await marketplace()).toBe(replacement);
  expect(await routed("applied-catalog-edit")).toBe(replacement);
});

test("symptom: automatic playground credentials bypass the developer's active key limit", async () => {
  const enterprise = await createEnterprise("playground-cap-owner@test.invalid");
  const member = await inviteMember(enterprise, "playground-cap-member@test.invalid");
  const memberId = await accept(member);
  const account = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  expect(
    (
      await h.clientApi("PATCH", account, enterprise.owner.accessToken, {
        developer_max_active_keys: 1,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(memberId, 65),
      )
    ).status,
  ).toBe(201);
  const existingKey = await issueKey(enterprise.billing_account_id, member.user.accessToken);
  const invoke = (apiKey?: string) =>
    h.clientApi("POST", `${account}/playground/invoke`, member.user.accessToken, {
      model: "audit-gpt",
      body: { messages: [{ role: "user", content: "Playground" }], max_tokens: 100 },
      ...(apiKey ? { api_key: apiKey } : {}),
    });
  expect((await invoke(existingKey)).status).toBe(200);
  expect(await invoke()).toMatchObject({
    status: 403,
    data: { error: { code: "key_limit_exceeded" } },
  });
});

test("symptom: simultaneous playground invocations create untracked keys that cannot be revoked", async () => {
  const enterprise = await createEnterprise("playground-lease-owner@test.invalid");
  const member = await inviteMember(enterprise, "playground-lease-member@test.invalid");
  const memberId = await accept(member);
  const account = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  expect(
    (
      await h.clientApi("PATCH", account, enterprise.owner.accessToken, {
        developer_max_active_keys: 1,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(memberId, 90),
      )
    ).status,
  ).toBe(201);
  const invoke = () =>
    h.clientApi("POST", `${account}/playground/invoke`, member.user.accessToken, {
      model: "audit-gpt",
      body: { messages: [{ role: "user", content: "Playground" }], max_tokens: 100 },
    });
  const listKeys = () =>
    h.clientApi<{ items: { id: string; revokedAt: string | null; tags: string[] }[] }>(
      "GET",
      `${account}/api-keys`,
      member.user.accessToken,
    );
  expect((await Promise.all([invoke(), invoke()])).map(({ status }) => status)).toEqual([200, 200]);
  const issued = await listKeys();
  expect(issued.data.items).toHaveLength(1);
  expect(issued.data.items[0]).toMatchObject({ tags: ["playground"], revokedAt: null });
  const original = issued.data.items[0]!.id;
  expect(
    (await h.clientApi("DELETE", `${account}/api-keys/${original}`, member.user.accessToken))
      .status,
  ).toBe(200);
  expect((await invoke()).status).toBe(200);
  const after = await listKeys();
  const active = after.data.items.filter((item) => item.revokedAt === null);
  expect(active).toHaveLength(1);
  expect(active[0]!.id).not.toBe(original);
});

test("symptom: enterprise public credits expose balances beyond the key's member allocation", async () => {
  const enterprise = await createEnterprise("public-credits-owner@test.invalid");
  const member = await inviteMember(enterprise, "public-credits-member@test.invalid");
  const memberId = await accept(member);
  const assigned = await h.clientApi(
    "POST",
    allocations(enterprise),
    enterprise.owner.accessToken,
    grant(memberId, 35),
  );
  expect(assigned.status).toBe(201);
  const key = await issueKey(enterprise.billing_account_id, member.user.accessToken);
  const response = await fetch(`${h.gatewayPublicUrl}/v1/credits`, {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(response.status).toBe(200);
  const { data } = await response.json();
  expect(data).toMatchObject({
    currency: "USD",
    total_credits_atoms: atoms(35),
    reserved_atoms: "0",
    spent_atoms: "0",
  });
  expect(data).not.toHaveProperty("credit_limit_atoms");
  expect(data).not.toHaveProperty("debt_atoms");
});

test("symptom: enterprise administrative API keys can read another member's generation", async () => {
  const enterprise = await createEnterprise("public-generation-owner@test.invalid");
  const writer = await inviteMember(enterprise, "public-generation-writer@test.invalid");
  const writerId = await accept(writer);
  const reader = await inviteMember(enterprise, "public-generation-reader@test.invalid");
  const readerId = await accept(reader);
  expect(
    (
      await h.clientApi(
        "PATCH",
        `/api/v1/orgs/${enterprise.organization_id}/members/${readerId}`,
        enterprise.owner.accessToken,
        { role: "ADMIN" },
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(writerId, 45),
      )
    ).status,
  ).toBe(201);
  const writerKey = await issueKey(enterprise.billing_account_id, writer.user.accessToken);
  const readerKey = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys`,
    reader.user.accessToken,
    { name: "Member administration", role: "ADMIN" },
  );
  expect(readerKey.status).toBe(201);
  const generated = await inference(writerKey, "enterprise-generation-ownership");
  expect(generated.status).toBe(200);
  const requestId = generated.headers.get("x-request-id");
  expect(requestId).toBeTruthy();
  const lookup = (key: string) =>
    fetch(`${h.gatewayPublicUrl}/v1/generations/${requestId}`, {
      headers: { authorization: `Bearer ${key}` },
    });
  const own = await lookup(writerKey);
  const foreign = await lookup(readerKey.data.key);
  expect(own.status).toBe(200);
  expect(foreign.status).toBe(404);
});
