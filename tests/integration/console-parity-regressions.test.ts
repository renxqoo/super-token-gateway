import { activateGatewayFixtureChannel } from "./helpers/channel-fixture.ts";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let adminAccess: string;

beforeAll(async () => {
  h = await createConsoleTestHarness({ enableWorker: false });
  adminAccess = (await h.bootstrapAdmin()).accessToken;
});

afterAll(async () => {
  await h?.close();
});

const playgroundRequest = {
  protocol: "chat",
  model: "missing-model",
  body: { messages: [{ role: "user", content: "Hello" }] },
};

async function requestLogIds(root: string, accessToken: string, limit: number, count: number) {
  const ids: string[] = [];
  const pages = Math.ceil(count / limit);
  const query = new URLSearchParams({ limit: String(limit) });
  for (let i = 0; i < pages; i++) {
    const result = await h.clientApi<{
      items: { request_id: string }[];
      next_cursor: { before_started_at: string; before_request_id: string } | null;
    }>("GET", `${root}/request-logs?${query}`, accessToken);
    expect(result.status).toBe(200);
    expect(result.data.items).toHaveLength(Math.min(limit, count - ids.length));
    ids.push(...result.data.items.map((item) => item.request_id));
    if (i + 1 < pages) {
      const cursor = result.data.next_cursor;
      expect(cursor?.before_request_id).toBe(ids.at(-1)!);
      query.set("before_request_id", cursor!.before_request_id);
      query.set("before_started_at", cursor!.before_started_at);
    } else {
      expect(result.data.next_cursor).toBeNull();
    }
  }
  return ids;
}

test("symptom: Playground grants a temporary Key to a finance-only member", async () => {
  const owner = await h.registerUser("playground-role-owner@example.test");
  const member = await h.registerUser("playground-role-member@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Playground roles",
    slug: "playground-roles",
  });
  const account = org.data.default_billing_account_id;
  await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'FINANCE')`;
  const route = `/api/v1/billing-accounts/${account}/playground/invoke`;
  const denied = await h.clientApi("POST", route, member.accessToken, playgroundRequest);
  expect(denied).toMatchObject({ status: 403, data: { error: { code: "forbidden" } } });

  const admitted = await h.clientApi("POST", route, owner.accessToken, playgroundRequest);
  expect(admitted).toMatchObject({ status: 404, data: { error: { code: "model_not_found" } } });
});

test.each([1, 2, 4])(
  "symptom: Playground bypasses a developer's active Key cap of %i",
  async (cap) => {
    const owner = await h.registerUser(`playground-cap-owner-${cap}@example.test`);
    const member = await h.registerUser(`playground-cap-member-${cap}@example.test`);
    const org = await h.seedLegacyOrganization(owner.accessToken, {
      name: "Playground active Key cap",
      slug: `playground-active-cap-${cap}`,
    });
    const account = org.data.default_billing_account_id;
    await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER')`;
    await h.conDb`UPDATE public.billing_accounts SET developer_max_active_keys = ${cap}
    WHERE id = ${account}`;
    const root = `/api/v1/billing-accounts/${account}`;
    const ordinary = [];
    for (let i = 0; i < cap; i++) {
      const created = await h.clientApi<{ id: string }>(
        "POST",
        `${root}/api-keys`,
        member.accessToken,
        { name: `Ordinary Key ${i}` },
      );
      expect(created.status).toBe(201);
      ordinary.push(created.data.id);
    }
    const attempted = await h.clientApi(
      "POST",
      `${root}/playground/invoke`,
      member.accessToken,
      playgroundRequest,
    );
    expect(attempted).toMatchObject({
      status: 403,
      data: { error: { code: "key_limit_exceeded" } },
    });
    const listed = await h.clientApi<{ items: { id: string }[] }>(
      "GET",
      `${root}/api-keys`,
      member.accessToken,
    );
    expect(listed.status).toBe(200);
    expect(listed.data.items.map((item) => item.id).sort()).toEqual(ordinary.sort());
  },
);

