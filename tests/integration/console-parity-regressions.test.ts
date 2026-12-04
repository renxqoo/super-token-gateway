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

test("symptom: Playground bypasses a developer's active Key cap", async () => {
  const owner = await h.registerUser("playground-cap-owner@example.test");
  const member = await h.registerUser("playground-cap-member@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Playground active Key cap",
    slug: "playground-active-cap",
  });
  const account = org.data.default_billing_account_id;
  await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER')`;
  await h.conDb`UPDATE public.billing_accounts SET developer_max_active_keys = 1
    WHERE id = ${account}`;
  const root = `/api/v1/billing-accounts/${account}`;
  expect(
    (await h.clientApi("POST", `${root}/api-keys`, member.accessToken, { name: "Ordinary Key" }))
      .status,
  ).toBe(201);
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
});

test("symptom: reactivating an expired developer key can exceed the active key limit", async () => {
  const owner = await h.registerUser("key-expiry-cap-owner@example.test");
  const member = await h.registerUser("key-expiry-cap-member@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Key expiration cap",
    slug: "key-expiration-cap",
  });
  const account = org.data.default_billing_account_id;
  await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${member.user.id}, 'DEVELOPER')`;
  await h.conDb`UPDATE public.billing_accounts SET developer_max_active_keys = 1 WHERE id = ${account}`;
  const root = `/api/v1/billing-accounts/${account}/api-keys`;
  const create = (name: string, expires_at?: string) =>
    h.clientApi<{ id: string }>("POST", root, member.accessToken, { name, expires_at });
  const expired = await create("Expired", "2020-01-01T00:00:00.000Z");
  expect(expired.status).toBe(201);
  const replacement = await create("Replacement");
  expect(replacement.status).toBe(201);

  const reactivate = () =>
    h.clientApi("PATCH", `${root}/${expired.data.id}`, member.accessToken, { expires_at: null });
  expect(await reactivate()).toMatchObject({
    status: 403,
    data: { error: { code: "key_limit_exceeded" } },
  });
  expect(
    (await h.clientApi("DELETE", `${root}/${replacement.data.id}`, member.accessToken)).status,
  ).toBe(200);
  expect((await reactivate()).status).toBe(200);
});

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
  const [older, newer, foreign] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await h.gwDb`INSERT INTO public.inference_request_logs
    (request_id, billing_account_id, started_at, duration_ms, operation, status, attempts)
    VALUES
      (${older}, ${owner.defaultBillingAccountId}, '2026-01-01T00:00:00Z', 1, 'chat', 200, '[]'::jsonb),
      (${newer}, ${owner.defaultBillingAccountId}, '2026-01-02T00:00:00Z', 1, 'chat', 200, '[]'::jsonb),
      (${foreign}, ${other.defaultBillingAccountId}, '2026-01-03T00:00:00Z', 1, 'chat', 200, '[]'::jsonb)`;
  const root = `/api/v1/billing-accounts/${owner.defaultBillingAccountId}/request-logs`;
  const page = await h.clientApi<{
    items: { request_id: string }[];
    next_cursor: { before_started_at: string; before_request_id: string };
  }>("GET", `${root}?limit=1`, owner.accessToken);
  expect(page.status).toBe(200);
  expect(page.data.items.map((item) => item.request_id)).toEqual([newer]);
  expect(page.data.next_cursor.before_request_id).toBe(newer);
  const cursor = new URLSearchParams(page.data.next_cursor);
  const next = await h.clientApi<{
    items: { request_id: string }[];
    next_cursor: null;
  }>("GET", `${root}?limit=1&${cursor}`, owner.accessToken);
  expect(next.status).toBe(200);
  expect(next.data.items.map((item) => item.request_id)).toEqual([older]);
  expect(next.data.next_cursor).toBeNull();
});

test("symptom: CSV export drops transactions beyond the first 200 and ignores the requested kind", async () => {
  const owner = await h.registerUser("csv-pagination-owner@example.test");
  const account = owner.defaultBillingAccountId;
  const credit = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${account}/topups`,
    adminAccess,
    { currency: "USD", external_ref: "export-boundary-seed", amount_atoms: "1" },
  );
  expect(credit.status).toBe(200);
  await h.gwDb`INSERT INTO public.funding_operations
    (id, side, entity_id, kind, external_ref, currency, amount_atoms, fingerprint)
    SELECT gen_random_uuid(), 'CUSTOMER', w.id,
      CASE WHEN i <= 200 THEN 'CREDIT' ELSE 'ADJUST' END, 'export-fixture-' || i,
      'USD', 1, repeat('a', 64)
    FROM public.wallets w CROSS JOIN generate_series(1, 201) i
    WHERE w.billing_account_id = ${account}`;
  const route = `${h.clientUrl}/api/v1/billing-accounts/${account}/export?type=transactions`;
  const headers = { authorization: `Bearer ${owner.accessToken}` };
  const response = await fetch(route, { headers });
  expect(response.status).toBe(200);
  const rows = (await response.text()).trim().split("\n");
  expect(rows).toHaveLength(203);
  expect(new Set(rows.slice(1).map((row) => row.split(",")[4])).size).toBe(202);
  const filtered = await fetch(`${route}&kind=ADJUST`, { headers });
  expect(filtered.status).toBe(200);
  const matching = (await filtered.text()).trim().split("\n");
  expect(matching).toHaveLength(2);
  expect(matching[1]).toContain(",ADJUST,USD,");
  expect(matching[1]).toContain(",export-fixture-201,");
});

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

