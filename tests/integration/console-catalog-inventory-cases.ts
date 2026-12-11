import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import {
  h,
  accountId,
  adminAccess,
  channelId,
  customerPriceId,
  supplierPriceId,
} from "./console-sync-fixture.ts";

export function registerCatalogInventoryCases() {
  test("published models with zero deployable routes are identified as awaiting setup", async () => {
    const read = () =>
      h.adminApi<{ items: { name: string; enabledRouteCount: number }[] }>(
        "GET",
        "/admin/v1/models",
        adminAccess,
      );
    const model = "parity-readiness";
    expect(
      (
        await h.adminApi("POST", "/admin/v1/models", adminAccess, {
          name: model,
          display_name: model,
          operations: ["chat"],
        })
      ).status,
    ).toBe(201);
    expect((await read()).data.items.find((m) => m.name === model)?.enabledRouteCount).toBe(0);
    expect((await h.clientApi("GET", "/api/v1/models/" + model)).status).toBe(404);
    const active = await h.createActiveChannel<{ id: string }>(adminAccess, {
      account_id: accountId,
      name: "readiness-channel",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: h.mockUrl,
      api_key: "fixture",
    });
    expect(active.status).toBe(201);
    expect(
      (
        await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
          model_name: model,
          channel_id: active.data.id,
          upstream_model: "ready",
          operation_allowlist: ["chat"],
          billing_price_id: customerPriceId,
          cost_version_id: supplierPriceId,
        })
      ).status,
    ).toBe(201);
    expect((await read()).data.items.find((m) => m.name === model)?.enabledRouteCount).toBe(1);
    expect((await h.clientApi("GET", "/api/v1/models/" + model)).status).toBe(200);
  });

  test("route pricing resolves the pinned version to its customer template and precise rate", async () => {
    const response = await h.adminApi(
      "GET",
      "/admin/v1/pricing-templates/versions/" + customerPriceId,
      adminAccess,
    );
    expect(response.data).toMatchObject({
      id: customerPriceId,
      templateName: "sync-cust-price",
      currency: "USD",
      rates: { input_tokens: { numerator: "10", denominator: "1" } },
    });
  });

  test("Gateway-only channels and deployments are visible, selectable and probeable on first admin access", async () => {
    const channel = crypto.randomUUID();
    const route = crypto.randomUUID();
    const remote = await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
      id: channel,
      account_id: accountId,
      name: "historical-mock",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: h.mockUrl,
      api_key: "historical-fixture",
    });
    expect(remote.status).toBe(200);
    const config = {
      model_name: "sync-gpt",
      channel_id: channel,
      upstream_model: "history",
      operation_allowlist: ["chat"],
      billing_price_id: customerPriceId,
      cost_version_id: supplierPriceId,
    };
    expect(
      (await h.gatewayInternalApi("PUT", "/internal/v1/routes", { ...config, id: route })).status,
    ).toBe(200);
    const probe = await h.adminApi("POST", "/admin/v1/channels/" + channel + "/test", adminAccess, {
      mode: "live",
      upstream_model: "history",
    });
    expect(probe.data).toMatchObject({ channel_id: channel, probe: { http_status: 200 } });
    const catalog = await h.adminApi<{ items: { id: string }[] }>(
      "GET",
      "/admin/v1/channels",
      adminAccess,
    );
    expect(catalog.data.items.filter((item) => item.id === channel)).toHaveLength(1);
    const deployed = await h.adminApi<{ items: { id: string }[] }>(
      "GET",
      "/admin/v1/routes",
      adminAccess,
    );
    expect(deployed.data.items.find((item) => item.id === route)).toMatchObject({
      upstreamModel: "history",
    });
    expect(
      (
        await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
          ...config,
          upstream_model: "second",
        })
      ).status,
    ).toBe(201);
  });

  test("a same-name Console supplier cannot hide unrelated Gateway channels", async () => {
    const local = crypto.randomUUID(),
      remote = crypto.randomUUID(),
      channel = crypto.randomUUID();
    const name = "🏢".repeat(50).padEnd(120, "x");
    await h.conDb`insert into upstream_accounts(id,name) values (${local}::uuid,${name})`;
    expect(
      (await h.gatewayInternalApi("PUT", "/internal/v1/upstream-accounts", { id: remote, name }))
        .status,
    ).toBe(200);
    expect(
      (
        await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
          id: channel,
          account_id: remote,
          name: "historical-collision",
          adapter_version_id: builtinAdapterVersionId("openai"),
          base_url: h.mockUrl,
          api_key: "fixture",
        })
      ).status,
    ).toBe(200);
    const list = await h.adminApi<{ items: { id: string; accountId: string }[] }>(
      "GET",
      "/admin/v1/channels",
      adminAccess,
    );
    expect(list.status).toBe(200);
    expect(list.data.items.find((row) => row.id === channel)?.accountId).toBe(remote);
    const suppliers =
      await h.conDb`select id,name from upstream_accounts where id in (${local}::uuid,${remote}::uuid)`;
    expect(suppliers.find((x: { id: string }) => x.id === local)?.name).toBe(name);
    expect(suppliers.find((x: { id: string }) => x.id === remote)?.name).toBe(name);
    const filtered = await h.adminApi<{ items: { id: string; name: string }[] }>(
      "GET",
      "/admin/v1/upstream-accounts?search=" + remote.slice(-8),
      adminAccess,
    );
    expect(filtered.data.items).toMatchObject([{ id: remote, name }]);
    const renamed = "Renamed directly in Gateway";
    const rename = await h.gatewayInternalApi("PUT", "/internal/v1/upstream-accounts", {
      id: remote,
      name: renamed,
    });
    expect(rename.status).toBe(200);
    const change = await h.adminApi("PATCH", "/admin/v1/upstream-accounts/" + remote, adminAccess, {
      state: "DISABLED",
    });
    expect(change).toMatchObject({ status: 200, data: { name: renamed, state: "DISABLED" } });
    expect(await h.gwDb`select name,state from upstream_accounts where id=${remote}::uuid`).toEqual(
      [{ name: renamed, state: "DISABLED" }],
    );
    expect(
      await h.conDb`SELECT name, pending_name FROM public.upstream_accounts WHERE id = ${remote}`,
    ).toEqual([{ name: renamed, pending_name: null }]);
  });

  test("a conflicting explicit rename restores the confirmed upstream account name and clears the intent", async () => {
    const name = "rename-source";
    const source = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/upstream-accounts",
      adminAccess,
      { name },
    );
    const existing = await h.adminApi("POST", "/admin/v1/upstream-accounts", adminAccess, {
      name: "rename-target",
    });
    expect([source.status, existing.status]).toEqual([201, 201]);
    const failed = await h.adminApi(
      "PATCH",
      "/admin/v1/upstream-accounts/" + source.data.id,
      adminAccess,
      { name: "rename-target" },
    );
    expect(failed).toMatchObject({ status: 409, data: { error: { code: "conflict" } } });
    expect(
      await h.conDb`SELECT name, pending_name, sync_status FROM public.upstream_accounts WHERE id = ${source.data.id}`,
    ).toEqual([{ name, pending_name: null, sync_status: "SYNCED" }]);
    expect(
      await h.gwDb`SELECT name FROM public.upstream_accounts WHERE id = ${source.data.id}`,
    ).toEqual([{ name }]);
  });

  test("renaming a projected upstream account keeps the billing state confirmed by Gateway", async () => {
    const id = crypto.randomUUID();
    const name = "Imported name before rename";
    expect(
      (await h.gatewayInternalApi("PUT", "/internal/v1/upstream-accounts", { id, name })).status,
    ).toBe(200);
    expect((await h.adminApi("GET", "/admin/v1/upstream-accounts", adminAccess)).status).toBe(200);
    expect(
      (
        await h.gatewayInternalApi("PUT", "/internal/v1/upstream-accounts", {
          id,
          state: "DISABLED",
        })
      ).status,
    ).toBe(200);
    const renamed = "Imported account renamed in Console";
    const updated = await h.adminApi("PATCH", "/admin/v1/upstream-accounts/" + id, adminAccess, {
      name: renamed,
    });
    expect(updated).toMatchObject({ status: 200, data: { name: renamed, state: "DISABLED" } });
    expect(await h.gwDb`SELECT name, state FROM public.upstream_accounts WHERE id = ${id}`).toEqual(
      [{ name: renamed, state: "DISABLED" }],
    );
  });

  test("replaying a rename after a lost response preserves a newer Gateway name", async () => {
    const created = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/upstream-accounts",
      adminAccess,
      { name: "Lost rename response" },
    );
    expect(created.status).toBe(201);
    const id = created.data.id;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const response = await forward();
      if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/upstream-accounts") {
        expect(response.status).toBe(200);
        await response.body?.cancel();
        return new Response("unavailable", { status: 503 });
      }
      return response;
    });
    try {
      const patch = await h.adminApi("PATCH", "/admin/v1/upstream-accounts/" + id, adminAccess, {
        name: "Applied rename before lost response",
      });
      expect(patch.status).toBe(503);
    } finally {
      h.setGatewayInterceptor(null);
    }
    const name = "Newer Gateway name after lost response";
    const newest = await h.gatewayInternalApi<{ config_epoch: number }>(
      "PUT",
      "/internal/v1/upstream-accounts",
      { id, name },
    );
    expect(newest.status).toBe(200);
    await h.consoleRuntime.sync.reconcilePending();
    expect(await h.gwDb`SELECT name FROM public.upstream_accounts WHERE id = ${id}`).toEqual([
      { name },
    ]);
    expect(
      await h.conDb`SELECT name, pending_name, sync_status FROM public.upstream_accounts WHERE id = ${id}`,
    ).toEqual([{ name, pending_name: null, sync_status: "SYNCED" }]);
  });

  test.each([
    {
      caseName: "Gateway renames during pending state edit",
      name: "Confirmed name before state edit",
      patchBody: { state: "DISABLED" },
      acknowledgedName: "Confirmed name before state edit",
      gatewayName: "Gateway rename while awaiting state response",
      state: "DISABLED",
    },
    {
      caseName: "Gateway restores the confirmed name while awaiting a rename acknowledgement",
      name: "Confirmed name before delayed rename",
      patchBody: { name: "Temporarily applied name before delayed acknowledgement" },
      acknowledgedName: "Temporarily applied name before delayed acknowledgement",
      gatewayName: "Confirmed name before delayed rename",
      state: "ACTIVE",
    },
  ])(
    "account inventory refreshes a skipped account when $caseName",
    async ({ name, patchBody, acknowledgedName, gatewayName, state }) => {
      const created = await h.adminApi<{ id: string }>(
        "POST",
        "/admin/v1/upstream-accounts",
        adminAccess,
        { name },
      );
      expect(created.status).toBe(201);
      const id = created.data.id;
      const sent = Promise.withResolvers<number>();
      const release = Promise.withResolvers<void>();
      h.setGatewayInterceptor(async (url, init, forward) => {
        const response = await forward();
        if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/upstream-accounts") {
          sent.resolve(response.status);
          await release.promise;
        }
        return response;
      });
      const patch = h.adminApi(
        "PATCH",
        "/admin/v1/upstream-accounts/" + id,
        adminAccess,
        patchBody,
      );
      const list = () => h.adminApi("GET", "/admin/v1/upstream-accounts?search=" + id, adminAccess);
      try {
        expect(await Promise.race([sent.promise, patch.then(({ status }) => status)])).toBe(200);
        const remote = await h.gatewayInternalApi("PUT", "/internal/v1/upstream-accounts", {
          id,
          name: gatewayName,
        });
        expect(remote.status).toBe(200);
        expect(await list()).toMatchObject({ status: 200, data: { items: [{ id, name }] } });
      } finally {
        release.resolve();
        h.setGatewayInterceptor(null);
        await patch;
      }
      expect(await patch).toMatchObject({ status: 200, data: { name: acknowledgedName, state } });
      expect(await list()).toMatchObject({
        status: 200,
        data: { items: [{ id, name: gatewayName, state }] },
      });
    },
  );

  test.each(["name conflict", "newer source revision"] as const)(
    "a previously unavailable rename rejected due to %s does not block state updates",
    async (rejection) => {
      const name = "Confirmed name before rejected rename " + rejection;
      const intendedName = "Desired name before rejected rename " + rejection;
      const created = await h.adminApi<{ id: string }>(
        "POST",
        "/admin/v1/upstream-accounts",
        adminAccess,
        { name },
      );
      expect(created.status).toBe(201);
      const id = created.data.id;
      const path = "/admin/v1/upstream-accounts/" + id;
      h.setGatewayInterceptor((url, init, forward) =>
        init?.method === "PUT" && new URL(url).pathname === "/internal/v1/upstream-accounts"
          ? Promise.resolve(new Response("unavailable", { status: 503 }))
          : forward(),
      );
      try {
        expect((await h.adminApi("PATCH", path, adminAccess, { name: intendedName })).status).toBe(
          503,
        );
      } finally {
        h.setGatewayInterceptor(null);
      }
      const latestName = rejection === "name conflict" ? name : "Newer name from Gateway";
      const competingWrite =
        rejection === "name conflict"
          ? { name: intendedName }
          : { id, name: latestName, source_revision: 5 };
      const competing = await h.gatewayInternalApi(
        "PUT",
        "/internal/v1/upstream-accounts",
        competingWrite,
      );
      expect(competing.status).toBe(200);
      await h.consoleRuntime.sync.reconcilePending();
      expect(await h.adminApi("PATCH", path, adminAccess, { state: "DISABLED" })).toMatchObject({
        status: 200,
        data: { name: latestName, state: "DISABLED" },
      });
      expect(
        await h.conDb`SELECT pending_name, sync_status FROM public.upstream_accounts WHERE id = ${id}`,
      ).toEqual([{ pending_name: null, sync_status: "SYNCED" }]);
    },
  );

  test("editing an existing channel cannot independently set its supplier type", async () => {
    const change = await h.adminApi("PATCH", "/admin/v1/channels/" + channelId, adminAccess, {
      kind: "anthropic",
    });
    expect(change).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
  });

  test("a zero-revision historical channel retries a failed edit using the original Gateway credential", async () => {
    const id = crypto.randomUUID();
    expect(
      (
        await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
          id,
          account_id: accountId,
          name: "retry-history",
          adapter_version_id: builtinAdapterVersionId("openai"),
          base_url: h.mockUrl,
          api_key: "historic-credential",
        })
      ).status,
    ).toBe(200);
    h.setGatewayInterceptor((url, init, forward) =>
      init?.method === "PUT" && new URL(url).pathname === "/internal/v1/channels"
        ? Promise.resolve(new Response("temporarily unavailable", { status: 503 }))
        : forward(),
    );
    try {
      expect(
        (await h.adminApi("PATCH", "/admin/v1/channels/" + id, adminAccess, { rpm: 111 })).status,
      ).toBe(503);
    } finally {
      h.setGatewayInterceptor(null);
    }
    await h.consoleRuntime.sync.reconcilePending();
    expect(await h.gwDb`select rpm from channels where id=${id}::uuid`).toEqual([{ rpm: 111 }]);
    const probe = await h.adminApi("POST", "/admin/v1/channels/" + id + "/test", adminAccess, {
      mode: "live",
      upstream_model: "check",
    });
    expect(probe.data).toMatchObject({ probe: { http_status: 200 } });
    expect(h.getLastUpstreamAuth()).toBe("Bearer historic-credential");
  });

  test("an unavailable inventory clearly marks the last readable channel list", async () => {
    expect((await h.adminApi("GET", "/admin/v1/channels", adminAccess)).status).toBe(200);
    h.setGatewayInterceptor((url, _init, forward) =>
      new URL(url).pathname === "/internal/v1/catalog/inventory"
        ? Promise.resolve(new Response("unavailable", { status: 503 }))
        : forward(),
    );
    try {
      const view = await h.adminApi<{ items: { id: string }[]; catalogStale: boolean }>(
        "GET",
        "/admin/v1/channels",
        adminAccess,
      );
      expect(view.data.catalogStale).toBe(true);
      expect(view.data.items.some((row) => row.id === channelId)).toBe(true);
    } finally {
      h.setGatewayInterceptor(null);
    }
  });
}