test.each([1, 2, 4])(
  "symptom: reactivating an expired developer key can exceed an active key limit of %i",
  async (cap) => {
    const owner = await h.registerUser(`key-expiry-cap-owner-${cap}@example.test`);
    const member = await h.registerUser(`key-expiry-cap-member-${cap}@example.test`);
    const org = await h.seedLegacyOrganization(owner.accessToken, {
      name: "Key expiration cap",
      slug: `key-expiration-cap-${cap}`,
    });
    const account = org.data.default_billing_account_id;
    await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER')`;
    await h.conDb`UPDATE public.billing_accounts SET developer_max_active_keys = ${cap} WHERE id = ${account}`;
    const root = `/api/v1/billing-accounts/${account}/api-keys`;
    const create = (name: string, expires_at?: string) =>
      h.clientApi<{ id: string }>("POST", root, member.accessToken, { name, expires_at });
    const expired = await create("Expired", "2020-01-01T00:00:00.000Z");
    expect(expired.status).toBe(201);
    const replacements = [];
    for (let i = 0; i < cap; i++) {
      const replacement = await create(`Replacement ${i}`);
      expect(replacement.status).toBe(201);
      replacements.push(replacement.data.id);
    }

    const reactivate = () =>
      h.clientApi("PATCH", `${root}/${expired.data.id}`, member.accessToken, { expires_at: null });
    expect(await reactivate()).toMatchObject({
      status: 403,
      data: { error: { code: "key_limit_exceeded" } },
    });
    expect(
      (await h.clientApi("DELETE", `${root}/${replacements.at(-1)!}`, member.accessToken)).status,
    ).toBe(200);
    expect((await reactivate()).status).toBe(200);
    expect(await create("Extra Key")).toMatchObject({
      status: 403,
      data: { error: { code: "key_limit_exceeded" } },
    });
  },
);

test("symptom: newer records from other tenants hide a tenant's own request logs", async () => {
  const owner = await h.registerUser("paged-logs-owner@example.test");
  const other = await h.registerUser("paged-logs-other@example.test");
  expect(
    (
      await h.clientApi(
        "POST",
        `/api/v1/billing-accounts/${owner.defaultBillingAccountId}/api-keys`,
        owner.accessToken,
        { name: "Account activation" },
      )
    ).status,
  ).toBe(201);
  const expected: string[] = [];
  for (const [day, count, visible] of [
    [1, 3, true],
    [2, 4, true],
    [3, 8, false],
    [2, 2, false],
  ] as const) {
    const ids = Array.from({ length: count }, () => crypto.randomUUID())
      .sort()
      .reverse();
    for (const id of ids) {
      await h.gwDb`INSERT INTO public.inference_request_logs
        (request_id, billing_account_id, started_at, duration_ms, operation, status, attempts)
        VALUES (${id}, ${visible ? owner.defaultBillingAccountId : other.defaultBillingAccountId},
          ${`2026-01-0${day}T00:00:00Z`}, 1, 'chat', 200, '[]'::jsonb)`;
    }
    if (visible) expected.unshift(...ids);
  }
  const root = `/api/v1/billing-accounts/${owner.defaultBillingAccountId}`;
  for (const limit of [1, 2, 4, 10]) {
    expect(await requestLogIds(root, owner.accessToken, limit, expected.length)).toEqual(expected);
  }
});

