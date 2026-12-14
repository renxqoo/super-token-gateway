import { expect, test } from "bun:test";
import { PLAYGROUND_PROXY_HEADER } from "@gateway/contracts";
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

test("property: marketplace and inference follow only applied upstream models through edits and reversals", async () => {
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
        { external_ref: "marketplace-route-recovery", amount_atoms: atoms(200) },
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
    const response = await inference(apiKeyRaw, stage);
    expect(response.status).toBe(200);
    await response.json();
    return h.getLastUpstreamChatModel();
  };
  const original = route!.upstreamModel;
  const changed = "audit-gpt-up-after-recovery";
  expect(original).not.toBe(changed);
  for (const [initial, replacement] of [
    [original, changed],
    [changed, original],
  ] as const) {
    expect(await marketplace()).toBe(initial);
    expect(await routed(`before-catalog-edit-${replacement}`)).toBe(initial);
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
      expect(await routed(`pending-catalog-edit-${replacement}`)).toBe(initial);
      release.resolve();
      expect((await update).status).toBe(503);
      const failed = await marketplace();
      expect(await routed(`failed-catalog-edit-${replacement}`)).toBe(initial);
      expect({ pending, failed }).toEqual({ pending: initial, failed: initial });
    } finally {
      release.resolve();
      await Promise.allSettled([update]);
      h.setGatewayInterceptor(null);
    }
    await h.consoleRuntime.sync.reconcilePending();
    expect(await marketplace()).toBe(replacement);
    expect(await routed(`applied-catalog-edit-${replacement}`)).toBe(replacement);
  }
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

test("symptom: Playground rejects a named channel that satisfies the account provider allowlist", async () => {
  const enterprise = await createEnterprise("playground-provider-owner@test.invalid");
  const member = await inviteMember(enterprise, "playground-provider-member@test.invalid");
  const memberId = await accept(member);
  const account = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(memberId, 95),
      )
    ).status,
  ).toBe(201);
  expect(
    (
      await h.clientApi("PUT", `${account}/preferences`, enterprise.owner.accessToken, {
        allowed_providers: ["openai"],
      })
    ).status,
  ).toBe(200);

  for (const only of [
    undefined,
    ["openai"],
    ["audit-openai-ch"],
    ["AUDIT-OPENAI-CH"],
    ["missing"],
  ]) {
    const result = await h.clientApi(
      "POST",
      `${account}/playground/invoke`,
      member.user.accessToken,
      {
        model: "audit-gpt",
        body: {
          messages: [{ role: "user", content: "Playground" }],
          max_tokens: 50,
          ...(only ? { provider: { only } } : {}),
        },
      },
    );
    if (only?.[0] === "missing") {
      expect(result).toMatchObject({ status: 503, data: { error: { code: "no_route" } } });
    } else {
      expect(result.status, JSON.stringify(result.data)).toBe(200);
      expect(result.headers.get("x-request-id")).toBeTruthy();
    }
  }
});

test("symptom: Playground evaluates a CIDR-bound key against the forwarding server's address", async () => {
  const enterprise = await createEnterprise("playground-network-owner@test.invalid");
  const member = await inviteMember(enterprise, "playground-network-member@test.invalid");
  const memberId = await accept(member);
  const account = `/api/v1/billing-accounts/${enterprise.billing_account_id}`;
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(memberId, 95),
      )
    ).status,
  ).toBe(201);
  for (const cidr of ["127.0.0.1/32", "127.0.0.0/8"]) {
    const issued = await h.clientApi<{ key: string }>(
      "POST",
      `${account}/api-keys`,
      member.user.accessToken,
      {
        name: "CIDR-bound key",
        allowed_cidrs: [cidr],
      },
    );
    expect(issued.status).toBe(201);
    const key = issued.data.key;
    const direct = await inference(key, `direct-${cidr}`);
    expect(direct.status).toBe(200);
    await direct.text();
    const body = {
      api_key: key,
      model: "audit-gpt",
      body: { messages: [{ role: "user", content: "Network binding" }], max_tokens: 100 },
    };
    for (const result of [
      await h.clientApi("POST", `${account}/playground/invoke`, member.user.accessToken, body),
      await h.adminApi("POST", "/admin/v1/playground/completions", adminAccess, body),
    ]) {
      expect(result).toMatchObject({ status: 403, data: { error: { code: "ip_not_allowed" } } });
    }
  }
});

