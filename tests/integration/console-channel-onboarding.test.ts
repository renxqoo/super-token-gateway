import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let access: string;
const root = "/admin/v1/channels";

beforeAll(async () => {
  h = await createConsoleTestHarness({
    enableWorker: false,
    gatewayConfigOverrides: { privateUpstreamCidrs: ["127.0.0.0/8"] },
  });
  access = (await h.bootstrapAdmin()).accessToken;
});

afterAll(async () => {
  await h?.close();
});

async function draft(name: string, adapterConfig?: Record<string, unknown>) {
  const account = await h.adminApi<{ id: string }>("POST", "/admin/v1/upstream-accounts", access, {
    name,
  });
  expect(account.status).toBe(201);
  const config = {
    account_id: account.data.id,
    name,
    adapter_version_id: builtinAdapterVersionId("openai"),
    base_url: h.mockUrl,
    api_key: "fixture-key",
    ...(adapterConfig ? { adapter_config: adapterConfig } : {}),
  };
  const channel = await h.adminApi<{ id: string; providerBindingRevision: number }>(
    "POST",
    root,
    access,
    {
      ...config,
    },
  );
  expect(channel).toMatchObject({
    status: 201,
    data: { state: "DRAFT", verifiedConnectionRevision: null },
  });
  return {
    channelId: channel.data.id,
    accountId: account.data.id,
    bindingRevision: channel.data.providerBindingRevision,
    path: `${root}/${channel.data.id}`,
    config,
    list: async () => {
      const result = await h.adminApi<{ items: { id: string }[] }>(
        "GET",
        "/admin/v1/upstream-accounts",
        access,
      );
      expect(result.status).toBe(200);
      return result.data.items.find((item) => item.id === account.data.id);
    },
  };
}

function probe(path: string) {
  return h.adminApi("POST", `${path}/test`, access, {
    mode: "live",
    probe_mode: "chat_minimal",
    upstream_model: "fixture-model",
  });
}

function enable(path: string, revision = 1) {
  return h.adminApi("PATCH", path, access, {
    state: "ACTIVE",
    expected_connection_revision: revision,
  });
}

test("dry-run cannot validate a channel whose pinned adapter version is unavailable", async () => {
  const { path, channelId, list } = await draft("Channel with unavailable adapter");
  expect(await list()).toMatchObject({ channel_count: 1 });
  await h.conDb`UPDATE public.channels SET adapter_version_id = gen_random_uuid() WHERE id = ${channelId}`;
  const response = await h.adminApi("POST", `${path}/test`, access, { mode: "dry_run" });
  expect(response).toMatchObject({
    status: 200,
    data: { ok: false, verified_connection_revision: null },
  });
});

test("only current live verification enables a draft and failed retests clear the approval", async () => {
  const { path, channelId, list } = await draft("Onboarding live");
  expect(await list()).toMatchObject({
    channel_count: 1,
    enabled_channel_count: 0,
    onboarding_pending: true,
  });
  expect(await enable(path)).toMatchObject({
    status: 409,
    data: { error: { code: "channel_verification_required" } },
  });
  const preview = await h.adminApi("POST", `${path}/test`, access, { mode: "dry_run" });
  expect(preview).toMatchObject({
    status: 200,
    data: { ok: true, verified_connection_revision: null },
  });
  expect(await probe(path)).toMatchObject({
    status: 200,
    data: { verified_connection_revision: 1 },
  });
  expect(await list()).toMatchObject({
    enabled_channel_count: 0,
    onboarding_pending: false,
    onboarding_verified: true,
  });

  const missingModels = await h.adminApi("POST", `${path}/test`, access, { probe_mode: "models" });
  expect(missingModels).toMatchObject({
    status: 200,
    data: { verified_connection_revision: null, probe: { http_status: 404 } },
  });
  expect(await list()).toMatchObject({ onboarding_pending: true, onboarding_verified: false });
  expect(await enable(path)).toMatchObject({ status: 409 });
  expect(h.gateway.snapshot.get().channels.get(channelId)?.state).toBe("DRAFT");

  await probe(path);
  const updated = await h.adminApi("PATCH", path, access, { api_key: "rotated-key" });
  expect(updated).toMatchObject({ status: 200, data: { state: "DRAFT", connectionRevision: 2 } });
  expect(await enable(path)).toMatchObject({ status: 409 });
  expect(await probe(path)).toMatchObject({
    status: 200,
    data: { verified_connection_revision: 2 },
  });
  expect(await enable(path, 2)).toMatchObject({
    status: 200,
    data: { state: "ACTIVE", pendingState: null },
  });
  expect(await list()).toMatchObject({
    enabled_channel_count: 1,
    onboarding_pending: false,
    onboarding_verified: false,
  });
  expect(h.gateway.snapshot.get().channels.get(channelId)?.state).toBe("ACTIVE");
});