test.each([199, 200, 201, 401])(
  "symptom: a %i-row CSV export drops transactions past the first page or ignores kind",
  async (count) => {
    const owner = await h.registerUser(`csv-pagination-owner-${count}@example.test`);
    const account = owner.defaultBillingAccountId;
    const other = await h.registerUser(`csv-pagination-other-${count}@example.test`);
    const credit = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${account}/topups`,
      adminAccess,
      { currency: "USD", external_ref: "export-boundary-seed", amount_atoms: "1" },
    );
    expect(credit.status).toBe(200);
    expect(
      (
        await h.adminApi(
          "POST",
          `/admin/v1/finance/billing-accounts/${other.defaultBillingAccountId}/topups`,
          adminAccess,
          { currency: "USD", external_ref: "export-invisible", amount_atoms: "1" },
        )
      ).status,
    ).toBe(200);
    await h.gwDb`INSERT INTO public.funding_operations
    (id, side, entity_id, kind, external_ref, currency, amount_atoms, fingerprint, created_at)
    SELECT gen_random_uuid(), 'CUSTOMER', w.id,
      CASE WHEN i % 2 = 0 THEN 'CREDIT' ELSE 'ADJUST' END, 'export-fixture-' || i,
      'USD', 1, repeat('a', 64), '2026-01-01T00:00:00Z'
    FROM public.wallets w CROSS JOIN generate_series(1, ${count - 1}::integer) i
    WHERE w.billing_account_id = ${account}`;
    const route = `${h.clientUrl}/api/v1/billing-accounts/${account}/export?type=transactions`;
    const headers = { authorization: `Bearer ${owner.accessToken}` };
    const expected: [string, string][] = [["export-boundary-seed", "CREDIT"]];
    for (let i = 1; i < count; i++) {
      expected.push([`export-fixture-${i}`, i % 2 === 0 ? "CREDIT" : "ADJUST"]);
    }
    const csv = async (kind?: string) => {
      const response = await fetch(kind ? `${route}&kind=${kind}` : route, { headers });
      expect(response.status).toBe(200);
      const [header, ...rows] = (await response.text()).trim().split("\n");
      expect(header).toContain("id,kind,currency,amount_decimal,external_ref");
      return rows.map((row) => {
        const [id, actualKind, , , ref] = row.split(",");
        return { id, actualKind, ref };
      });
    };
    const all = await csv();
    expect(new Set(all.map((row) => row.id)).size).toBe(count);
    expect(all.map((row) => [row.ref, row.actualKind]).sort()).toEqual(expected.sort());
    for (const kind of ["CREDIT", "ADJUST"]) {
      expect(await csv(kind)).toEqual(all.filter((row) => row.actualKind === kind));
    }
  },
);

test("symptom: a developer can send Playground requests without a tracked key or spend policy", async () => {
  const owner = await h.registerUser("playground-spend-owner@example.test");
  const member = await h.registerUser("playground-spend-member@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Playground spend limit",
    slug: "playground-spend-limit",
  });
  const account = org.data.default_billing_account_id;
  await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER')`;
  await h.conDb`UPDATE public.billing_accounts
    SET developer_max_active_keys = 1, developer_key_spend_limit_atoms = '123'
    WHERE id = ${account}`;
  const root = `/api/v1/billing-accounts/${account}`;
  const invoke = () =>
    h.clientApi("POST", `${root}/playground/invoke`, member.accessToken, playgroundRequest);
  const [one, two] = await Promise.all([invoke(), invoke()]);
  expect(one.status).toBe(404);
  expect(two.status).toBe(404);
  const result = await h.clientApi<{ items: { id: string; spendLimitAtoms: string }[] }>(
    "GET",
    `${root}/api-keys`,
    member.accessToken,
  );
  expect(result.status).toBe(200);
  expect(result.data.items).toHaveLength(1);
  const [key] = result.data.items;
  expect(key?.spendLimitAtoms).toBe("123");
  const policy = await h.gatewayInternalApi("GET", `/internal/v1/api-keys/${key!.id}/spend`);
  expect(policy).toMatchObject({ status: 200, data: { spend_limit_atoms: "123" } });

  const disabled = await h.clientApi("PATCH", `${root}/api-keys/${key!.id}`, owner.accessToken, {
    enabled: false,
  });
  expect(disabled.status).toBe(200);
  expect(await invoke()).toMatchObject({ status: 403, data: { error: { code: "forbidden" } } });
});

