import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import {
  accountId,
  adminAccess,
  channelId,
  h,
  registerFinanceFixture,
} from "./console-finance-fixture.ts";

registerFinanceFixture();
const atoms = (cents: number) => (BigInt(cents) * 10n ** 16n).toString();

async function fundedOwner(email: string) {
  const owner = await h.registerUser(email);
  const opened = await h.adminApi<{ billing_account_id: string; organization_id: string }>(
    "POST",
    "/admin/v1/enterprise-openings",
    adminAccess,
    {
      id: crypto.randomUUID(),
      owner_user_id: owner.user.id,
      name: "Settlement contract test",
      purpose: "Test",
    },
  );
  expect(opened.status).toBe(201);
  const account = `/api/v1/billing-accounts/${opened.data.billing_account_id}`;
  const members = await h.clientApi<{ items: { member_id: string }[] }>(
    "GET",
    `/api/v1/orgs/${opened.data.organization_id}/members`,
    owner.accessToken,
  );
  expect(members.data.items).toHaveLength(1);
  const memberId = members.data.items[0]!.member_id;
  const credit = await h.adminApi(
    "POST",
    `/admin/v1/finance/billing-accounts/${opened.data.billing_account_id}/topups`,
    adminAccess,
    { amount_atoms: atoms(100), external_ref: crypto.randomUUID() },
  );
  expect(credit.status).toBe(200);
  const key = await h.clientApi<{ key: string }>("POST", account + "/api-keys", owner.accessToken, {
    name: "Settlement",
  });
  expect(key.status).toBe(201);
  return {
    account,
    accountId: opened.data.billing_account_id,
    owner,
    key: key.data.key,
    async anotherKey() {
      const result = await h.clientApi<{ key: string }>(
        "POST",
        account + "/api-keys",
        owner.accessToken,
        { name: "Second Key" },
      );
      expect(result.status).toBe(201);
      return result.data.key;
    },
    async give(amount: number, expiresAt: string | null) {
      const id = crypto.randomUUID();
      const grant = await h.clientApi("POST", account + "/member-allocations", owner.accessToken, {
        operation_id: id,
        member_id: memberId,
        amount_atoms: atoms(amount),
        expires_at: expiresAt,
        reason: "Settlement test",
      });
      expect(grant.status).toBe(201);
      return id;
    },
  };
}

function futureMinute(minutes: number) {
  return new Date((Math.floor(Date.now() / 60_000) + minutes) * 60_000)
    .toISOString()
    .replace(".000Z", "Z");
}

function invoke(key: string, model: string, maxTokens: number, stream = false) {
  return fetch(h.gatewayPublicUrl + "/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      stream,
      messages: [{ role: "user", content: "." }],
    }),
  });
}

async function createPrice(
  side: "CUSTOMER" | "SUPPLIER",
  inputRate: string,
  outputRate: string,
  inputCeiling = "200",
) {
  const result = await h.adminApi<{ currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "Enterprise " + side + " " + crypto.randomUUID(),
      side,
      currency: "USD",
      rates: {
        input_tokens: { numerator: inputRate, denominator: "1" },
        output_tokens: { numerator: outputRate, denominator: "1" },
      },
      ceilings: { input_tokens: inputCeiling, output_tokens: "100" },
    },
  );
  expect(result.status).toBe(201);
  return result.data.currentPriceVersionId;
}