test("a changed Gateway configuration resets an interrupted activation back to verification", async () => {
  const { path, channelId, config, list } = await draft("Onboarding interrupted");
  expect(await probe(path)).toMatchObject({
    status: 200,
    data: { verified_connection_revision: 1 },
  });
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (new URL(url).pathname === "/internal/v1/channels" && init?.method === "PUT") {
      return Response.json({ error: { code: "gateway_timeout" } }, { status: 504 });
    }
    return forward();
  });
  try {
    expect(await enable(path)).toMatchObject({ status: 504 });
    expect(await list()).toMatchObject({ enabled_channel_count: 0, onboarding_pending: true });
  } finally {
    h.setGatewayInterceptor(null);
  }
  const concurrent = await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
    ...config,
    id: channelId,
    state: "DRAFT",
  });
  expect(concurrent.status).toBe(200);
  expect((await h.adminApi("GET", root, access)).status).toBe(200);
  await h.consoleRuntime.sync.reconcilePending();
  expect(await list()).toMatchObject({
    enabled_channel_count: 0,
    onboarding_pending: true,
    onboarding_verified: false,
  });
  expect(await enable(path)).toMatchObject({ status: 409 });
  expect(await probe(path)).toMatchObject({
    status: 200,
    data: { verified_connection_revision: 2 },
  });
  expect(await enable(path, 2)).toMatchObject({ status: 200, data: { state: "ACTIVE" } });
});

test("an enable retry reads back the same activation after the Gateway response was lost", async () => {
  const { path, channelId } = await draft("Onboarding lost enable response");
  expect(await probe(path)).toMatchObject({
    status: 200,
    data: { verified_connection_revision: 1 },
  });
  h.setGatewayInterceptor(async (url, init, forward) => {
    const response = await forward();
    if (
      new URL(url).pathname === "/internal/v1/channels" &&
      init?.method === "PUT" &&
      response.ok
    ) {
      await response.body?.cancel();
      return Response.json({ error: { code: "gateway_timeout" } }, { status: 504 });
    }
    return response;
  });
  try {
    expect(await enable(path)).toMatchObject({ status: 504 });
  } finally {
    h.setGatewayInterceptor(null);
  }

  const snapshot = h.gateway.snapshot.get().channels.get(channelId);
  expect(snapshot?.state).toBe("ACTIVE");
  expect(await enable(path)).toMatchObject({
    status: 200,
    data: { state: "ACTIVE", pendingState: null, syncStatus: "SYNCED" },
  });
  expect(h.gateway.snapshot.get().channels.get(channelId)?.config_revision).toBe(
    snapshot?.config_revision,
  );
});

test("the configured authenticated balance query verifies a channel without a model endpoint", async () => {
  const { path, channelId, accountId } = await draft("Onboarding through balance");
  const balance = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      request.headers.get("authorization") === "Bearer fixture-key"
        ? Response.json({ amount: "0" })
        : new Response(null, { status: 401 }),
  });
  try {
    expect(
      await h.adminApi("PATCH", path, access, {
        base_url: balance.url.origin,
        api_key: "fixture-key",
      }),
    ).toMatchObject({ status: 200, data: { connectionRevision: 2 } });
    expect(
      await h.adminApi(
        "PUT",
        `/admin/v1/upstream-accounts/${accountId}/accounting-connections/verification`,
        access,
        {
          account_id: accountId,
          channel_id: channelId,
          expected_revision: 0,
          active: true,
          balance: { path: "/balance", amount_path: "amount", unit: "credits" },
        },
      ),
    ).toMatchObject({ status: 200 });
    expect(
      await h.adminApi("POST", `${path}/test`, access, { probe_mode: "balance" }),
    ).toMatchObject({ status: 200, data: { verified_connection_revision: 2 } });
    expect(await enable(path, 2)).toMatchObject({ status: 200, data: { state: "ACTIVE" } });
  } finally {
    await balance.stop(true);
  }
});