test("symptom: Playground forwards the Gemini stream flag in the request body", async () => {
  const owner = await h.registerUser("playground-routes-owner@example.test");
  const root = `/api/v1/billing-accounts/${owner.defaultBillingAccountId}`;
  const captures: { url: string; body: unknown }[] = [];
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      captures.push({ url: url.pathname + url.search, body: await request.json() });
      return new Response("data: {}\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const formerOrigin = h.consoleConfig.gatewayPublicUrl;
  h.consoleConfig.gatewayPublicUrl = gateway.url.origin;
  try {
    const input = {
      protocol: "gemini",
      model: "routing-model",
      body: {
        stream: true,
        contents: [{ role: "user", parts: [{ text: "test" }] }],
        provider: { only: ["unapproved", "approved"], ignore: ["caller-ignored"], zdr: false },
      },
    };
    const invoked = await h.clientApi(
      "POST",
      `${root}/playground/invoke`,
      owner.accessToken,
      input,
    );
    expect(invoked.status).toBe(200);
    expect(captures).toEqual([
      {
        url: "/v1beta/models/routing-model:streamGenerateContent?alt=sse",
        body: {
          contents: [{ role: "user", parts: [{ text: "test" }] }],
          provider: { only: ["unapproved", "approved"], ignore: ["caller-ignored"], zdr: false },
        },
      },
    ]);
  } finally {
    h.consoleConfig.gatewayPublicUrl = formerOrigin;
    gateway.stop(true);
  }
});

test("symptom: a Playground default provider sort overrides an explicit routing suffix", async () => {
  const owner = await h.registerUser("playground-sort-owner@example.test");
  const accountId = owner.defaultBillingAccountId;
  const model = "playground-sort-fixture";
  const root = `/api/v1/billing-accounts/${accountId}`;
  async function catalog(method: string, path: string, body: Record<string, unknown>) {
    const result = await h.gatewayInternalApi(method, `/internal/v1${path}`, body);
    expect([200, 201]).toContain(result.status);
    return result.data;
  }

  const supplier = await catalog("PUT", "/upstream-accounts", { name: "Playground sort supplier" });
  await catalog("POST", `/upstream-accounts/${supplier.id}/recharges`, {
    currency: "USD",
    amount_atoms: "5000000",
    external_ref: "playground-sort-recharge",
  });
  const ceilings = { input_tokens: "100", output_tokens: "100" };
  const price = (amount: string) => ({
    rates: {
      input_tokens: { numerator: amount, denominator: "1" },
      output_tokens: { numerator: amount, denominator: "1" },
    },
    ceilings,
  });
  const cost = await catalog("POST", "/prices", {
    ...price("1"),
    currency: "USD",
    side: "SUPPLIER",
  });
  await catalog("PUT", "/models", { name: model, operations: ["chat"], max_output_tokens: 100 });
  const routeChannels = new Map<string, unknown>();
  for (const [name, priority, rate] of [
    ["preferred", 20, "20"],
    ["cheaper", 10, "2"],
  ] as const) {
    const channel = await catalog("PUT", "/channels", {
      name: `playground-sort-${name}`,
      adapter_version_id: builtinAdapterVersionId("openai"),
      account_id: supplier.id,
      base_url: h.mockUrl,
      api_key: "mock-only",
    });
    await activateGatewayFixtureChannel(h.gateway, String(channel.id), (body) =>
      h.gatewayInternalApi("PUT", "/internal/v1/channels", body),
    );
    const billing = await catalog("POST", "/prices", {
      ...price(rate),
      currency: "USD",
      side: "CUSTOMER",
    });
    await catalog("PUT", "/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: name,
      operation_allowlist: ["chat"],
      priority,
      billing_price_id: billing.id,
      cost_version_id: cost.id,
    });
    routeChannels.set(name, channel.id);
  }
  const funding = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${accountId}/topups`,
    adminAccess,
    {
      amount_atoms: "5000000",
      external_ref: "playground-sort-topup",
    },
  );
  expect(funding.status).toBe(200);
  expect(
    (
      await h.clientApi("PUT", `${root}/preferences`, owner.accessToken, {
        default_provider_sort: "price",
      })
    ).status,
  ).toBe(200);

  async function invoke(target: string) {
    const result = await h.clientApi("POST", `${root}/playground/invoke`, owner.accessToken, {
      model: target,
      body: { messages: [{ role: "user", content: "Ping" }] },
    });
    expect(result.status).toBe(200);
    const [charge] =
      await h.gwDb`SELECT channel_id FROM public.billing_charges WHERE request_id = ${result.headers.get("x-request-id")}`;
    return charge?.channel_id;
  }

  expect(await invoke(`${model}:nitro`)).toBe(routeChannels.get("preferred"));
  expect(await invoke(model)).toBe(routeChannels.get("cheaper"));
});

test.each([1, 3, 5])(
  "symptom: credit policy first-sync overwrites wallet version %i with a stale expected version",
  async (version) => {
    const owner = await h.registerUser(`credit-cas-owner-${version}@example.test`);
    const org = await h.seedLegacyOrganization(owner.accessToken, {
      name: "Existing credit policy",
      slug: `existing-credit-policy-${version}`,
    });
    const account = org.data.default_billing_account_id;
    const synced = await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
      id: account,
      external_ref: `console:org:${org.data.id}:billing-account:${account}`,
      name: "Existing credit policy",
      currency: "USD",
    });
    expect(synced.status).toBe(200);
    const route = `/internal/v1/wallets/${account}`;
    for (let current = 0; current < version; current++) {
      const write = await h.gatewayInternalApi("POST", route + "/credit-policy", {
        currency: "USD",
        expected_version: String(current),
        credit_limit_atoms: String(500 + current),
      });
      expect(write.status).toBe(200);
    }
    const write = (expected: number) =>
      h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${account}/credit-policy`,
        adminAccess,
        { currency: "USD", expected_version: String(expected), credit_limit_atoms: "900" },
      );
    const wallet = () => h.gatewayInternalApi("GET", route + "?currency=USD");
    for (let stale = 0; stale < version; stale++) {
      expect(await write(stale)).toMatchObject({
        status: 409,
        data: { error: { code: "credit_policy_version_conflict" } },
      });
      expect(await wallet()).toMatchObject({
        status: 200,
        data: { credit_policy_version: String(version), credit_limit_atoms: String(499 + version) },
      });
    }
    expect((await write(version)).status).toBe(200);
    expect(await wallet()).toMatchObject({
      status: 200,
      data: { credit_policy_version: String(version + 1), credit_limit_atoms: "900" },
    });
  },
);