test("streaming Keys share one member allowance and over-budget failover does not reach the backup", async () => {
  const customer = await fundedOwner("streaming-quota@test.invalid");
  const secondKey = await customer.anotherKey();
  const calls: string[] = [];
  let failPrimary = false;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { model } = (await request.json()) as { model: string };
      calls.push(model);
      if (failPrimary && model === "primary")
        return Response.json({ error: "temporarily unavailable" }, { status: 503 });
      const chunk = {
        id: "enterprise-stream",
        object: "chat.completion.chunk",
        created: 1,
        model,
        choices: [{ index: 0, delta: { content: "stream" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  try {
    const model = "enterprise-stream-budget";
    const prices = await Promise.all([
      createPrice("CUSTOMER", "1000000000000000", "2000000000000000"),
      createPrice("CUSTOMER", "1000000000000000", "100000000000000000"),
      createPrice("SUPPLIER", "100", "200"),
    ]);
    expect(
      (
        await h.adminApi("POST", "/admin/v1/models", adminAccess, {
          name: model,
          display_name: model,
          operations: ["chat"],
          max_output_tokens: 100,
        })
      ).status,
    ).toBe(201);
    for (const [index, name] of ["primary", "backup"].entries()) {
      const channel = await h.createActiveChannel<{ id: string }>(adminAccess, {
        account_id: accountId,
        name: "enterprise-" + name,
        adapter_version_id: builtinAdapterVersionId("openai"),
        base_url: upstream.url.toString(),
        api_key: "test",
      });
      expect(channel.status).toBe(201);
      expect(
        (
          await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
            model_name: model,
            channel_id: channel.data.id,
            upstream_model: name,
            operation_allowlist: ["chat"],
            billing_price_id: prices[index],
            cost_version_id: prices[2],
            priority: index === 0 ? 10 : 0,
          })
        ).status,
      ).toBe(201);
    }
    await customer.give(45, null);
    const accepted = await invoke(customer.key, model, 100, true);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain("data: [DONE]");
    const denied = await invoke(secondKey, model, 100, true);
    expect(denied.status).toBe(402);
    expect(await denied.json()).toMatchObject({
      error: { code: "member_allocation_insufficient" },
    });
    expect(calls).toEqual(["primary"]);
    await customer.give(40, null);
    failPrimary = true;
    const failover = await invoke(secondKey, model, 100, true);
    expect(failover.status).not.toBe(200);
    await failover.arrayBuffer();
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.every((name) => name === "primary")).toBe(true);
    const funds = await h.clientApi(
      "GET",
      customer.account + "/wallet",
      customer.owner.accessToken,
    );
    expect(funds.data).toMatchObject({
      member_available_atoms: atoms(65),
      reserved_atoms: "0",
      spent_atoms: atoms(20),
    });
    expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
  } finally {
    await upstream.stop();
  }
});

test("settlement spends earliest expiry first across multiple allocation lots", async () => {
  const customer = await fundedOwner("settlement-order@test.invalid");
  const permanent = await customer.give(30, null);
  const later = await customer.give(20, futureMinute(20));
  const earlier = await customer.give(15, futureMinute(10));
  expect((await invoke(customer.key, "audit-gpt", 100)).status).toBe(200);
  const result = await h.clientApi<{
    items: { id: string; spent_atoms: string; available_atoms: string }[];
  }>("GET", customer.account + "/member-allocations", customer.owner.accessToken);
  const lots = new Map(result.data.items.map((row) => [row.id, row]));
  expect(lots.get(earlier)).toMatchObject({ spent_atoms: atoms(15), available_atoms: "0" });
  expect(lots.get(later)).toMatchObject({ spent_atoms: atoms(5), available_atoms: atoms(15) });
  expect(lots.get(permanent)).toMatchObject({ spent_atoms: "0", available_atoms: atoms(30) });
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});

test("provider-reported input usage beyond the authorized amount creates a durable exception without charging extra", async () => {
  const customer = await fundedOwner("settlement-overrun@test.invalid");
  const granted = await customer.give(100, null);
  const market = await createPrice("CUSTOMER", "1000000000000000", "5000000000000000", "50");
  const supplier = await createPrice("SUPPLIER", "100", "200");
  const model = "enterprise-overrun";
  expect(
    (
      await h.adminApi("POST", "/admin/v1/models", adminAccess, {
        name: model,
        display_name: "Enterprise overrun",
        operations: ["chat"],
        max_output_tokens: 100,
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
        model_name: model,
        channel_id: channelId,
        upstream_model: "test",
        operation_allowlist: ["chat"],
        billing_price_id: market,
        cost_version_id: supplier,
      })
    ).status,
  ).toBe(201);
  const response = await invoke(customer.key, model, 50);
  expect(response.status).toBe(200);
  const requestId = response.headers.get("x-request-id");
  const exception = await h.adminApi<{
    items: { actual_atoms: string; authorized_atoms: string; request_id: string }[];
  }>(
    "GET",
    "/admin/v1/finance/enterprise-overruns?billing_account_id=" + customer.accountId,
    adminAccess,
  );
  expect(exception.status).toBe(200);
  expect(exception.data.items).toHaveLength(1);
  const [evidence] = exception.data.items;
  expect(evidence).toMatchObject({ request_id: requestId, actual_atoms: atoms(35) });
  expect(BigInt(evidence!.authorized_atoms)).toBeLessThan(BigInt(atoms(35)));
  const charge = await h.clientApi(
    "GET",
    customer.account + "/charges/by-request/" + requestId,
    customer.owner.accessToken,
  );
  expect(charge.data.customer_atoms).toBe(evidence!.authorized_atoms);
  const allocations = await h.clientApi<{
    items: { id: string; spent_atoms: string; available_atoms: string }[];
  }>("GET", customer.account + "/member-allocations", customer.owner.accessToken);
  expect(allocations.data.items).toEqual([
    expect.objectContaining({
      id: granted,
      spent_atoms: evidence!.authorized_atoms,
      available_atoms: (BigInt(atoms(100)) - BigInt(evidence!.authorized_atoms)).toString(),
    }),
  ]);
  expect((await h.gatewayInternalApi("GET", "/internal/v1/audit/conservation")).status).toBe(200);
});