test("symptom: Playground ignores account routing restrictions and sends Gemini stream flag upstream", async () => {
  const owner = await h.registerUser("playground-routes-owner@example.test");
  const root = `/api/v1/billing-accounts/${owner.defaultBillingAccountId}`;
  const saved = await h.clientApi("PUT", `${root}/preferences`, owner.accessToken, {
    default_provider_sort: "throughput",
    allowed_providers: ["approved"],
    ignored_providers: ["restricted"],
    fallback_models: ["backup-model"],
    zdr_only: true,
  });
  expect(saved.status).toBe(200);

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
          models: ["backup-model"],
          provider: {
            only: ["approved"],
            ignore: ["caller-ignored", "restricted"],
            zdr: true,
            default_sort: "throughput",
          },
        },
      },
    ]);
    const incompatible = await h.clientApi("POST", `${root}/playground/invoke`, owner.accessToken, {
      ...input,
      body: { ...input.body, provider: { only: ["unapproved"] } },
    });
    expect(incompatible).toMatchObject({ status: 403, data: { error: { code: "forbidden" } } });
    expect(captures).toHaveLength(1);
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
      kind: "openai",
      account_id: supplier.id,
      base_url: h.mockUrl,
      api_key: "mock-only",
    });
    const billing = await catalog("POST", "/prices", {
      ...price(rate),
      currency: "USD",
      side: "CUSTOMER",
    });
    await catalog("PUT", "/routes", {
      model_name: model,
      channel_id: channel.id,
      upstream_model: name,
      operations: ["chat"],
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

test("symptom: credit policy first-sync lifts a stale expected version and overwrites an existing wallet policy", async () => {
  const owner = await h.registerUser("credit-cas-owner@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Existing credit policy",
    slug: "existing-credit-policy",
  });
  const account = org.data.default_billing_account_id;
  const synced = await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
    id: account,
    external_ref: `console:org:${org.data.id}:billing-account:${account}`,
    name: "Existing credit policy",
    currency: "USD",
  });
  expect(synced.status).toBe(200);
  const route = `/internal/v1/wallets/${account}/credit-policy`;
  expect(
    (
      await h.gatewayInternalApi("POST", route, {
        currency: "USD",
        expected_version: "0",
        credit_limit_atoms: "500",
      })
    ).status,
  ).toBe(200);
  const stale = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${account}/credit-policy`,
    adminAccess,
    { currency: "USD", expected_version: "0", credit_limit_atoms: "900" },
  );
  expect(stale).toMatchObject({
    status: 409,
    data: { error: { code: "credit_policy_version_conflict" } },
  });
  const wallet = await h.gatewayInternalApi("GET", `/internal/v1/wallets/${account}?currency=USD`);
  expect(wallet).toMatchObject({
    status: 200,
    data: { credit_policy_version: "1", credit_limit_atoms: "500" },
  });
});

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
  const [ownRequest, hiddenRequest] = [crypto.randomUUID(), crypto.randomUUID()];
  await h.gwDb`INSERT INTO public.inference_request_logs
    (request_id, billing_account_id, enterprise_member_id, started_at, duration_ms, operation, status, attempts)
    VALUES
      (${ownRequest}, ${account}, ${memberScope!.scope_id}, '2026-01-01T00:00:00Z', 1, 'chat', 200, '[]'::jsonb),
      (${hiddenRequest}, ${account}, ${ownerScope!.scope_id}, '2026-01-02T00:00:00Z', 1, 'chat', 200, '[]'::jsonb)`;
  const limited = await h.clientApi<{ items: { request_id: string }[]; next_cursor: null }>(
    "GET",
    `${root}/request-logs?limit=1`,
    member.accessToken,
  );
  expect(limited.status).toBe(200);
  expect(limited.data.items.map((item) => item.request_id)).toEqual([ownRequest]);
  expect(limited.data.next_cursor).toBeNull();
  const unrestricted = await h.clientApi<{ items: { request_id: string }[] }>(
    "GET",
    `${root}/request-logs?limit=2`,
    owner.accessToken,
  );
  expect(unrestricted.status).toBe(200);
  expect(unrestricted.data.items.map((item) => item.request_id)).toEqual([
    hiddenRequest,
    ownRequest,
  ]);
});