test("symptom: enterprise members see no request logs when the Gateway uses member identity internally", async () => {
  const owner = await h.registerUser("member-logs-owner@example.test");
  const member = await h.registerUser("member-logs-developer@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Enterprise request scope",
    slug: "enterprise-request-scope",
  });
  const account = org.data.default_billing_account_id;
  const root = `/api/v1/billing-accounts/${account}`;
  expect(
    (await h.clientApi("POST", `${root}/api-keys`, owner.accessToken, { name: "Activate account" }))
      .status,
  ).toBe(201);
  const [ownerScope] = await h.conDb<{ scope_id: string }[]>`
    UPDATE public.org_members SET enterprise_synced = true
    WHERE org_id = ${org.data.id} AND user_id = ${owner.user.id}
    RETURNING scope_id`;
  const [memberScope] = await h.conDb<{ scope_id: string }[]>`
    INSERT INTO public.org_members (org_id, user_id, role, enterprise_synced)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER', true) RETURNING scope_id`;
  await h.conDb`UPDATE public.billing_accounts SET enterprise_managed = true WHERE id = ${account}`;
  const expectedForOwner: string[] = [];
  const expectedForMember: string[] = [];
  for (const [day, count] of [
    [1, 4],
    [2, 7],
  ] as const) {
    const ids = Array.from({ length: count }, () => crypto.randomUUID())
      .sort()
      .reverse();
    const memberIds: string[] = [];
    for (const [i, id] of ids.entries()) {
      const isMember = i % 2 === day % 2;
      await h.gwDb`INSERT INTO public.inference_request_logs
        (request_id, billing_account_id, enterprise_member_id, started_at, duration_ms, operation, status, attempts)
        VALUES (${id}, ${account}, ${isMember ? memberScope!.scope_id : ownerScope!.scope_id},
          ${`2026-01-0${day}T00:00:00Z`}, 1, 'chat', 200, '[]'::jsonb)`;
      if (isMember) memberIds.push(id);
    }
    expectedForOwner.unshift(...ids);
    expectedForMember.unshift(...memberIds);
  }
  for (const limit of [1, 2, 4, 10]) {
    expect(await requestLogIds(root, member.accessToken, limit, expectedForMember.length)).toEqual(
      expectedForMember,
    );
    expect(await requestLogIds(root, owner.accessToken, limit, expectedForOwner.length)).toEqual(
      expectedForOwner,
    );
  }
});