test("symptom: the client Playground forwards a key outside the selected billing account", async () => {
  const enterprise = await createEnterprise("playground-scope-owner@test.invalid");
  expect(
    (
      await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${billingAccountId}/topups`,
        adminAccess,
        {
          external_ref: "playground-wrong-account-control",
          amount_atoms: atoms(100),
        },
      )
    ).status,
  ).toBe(200);
  const direct = await inference(apiKeyRaw, "playground-wrong-account-control");
  expect(direct.status).toBe(200);
  await direct.text();
  const path = `/api/v1/billing-accounts/${enterprise.billing_account_id}/playground/invoke`;
  const body = {
    api_key: apiKeyRaw,
    model: "audit-gpt",
    body: { messages: [{ role: "user", content: "Selected account" }], max_tokens: 100 },
  };
  const result = await h.clientApi("POST", path, enterprise.owner.accessToken, body);
  expect(result).toMatchObject({
    status: 403,
    data: { error: { code: "billing_account_not_allowed" } },
  });
});

test("symptom: Playground uses an outdated routing revision or drops a configured fallback for an unavailable model", async () => {
  const enterprise = await createEnterprise("playground-routing-revision@test.invalid");
  const member = await inviteMember(enterprise, "playground-routing-member@test.invalid");
  const memberId = await accept(member);
  const accountId = enterprise.billing_account_id;
  const account = `/api/v1/billing-accounts/${accountId}`;
  expect(
    (
      await h.clientApi(
        "POST",
        allocations(enterprise),
        enterprise.owner.accessToken,
        grant(memberId, 95),
      )
    ).status,
  ).toBe(201);
  const key = await issueKey(accountId, member.user.accessToken);
  expect(
    (
      await h.clientApi("PUT", `${account}/preferences`, enterprise.owner.accessToken, {
        fallback_models: ["audit-gpt"],
      })
    ).status,
  ).toBe(200);
  const [accountRow] =
    await h.gwDb`SELECT id, source_revision FROM public.billing_accounts WHERE id = ${accountId}`;
  const body = {
    model: "unavailable-model",
    messages: [{ role: "user", content: "Use account fallback" }],
    max_tokens: 50,
  };
  const direct = (revision: number) =>
    fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        [PLAYGROUND_PROXY_HEADER]: `${accountRow!.id}/${revision}`,
      },
      body: JSON.stringify(body),
    });
  for (const offset of [1, 2]) {
    const response = await direct(Number(accountRow!.source_revision) + offset);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "config_unavailable" } });
  }
  const invoked = await h.clientApi(
    "POST",
    `${account}/playground/invoke`,
    member.user.accessToken,
    {
      api_key: key,
      model: body.model,
      body,
    },
  );
  expect(invoked.status, JSON.stringify(invoked.data)).toBe(200);
  expect(invoked.headers.get("x-gateway-routed-model")).toBe("audit-gpt");
});

test("symptom: enterprise public credits expose balances beyond the key's member allocation", async () => {
  const enterprise = await createEnterprise("public-credits-owner@test.invalid");
  const members = [];
  for (const [allocated, spent] of [
    [0, 0],
    [35, 0],
    [45, 20],
  ] as const) {
    const member = await inviteMember(
      enterprise,
      `public-credits-member-${allocated}@test.invalid`,
    );
    const memberId = await accept(member);
    if (allocated > 0) {
      expect(
        (
          await h.clientApi(
            "POST",
            allocations(enterprise),
            enterprise.owner.accessToken,
            grant(memberId, allocated),
          )
        ).status,
      ).toBe(201);
    }
    const key = await issueKey(enterprise.billing_account_id, member.user.accessToken);
    if (spent > 0) {
      const response = await inference(key, `credits-spend-${allocated}`);
      expect(response.status).toBe(200);
      await response.json();
    }
    members.push({ key, allocated, spent });
  }
  for (const { key, allocated, spent } of members) {
    const response = await fetch(`${h.gatewayPublicUrl}/v1/credits`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toMatchObject({
      currency: "USD",
      total_credits_atoms: atoms(allocated - spent),
      reserved_atoms: "0",
      spent_atoms: atoms(spent),
    });
    expect(data).not.toHaveProperty("credit_limit_atoms");
    expect(data).not.toHaveProperty("debt_atoms");
  }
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
  for (const id of [writerId, readerId]) {
    expect(
      (
        await h.clientApi(
          "POST",
          allocations(enterprise),
          enterprise.owner.accessToken,
          grant(id, 45),
        )
      ).status,
    ).toBe(201);
  }
  const writerKey = await issueKey(enterprise.billing_account_id, writer.user.accessToken);
  const readerKey = await h.clientApi<{ key: string }>(
    "POST",
    `/api/v1/billing-accounts/${enterprise.billing_account_id}/api-keys`,
    reader.user.accessToken,
    { name: "Member administration", role: "ADMIN" },
  );
  expect(readerKey.status).toBe(201);
  const keys = [writerKey, readerKey.data.key];
  for (const [index, ownKey] of keys.entries()) {
    const generated = await inference(ownKey, `enterprise-generation-ownership-${index}`);
    expect(generated.status).toBe(200);
    await generated.json();
    const requestId = generated.headers.get("x-request-id");
    expect(requestId).toBeTruthy();
    for (const id of [requestId, `gen_${requestId}`]) {
      const lookup = (key: string) =>
        fetch(`${h.gatewayPublicUrl}/v1/generations/${id}`, {
          headers: { authorization: `Bearer ${key}` },
        });
      const own = await lookup(ownKey);
      expect(own.status).toBe(200);
      expect(await own.json()).toMatchObject({ data: { id: requestId } });
      expect((await lookup(keys[1 - index]!)).status).toBe(404);
    }
  }
});