test.each([
  { mode: "models", body: { ok: true } },
  { mode: "models", body: { data: [{ available: true }] } },
  { mode: "chat_minimal", body: { status: "ok" } },
  { mode: "chat_minimal", body: { choices: [] } },
] as const)(
  "property: a 200 without $mode service evidence cannot enable a draft",
  async ({ mode, body }) => {
    const { path, channelId } = await draft(`No service evidence ${crypto.randomUUID()}`);
    let requests = 0;
    const relay = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests++;
        expect(request.headers.get("authorization")).toBe("Bearer fixture-replacement");
        return Response.json(body);
      },
    });
    try {
      const changed = await h.adminApi("PATCH", path, access, {
        base_url: relay.url.origin,
        api_key: "fixture-replacement",
      });
      expect(changed).toMatchObject({ status: 200, data: { connectionRevision: 2 } });
      const result = await h.adminApi("POST", path + "/test", access, {
        probe_mode: mode,
        ...(mode === "chat_minimal" && { upstream_model: "relay-model" }),
      });
      expect(requests).toBe(1);
      expect(result).toMatchObject({
        status: 200,
        data: { ok: false, verified_connection_revision: null },
      });
      expect(await enable(path, 2)).toMatchObject({
        status: 409,
        data: { error: { code: "channel_verification_required" } },
      });
      expect(h.gateway.snapshot.get().channels.get(channelId)?.state).toBe("DRAFT");
    } finally {
      await relay.stop(true);
    }
  },
);

test("property: a read-only accounting check leaves a draft untouched and a failed refresh preserves the last successful balance", async () => {
  const { path, accountId, channelId } = await draft("Accounting preview");
  let fail = false;
  const relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      if (fail || request.headers.get("authorization") !== "Bearer fixture-key")
        return new Response(null, { status: 401 });
      return Response.json({ balance: "12.5" });
    },
  });
  try {
    expect(
      (
        await h.adminApi("PATCH", path, access, {
          base_url: relay.url.origin,
          api_key: "fixture-key",
        })
      ).status,
    ).toBe(200);
    const connection = `/admin/v1/upstream-accounts/${accountId}/accounting-connections/preview-check`;
    const configuration = {
      account_id: accountId,
      channel_id: channelId,
      active: true,
      expected_revision: 0,
      balance: { path: "/quota", amount_path: "balance", unit: "credits" },
      webhook: { currency: "USD", credential: "REFERENCE" },
    };
    expect(
      await h.adminApi("POST", connection + "/test", access, {
        configuration,
        sample: {
          body: JSON.stringify({
            provider_request_id: "fixture-1",
            evidence_ref: "fixture-2",
            verdict: "FINAL",
            currency: "USD",
            supplier_cost_atoms: "19",
          }),
        },
      }),
    ).toMatchObject({
      status: 200,
      data: {
        balance_check: { amount: "12.5", unit: "credits" },
        webhook_check: { credential: "missing", receipt: { supplier_cost_atoms: "19" } },
      },
    });
    expect(
      await h.gwDb`SELECT id FROM public.supplier_accounting_current WHERE id = 'preview-check'`,
    ).toEqual([]);
    expect(
      await h.gwDb`SELECT verified_connection_revision AS proof FROM public.channels WHERE id = ${channelId}`,
    ).toEqual([{ proof: null }]);
    expect(await h.adminApi("PUT", connection, access, configuration)).toMatchObject({
      status: 200,
    });
    const balancePath = `/admin/v1/upstream-accounts/${accountId}/provider-balance?channel_id=${channelId}`;
    expect((await h.adminApi("GET", balancePath, access)).status).toBe(200);
    fail = true;
    expect((await h.adminApi("GET", balancePath, access)).status).toBe(502);
    const list = await h.adminApi<{ items: { id: string; accounting?: unknown }[] }>(
      "GET",
      "/admin/v1/upstream-accounts?search=" + encodeURIComponent("Accounting preview"),
      access,
    );
    expect(list.data.items.find((item) => item.id === accountId)?.accounting).toMatchObject({
      observations: [
        {
          channel_id: channelId,
          amount: "12.5",
          unit: "credits",
          error_code: "upstream_balance_unavailable",
        },
      ],
    });
  } finally {
    relay.stop(true);
  }
});
