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
    expect(
      (
        await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
          model_name: model,
          channel_id: channelId,
          upstream_model: "ready",
          operations: ["chat"],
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
      kind: "openai",
      base_url: h.mockUrl,
      api_key: "historical-fixture",
    });
    expect(remote.status).toBe(200);
    const config = {
      model_name: "sync-gpt",
      channel_id: channel,
      upstream_model: "history",
      operations: ["chat"],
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
          kind: "openai",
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
    expect(suppliers.find((x: { id: string }) => x.id === remote)?.name).toContain(remote);
    const change = await h.adminApi("PATCH", "/admin/v1/upstream-accounts/" + remote, adminAccess, {
      state: "DISABLED",
    });
    expect(change.status).toBe(200);
    expect(await h.gwDb`select name,state from upstream_accounts where id=${remote}::uuid`).toEqual(
      [{ name, state: "DISABLED" }],
    );
  });

  test("a zero-revision historical channel retries a failed edit using the original Gateway credential", async () => {
    const id = crypto.randomUUID();
    expect(
      (
        await h.gatewayInternalApi("PUT", "/internal/v1/channels", {
          id,
          account_id: accountId,
          name: "retry-history",
          kind: "openai",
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