test("symptom: admin org list reports zero billing accounts and false enterprise_managed for orgs with billing accounts", async () => {
  const personalOwner = await h.registerUser("org-list-personal@example.test");
  const enterpriseOwner = await h.registerUser("org-list-enterprise@example.test");
  const personalOrg = await h.seedLegacyOrganization(personalOwner.accessToken, {
    name: "Org Count Personal",
    slug: "org-count-personal",
  });
  const enterpriseOrg = await h.seedLegacyOrganization(enterpriseOwner.accessToken, {
    name: "Org Count Enterprise",
    slug: "org-count-enterprise",
  });
  await h.conDb`
    UPDATE public.billing_accounts
    SET enterprise_managed = true
    WHERE id = ${enterpriseOrg.data.default_billing_account_id}
  `;

  const listed = await h.adminApi<{
    items: {
      id: string;
      member_count: number;
      billing_account_count: number;
      enterprise_managed: boolean;
    }[];
  }>("GET", "/admin/v1/orgs?limit=200", adminAccess);
  expect(listed.status).toBe(200);

  const personalRow = listed.data.items.find((item) => item.id === personalOrg.data.id);
  const enterpriseRow = listed.data.items.find((item) => item.id === enterpriseOrg.data.id);
  expect(personalRow).toMatchObject({
    member_count: 1,
    billing_account_count: 1,
    enterprise_managed: false,
  });
  expect(enterpriseRow).toMatchObject({
    member_count: 1,
    billing_account_count: 1,
    enterprise_managed: true,
  });

  const detail = await h.adminApi<{ billing_accounts: unknown[] }>(
    "GET",
    `/admin/v1/orgs/${enterpriseOrg.data.id}`,
    adminAccess,
  );
  expect(detail.status).toBe(200);
  expect(enterpriseRow?.billing_account_count).toBe(detail.data.billing_accounts.length);
});

test("enterprise finance sees the 402 admission budget while the member sees only their own rejection", async () => {
  const owner = await h.registerUser("budget-logs-owner@example.test");
  const member = await h.registerUser("budget-logs-member@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Budget records",
    slug: "budget-records",
  });
  const account = org.data.default_billing_account_id;
  const root = `/api/v1/billing-accounts/${account}`;
  expect(
    (await h.clientApi("POST", `${root}/api-keys`, owner.accessToken, { name: "Activate" })).status,
  ).toBe(201);
  const [memberScope] = await h.conDb<{ scope_id: string }[]>`
    INSERT INTO public.org_members (org_id,user_id,role,enterprise_synced)
    VALUES (${org.data.id},${member.user.id},'DEVELOPER',true) RETURNING scope_id`;
  await h.conDb`UPDATE public.org_members SET enterprise_synced=true WHERE org_id=${org.data.id} AND user_id=${owner.user.id}`;
  await h.conDb`UPDATE public.billing_accounts SET enterprise_managed=true WHERE id=${account}`;
  const id = crypto.randomUUID();
  const diagnostics = {
    outcome: "failed",
    client_http_status: 402,
    client_transport: "http",
    budget_rejection: {
      currency: "USD",
      requested_atoms: "240",
      minimum_atoms: "60",
      available_atoms: "50",
      requested_output_tokens: 20,
      minimum_output_tokens: 5,
      affordable_output_tokens: 4,
      supplier_cost_atoms: "91",
    },
  };
  await h.gwDb`INSERT INTO public.inference_request_logs
    (request_id,billing_account_id,enterprise_member_id,started_at,duration_ms,operation,status,error_code,attempts,diagnostics)
    VALUES (${id},${account},${memberScope!.scope_id},now(),1,'chat',402,'key_spend_limit_exceeded','[]'::jsonb,${diagnostics}::jsonb)`;
  async function item(token: string) {
    const result = await h.clientApi<{ items: Record<string, unknown>[] }>(
      "GET",
      `${root}/request-logs?request_id=${id}`,
      token,
    );
    expect(result.status).toBe(200);
    expect(result.data.items).toMatchObject([
      { request_id: id, status: 402, error_code: "key_spend_limit_exceeded" },
    ]);
    expect(result.data.items[0]).not.toHaveProperty("diagnostics");
    return result.data.items[0]!;
  }
  const approved = await item(owner.accessToken);
  expect(approved.budget_rejection).toMatchObject({ available_atoms: "50", minimum_atoms: "60" });
  expect(approved.budget_rejection).not.toHaveProperty("supplier_cost_atoms");
  expect(await item(member.accessToken)).not.toHaveProperty("budget_rejection");
});
